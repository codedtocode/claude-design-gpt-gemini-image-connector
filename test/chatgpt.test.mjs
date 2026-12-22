import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { BrowserSession } from '../src/browser/session.mjs';
import { ChatGPT } from '../src/providers/chatgpt.mjs';
import { smallFrame } from './small-frame.mjs';
import { PROMPT, edge, quick, startFakeBrowser } from './fake-browser.mjs';

describe('ChatGPT driver, on a fake site in a blank headless Edge', { skip: !edge && 'Microsoft Edge is not installed' }, () => {
  let fake; let sites; let session; let chatgpt;
  before(async () => {
    fake = await startFakeBrowser();
    ({ sites, session } = fake);
    chatgpt = new ChatGPT(session, { origin: sites.origin, ...quick });
  });
  after(() => fake.stop());
  beforeEach(() => fake.reset());

  test('sends the prompt once and returns the finished image, not the preview', async () => {
    let sent = 0;
    const r = await chatgpt.generate({ prompt: PROMPT, onSent: () => sent++ });
    assert.deepEqual(sites.state.prompts, [{ text: PROMPT, chosen: 'false' }]);
    assert.equal(sent, 1);
    assert.equal(Buffer.compare(r.data, sites.final), 0, 'original bytes');
  });

  test('best quality uses Thinking, standard does not', async () => {
    for (const thinking of [true, false]) {
      sites.state.thinking = thinking;
      assert.equal((await chatgpt.generate({ prompt: PROMPT, quality: 'best' })).model, 'ChatGPT, Thinking');
      assert.equal((await chatgpt.generate({ prompt: PROMPT, quality: 'standard' })).model, 'ChatGPT');
    }
    assert.deepEqual(sites.state.prompts.map((p) => p.chosen), ['true', 'false', 'true', 'false']);
  });

  test('a text answer, such as a used-up limit, is passed on', async () => {
    sites.state.scenario = 'text';
    await assert.rejects(chatgpt.generate({ prompt: PROMPT }), /answered with text instead of an image: "You have reached your image limit/);
  });

  test('nothing is sent when logged out', async () => {
    sites.state.loggedIn = false;
    await assert.rejects(chatgpt.generate({ prompt: PROMPT }), /not logged in/);
    assert.match(await chatgpt.status(), /not logged in/);
    assert.deepEqual(sites.state.prompts, []);
  });

  test('a page that stalls is loaded once more, and the prompt is still sent only once', async () => {
    sites.state.stalls = 1;
    assert.equal((await chatgpt.generate({ prompt: PROMPT })).model, 'ChatGPT');
    assert.equal(sites.state.prompts.length, 1);
    sites.state.stalls = 2;
    await assert.rejects(chatgpt.generate({ prompt: PROMPT }), /text box on ChatGPT did not appear/);
    assert.equal(sites.state.prompts.length, 1);
  });

  test('a picture is attached, fully uploaded, before the prompt is sent', async () => {
    const r = await chatgpt.generate({ prompt: PROMPT, picture: smallFrame });
    assert.deepEqual(sites.state.prompts.map((p) => [p.text, p.pictures]), [[PROMPT, [smallFrame.toString('base64')]]]);
    assert.equal(Buffer.compare(r.data, sites.final), 0, 'the answer, not the attached picture');
    sites.state.scenario = 'no-attachments';
    await assert.rejects(chatgpt.generate({ prompt: PROMPT, picture: smallFrame }), /could not be attached in ChatGPT, so nothing was sent/);
    assert.equal(sites.state.prompts.length, 1);
  });

  test('gives up after the time limit', async () => {
    sites.state.scenario = 'hang';
    await assert.rejects(new ChatGPT(session, { origin: sites.origin, ...quick, timeout: 1500 }).generate({ prompt: PROMPT }), /did not finish an image/);
  });

  test('a closed window is reported, and the next image opens a new one', async () => {
    sites.state.scenario = 'hang';
    const work = chatgpt.generate({ prompt: PROMPT, onSent: async () => (await session.tab('chatgpt')).close() });
    await assert.rejects(work, /window was closed while it was working. The prompt was already sent/);
    sites.state.scenario = 'image';
    assert.ok((await chatgpt.generate({ prompt: PROMPT })).data.length > 1000);
  });

  test('explains how to allow access when the browser does not listen', async () => {
    const none = new BrowserSession({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-none-')) });
    assert.match(await new ChatGPT(none).status(), /edge:\/\/inspect/);
  });
});
