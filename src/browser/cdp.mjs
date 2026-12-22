// Minimal DevTools Protocol client for the user's everyday browser.
// It never lists, attaches to or reads existing tabs: it only controls windows it opened itself.
export class TabGone extends Error {}
export class ConnectionLost extends Error {}

const COMMAND_TIMEOUT = 20_000;

/** @param {number} approvalTimeout the browser asks the user to approve, so opening the connection can take a while */
export async function connectBrowser(wsUrl, { approvalTimeout = 90_000 } = {}) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new ConnectionLost('not approved in time')); ws.close(); }, approvalTimeout);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new ConnectionLost('refused')); }, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const tabs = new Map();
  const settle = (id, fn) => { const p = pending.get(id); if (!p) return; pending.delete(id); clearTimeout(p.timer); fn(p); };
  const failWhere = (test, error) => { for (const [id, p] of pending) if (test(p)) settle(id, () => p.reject(error)); };

  const browser = {
    connected: true,
    disconnect: () => ws.close(),
    async openTab(url) {
      const { targetId } = await send('Target.createTarget', { url, newWindow: true, background: true });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const tab = new Tab(send, targetId, sessionId);
      tabs.set(sessionId, tab);
      // Keeps the page at full speed while its window is behind others.
      await tab.cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
      return tab;
    },
  };

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id) {
      settle(msg.id, (p) => {
        if (!msg.error) p.resolve(msg.result);
        else if (/session with given id not found|no target with given id/i.test(msg.error.message)) p.reject(new TabGone('window closed'));
        else p.reject(new Error(`${p.method}: ${msg.error.message}`));
      });
    } else if (msg.method === 'Target.detachedFromTarget') {
      const { sessionId } = msg.params;
      const tab = tabs.get(sessionId);
      if (tab) tab.closed = true;
      tabs.delete(sessionId);
      failWhere((p) => p.sessionId === sessionId, new TabGone('window closed'));
    }
  });
  ws.addEventListener('close', () => {
    browser.connected = false;
    for (const tab of tabs.values()) tab.closed = true;
    failWhere(() => true, new ConnectionLost('connection closed'));
  });

  function send(method, params = {}, sessionId, timeout = COMMAND_TIMEOUT) {
    if (!browser.connected) return Promise.reject(new ConnectionLost('connection closed'));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => settle(id, () => reject(new Error(`${method}: no answer within ${timeout / 1000}s`))), timeout);
      pending.set(id, { resolve, reject, method, sessionId, timer });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    });
  }
  return browser;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Tab {
  closed = false;

  constructor(send, targetId, sessionId) {
    this.cdp = (method, params, timeout) => send(method, params, sessionId, timeout);
    this.close = () => send('Target.closeTarget', { targetId });
  }

  /** Runs a function inside the page and returns its (JSON) result. */
  async evaluate(fn, ...args) {
    const expression = `(${fn})(...${JSON.stringify(args)})`;
    const r = await this.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, 45_000);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  /** Repeats a page function until it returns something truthy; null after the timeout. */
  async waitFor(fn, { timeout = 15_000, every = 300, args = [] } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = await this.evaluate(fn, ...args).catch((err) => {
        if (err instanceof TabGone || err instanceof ConnectionLost) throw err;
        return null; // the page may be between two documents
      });
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(every);
    }
  }

  async goto(url) {
    const { errorText } = await this.cdp('Page.navigate', { url });
    if (errorText) throw new Error(`could not open ${new URL(url).host}: ${errorText}`);
    await this.waitFor(() => document.readyState === 'complete', { timeout: 30_000 });
  }

  /** Clicks the middle of the first match with a real mouse event. */
  async click(selector) {
    const at = await this.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, selector);
    if (!at) return false;
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    for (const type of ['mousePressed', 'mouseReleased']) await this.cdp('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    return true;
  }

  insertText(text) {
    return this.cdp('Input.insertText', { text });
  }

  async press(key) {
    const base = { key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27 }[key], ...(key === 'Enter' && { text: '\r' }) };
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
}
