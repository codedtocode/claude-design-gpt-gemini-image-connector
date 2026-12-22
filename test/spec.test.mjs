import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { buildPrompt, buildSpec, imageInput } from '../src/spec.mjs';

const frame = {
  name: 'settings-frame', type: 'frame', width: 720, height: 480, border: 24,
  subject: 'Dark walnut frame with a thin brass inner trim and brass corner plates; empty centre in deep navy #1B2233',
  style: 'Hand-painted fantasy game art, dark outline, soft light from the top left, warm browns and brass',
};

test('a frame becomes a one-paragraph prompt with every rule in it', () => {
  const spec = buildSpec(frame);
  assert.deepEqual([spec.ratio, spec.fit, spec.transparent, spec.key.name], ['4:3', 'nine_slice', true, 'magenta']);
  const prompt = buildPrompt(spec);
  assert.doesNotMatch(prompt, /\n/);
  for (const part of [/^Generate exactly one image on a landscape 4:3 canvas/, /1\.50 times as wide/, /walnut/, /Hand-painted/, /pure magenta #FF00FF/, /No text, no letters/]) assert.match(prompt, part);
});

test('backgrounds fill the canvas and are not cut out', () => {
  const spec = buildSpec({ ...frame, type: 'background', border: undefined, width: 1280, height: 720 });
  assert.deepEqual([spec.ratio, spec.transparent, spec.key], ['16:9', false, null]);
  assert.doesNotMatch(buildPrompt(spec), /magenta/);
});

test('purple artwork gets a green background, green artwork a magenta one', () => {
  const key = (subject) => buildSpec({ ...frame, type: 'gadget', border: undefined, subject }).key.name;
  assert.equal(key('A glowing amethyst crystal with purple facets on a small stone base'), 'green');
  assert.equal(key('A crystal shard coloured #C040E0 resting on a small grey stone base'), 'green');
  assert.equal(key('A round shield covered in green ivy leaves with an iron rim'), 'magenta');
});

test('refuses what the rules forbid, and says what to do', () => {
  const bad = (over, message) => assert.throws(() => buildSpec({ ...frame, ...over }), message);
  bad({ border: undefined }, /needs "border"/);
  bad({ subject: 'A set of six potion icons in small glass bottles with corks' }, /One image per call/);
  bad({ subject: 'Three buttons made of carved wood with brass rims and rivets' }, /One image per call/);
  bad({ subject: 'Wooden button plate with the text PLAY in golden letters' }, /real text/);
  bad({ style: 'fantasy' }, /no saved style called "fantasy"/);
  assert.doesNotThrow(() => buildSpec({ ...frame, subject: 'Carved wooden plate with a brass rim and four rivets, no text' }));
  assert.doesNotThrow(() => buildSpec({ ...frame, subject: 'Walnut window frame with a blank title plate that reads clearly at small sizes' }));
});

test('a saved style is used in full', () => {
  const spec = buildSpec({ ...frame, style: 'tavern' }, { tavern: { description: 'Hand-painted tavern style with thick outlines and warm candle light' } });
  assert.match(buildPrompt(spec), /Style: Hand-painted tavern style/);
  assert.throws(() => buildSpec({ ...frame, style: 'constructor' }), /no saved style/);
});

test('the schema rejects vague subjects and unsafe names', () => {
  const ok = (over) => z.object(imageInput).safeParse({ ...frame, ...over }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ subject: 'a nice border' }), false);
  for (const name of ['../x', 'Frame 1', 'a/b', '', 'a--b']) assert.equal(ok({ name }), false, name);
});
