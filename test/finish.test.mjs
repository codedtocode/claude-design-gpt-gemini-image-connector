import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { finish } from '../src/image/finish.mjs';

const MAX = 105_000;
const raw = (name) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name));
const scene = (shape, w = 600, h = 600, background = '#FF00FF') =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${background}"/>${shape}</svg>`)).png().toBuffer();
const noise = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#777', noise: { type: 'gaussian', mean: 128, sigma: 50 } } }).png().toBuffer();
const check = async (r) => {
  const m = await sharp(r.data).metadata();
  assert.deepEqual([m.width, m.height], [r.width, r.height], 'reported size matches the file');
  assert.ok(r.data.length <= MAX, `${r.data.length} bytes`);
  return m;
};

for (const name of ['frame-magenta-1254.png', 'frame-magenta-1024.png']) {
  test(`frame from ${name}: whole-pixel slices, small enough, matching CSS`, async () => {
    const r = await finish(raw(name), { type: 'frame', fit: 'nine_slice', transparent: true, width: 720, height: 480, border: 24 }, { maxBytes: MAX });
    const m = await check(r);
    assert.equal(m.hasAlpha, true);
    const [, css, slice] = r.css.match(/^border:(\d+)px solid transparent; border-image:url\("ASSET_ADDRESS"\) (\d+) \/ \1px stretch; background:linear-gradient\(#1[0-9a-f]{5},/);
    assert.ok(slice / css > 1.4 && slice / css <= 2.1, `slice ${slice} for ${css}px`);
    assert.deepEqual(r.warnings, []);
  });
}

test('icon: exact box, centred, nothing cut off', async () => {
  const r = await finish(await scene('<rect x="200" y="100" width="200" height="400" fill="#c33"/>'), { type: 'icon', fit: 'contain', transparent: true, width: 64, height: 64 }, { maxBytes: MAX });
  await check(r);
  assert.deepEqual([r.width, r.height], [128, 128]);
  const { data } = await sharp(r.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(data[(64 * 128 + 5) * 4 + 3], 0);
  assert.equal(data[(2 * 128 + 64) * 4 + 3], 255);
});

test('button: fills the box; when too long, only the middle is squeezed', async () => {
  const spec = { type: 'button', fit: 'exact', transparent: true, width: 200, height: 60 };
  const close = await finish(await scene('<rect x="50" y="200" width="500" height="152" fill="#c33"/>'), spec, { maxBytes: MAX });
  assert.deepEqual([close.width, close.height, close.warnings.length], [400, 120, 0]);
  // 5:1 with a round rivet at each end: the rivets must stay round
  const long = await finish(await scene('<rect x="50" y="200" width="500" height="100" fill="#c33"/><circle cx="85" cy="250" r="20" fill="#3c3"/><circle cx="515" cy="250" r="20" fill="#3c3"/>'), spec, { maxBytes: MAX });
  assert.deepEqual([long.width, long.height, long.warnings.length], [333, 100, 0]); // 100 px tall originally, so not enlarged to 120
  const { data } = await sharp(long.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const green = (x, y) => data[(y * 333 + x) * 4 + 1] > 150;
  const across = Array.from({ length: 150 }, (_, x) => green(x, 50)).filter(Boolean).length;
  const down = Array.from({ length: 100 }, (_, y) => green(35, y)).filter(Boolean).length;
  assert.ok(across > 34 && Math.abs(across - down) <= 3, `rivet is ${across}x${down}`);
});

test('divider: centred with a warning when the proportions are far off', async () => {
  const off = await finish(await scene('<rect x="100" y="100" width="400" height="400" fill="#c33"/>'), { type: 'divider', fit: 'exact', transparent: true, width: 200, height: 60 }, { maxBytes: MAX });
  assert.match(off.warnings[0], /1\.00:1 instead of 3\.33:1/);
});

test('never enlarges a small original', async () => {
  const r = await finish(await scene('', 500, 300, '#345'), { type: 'background', fit: 'cover', transparent: false, width: 500, height: 300 }, { maxBytes: MAX });
  assert.deepEqual([r.width, r.height], [500, 300]);
});

test('detailed images are reduced until they fit, and say so', async () => {
  const r = await finish(await noise(1200, 1200), { type: 'illustration', fit: 'cover', transparent: false, width: 1100, height: 1100 }, { maxBytes: MAX });
  await check(r);
  assert.equal(r.mime, 'image/jpeg');
  assert.match(r.warnings.join(), /reduced to 0\.\d+x/);
});

test('texture: warns when the edges do not match', async () => {
  const spec = { type: 'texture', fit: 'cover', transparent: false, width: 300, height: 300 };
  const stripes = await scene(Array.from({ length: 10 }, (_, i) => `<rect x="${i * 30}" width="15" height="300" fill="#456"/>`).join(''), 300, 300, '#345');
  assert.deepEqual((await finish(stripes, spec, { maxBytes: MAX })).warnings, []);
  const ramp = await scene('<defs><linearGradient id="g"><stop stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/>', 300, 300);
  assert.match((await finish(ramp, spec, { maxBytes: MAX })).warnings[0], /edges do not match/);
});
