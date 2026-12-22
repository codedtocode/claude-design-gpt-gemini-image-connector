// One long-lived connection to the user's browser. The browser asks for approval on every new connection, so it is shared and kept.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { UserError } from '../errors.mjs';
import { ConnectionLost, connectBrowser } from './cdp.mjs';

const HOW_TO_ALLOW = 'On the computer that runs the image server, open edge://inspect/#remote-debugging in Microsoft Edge and tick "Allow remote debugging for this browser instance".';

export class BrowserSession {
  #browser = null;
  #connecting = null;
  #tabs = new Map();

  constructor({ dataDir, log = () => {}, approvalTimeout }) {
    this.dataDir = dataDir || path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Edge', 'User Data');
    this.log = log;
    this.approvalTimeout = approvalTimeout;
  }

  /** Our own window for a site, opened when first needed and again if the user closed it. */
  async tab(key) {
    const browser = await this.#connect();
    const known = this.#tabs.get(key);
    if (known && !known.closed) return known;
    const tab = await browser.openTab('about:blank');
    this.#tabs.set(key, tab);
    return tab;
  }

  async #connect() {
    if (this.#browser?.connected) return this.#browser;
    this.#connecting ??= this.#open().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }

  async #open() {
    this.#tabs.clear();
    const file = path.join(this.dataDir, 'DevToolsActivePort');
    const [port, wsPath] = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\r?\n/) : [];
    if (!port || !(await listening(Number(port)))) throw new UserError(`The browser does not allow access right now. ${HOW_TO_ALLOW}`);
    this.log('asking the browser for access; the user has to approve it');
    try {
      this.#browser = await connectBrowser(`ws://127.0.0.1:${port}${wsPath}`, { approvalTimeout: this.approvalTimeout });
    } catch (err) {
      if (!(err instanceof ConnectionLost)) throw err;
      throw new UserError(`The browser access request was not approved (${err.message}). Ask the user to click "Allow" in Microsoft Edge when the request appears, then try again.`);
    }
    this.log('browser connected');
    return this.#browser;
  }

  /** Closes our own windows and disconnects. */
  async close() {
    if (!this.#browser?.connected) return;
    await Promise.allSettled([...this.#tabs.values()].filter((t) => !t.closed).map((t) => t.close()));
    this.#browser.disconnect();
  }
}

function listening(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port, timeout: 2000 });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false));
  });
}
