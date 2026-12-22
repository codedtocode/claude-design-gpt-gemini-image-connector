// What ChatGPT and Gemini have in common: open a new chat, type the prompt, wait for one picture, read its bytes.
import { ConnectionLost, NoAnswer, TabGone } from '../browser/cdp.mjs';
import { findProcess, holdPriority } from '../browser/priority.mjs';
import { UserError } from '../errors.mjs';

const PRIORITY = { find: findProcess, hold: holdPriority, needed: process.platform === 'win32' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SiteProvider {
  /** @param {{label, key, busy: string, reply: string, attached: string, uploading: string}} site see chatgpt.mjs and gemini.mjs */
  constructor(session, site, { timeout = 240_000, settle = 2500, poll = 700, loadTimeout = 25_000, attachTimeout = 60_000, priority = PRIORITY } = {}) {
    Object.assign(this, { session, site, timeout, settle, poll, loadTimeout, attachTimeout, priority });
  }

  async generate({ prompt, picture = null, ratio, quality, onSent = () => {} }) {
    const { label } = this.site;
    let sent = false;
    try {
      return await this.#withTab(async (tab) => {
        await this.#ready(tab);
        if (picture) await this.#attach(tab, picture);
        await tab.insertText(prompt);
        await this.#focus(tab, prompt);
        const model = await this.prepare(tab, { ratio, quality }); // some options only show once there is text
        await this.#focus(tab, prompt);
        const { count } = await tab.evaluate(attachments, this.site);
        if (count !== (picture ? 1 : 0)) throw new UserError(`The message in ${label} has ${count} pictures attached instead of ${picture ? 1 : 0}, so it was not sent. Try again.`);
        await tab.press('Enter');
        sent = true;
        onSent();
        const src = await this.#waitForImage(tab);
        return { ...(await readImage(tab, src)), model };
      });
    } catch (err) {
      const again = sent ? 'The prompt was already sent, so the image may be in the chat history there.' : 'Nothing was sent. Try again.';
      if (err instanceof TabGone) throw new UserError(`The ${label} window was closed while it was working. ${again}`);
      if (err instanceof ConnectionLost) throw new UserError(`The connection to the browser was lost. ${again}`);
      if (err instanceof NoAnswer) throw new UserError(`The ${label} page did not respond, probably because the computer is very busy. ${again}`);
      throw err;
    }
  }

  /** One line for check_accounts. */
  async status() {
    try {
      await this.#withTab((tab) => this.#ready(tab));
      return 'ready';
    } catch (err) {
      if (err instanceof UserError) return err.message;
      if (err instanceof TabGone || err instanceof ConnectionLost) return 'the browser window was closed';
      if (err instanceof NoAnswer) return 'the page did not respond, probably because the computer is very busy';
      throw err;
    }
  }

  /** Our window for this site, kept responsive during the work even when other programs keep the computer busy. */
  async #withTab(work) {
    let tab;
    let release = null;
    for (let attempt = 0; attempt < 2 && !release; attempt++) {
      tab = await this.session.tab(this.site.key);
      if (tab.process === undefined) tab.process = await this.priority.find(tab, `${this.origin}/`).catch((err) => { this.session.log(`priority: ${err.message}`); return null; });
      release = tab.process && this.priority.hold(tab.process);
      if (release || !this.priority.needed) break;
      this.session.log(`priority: the process of the ${this.site.label} window was not found${attempt ? '' : ', trying a new window'}`);
      if (!attempt) await tab.close(); // only a new window can be recognized
    }
    try {
      return await work(tab);
    } finally {
      release?.();
    }
  }

  /** Opens a new chat with the cursor in the text box. A window that was idle for a while can stall, so it gets a second try. */
  async #ready(tab) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (await this.open(tab) && await tab.waitFor(focusBox, { timeout: this.loadTimeout })) return;
    }
    throw new UserError(`The text box on ${this.site.label} did not appear. The computer may be busy or offline, or the website has changed. Nothing was sent.`);
  }

  /** Puts the cursor in the text box and makes sure it holds the prompt, the whole prompt and nothing else. */
  async #focus(tab, prompt) {
    const same = await tab.waitFor((p) => {
      const box = [...document.querySelectorAll('[contenteditable=true]')].find((e) => e.getBoundingClientRect().width > 100);
      box?.focus();
      return !!box?.contains(document.activeElement) && box.innerText.replace(/\s+/g, ' ').trim() === p;
    }, { timeout: 5000, args: [prompt] });
    if (!same) throw new UserError(`The prompt did not arrive in ${this.site.label}'s text box as written, so it was not sent. Is there a draft in it, or did someone type at the same time?`);
    await sleep(300);
  }

  /** Pastes a PNG into the message and waits until the site has taken it over. */
  async #attach(tab, picture) {
    await tab.evaluate(pastePicture, picture.toString('base64'));
    const end = Date.now() + this.attachTimeout;
    let since = null;
    while (Date.now() < end) {
      const { count, uploading } = await tab.evaluate(attachments, this.site);
      since = count === 1 && !uploading ? since ?? Date.now() : null;
      if (since && Date.now() - since >= this.settle / 2) return;
      await sleep(this.poll / 2);
    }
    throw new UserError(`The reference picture could not be attached in ${this.site.label}, so nothing was sent. The website may have changed, or pictures are not allowed there right now. It may work without a reference.`);
  }

  async #waitForImage(tab) {
    const { label, busy, reply } = this.site;
    const end = Date.now() + this.timeout;
    let last = '';
    let since = Date.now();
    while (Date.now() < end) {
      await sleep(this.poll);
      const s = await tab.evaluate(pageState, { busy, reply });
      // Previews change their address or keep loading while the picture is being made: wait until all is quiet.
      const seen = `${s.busy}|${s.images.join()}|${s.text.length}`;
      if (seen !== last) { last = seen; since = Date.now(); }
      const quiet = Date.now() - since;
      if (s.busy) continue;
      if (s.images.length && quiet >= this.settle) return s.images.at(-1);
      if (!s.images.length && s.text && quiet >= this.settle * 4) {
        throw new UserError(`${label} answered with text instead of an image: "${s.text.slice(0, 400)}"`);
      }
    }
    throw new UserError(`${label} did not finish an image within ${Math.round(this.timeout / 60_000)} minutes. It may still appear in the chat history there.`);
  }
}

// ---- These functions run inside the web page ----

export function focusBox() {
  const box = [...document.querySelectorAll('[contenteditable=true]')].find((e) => e.getBoundingClientRect().width > 100);
  box?.focus();
  return !!box?.contains(document.activeElement);
}

function pastePicture(base64) {
  const data = new DataTransfer();
  data.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'reference.png', { type: 'image/png' }));
  const box = [...document.querySelectorAll('[contenteditable=true]')].find((e) => e.getBoundingClientRect().width > 100);
  box.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
}

/** Pictures in the message that is being written, not those in the chat. */
function attachments({ attached, uploading }) {
  return { count: document.querySelectorAll(attached).length, uploading: !!document.querySelector(uploading) };
}

/** Only pictures inside the reply count: Gemini's start page is full of large sample pictures. */
function pageState({ busy, reply }) {
  const replies = [...document.querySelectorAll(reply)];
  const images = replies.flatMap((r) => [...r.querySelectorAll('img')]).filter((i) => i.complete && i.naturalWidth >= 512 && i.naturalHeight >= 256).map((i) => i.src);
  const text = replies.at(-1)?.innerText.replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim() ?? '';
  return { images: [...new Set(images)], text, busy: !!document.querySelector(busy) };
}

async function readImage(tab, src) {
  const r = await tab.evaluate(async (wanted) => {
    let blob = await fetch(wanted).then((x) => (x.ok ? x.blob() : null), () => null);
    if (!blob?.type.startsWith('image/')) { // some addresses only work once: redraw the picture without loss
      const img = [...document.querySelectorAll('img')].find((i) => i.src === wanted);
      if (!img) return null;
      const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
      c.getContext('2d').drawImage(img, 0, 0);
      blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
    }
    const url = await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(blob); });
    return { mime: blob.type, base64: url.slice(url.indexOf(',') + 1) };
  }, src);
  if (!r) throw new Error('the finished image disappeared from the page');
  return { data: Buffer.from(r.base64, 'base64'), mime: r.mime };
}
