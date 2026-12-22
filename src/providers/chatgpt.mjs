import { UserError } from '../errors.mjs';
import { SiteProvider } from './site.mjs';

export class ChatGPT extends SiteProvider {
  constructor(session, { origin = 'https://chatgpt.com', ...options } = {}) {
    super(session, {
      key: 'chatgpt', label: 'ChatGPT',
      busy: '[data-testid="stop-button"]',
      reply: '[data-message-author-role="assistant"]',
    }, options);
    this.origin = origin;
  }

  async open(tab) {
    await tab.goto(`${this.origin}/`);
    // Only true or false leaves the page: the answer also holds an access token.
    const loggedIn = await tab.evaluate(() => fetch('/api/auth/session').then((r) => r.json()).then((j) => !!j?.user, () => false));
    if (!loggedIn) throw new UserError('ChatGPT is not logged in. The user has to log in at chatgpt.com in Microsoft Edge.');
  }

  async prepare() {
    return 'ChatGPT';
  }
}
