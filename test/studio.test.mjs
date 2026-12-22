import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { loadConfig } from '../src/config.mjs';
import { UserError } from '../src/errors.mjs';
import { References } from '../src/reference.mjs';
import { Store } from '../src/store.mjs';
import { Studio } from '../src/studio.mjs';
import { smallFrame } from './small-frame.mjs';

const frame = {
  name: 'settings-frame', type: 'frame', width: 720, height: 480, border: 24,
  subject: 'Dark walnut frame with a thin brass inner trim and brass corner plates; empty centre in deep navy',
  style: 'Hand-painted fantasy game art, dark outline, soft light from the top left',
};
function setup(generate = async (r) => { r.onSent(); return { data: smallFrame, mime: 'image/png', model: 'test' }; }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-'));
  const store = new Store({ images: path.join(dir, 'images'), state: path.join(dir, 'state') });
  const config = { ...loadConfig(path.join(dir, 'none.json')), waitSeconds: 20 };
  const calls = [];
  const provider = { generate: (r) => { calls.push(r); return generate(r); } };
  const references = new References({ folder: path.join(dir, 'references'), store });
  return { dir, store, config, calls, references, studio: new Studio({ config, store, references, providers: { chatgpt: provider, gemini: provider } }) };
}

test('makes an image, saves both files and counts it', async () => {
  const { studio, store, calls } = setup();
  const job = await studio.wait(studio.start(frame));
  assert.equal(job.status, 'done', job.error);
  const img = store.get('settings-frame');
  assert.match(img.css, /border-image/);
  assert.deepEqual(fs.readdirSync(img.dir).sort(), ['info.json', 'original.png', 'settings-frame.png']);
  assert.equal(calls.length, 1);
  assert.equal(store.usedToday('chatgpt'), 1);
  assert.equal(store.list().length, 1);
});

test('the same call arriving twice makes one image; jobs run one at a time', async () => {
  let active = 0;
  let most = 0;
  const { studio, calls } = setup(async () => { most = Math.max(most, ++active); await new Promise((r) => setTimeout(r, 30)); active--; return { data: smallFrame, mime: 'image/png' }; });
  const [a, b, c] = [studio.start(frame), studio.start(frame), studio.start({ ...frame, name: 'other-frame' })];
  assert.equal(a, b);
  await Promise.all([a.done, c.done]);
  assert.deepEqual([calls.length, most], [2, 1]);
});

test('never overwrites silently; replacing keeps the old version', async () => {
  const { studio, store } = setup();
  await studio.start(frame).done;
  assert.throws(() => studio.start(frame), /already exists/);
  await studio.start({ ...frame, replace: true }).done;
  assert.equal(fs.readdirSync(path.join(store.images, '_old')).length, 1);
  assert.equal(store.list().length, 1);
});

test('stops at the daily limit', async () => {
  const { studio, config } = setup();
  config.chatgpt.maxPerDay = 1;
  await studio.start(frame).done;
  assert.throws(() => studio.start({ ...frame, name: 'second' }), /limit of 1 images for chatgpt/);
});

test('a website problem is passed on; an unexpected error is not leaked; the queue goes on', async () => {
  const errors = [new UserError('ChatGPT says the limit is reached'), new TypeError('secret internals'), null];
  const { studio } = setup(async () => { const e = errors.shift(); if (e) throw e; return { data: smallFrame, mime: 'image/png' }; });
  const jobs = ['a', 'b', 'c'].map((name) => studio.start({ ...frame, name }));
  await Promise.all(jobs.map((j) => j.done));
  assert.deepEqual(jobs.map((j) => j.status), ['failed', 'failed', 'done']);
  assert.match(jobs[0].error, /limit is reached/);
  assert.doesNotMatch(jobs[1].error, /secret/);
});

test('an image that cannot be cleaned up is kept', async () => {
  const sharp = (await import('sharp')).default;
  const white = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#fff' } }).png().toBuffer();
  const { studio, store } = setup(async () => ({ data: white, mime: 'image/png' }));
  const job = await studio.wait(studio.start(frame));
  assert.match(job.error, /not the magenta or green/);
  assert.equal(fs.readdirSync(path.join(store.images, '_failed')).length, 1);
});

test('waiting stops in time for slow jobs', async () => {
  let finish;
  const { studio } = setup(() => new Promise((r) => { finish = () => r({ data: smallFrame, mime: 'image/png' }); }));
  const job = await studio.wait(studio.start(frame), 0.05);
  assert.equal(job.status, 'running');
  finish();
  assert.equal((await studio.wait(studio.find('settings-frame'))).status, 'done');
});

test('config mistakes are explained', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-')), 'config.json');
  fs.writeFileSync(file, '{"defaultProvider":"dalle"}');
  assert.throws(() => loadConfig(file), /defaultProvider/);
  fs.writeFileSync(file, '{oops');
  assert.throws(() => loadConfig(file), /not valid JSON/);
  assert.equal(loadConfig(path.join(import.meta.dirname, '..', 'config.example.json')).tunnel.mode, 'quick');
});

test('a reference picture goes along with the prompt', async () => {
  const { studio, store, calls, references } = setup();
  await studio.start(frame).done;
  await studio.start({ ...frame, name: 'second-frame', reference: 'settings-frame' }).done;
  assert.equal(calls[0].picture, null);
  assert.doesNotMatch(calls[0].prompt, /attached/);
  assert.match(calls[1].prompt, /attached picture is only a style reference/);
  const { data, info } = await sharp(calls[1].picture).raw().toBuffer({ resolveWithObject: true });
  let magenta = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] > 200) magenta++;
  assert.deepEqual([magenta, info.channels], [0, 3], 'the magenta background is gone');

  await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#335577' } }).withExif({ IFD0: { Copyright: 'private note' } }).jpeg().toFile(path.join(references.folder, 'My game.jpg'));
  store.saveStyle('mine', { description: 'Painted look as in the screenshot, thick outlines', reference: 'My game.jpg' });
  await studio.start({ ...frame, name: 'third-frame', style: 'mine' }).done;
  const sent = await sharp(calls[2].picture).metadata();
  assert.deepEqual([sent.format, sent.width, sent.height, sent.exif], ['png', 1536, 1024, undefined]);
  assert.equal(store.get('third-frame').reference, 'My game.jpg');
});

test('only pictures from the two lists can be sent', () => {
  const { dir, studio, calls } = setup();
  fs.writeFileSync(path.join(dir, 'secret.png'), 'x');
  for (const reference of ['../secret.png', path.join(dir, 'secret.png'), 'unknown', '..', '_old']) {
    assert.throws(() => studio.start({ ...frame, reference }), /no picture called/, reference);
  }
  for (const name of ['../settings-frame', 'unknown', '_failed']) assert.throws(() => studio.edit({ name, change: 'The wood is much darker' }), /no image called/, name);
  assert.equal(calls.length, 0);
});

test('an edit sends the original and keeps the old version', async () => {
  const { studio, store, calls } = setup();
  await studio.start(frame).done;
  const job = await studio.wait(studio.edit({ name: 'settings-frame', change: 'The wood is much darker, almost black' }));
  assert.equal(job.status, 'done', job.error);
  assert.match(calls[1].prompt, /^Edit the attached picture.*Change only this: The wood is much darker, almost black\. Keep everything else.*pure magenta #FF00FF/);
  assert.deepEqual([calls[0].ratio, calls[1].ratio], ['4:3', '1:1'], 'an edit follows the real shape of the picture, which is square here');
  assert.equal(Buffer.compare(await sharp(calls[1].picture).raw().toBuffer(), await sharp(smallFrame).raw().toBuffer()), 0, 'same pixels as the original');
  assert.equal(fs.readdirSync(path.join(store.images, '_old')).length, 1);
  assert.match(store.get('settings-frame').subject, /Changed: The wood is much darker/);

  await studio.edit({ name: 'settings-frame', change: 'The rivets are made of silver', save_as: 'silver-frame' }).done;
  assert.deepEqual(store.names().sort(), ['settings-frame', 'silver-frame']);
  assert.throws(() => studio.edit({ name: 'settings-frame', change: 'The rivets are made of gold', save_as: 'silver-frame' }), /already exists/);
  assert.throws(() => studio.edit({ name: 'settings-frame', change: 'Add the text PLAY in the middle' }), /real text/);
});
