// Measures a trimmed frame so it can be used as a 9-slice border.
import sharp from 'sharp';
import { UserError } from '../errors.mjs';

const SMOOTH = 9; // half-width of the averaging window that hides wood grain and similar texture
const LINES = [0.36, 0.4, 0.44, 0.48, 0.5, 0.52, 0.56, 0.6, 0.64]; // where along a side its thickness is measured
const BANDS = 4; // each side is checked in this many layers, so a thin ornament tip is not averaged away

/**
 * @returns {{border: {top,right,bottom,left}, corner: number, fill: string, flatCentre: boolean}}
 * border = thickness of the straight sides, corner = size of the square that holds a whole corner ornament.
 */
export async function measureFrame(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const px = (x, y) => [data[(y * w + x) * 4], data[(y * w + x) * 4 + 1], data[(y * w + x) * 4 + 2]];
  // Transparency counts too: ornaments often stick out past the straight sides.
  const seen = (x, y) => { const a = data[(y * w + x) * 4 + 3]; return [...px(x, y).map((v) => (v * a) / 255), a]; };

  const centre = [];
  for (let y = Math.round(h * 0.35); y < h * 0.65; y += 4) for (let x = Math.round(w * 0.35); x < w * 0.65; x += 4) centre.push(px(x, y));
  const fill = [0, 1, 2].map((c) => median(centre.map((p) => p[c])));
  const away = (p) => Math.hypot(...p.map((v, c) => v - fill[c]));
  const flatCentre = centre.filter((p) => away(p) > 14).length / centre.length < 0.02;

  // Border thickness: the last pixel on the way in that differs from the centre fill. Stopping at the first pixels that
  // match is not enough, because dark wood can look like a dark centre. That is only used when the centre is not plain.
  const lastLoud = (get, len) => {
    for (let i = Math.floor(len * 0.35); i > 0; i--) if (away(get(i - 1)) >= 28) return i;
    return 0;
  };
  const firstQuiet = (get, len) => {
    for (let i = 0; i < len / 2; i++) if ([0, 1, 2, 3, 4, 5].every((k) => away(get(i + k)) < 28)) return i;
    return 0;
  };
  // Several lines per side, so a speck or a scratch on one of them does not count.
  const thickness = (get, len, across) => median(LINES.map((at) => (flatCentre ? lastLoud : firstQuiet)((i) => get(i, Math.round(across * at)), len)));
  const border = {
    top: thickness((i, at) => px(at, i), h, w),
    right: thickness((i, at) => px(w - 1 - i, at), w, h),
    bottom: thickness((i, at) => px(at, h - 1 - i), h, w),
    left: thickness((i, at) => px(i, at), w, h),
  };
  const sizes = Object.values(border);
  if (sizes.some((v) => v < 2)) {
    throw new UserError('No clear border around an empty centre was found, so this image cannot be used as a 9-slice frame. Generate it again and ask for a plain, empty centre.');
  }

  // Corner size: along each side, find where the strip stops looking like the middle of that side.
  const inset = Math.max(...sizes);
  const bands = Array.from({ length: BANDS }, (_, b) => [Math.round((b * inset) / BANDS), Math.max(Math.round(((b + 1) * inset) / BANDS), Math.round((b * inset) / BANDS) + 1)]);
  const strips = [
    [(i, d) => seen(i, d), w],
    [(i, d) => seen(i, h - 1 - d), w],
    [(i, d) => seen(d, i), h],
    [(i, d) => seen(w - 1 - d, i), h],
  ];
  const corner = Math.max(inset, ...strips.flatMap(([get, len]) => bands.map(([from, to]) => cornerReach(get, len, from, to)))) + 6; // small safety margin
  if (corner * 2 > Math.min(w, h) * 0.9) {
    throw new UserError('The corner ornaments take up almost the whole frame, so there is no straight side left to stretch. Generate it again with smaller corners.');
  }
  return { border, corner, fill: hex(fill), flatCentre };
}

function cornerReach(get, len, from, to) {
  const raw = Array.from({ length: len }, (_, i) => {
    const m = [0, 0, 0, 0];
    for (let d = from; d < to; d++) get(i, d).forEach((v, c) => (m[c] += v / (to - from)));
    return m;
  });
  const smooth = raw.map((_, i) => {
    const part = raw.slice(Math.max(0, i - SMOOTH), i + SMOOTH + 1);
    return [0, 1, 2, 3].map((c) => part.reduce((s, p) => s + p[c], 0) / part.length);
  });
  const middle = smooth.slice(Math.round(len * 0.3), Math.round(len * 0.7));
  const typical = [0, 1, 2, 3].map((c) => median(middle.map((p) => p[c])));
  const diff = (p) => Math.hypot(...p.map((v, c) => v - typical[c]));
  const limit = Math.max(...middle.map(diff)) * 1.6 + 6;
  let reach = 0;
  for (const at of [(i) => smooth[i], (i) => smooth[len - 1 - i]]) {
    let i = Math.round(len * 0.02);
    while (i < len / 3 && diff(at(i)) > limit) i++;
    reach = Math.max(reach, i);
  }
  return reach;
}

const median = (list) => list.sort((a, b) => a - b)[list.length >> 1];
const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
