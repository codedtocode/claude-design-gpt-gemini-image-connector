import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { measureStretch, stretchCss, stretchPreview, stretched } from '../src/image/stretch.mjs';

const svg = (width, height, body) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`)).png().toBuffer();
const panel = (w, h, radius, extra = '') => svg(w, h, `<rect x="4" y="4" width="${w - 8}" height="${h - 8}" rx="${radius}" fill="#d9a441" stroke="#2a1608" stroke-width="8"/>${extra}`);
const near = (value, low, high, what) => assert.ok(value >= low && value <= high, `${what} is ${value}, expected ${low} to ${high}`);

test('a rounded panel: the corners stay, the middle stretches both ways', async () => {
  const m = await measureStretch(await panel(400, 300, 50));
  assert.ok(m.sideways && m.upright);
  for (const side of ['left', 'right', 'top', 'bottom']) near(m[side], 38, 66, side);
});

test('ornaments and headers belong to the part that stays', async () => {
  const m = await measureStretch(await panel(400, 300, 30, '<circle cx="90" cy="60" r="20" fill="#fff"/><rect x="8" y="8" width="384" height="90" rx="26" fill="#6b2fa0"/><circle cx="90" cy="60" r="20" fill="#fff"/>'));
  near(m.left, 108, 130, 'left');
  near(m.top, 96, 112, 'top');
  near(m.right, 22, 50, 'right');
});

test('a pill or ribbon with pointed ends stretches sideways only', async () => {
  const m = await measureStretch(await svg(400, 90, '<path d="M4 45 L45 4 H355 L396 45 L355 86 H45 Z" fill="#c33" stroke="#200" stroke-width="6"/>'));
  assert.deepEqual([m.sideways, m.upright, m.top, m.bottom], [true, false, 0, 0]);
  near(m.left, 40, 62, 'left');
  assert.match(stretchCss(m, { scale: 0.5 }), /^height:45px; box-sizing:border-box;.*border-width:0 \d+px 0 \d+px; border-image:url\("ASSET_ADDRESS"\) 0 \d+ 0 \d+ fill \/ 0 \d+px 0 \d+px stretch;$/);
});

test('a drawing cannot be stretched, and the CSS keeps its proportions', async () => {
  const m = await measureStretch(await svg(200, 160, '<circle cx="100" cy="80" r="70" fill="#fc0"/><circle cx="100" cy="80" r="34" fill="#000"/>'));
  assert.deepEqual([m.sideways, m.upright], [false, false]);
  assert.equal(stretchCss(m, { scale: 0.5 }), 'width:100px; height:80px; background:url("ASSET_ADDRESS") center/100% 100% no-repeat;');
});

test('paint grain does not count as an ornament', async () => {
  const noise = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 6 } } }).png().toBuffer();
  const m = await measureStretch(await sharp(await panel(400, 300, 40)).composite([{ input: noise, blend: 'soft-light' }]).png().toBuffer());
  assert.ok(m.sideways && m.upright);
  for (const side of ['left', 'right', 'top', 'bottom']) near(m[side], 28, 70, side);
});

test('large pictures are measured on a smaller copy, with numbers for the original', async () => {
  const [small, large] = await Promise.all([[400, 300, 50], [3200, 2400, 400]].map(async ([w, h, r]) => {
    const art = await svg(w, h, `<rect width="${w}" height="${h}" rx="${r}" fill="#d9a441"/>`);
    return measureStretch(art);
  }));
  assert.deepEqual([large.width, large.height], [3200, 2400]);
  near(large.left / 8, small.left - 12, small.left + 12, 'left');
});

test('the CSS uses shown sizes for the box and file sizes for the cuts', () => {
  const m = { width: 400, height: 200, left: 60, right: 50, top: 40, bottom: 30, sideways: true, upright: true };
  assert.equal(stretchCss(m, { scale: 0.5, sent: 0.8 }), 'box-sizing:border-box; border-style:solid; border-color:transparent; border-width:20px 25px 15px 30px; border-image:url("ASSET_ADDRESS") 32 40 24 48 fill / 20px 25px 15px 30px stretch;');
});

test('stretching keeps the corners exactly, and the preview shows both versions', async () => {
  const art = await panel(400, 300, 50);
  const m = await measureStretch(art);
  const big = await stretched(art, m, { width: 700, height: 500 });
  const corner = (png, left, top) => sharp(png).ensureAlpha().extract({ left, top, width: m.right, height: m.bottom }).raw().toBuffer();
  const [before, after] = await Promise.all([corner(art, 400 - m.right, 300 - m.bottom), corner(big, 700 - m.right, 500 - m.bottom)]);
  assert.ok(before.every((v, i) => i % 4 === 3 ? v === after[i] : before[i - (i % 4) + 3] < 255 || v === after[i])); // colours of half-clear pixels may be rounded
  const { width, height } = await sharp(await stretchPreview(art, m)).metadata();
  assert.deepEqual([width, height], [400 + 600 + 48, 450 + 32]);
});
