// Finds out how a finished panel, button or bar can be stretched: which outer parts must keep their shape, and which middle may grow.
import sharp from 'sharp';

const STEP = 6; // changes are measured across this many pixels
const GRAIN = 26; // weaker changes are paint grain or soft shading, which may stretch
const FEATURE = 2.2; // a corner or an ornament changes at least this many lines completely; a speck or a wobbly outline does not
const TRACE = 0.35; // from there, a feature reaches as far as this much change goes on
const MARGIN = 0.012; // kept as extra safety on both sides of the middle, as a part of the length
const MAX_SIDE = 1600; // larger pictures are measured on a smaller copy, which is quicker and just as good
const MIN_MIDDLE = 0.04; // a middle smaller than this part of the length cannot be stretched

/**
 * @param {Buffer} png the piece, trimmed or with clear space around it
 * @returns {Promise<{width: number, height: number, left: number, right: number, top: number, bottom: number, sideways: boolean, upright: boolean}>}
 * the four distances from the edges, in pixels of the picture; a direction that cannot be stretched has false and zeros
 */
export async function measureStretch(png) {
  const real = await sharp(png).metadata();
  const k = Math.max(real.width, real.height) / MAX_SIDE;
  if (k > 1) {
    const small = await measureStretch(await sharp(png).resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside' }).png().toBuffer());
    for (const side of ['left', 'right', 'top', 'bottom']) small[side] = Math.ceil(small[side] * k);
    return { ...small, width: real.width, height: real.height };
  }
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const solid = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3];
    for (let c = 0; c < 3; c++) solid[i * 4 + c] = (data[i * 4 + c] * a) / 255; // colours under clear pixels do not count
    solid[i * 4 + 3] = a;
  }
  const across = middle((x, y, c) => solid[(y * w + x) * 4 + c], w, h);
  const down = middle((y, x, c) => solid[(y * w + x) * 4 + c], h, w);
  return {
    width: w, height: h,
    left: across?.from ?? 0, right: across ? w - across.to : 0, sideways: !!across,
    top: down?.from ?? 0, bottom: down ? h - down.to : 0, upright: !!down,
  };
}

/** The longest stretch around the centre that has no feature in it. */
function middle(get, length, breadth) {
  const change = changes(get, length, breadth);
  const blocked = new Uint8Array(change.length);
  for (let i = 0; i < change.length;) {
    if (change[i] < TRACE) { i++; continue; }
    let end = i;
    let most = 0;
    for (let k = i; k < change.length && k <= end + STEP; k++) if (change[k] >= TRACE) { end = k; most = Math.max(most, change[k]); }
    if (most >= FEATURE) blocked.fill(1, i, end + 1);
    i = end + 1;
  }
  let best = null;
  for (let i = 0; i < blocked.length;) {
    if (blocked[i]) { i++; continue; }
    let end = i;
    while (end < blocked.length && !blocked[end]) end++;
    const run = { from: i, to: end - 1 + STEP };
    if (run.from < length * 0.6 && run.to > length * 0.4 && (!best || run.to - run.from > best.to - best.from)) best = run;
    i = end;
  }
  if (!best) return null;
  const margin = Math.ceil(length * MARGIN);
  const [a, b] = [best.from + margin, best.to - margin];
  return b - a >= Math.max(2, length * MIN_MIDDLE) ? { from: a, to: b } : null;
}

/** For each place along the length: how many lines change between there and STEP pixels further, where 1 is one line from clear to solid. */
function changes(get, length, breadth) {
  const out = new Float32Array(Math.max(0, length - STEP));
  const HALF = STEP / 2;
  for (let line = 0; line < breadth; line++) {
    for (let i = 0; i < out.length; i++) {
      let sum = 0;
      for (let c = 0; c < 4; c++) {
        let d = 0;
        for (let k = 0; k < HALF; k++) d += get(i + HALF + k + 1, line, c) - get(i + k, line, c); // averages of neighbours hide grain
        sum += (d / HALF) ** 2;
      }
      const strength = Math.sqrt(sum);
      if (strength > GRAIN) out[i] += strength / 255;
    }
  }
  return out;
}

/**
 * The CSS for a measured piece.
 * @param {{scale?: number, sent?: number}} sizes how large the corners are shown, and how large the uploaded file is, both compared with the measured picture
 */
export function stretchCss(m, { scale = 1, sent = 1 } = {}) {
  const shown = (v) => (v ? `${Math.max(1, Math.round(v * scale))}px` : '0');
  const sides = (f) => [m.top, m.right, m.bottom, m.left].map(f).join(' ');
  if (!m.upright && !m.sideways) return `width:${shown(m.width)}; height:${shown(m.height)}; background:url("ASSET_ADDRESS") center/100% 100% no-repeat;`;
  const fixed = m.upright ? (m.sideways ? '' : `width:${shown(m.width)}; `) : `height:${shown(m.height)}; `;
  return `${fixed}box-sizing:border-box; border-style:solid; border-color:transparent; border-width:${sides(shown)}; border-image:url("ASSET_ADDRESS") ${sides((v) => Math.round(v * sent))} fill / ${sides(shown)} stretch;`;
}

/** The piece with its cut lines, and next to it the piece stretched to one and a half times its size, on grey. */
export async function stretchPreview(png, m) {
  const big = { width: m.sideways ? Math.round(m.width * 1.5) : m.width, height: m.upright ? Math.round(m.height * 1.5) : m.height };
  const thick = Math.max(1, Math.round((m.width + big.width) / 900)); // still visible when the preview is made smaller
  const line = (left, top, width, height) => ({ input: { create: { width, height, channels: 3, background: '#ff00ff' } }, left, top });
  const lines = [
    ...(m.sideways ? [line(m.left, 0, thick, m.height), line(m.width - m.right - thick, 0, thick, m.height)] : []),
    ...(m.upright ? [line(0, m.top, m.width, thick), line(0, m.height - m.bottom - thick, m.width, thick)] : []),
  ];
  const gap = 16;
  return sharp({ create: { width: m.width + big.width + 3 * gap, height: big.height + 2 * gap, channels: 3, background: '#808080' } }).composite([
    { input: await sharp(png).ensureAlpha().composite(lines).png().toBuffer(), left: gap, top: gap },
    { input: await stretched(png, m, big), left: m.width + 2 * gap, top: gap },
  ]).png().toBuffer();
}

/** What the CSS above does in a browser: the outer parts keep their size, the middle fills the rest. */
export async function stretched(png, m, size) {
  const columns = parts(m.left, m.right, m.width, size.width);
  const rows = parts(m.top, m.bottom, m.height, size.height);
  const pieces = rows.flatMap((r) => columns.map(async (c) => ({
    left: c.to, top: r.to,
    input: await sharp(png).ensureAlpha().extract({ left: c.from, top: r.from, width: c.size, height: r.size }).resize({ width: c.shown, height: r.shown, fit: 'fill' }).png().toBuffer(),
  })));
  return sharp({ create: { ...size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(await Promise.all(pieces)).png().toBuffer();
}

function parts(before, after, length, shown) {
  return [
    { from: 0, size: before, to: 0, shown: before },
    { from: before, size: length - before - after, to: before, shown: shown - before - after },
    { from: length - after, size: after, to: shown - after, shown: after },
  ].filter((p) => p.size > 0);
}
