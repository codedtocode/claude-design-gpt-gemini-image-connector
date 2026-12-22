import { UserError } from '../errors.mjs';
import { SiteProvider } from './site.mjs';

const MODE_BUTTON = '[data-test-id="bard-mode-menu-button"]';
const BOX = 'input-area-v2';

export class Gemini extends SiteProvider {
  constructor(session, { origin = 'https://gemini.google.com', accountIndex = 0, accountName = '', modes = {}, ...options } = {}) {
    super(session, {
      key: 'gemini', label: 'Gemini',
      busy: `${BOX} mat-icon[fonticon="stop"]`,
      reply: 'model-response, .model-response-text',
    }, options);
    Object.assign(this, { origin, accountIndex, accountName, modes });
  }

  /** The /image address opens a new chat with the image tool switched on. */
  async open(tab) {
    if (!this.accountName) throw new UserError('Set gemini.accountName in config.json first. One browser can hold several Google accounts, and the name makes sure the right one is used.');
    await tab.goto(`${this.origin}/u/${this.accountIndex}/image`);
    const account = await tab.waitFor((box) => {
      if (document.querySelector('a[href*="accounts.google.com/ServiceLogin"]')) return { loggedOut: true };
      const el = document.querySelector('a[href*="SignOutOptions"], a[aria-label*="@"], button[aria-label*="@"]');
      return el && document.querySelector(box) ? { label: el.getAttribute('aria-label') ?? '' } : null;
    }, { args: [BOX], timeout: 25_000 });
    if (!account || account.loggedOut) throw new UserError(`Gemini is not logged in at /u/${this.accountIndex}. The user has to log in at gemini.google.com in Microsoft Edge.`);
    if (!account.label.toLowerCase().includes(this.accountName.toLowerCase())) {
      throw new UserError(`Gemini opened a different Google account than "${this.accountName}" at /u/${this.accountIndex}, so nothing was sent. The user has to correct gemini.accountIndex or gemini.accountName in config.json.`);
    }
  }

  async prepare(tab, { ratio, quality }) {
    const mode = this.modes[quality];
    if (mode) await this.#chooseMode(tab, mode);
    // Shape and size are a bonus: the prompt states the shape too, so a missing menu does not stop the image.
    const shape = await this.#choose(tab, `${BOX} mat-icon[fonticon="aspect_ratio"]`, ratio);
    const size = await this.#choose(tab, `${BOX} mat-icon[fonticon="high_quality"]`, quality === 'best' ? '2K' : '1K');
    const current = await tab.evaluate((s) => document.querySelector(s)?.innerText.replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim(), MODE_BUTTON);
    return ['Gemini', current, shape && ratio, size && (quality === 'best' ? '2K' : '1K')].filter(Boolean).join(', ');
  }

  async #chooseMode(tab, wanted) {
    if (!(await this.#choose(tab, MODE_BUTTON, wanted))) {
      throw new UserError(`Gemini has no mode called "${wanted}" that this account can use. Nothing was sent. The user can change gemini.modes in config.json.`);
    }
  }

  /** Opens the menu behind a button and picks the entry with this name. */
  async #choose(tab, button, wanted) {
    const opened = await tab.waitFor(markButton, { args: [button], timeout: 3000 });
    if (!opened) return false;
    await tab.click('[data-cdi-button]');
    const found = await tab.waitFor(markOption, { args: [wanted], timeout: 3000 });
    if (found) await tab.click('[data-cdi-option]');
    else await tab.press('Escape');
    await new Promise((r) => setTimeout(r, 500)); // menus close with an animation and would catch the next click
    return !!found;
  }
}

// ---- These functions run inside the web page ----

function markButton(selector) {
  document.querySelectorAll('[data-cdi-button]').forEach((e) => e.removeAttribute('data-cdi-button'));
  const el = document.querySelector(selector);
  const button = el?.closest('button') ?? el;
  if (!button?.getBoundingClientRect().width) return false;
  button.setAttribute('data-cdi-button', '');
  return true;
}

/** Entries can hold a description besides the name, so look for a piece of text that is exactly the name. */
function markOption(wanted) {
  const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f\uE000-\uF8FF]/g, '').trim().toLowerCase();
  document.querySelectorAll('[data-cdi-option]').forEach((e) => e.removeAttribute('data-cdi-option'));
  const named = (e) => {
    const texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) if (plain(texts.currentNode.data) === plain(wanted)) return true;
    return false;
  };
  const option = [...document.querySelectorAll('[role=menuitemradio]')].find((e) => e.getBoundingClientRect().width && !e.querySelector('mat-icon[fonticon="lock"]') && named(e));
  option?.setAttribute('data-cdi-option', '');
  return !!option;
}
