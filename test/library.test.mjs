import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { Library } from '../src/library.mjs';

function setup(maxBytes = 105_000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-lib-'));
  const library = new Library({ folder: path.join(dir, 'library'), maxBytes });
  const put = (name, data) => { const to = path.join(library.folder, name); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, data); };
  return { dir, library, put };
}
const plain = (width, height, background) => sharp({ create: { width, height, channels: 4, background } });
/** Detailed enough to be far too large as PNG. */
const noisy = (width, height) => sharp({ create: { width, height, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
const red = { r: 255, g: 0, b: 0, alpha: 1 };
const pixel = async (data, left, top) => [...await sharp(data).ensureAlpha().extract({ left, top, width: 1, height: 1 }).raw().toBuffer()];

test('lists pictures with their size and notes, by folder; other files stay out', async () => {
  const { library, put } = setup();
  assert.match(await library.list(), /library is empty/);
  put('shop/icon 2.png', await plain(30, 20, red).png().toBuffer());
  put('shop/icon 10.png', await plain(31, 20, red).png().toBuffer());
  put('notes.md', '# Notes');
  put('broken.png', 'not a picture');
  for (const f of ['.env', '.git/config.json', 'run.exe', 'keys.pem']) put(f, 'x');
  assert.equal(await library.list(), '- broken.png: cannot be read\n- notes.md\n- shop/icon 2.png: 30x20px\n- shop/icon 10.png: 31x20px');
  assert.equal(await library.list('shop\\'), '- shop/icon 2.png: 30x20px\n- shop/icon 10.png: 31x20px');
  await assert.rejects(library.list('sho'), /no folder called "sho".*shop/);
});

test('a long list becomes a list of folders', async () => {
  const { library, put } = setup();
  for (let i = 0; i < 150; i++) { put(`a/${i}.txt`, ''); put(`b/c/${i}.txt`, ''); }
  assert.match(await library.list(), /300 files[\s\S]*- a: 150 files\n- b\/c: 150 files/);
  assert.equal((await library.list('b')).split('\n').length, 150);
});

test('nothing outside the folder can be opened', async () => {
  const { dir, library, put } = setup();
  fs.mkdirSync(path.join(dir, 'private'));
  fs.writeFileSync(path.join(dir, 'private', 'secret.txt'), 'secret');
  put('inside.txt', 'inside');
  fs.symlinkSync(path.join(dir, 'private'), path.join(library.folder, 'link'), 'junction');
  for (const file of ['../private/secret.txt', '..\\private\\secret.txt', 'link/secret.txt', path.join(dir, 'private', 'secret.txt'), 'x/../../private/secret.txt', './inside.txt', 'inside.txt\0', '']) {
    await assert.rejects(library.open({ file }), /no file called/, file);
  }
  assert.equal(await library.list(), '- inside.txt');
  assert.equal((await library.open({ file: 'inside.txt' })).text, 'inside');
});

test('a finished picture keeps its size, pixels and transparency', async () => {
  const { library, put } = setup();
  put('ui/Gold Button (é).png', await plain(200, 80, { r: 0, g: 0, b: 0, alpha: 0 }).composite([{ input: await plain(100, 40, red).png().toBuffer(), left: 50, top: 20 }]).png().toBuffer());
  const r = await library.open({ file: 'ui/Gold Button (é).png', use_in_design: true });
  assert.deepEqual([r.file, r.mime, r.notes], ['Gold-Button-e.png', 'image/png', []]);
  assert.match(r.css, /^width:200px; height:80px;/);
  assert.deepEqual([await pixel(r.data, 0, 0), await pixel(r.data, 100, 40)], [[0, 0, 0, 0], [255, 0, 0, 255]]);
});

test('to look at, transparent artwork gets a grey ground, so white on clear can be seen', async () => {
  const { library, put } = setup();
  put('white.png', await plain(60, 60, { r: 255, g: 255, b: 255, alpha: 0 }).png().toBuffer());
  assert.deepEqual(await pixel((await library.open({ file: 'white.png' })).data, 5, 5), [128, 128, 128, 255]);
});

test('large pictures shrink to the limit and say by how much', async () => {
  const { library, put } = setup();
  put('shot.png', await noisy(2600, 1300));
  const look = await library.open({ file: 'shot.png' });
  assert.ok(look.data.length <= 105_000, `${look.data.length} bytes`);
  assert.match(look.notes[0], /shown at \d+x\d+px.*"area"/);
  const use = await library.open({ file: 'shot.png', use_in_design: true });
  assert.ok(use.data.length <= 105_000);
  const { width } = await sharp(use.data).metadata();
  assert.ok(use.notes[0].includes(`multiplied by ${(width / 2600).toFixed(4)}`), use.notes[0]);
  assert.match(use.css, /^width:2600px; height:1300px;/); // still shown at its own size
});

test('one area of a picture, at full detail', async () => {
  const { library, put } = setup();
  put('sheet.png', await plain(400, 100, { r: 0, g: 0, b: 255, alpha: 1 }).composite([{ input: await plain(100, 100, red).png().toBuffer(), left: 200, top: 0 }]).png().toBuffer());
  const r = await library.open({ file: 'sheet.png', use_in_design: true, area: { left: 200, top: 0, width: 100, height: 100 } });
  assert.deepEqual([await pixel(r.data, 0, 0), await pixel(r.data, 99, 99)], [[255, 0, 0, 255], [255, 0, 0, 255]]);
  assert.match(r.css, /^width:100px; height:100px;/);
  await assert.rejects(library.open({ file: 'sheet.png', area: { left: 350, top: 0, width: 100, height: 100 } }), /outside the picture, which is 400x100px/);
});

test('camera data is removed and the photo is turned upright', async () => {
  const { library, put } = setup();
  put('photo.jpg', await plain(80, 40, red).jpeg().withExif({ IFD0: { Copyright: 'Private Person' } }).withMetadata({ orientation: 6 }).toBuffer());
  const r = await library.open({ file: 'photo.jpg', use_in_design: true });
  const m = await sharp(r.data).metadata();
  assert.deepEqual([m.width, m.height, m.exif, m.orientation], [40, 80, undefined, undefined]);
});

test('unreadable pictures and long notes are explained', async () => {
  const { library, put } = setup();
  put('broken.png', 'not a picture');
  put('long.md', 'x'.repeat(150_000));
  await assert.rejects(library.open({ file: 'broken.png' }), /could not be read/);
  assert.match((await library.open({ file: 'long.md' })).text, /first 1399\d\d of 150000 characters/);
});
