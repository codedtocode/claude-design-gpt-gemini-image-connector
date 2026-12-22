import { UserError } from '../errors.mjs';
import { SiteProvider } from './site.mjs';

export class ChatGPT extends SiteProvider {
  constructor(session, { origin = 'https://chatgpt.com', ...options } = {}) {
    super(session, {
      key: 'chatgpt', label: 'ChatGPT',
      busy: '[data-talvt-turn-state="in_progress"], [data-testid="stop-button"]',
      reply: '[data-response-body], [data-message-author-role="assistant"]',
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

  /** "Thinking" is the only on/off button in the text box area. It stays as it is if that ever changes. */
  async prepare(tab, { quality }) {
    const wanted = quality === 'best';
    const state = () => tab.evaluate((s) => {
      const found = document.querySelector('[contenteditable=true]')?.closest('form')?.querySelectorAll(s) ?? [];
      return found.length === 1 ? found[0].getAttribute('aria-pressed') === 'true' : null;
    }, 'button[aria-pressed]');
    let on = await state();
    if (on !== null && on !== wanted) {
      await tab.click('form button[aria-pressed]');
      await new Promise((r) => setTimeout(r, 400));
      on = await state();
    }
    return on ? 'ChatGPT, Thinking' : 'ChatGPT';
  }
}
