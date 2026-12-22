import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { cutOut } from '../src/image/cutout.mjs';
import { measureFrame } from '../src/image/frame.mjs';

const fixture = (name) => path.join(import.meta.dirname, 'fixtures', name);
const near = (value, expected, slack, what) => assert.ok(Math.abs(value - expected) <= slack, `${what}: ${value}, expected about ${expected}`);
const drawn = (inner, w = 600, h = 400) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${inner}</svg>`)).png().toBuffer();

// The last number is where the brass ornament ends, read off an enlarged image. The slice must clear it, without much waste.
for (const [name, border, ornament] of [['frame-magenta-1254.png', 63, 112], ['frame-magenta-1024.png', 50, 106]]) {
  test(`measures the real frame ${name}`, async () => {
    const m = await measureFrame((await cutOut(fixture(name))).png);
    for (const [side, v] of Object.entries(m.border)) near(v, border, 8, side);
    assert.ok(m.corner > ornament && m.corner <= ornament + 18, `corner ${m.corner}, ornament ends at ${ornament}`);
    assert.equal(m.flatCentre, true);
    assert.match(m.fill, /^#1[0-9a-f]{5}$/);
  });
}

test('measures a frame that is not square', async () => {
  const corners = [[0, 0], [540, 0], [0, 340], [540, 340]].map(([x, y]) => `<rect x="${x}" y="${y}" width="60" height="60" fill="#d0a040"/>`).join('');
  const m = await measureFrame(await drawn(`<rect width="600" height="400" fill="#6b4a2f"/><rect x="30" y="30" width="540" height="340" fill="#1b2233"/>${corners}`));
  assert.deepEqual(m.border, { top: 30, right: 30, bottom: 30, left: 30 });
  near(m.corner, 66, 10, 'corner');
  assert.equal(m.fill, '#1b2233');
});

test('is not fooled by a border as dark as the centre', async () => {
  const m = await measureFrame(await drawn(`<rect width="600" height="400" fill="#000"/><rect x="6" y="6" width="588" height="388" fill="#201c22"/>
    <rect x="26" y="26" width="548" height="348" fill="#d8dde2"/><rect x="30" y="30" width="540" height="340" fill="#161c2e"/><rect x="299" y="90" width="3" height="3" fill="#fff"/>`));
  assert.deepEqual(m.border, { top: 30, right: 30, bottom: 30, left: 30 });
  assert.ok(m.corner < 60, `corner ${m.corner}`);
});

test('notices a centre that is not empty', async () => {
  const m = await measureFrame(await drawn('<rect width="600" height="400" fill="#6b4a2f"/><rect x="30" y="30" width="540" height="340" fill="#1b2233"/><circle cx="260" cy="170" r="25" fill="#fff"/>'));
  assert.equal(m.flatCentre, false);
});

test('refuses an image without a border', async () => {
  await assert.rejects(measureFrame(await drawn('<rect width="600" height="400" fill="#1b2233"/>')), /No clear border/);
});
