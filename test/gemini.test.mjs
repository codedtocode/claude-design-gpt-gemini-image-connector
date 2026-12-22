import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import sharp from 'sharp';
import { Gemini } from '../src/providers/gemini.mjs';
import { smallFrame } from './small-frame.mjs';
import { PROMPT, edge, quick, startFakeBrowser } from './fake-browser.mjs';

const pixels = async (b) => (await sharp(b).removeAlpha().raw().toBuffer()).toString('base64');

describe('Gemini driver, on a fake site in a blank headless Edge', { skip: !edge && 'Microsoft Edge is not installed' }, () => {
  let fake; let sites; let session; let gemini;
  before(async () => {
    fake = await startFakeBrowser();
    ({ sites, session } = fake);
    gemini = new Gemini(session, { origin: sites.origin, accountIndex: 3, accountName: 'Test Person', modes: { standard: 'Helio', best: 'neon' }, ...quick });
  });
  after(() => fake.stop());
  beforeEach(() => fake.reset());

  test('picks mode, shape and size, and reads an image whose address no longer works', async () => {
    sites.state.scenario = 'blob';
    const r = await gemini.generate({ prompt: PROMPT, picture: smallFrame, ratio: '4:3', quality: 'best' });
    assert.equal(r.model, 'Gemini, Neon, 4:3, 2K');
    assert.deepEqual(sites.state.prompts, [{ text: PROMPT, chosen: 'Neon 4:3 2K', pictures: [smallFrame.toString('base64')] }]);
    assert.equal(await pixels(r.data), await pixels(sites.final), 'same pixels');
  });

  test('nothing is sent when logged out, on the wrong account, or with an unknown mode', async () => {
    sites.state.account = 'Conta do Google: Someone Else (else@example.com)';
    await assert.rejects(gemini.generate({ prompt: PROMPT, quality: 'standard' }), /different Google account/);
    sites.state.account = 'Test Person @';
    await assert.rejects(new Gemini(session, { origin: sites.origin, accountName: 'Test Person', modes: { best: 'Carbon' }, ...quick }).generate({ prompt: PROMPT, quality: 'best' }), /no mode called "Carbon"/);
    await assert.rejects(new Gemini(session, { origin: sites.origin }).generate({ prompt: PROMPT }), /Set gemini.accountName/);
    sites.state.loggedIn = false;
    await assert.rejects(gemini.generate({ prompt: PROMPT }), /not logged in/);
    assert.deepEqual(sites.state.prompts, []);
  });
});
