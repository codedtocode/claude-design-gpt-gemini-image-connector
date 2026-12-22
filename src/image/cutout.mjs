// Turns "artwork on a flat key-coloured background" into a trimmed transparent PNG.
import sharp from 'sharp';
import { UserError } from '../errors.mjs';

const SOLID_BG = 60; // colour distance below which a pixel is background
const NEAR_KEY = 120; // colours this close to the key are treated as background noise at the edges
const SOFT_DEPTH = 3; // only pixels this close to the background may be semi-transparent
const TINT_DEPTH = 6; // the background colour can bleed this far into the artwork
const MIN_HOLE = 64; // smaller key-coloured specks inside the artwork are artwork, not holes

/** How strongly a colour leans towards the key colour's hue (magenta or green). */
export function tint(r, g, b, keyIsGreen) {
  return keyIsGreen ? g - Math.max(r, b) : Math.min(r, b) - g;
}

export async function cutOut(input) {
  const { data, info } = await sharp(input).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const n = w * h;
  const warnings = [];

  // Models never hit the requested key colour exactly, so read it from the corners.
  const corners = [[3, 3], [w - 4, 3], [3, h - 4], [w - 4, h - 4]].map(([x, y]) => {
    const i = (y * w + x) * 3;
    return [data[i], data[i + 1], data[i + 2]];
  });
  const key = [0, 1, 2].map((c) => corners.reduce((s, p) => s + p[c], 0) / 4);
  if (corners.some((p) => Math.hypot(...p.map((v, c) => v - key[c])) > 40)) {
    throw new UserError('The background is not one flat colour, so it cannot be removed cleanly. Generate the image again.');
  }
  const keyIsGreen = key[1] > Math.max(key[0], key[2]);
  if (tint(...key, keyIsGreen) < 80) {
    throw new UserError(`The background is rgb(${key.map(Math.round)}), not the magenta or green that was asked for. Generate the image again.`);
  }

  const dist = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 3) {
    const [r, g, b] = [data[i] - key[0], data[i + 1] - key[1], data[i + 2] - key[2]];
    dist[p] = Math.sqrt(r * r + g * g + b * b); // Math.hypot is many times slower
  }

  const depth = backgroundDepth(dist, w, h);
  const clean = cleanReferences(depth, w, h);
  const out = Buffer.alloc(n * 4);
  for (let p = 0; p < n; p++) {
    if (depth[p] === 0) continue;
    if (depth[p] > TINT_DEPTH) { // far from the background: keep as it is
      out[p * 4] = data[p * 3];
      out[p * 4 + 1] = data[p * 3 + 1];
      out[p * 4 + 2] = data[p * 3 + 2];
      out[p * 4 + 3] = 255;
      continue;
    }
    let rgb = [data[p * 3], data[p * 3 + 1], data[p * 3 + 2]];
    let a = 1;
    const q = clean[p] >= 0 ? clean[p] : deepest(p, depth, w, h);
    const art = [data[q * 3], data[q * 3 + 1], data[q * 3 + 2]];
    if (depth[p] <= SOFT_DEPTH) {
      // An edge pixel is artwork mixed with background: find the share that is artwork, then undo the mix.
      a = coverage(rgb, art, key);
      rgb = a < 0.35 ? art : rgb.map((v, c) => clamp((v - key[c] * (1 - a)) / a));
    }
    rgb = limitTint(rgb, art);
    out.set([...rgb.map((v) => Math.round(clamp(v))), Math.round(a * 255)], p * 4);
  }

  const box = bounds(out, w, h);
  if (!box) throw new UserError('The image is empty: everything matched the background colour.');
  if (box.left <= 1 || box.top <= 1 || box.left + box.width >= w - 1 || box.top + box.height >= h - 1) {
    warnings.push('The artwork touches the edge of the canvas and may be cut off.');
  }
  const png = await sharp(out, { raw: { width: w, height: h, channels: 4 } }).extract(box).png().toBuffer();
  return { png, width: box.width, height: box.height, key: key.map(Math.round), warnings };
}

function coverage(rgb, art, key) {
  const span = art.map((v, c) => v - key[c]);
  const size = span.reduce((s, v) => s + v * v, 0);
  if (size < NEAR_KEY * NEAR_KEY) return 0; // no artwork nearby: a speck of background noise
  const share = rgb.reduce((s, v, c) => s + (v - key[c]) * span[c], 0) / size;
  return share > 0.95 ? 1 : Math.max(0, share);
}

/** Keep an edge pixel from leaning further towards the key hue, or towards its opposite, than the artwork further in. */
function limitTint(rgb, art) {
  for (const green of [true, false]) {
    const extra = tint(...rgb, green) - Math.max(0, tint(...art, green));
    if (extra > 0) rgb = green ? [rgb[0], rgb[1] - extra, rgb[2]] : [rgb[0] - extra, rgb[1], rgb[2] - extra];
  }
  return rgb;
}

const clamp = (v) => Math.min(255, Math.max(0, v));

/** 0 = background, otherwise the distance in pixels to the background, capped at TINT_DEPTH + 1. */
function backgroundDepth(dist, w, h) {
  const n = w * h;
  const depth = new Uint8Array(n).fill(TINT_DEPTH + 1);
  const seen = new Uint8Array(n);
  let ring = [];
  const stack = [];
  const visit = (q) => { if (!seen[q] && dist[q] < SOLID_BG) { seen[q] = 1; stack.push(q); } };
  for (let s = 0; s < n; s++) {
    if (seen[s] || dist[s] >= SOLID_BG) continue;
    const region = [];
    let touchesEdge = false;
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const p = stack.pop();
      region.push(p);
      const x = p % w;
      const y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesEdge = true;
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (y > 0) visit(p - w);
      if (y < h - 1) visit(p + w);
    }
    if (touchesEdge || region.length >= MIN_HOLE) for (const p of region) { depth[p] = 0; ring.push(p); }
  }
  ring = ring.filter((p) => { // only the rim of the background has artwork next to it
    const x = p % w;
    return depth[p - 1] || depth[p + 1] || depth[p - w] || depth[p + w] || x === 0 || x === w - 1;
  });
  for (let d = 1; d <= TINT_DEPTH; d++) {
    const next = [];
    for (const p of ring) for (const q of neighbours(p, w, h)) if (depth[q] > d) { depth[q] = d; next.push(q); }
    ring = next;
  }
  return depth;
}

function* neighbours(p, w, h) {
  const x = p % w;
  const y = (p - x) / w;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if ((dx || dy) && x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) yield p + dy * w + dx;
  }
}

/** For every edge pixel, the nearest pixel that is too far in for the key colour to have bled into it; -1 if none. */
function cleanReferences(depth, w, h) {
  const ref = new Int32Array(depth.length).fill(-1);
  let ring = [];
  for (let p = 0; p < depth.length; p++) {
    if (depth[p] <= TINT_DEPTH) continue;
    ref[p] = p;
    if (depth[p - 1] <= TINT_DEPTH || depth[p + 1] <= TINT_DEPTH || depth[p - w] <= TINT_DEPTH || depth[p + w] <= TINT_DEPTH) ring.push(p);
  }
  for (let step = 0; step < TINT_DEPTH * 2 && ring.length; step++) {
    const next = [];
    for (const p of ring) for (const q of neighbours(p, w, h)) if (depth[q] > 0 && ref[q] < 0) { ref[q] = ref[p]; next.push(q); }
    ring = next;
  }
  return ref;
}

/** For thin shapes with no clean interior: climb away from the background as far as the shape allows. */
function deepest(p, depth, w, h) {
  for (;;) {
    let best = p;
    for (const q of neighbours(p, w, h)) if (depth[q] > depth[best]) best = q;
    if (best === p) return p;
    p = best;
  }
}

function bounds(rgba, w, h) {
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (rgba[(y * w + x) * 4 + 3] <= 10) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}
