import { UserError } from '../errors.mjs';
import { SiteProvider } from './site.mjs';

export class ChatGPT extends SiteProvider {
  constructor(session, { origin = 'https://chatgpt.com', ...options } = {}) {
    super(session, {
      key: 'chatgpt', label: 'ChatGPT',
      busy: '[data-talvt-turn-state="in_progress"], [data-testid="stop-button"]',
      reply: '[data-response-body], [data-message-author-role="assistant"]',
      attached: 'form [class*="composer-attachment-surface"] img',
      uploading: 'form [class*="composer-attachment-surface"] img[src^="blob:"]', // replaced by the uploaded picture when done
    }, options);
    this.origin = origin;
  }

  /** @returns {Promise<boolean>} false when the page did not come up */
  async open(tab) {
    await tab.goto(`${this.origin}/`);
    // Only true or false leaves the page: the answer also holds an access token.
    const loggedIn = await tab.evaluate(() => fetch('/api/auth/session').then((r) => r.json()).then((j) => !!j?.user, () => false));
    if (!loggedIn) throw new UserError('ChatGPT is not logged in. The user has to log in at chatgpt.com in Microsoft Edge.');
    return true;
  }

  /** "Thinking" is the only on/off button in the text box area, and it shows a moment after typing. It stays as it is if that ever changes. */
  async prepare(tab, { quality }) {
    const wanted = quality === 'best';
    const read = (args, timeout) => tab.waitFor(thinking, { args, timeout });
    const now = await read([], 5000);
    if (now && now.on !== wanted) await tab.click('form button[aria-pressed]');
    const on = now && (await read([wanted], 2000) ?? now).on;
    return on ? 'ChatGPT, Thinking' : 'ChatGPT';
  }
}

/** Runs inside the web page. @returns {{on: boolean}|null} null when there is no such button, or not (yet) in the wanted state */
function thinking(wanted) {
  const found = document.querySelector('[contenteditable=true]')?.closest('form')?.querySelectorAll('button[aria-pressed]') ?? [];
  const on = found[0]?.getAttribute('aria-pressed') === 'true';
  return found.length === 1 && (wanted ?? on) === on ? { on } : null;
}
