import { UserError } from '../errors.mjs';
import { SiteProvider } from './site.mjs';

const MODE_BUTTON = '[data-test-id="bard-mode-menu-button"]';

export class Gemini extends SiteProvider {
  constructor(session, { origin = 'https://gemini.google.com', accountIndex = 0, accountName = '', modes = {}, ...options } = {}) {
    super(session, {
      key: 'gemini', label: 'Gemini',
      busy: 'button.stop, mat-icon[fonticon="stop"]',
      reply: 'model-response, .model-response-text',
    }, options);
    Object.assign(this, { origin, accountIndex, accountName, modes });
  }

  async open(tab) {
    if (!this.accountName) throw new UserError('Set gemini.accountName in config.json first. One browser can hold several Google accounts, and the name makes sure the right one is used.');
    await tab.goto(`${this.origin}/u/${this.accountIndex}/app`);
    const account = await tab.waitFor((mode) => {
      if (document.querySelector('a[href*="accounts.google.com/ServiceLogin"]')) return { loggedOut: true };
      const el = document.querySelector('a[href*="SignOutOptions"], a[aria-label*="@"], button[aria-label*="@"]');
      return el && document.querySelector(mode) ? { label: el.getAttribute('aria-label') ?? '' } : null;
    }, { args: [MODE_BUTTON], timeout: 25_000 });
    if (!account || account.loggedOut) throw new UserError(`Gemini is not logged in at /u/${this.accountIndex}. The user has to log in at gemini.google.com in Microsoft Edge.`);
    if (!account.label.toLowerCase().includes(this.accountName.toLowerCase())) {
      throw new UserError(`Gemini opened a different Google account than "${this.accountName}" at /u/${this.accountIndex}, so nothing was sent. The user has to correct gemini.accountIndex or gemini.accountName in config.json.`);
    }
  }

  async prepare(tab, { quality }) {
    const wanted = this.modes[quality];
    if (wanted) await this.#chooseMode(tab, wanted);
    const mode = await tab.evaluate((s) => document.querySelector(s)?.innerText.replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim(), MODE_BUTTON);
    return `Gemini${mode ? `, ${mode}` : ''}`;
  }

  async #chooseMode(tab, wanted) {
    const current = await tab.evaluate(optionState, MODE_BUTTON, wanted);
    if (current.already) return;
    await tab.click(MODE_BUTTON);
    const found = await tab.waitFor(markOption, { args: [wanted], timeout: 5000 });
    if (!found) {
      await tab.press('Escape');
      throw new UserError(`Gemini has no mode called "${wanted}" on this account. Nothing was sent. The user can change gemini.modes in config.json.`);
    }
    await tab.click('[data-cdi-option]');
    const done = await tab.waitFor((s, w) => {
      const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f\uE000-\uF8FF]/g, '').trim().toLowerCase();
      return plain(document.querySelector(s)?.innerText ?? '').startsWith(plain(w));
    }, { args: [MODE_BUTTON, wanted], timeout: 5000 });
    if (!done) throw new UserError(`Gemini did not switch to "${wanted}". Nothing was sent.`);
  }
}

// ---- These functions run inside the web page ----

function optionState(button, wanted) {
  const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f\uE000-\uF8FF]/g, '').trim().toLowerCase();
  return { already: plain(document.querySelector(button)?.innerText ?? '').startsWith(plain(wanted)) };
}

function markOption(wanted) {
  const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f\uE000-\uF8FF]/g, '').trim().toLowerCase();
  const option = [...document.querySelectorAll('[role=menu] [role^=menuitem], [role=menu] button')].find((e) => e.getBoundingClientRect().width && plain(e.innerText).startsWith(plain(wanted)));
  document.querySelectorAll('[data-cdi-option]').forEach((e) => e.removeAttribute('data-cdi-option'));
  option?.setAttribute('data-cdi-option', '');
  return !!option;
}
