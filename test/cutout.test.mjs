import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { cutOut } from '../src/image/cutout.mjs';

const fixture = (name) => path.join(import.meta.dirname, 'fixtures', name);

/** A shape on a flat background, drawn from SVG so its edges are anti-aliased like real output. */
const scene = (shape, background = '#FF00FF') =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="${background}"/>${shape}</svg>`)).png().toBuffer();
const pixels = async (png) => {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, at: (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)] };
};

test('removes the background and trims to the artwork', async () => {
  const r = await cutOut(await scene('<rect x="40" y="50" width="100" height="80" fill="#6b4a2f"/>'));
  assert.deepEqual([r.width, r.height], [100, 80]);
  const p = await pixels(r.png);
  assert.deepEqual(p.at(50, 40), [107, 74, 47, 255]);
  assert.deepEqual(r.warnings, []);
});

for (const [name, background] of [['magenta', '#FF00FF'], ['green', '#00FF00']]) {
  test(`leaves no ${name} tint on anti-aliased edges`, async () => {
    const r = await cutOut(await scene('<circle cx="100" cy="100" r="60" fill="#808080"/>', background));
    const p = await pixels(r.png);
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const [red, green, blue, a] = p.at(x, y);
      if (a > 20) assert.ok(Math.max(red, green, blue) - Math.min(red, green, blue) <= 6, `tinted pixel ${[red, green, blue, a]} at ${x},${y}`);
    }
  });
}

test('keeps purple artwork purple and opaque on magenta', async () => {
  const r = await cutOut(await scene('<circle cx="100" cy="100" r="60" fill="#8030a0"/>'));
  const p = await pixels(r.png);
  assert.deepEqual(p.at(60, 60), [128, 48, 160, 255]);
  const [red, green, blue, a] = p.at(5, 60);
  assert.ok(a === 255 && Math.hypot(red - 128, green - 48, blue - 160) < 12, `edge became ${[red, green, blue, a]}`);
});

test('cuts out holes', async () => {
  const p = await pixels((await cutOut(await scene('<circle cx="100" cy="100" r="50" fill="none" stroke="#c0a040" stroke-width="20"/>'))).png);
  assert.equal(p.at(p.w >> 1, p.h >> 1)[3], 0);
});

test('warns when the artwork is cut off', async () => {
  const r = await cutOut(await scene('<rect x="40" y="60" width="160" height="80" fill="#6b4a2f"/>'));
  assert.match(r.warnings[0], /cut off/);
});

test('refuses a background it cannot remove', async () => {
  await assert.rejects(cutOut(await scene('<rect width="100" height="200" fill="#00f"/>')), /not one flat colour/);
  await assert.rejects(cutOut(await scene('<circle cx="100" cy="100" r="40" fill="red"/>', '#fff')), /not the magenta or green/);
});

for (const name of ['frame-magenta-1254.png', 'frame-magenta-1024.png']) {
  test(`real output ${name}: wood and brass edges have no magenta or green tint`, async () => {
    const p = await pixels((await cutOut(fixture(name))).png);
    let edge = 0;
    let tinted = 0;
    const clear = (x, y) => x < 0 || y < 0 || x >= p.w || y >= p.h || p.at(x, y)[3] <= 40;
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const [red, green, blue, a] = p.at(x, y);
      if (a <= 40 || !(clear(x - 1, y) || clear(x + 1, y) || clear(x, y - 1) || clear(x, y + 1))) continue;
      edge++;
      if (Math.min(red, blue) - green > 25 || green - Math.max(red, blue) > 8) tinted++;
      assert.ok(Math.hypot(red - 255, green, blue - 255) > 120, `background speck left at ${x},${y}`);
    }
    assert.ok(edge > 500, `only ${edge} edge pixels found`);
    assert.ok(tinted / edge < 0.002, `${tinted} of ${edge} edge pixels are tinted`);
  });
}
