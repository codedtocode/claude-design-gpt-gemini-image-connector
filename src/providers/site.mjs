// What ChatGPT and Gemini have in common: open a new chat, type the prompt, wait for one picture, read its bytes.
import { ConnectionLost, TabGone } from '../browser/cdp.mjs';
import { UserError } from '../errors.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SiteProvider {
  /** @param {{label, key, busy: string, reply: string}} site see chatgpt.mjs and gemini.mjs */
  constructor(session, site, { timeout = 240_000, settle = 2500, poll = 700 } = {}) {
    Object.assign(this, { session, site, timeout, settle, poll });
  }

  async generate({ prompt, ratio, quality, onSent = () => {} }) {
    const { label } = this.site;
    let sent = false;
    try {
      const tab = await this.session.tab(this.site.key);
      await this.open(tab);
      await this.#type(tab, prompt);
      const model = await this.prepare(tab, { ratio, quality }); // some options only show once there is text
      const before = await tab.evaluate(largeImages);
      await this.#focus(tab, prompt);
      await tab.press('Enter');
      sent = true;
      onSent();
      const src = await this.#waitForImage(tab, before);
      return { ...(await readImage(tab, src)), model };
    } catch (err) {
      const again = sent ? 'The prompt was already sent, so the image may be in the chat history there.' : 'Nothing was sent. Try again.';
      if (err instanceof TabGone) throw new UserError(`The ${label} window was closed while it was working. ${again}`);
      if (err instanceof ConnectionLost) throw new UserError(`The connection to the browser was lost. ${again}`);
      throw err;
    }
  }

  /** One line for check_accounts. */
  async status() {
    try {
      await this.open(await this.session.tab(this.site.key));
      return 'ready';
    } catch (err) {
      if (err instanceof UserError) return err.message;
      if (err instanceof TabGone || err instanceof ConnectionLost) return 'the browser window was closed';
      throw err;
    }
  }

  async #type(tab, prompt) {
    const focused = await tab.waitFor(focusBox);
    if (!focused) throw new UserError(`The text box on ${this.site.label} was not found. The website may have changed. Nothing was sent.`);
    await tab.insertText(prompt);
    await this.#focus(tab, prompt);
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

  async #waitForImage(tab, before) {
    const { label, busy, reply } = this.site;
    const end = Date.now() + this.timeout;
    let last = '';
    let since = Date.now();
    while (Date.now() < end) {
      await sleep(this.poll);
      const s = await tab.evaluate(pageState, { busy, reply, before });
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

function focusBox() {
  const box = [...document.querySelectorAll('[contenteditable=true]')].find((e) => e.getBoundingClientRect().width > 100);
  box?.focus();
  return !!box?.contains(document.activeElement);
}

function largeImages() {
  return [...document.querySelectorAll('img')].filter((i) => i.naturalWidth >= 512 && i.naturalHeight >= 256).map((i) => i.src);
}

function pageState({ busy, reply, before }) {
  const images = [...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth >= 512 && i.naturalHeight >= 256 && !before.includes(i.src)).map((i) => i.src);
  const text = [...document.querySelectorAll(reply)].at(-1)?.innerText.replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim() ?? '';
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
