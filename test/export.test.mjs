import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { UserError } from '../src/errors.mjs';
import { Exporter } from '../src/export.mjs';
import { finish } from '../src/image/finish.mjs';
import { ASSET_TYPES } from '../src/spec.mjs';
import { Store } from '../src/store.mjs';
import { smallFrame } from './small-frame.mjs';

const disc = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#ff00ff"/><circle cx="300" cy="300" r="240" fill="#2060c0"/></svg>')).png().toBuffer();
const scene = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#205030' } }).png().toBuffer();

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-exp-'));
  const store = new Store({ images: path.join(dir, 'images'), state: path.join(dir, 'state') });
  const add = async (name, original, meta) => {
    const { fit, transparent } = ASSET_TYPES[meta.type];
    const finished = await finish(original, { ...meta, fit, transparent }, { maxBytes: 105_000 });
    store.save(name, { original, originalExt: 'png', finished, meta });
  };
  await Promise.all([
    add('panel', smallFrame, { type: 'frame', width: 720, height: 480, border: 24 }),
    add('coin', disc, { type: 'icon', width: 64, height: 64 }),
    add('forest', scene, { type: 'background', width: 400, height: 300 }),
  ]);
  const folder = path.join(dir, 'project');
  fs.mkdirSync(folder);
  const all = () => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(folder, path.join(f.parentPath, f.name)).replaceAll('\\', '/')).sort();
  return { dir, folder, store, exporter: new Exporter({ folder, store }), all };
}

test('saves images in the asked format and size, with a list of stretch numbers and places', async () => {
  const { exporter, folder, all } = await setup();
  const placements = [{ screen: 'Shop, 800x600', item: 'Coin', image: 'ui/icons/coin.webp', x: 10, y: 20, width: 64, height: 64 }];
  const done = await exporter.save({
    design: 'shop', placements,
    images: [{ name: 'panel', file: 'ui/panel.png' }, { name: 'coin', file: 'ui\\icons\\coin.webp', scale: 4 }, { name: 'coin', file: 'ui/coin_small.png', scale: 0.5 }, { name: 'forest', file: 'forest.jpg' }],
  });
  assert.deepEqual(all(), ['forest.jpg', 'shop.layout.json', 'ui/coin_small.png', 'ui/icons/coin.webp', 'ui/panel.png']);
  const size = async (f) => { const m = await sharp(path.join(folder, f)).metadata(); return [m.format, m.width, m.height]; };
  assert.deepEqual(await size('ui/icons/coin.webp'), ['webp', 256, 256]);
  assert.deepEqual(await size('ui/coin_small.png'), ['png', 32, 32]);
  assert.deepEqual(await size('forest.jpg'), ['jpeg', 800, 600]);
  assert.deepEqual(done.images[2].warnings, []); // smaller because it was asked for, so nothing to warn about
  const list = JSON.parse(fs.readFileSync(path.join(folder, 'shop.layout.json'), 'utf8'));
  assert.deepEqual(list.placements, placements);
  assert.deepEqual(list.images[1].pixels, { width: 256, height: 256 });
  const { stretch, pixels } = list.images[0];
  assert.ok(stretch.left > 0 && stretch.left * 2 < pixels.width, JSON.stringify(stretch));
});

test('a later export updates the list and keeps the rest of it', async () => {
  const { exporter, folder } = await setup();
  const read = () => JSON.parse(fs.readFileSync(path.join(folder, 'shop.layout.json'), 'utf8'));
  await exporter.save({ design: 'shop', images: [{ name: 'coin', file: 'coin.png' }, { name: 'forest', file: 'forest.png' }], placements: [{ item: 'a' }] });
  await exporter.save({ design: 'shop', images: [{ name: 'coin', file: 'coin.png', scale: 1 }], replace: true });
  assert.deepEqual(read().images.map((i) => [i.file, i.pixels.width]), [['forest.png', 800], ['coin.png', 64]]);
  assert.deepEqual(read().placements, [{ item: 'a' }]);
  await exporter.save({ design: 'shop', placements: [] });
  assert.deepEqual([read().images.length, read().placements.length], [2, 0]);
});

test('replaces a file only when told to, and keeps the old one', async () => {
  const { exporter, folder, store, all } = await setup();
  fs.writeFileSync(path.join(folder, 'mine.png'), 'drawn by hand');
  await assert.rejects(exporter.save({ images: [{ name: 'forest', file: 'forest.png' }, { name: 'coin', file: 'mine.png' }] }), /"mine\.png" already exists\. Nothing was saved/);
  assert.deepEqual(all(), ['mine.png']);
  await exporter.save({ images: [{ name: 'coin', file: 'mine.png' }], replace: true });
  const old = path.join(store.images, '_old');
  assert.deepEqual(fs.readdirSync(old).map((f) => fs.readFileSync(path.join(old, f), 'utf8')), ['drawn by hand']);
  assert.equal((await sharp(path.join(folder, 'mine.png')).metadata()).width, 128);
});

test('writes nowhere but inside the export folder, and only pictures', async () => {
  const { dir, exporter, all } = await setup();
  const before = fs.readdirSync(dir, { recursive: true }).length;
  const absolute = path.join(dir, 'x.png');
  for (const file of ['../x.png', 'a/../../x.png', '..\\x.png', '/x.png', absolute, 'C:x.png', '//server/share/x.png', 'x.png:hidden.png', '.git/x.png', 'a//x.png', 'con.png', 'aux/x.png', 'a /x.png', 'a./x.png', 'run.exe', 'x.svg', 'x.png ', 'x.png\0.png', 'png', '.png']) {
    await assert.rejects(exporter.save({ images: [{ name: 'coin', file }] }), UserError, file);
  }
  await assert.rejects(exporter.save({ design: '../x', images: [{ name: 'coin', file: 'x.png' }] }), UserError);
  assert.deepEqual(all(), []);
  assert.equal(fs.readdirSync(dir, { recursive: true }).length, before);
});

test('a link to another folder is not followed', async () => {
  const { dir, folder, exporter } = await setup();
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  fs.symlinkSync(other, path.join(folder, 'link'), 'junction');
  for (const file of ['link/x.png', 'link/new/x.png']) await assert.rejects(exporter.save({ images: [{ name: 'coin', file }] }), /leads outside the export folder/);
  assert.deepEqual(fs.readdirSync(other), []);
});

test('a problem with one image means nothing is written', async () => {
  const { exporter, folder, all } = await setup();
  fs.writeFileSync(path.join(folder, 'taken.png'), 'x');
  fs.writeFileSync(path.join(folder, 'other.layout.json'), '{"mine":true}');
  const good = { name: 'forest', file: 'forest.png' };
  for (const [request, message] of [
    [{ images: [good, { name: 'nothing', file: 'a.png' }] }, /no image called "nothing"/],
    [{ images: [good, { name: '../state', file: 'a.png' }] }, /no image called/],
    [{ images: [good, { name: 'coin', file: 'coin.jpg' }] }, /transparent parts, which JPG cannot hold/],
    [{ images: [good, { name: 'coin', file: 'FOREST.png' }] }, /Two images/],
    [{ images: [good, { name: 'coin', file: 'forest.png/coin.png' }] }, /Two images/],
    [{ images: [good, { name: 'coin', file: 'taken.png/coin.png' }] }, /is a file, not a folder/],
    [{ images: [good], design: 'other' }, /was not made by this program/],
    [{ images: [good], placements: [{ item: 'a' }] }, /need "design"/],
    [{ images: [], design: 'shop' }, /at least one/],
  ]) await assert.rejects(exporter.save(request), message);
  assert.deepEqual(all(), ['other.layout.json', 'taken.png']);
  fs.renameSync(folder, `${folder}-moved`);
  await assert.rejects(exporter.save({ images: [good] }), /export folder does not exist/);
});
