// Turns a raw generated image into the file a design uses: right size, small enough to send back, with its CSS.
import sharp from 'sharp';
import { cutOut } from './cutout.mjs';
import { measureFrame } from './frame.mjs';

const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const DENSITY = 2; // image pixels per CSS pixel

/**
 * @param {Buffer} raw the image as the website produced it
 * @param {object} spec a validated spec (see spec.mjs)
 * @param {{maxBytes: number, density?: number}} options largest file that may be returned, and image pixels per CSS pixel
 */
export async function finish(raw, spec, { maxBytes, density = DENSITY }) {
  const warnings = [];
  let art = raw;
  if (spec.transparent) {
    const cut = await cutOut(raw);
    warnings.push(...cut.warnings);
    art = cut.png;
  }
  const make = { nine_slice: nineSlice, exact: exactFit, contain: containFit, cover: coverFit }[spec.fit];
  // If the file is too large to send back, work out from its size how far to lower the pixel density.
  for (let attempt = 0; attempt < 6; attempt++) {
    const shaped = await make(art, spec, density);
    const file = await encode(shaped.png, spec.transparent, maxBytes);
    const real = shaped.width / (shaped.cssWidth ?? spec.width);
    if (file.data) {
      if (attempt && real < 0.95) warnings.push(`The image had to be reduced to ${real.toFixed(2)}x to be small enough to send. The full-size original is on the user's computer.`);
      return { ...file, width: shaped.width, height: shaped.height, css: shaped.css, stretch: shaped.stretch, notes: shaped.notes ?? [], warnings: [...warnings, ...(shaped.warnings ?? [])] };
    }
    density = Math.min(density, real) * Math.min(0.9, Math.sqrt(maxBytes / file.tooBig) * 0.95);
  }
  throw new Error(`could not make the image smaller than ${maxBytes} bytes`);
}

async function nineSlice(art, spec, density) {
  const m = await measureFrame(art);
  const { width, height } = await sharp(art).metadata();
  const side = Object.values(m.border).reduce((s, v) => s + v, 0) / 4;
  const wanted = Math.min(1, (spec.border * density) / side); // never enlarge
  // The slice must be a whole number of image pixels and of CSS pixels, or faint seams appear where the slices meet.
  const cssCorner = Math.max(2, Math.round((m.corner * spec.border) / side));
  const slice = Math.max(cssCorner, Math.round(m.corner * wanted));
  const k = slice / m.corner;
  const size = { width: Math.round(width * k), height: Math.round(height * k) };
  const png = await sharp(art).resize({ ...size, fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
  const warnings = [];
  if (slice === cssCorner && k > 1) warnings.push('The border had to be enlarged and may look soft. If the corners look far too big, the border colour is too close to the centre colour to be measured: make the image again with a lighter trim along the inside.');
  if (cssCorner * 2 > Math.min(spec.width, spec.height)) warnings.push(`The corners need ${cssCorner} px each, more than fits in ${spec.width}x${spec.height}. Use a thinner border.`);
  if (!m.flatCentre) warnings.push('The centre of the frame is not plain, so it will be stretched together with the frame.');
  return {
    png, ...size, warnings, cssWidth: (size.width * cssCorner) / slice,
    css: frameCss({ slice, cssCorner, fill: m.flatCentre ? m.fill : null }),
    stretch: { slice, corner: cssCorner, fill: m.flatCentre ? m.fill : null },
    notes: [
      `The visible border is ${spec.border}px thick; each corner needs ${cssCorner}px. Smallest usable box: ${cssCorner * 2}x${cssCorner * 2}px.`,
      'Put these rules on an empty layer behind the content (position:absolute; inset:0), so the content can use its own padding.',
    ],
  };
}

export function frameCss({ slice, cssCorner, fill }) {
  const image = `border:${cssCorner}px solid transparent; border-image:url("ASSET_ADDRESS") ${slice}${fill ? '' : ' fill'} / ${cssCorner}px stretch;`;
  // The centre is painted as a flat colour that reaches 2px under the frame, so no seam can show.
  return fill ? `${image} background:linear-gradient(${fill},${fill}) center/calc(100% + 4px) calc(100% + 4px) no-repeat padding-box border-box;` : image;
}

/** Buttons, dividers: fill the box exactly, as long as the proportions are close. */
async function exactFit(art, spec, density) {
  const { width, height } = await sharp(art).metadata();
  const off = width / height / (spec.width / spec.height);
  if (spec.type === 'button' && (off > 1.06 || off < 1 / 1.06) && off < 2.5 && off > 0.4) return resizeMiddle(art, spec, density);
  if (off > 1.15 || off < 1 / 1.15) {
    const shaped = await containFit(art, spec, density);
    const k = Math.min(spec.width / width, spec.height / height);
    shaped.warnings = [`The artwork came out ${(width / height).toFixed(2)}:1 instead of ${(spec.width / spec.height).toFixed(2)}:1, so it was centred, not stretched. It is ${Math.round(width * k)}x${Math.round(height * k)}px inside the ${spec.width}x${spec.height}px box.`];
    return shaped;
  }
  const size = pixels(spec, Math.min(density, Math.max(1, width / spec.width)));
  return { png: await sharp(art).resize({ ...size, fit: 'fill' }).png().toBuffer(), ...size, css: imageCss(spec) };
}

/** Models rarely hit a button's proportions. Keep both ends as they are and stretch or squeeze only the plain middle. */
async function resizeMiddle(art, spec, density) {
  const { width, height } = await sharp(art).metadata();
  const size = pixels(spec, Math.min(density, Math.max(1, height / spec.height)));
  const scaled = Math.round((width * size.height) / height);
  const end = Math.round(Math.min(size.height, size.width * 0.35, scaled * 0.35));
  const whole = await sharp(art).ensureAlpha().resize({ width: scaled, height: size.height, fit: 'fill' }).png().toBuffer();
  const part = (left, w) => sharp(whole).extract({ left, top: 0, width: w, height: size.height });
  const middle = await part(end, scaled - 2 * end).resize({ width: size.width - 2 * end, height: size.height, fit: 'fill' }).png().toBuffer();
  const png = await sharp({ create: { ...size, channels: 4, background: CLEAR } }).composite([
    { input: await part(0, end).png().toBuffer(), left: 0, top: 0 },
    { input: middle, left: end, top: 0 },
    { input: await part(scaled - end, end).png().toBuffer(), left: size.width - end, top: 0 },
  ]).png().toBuffer();
  return { png, ...size, css: imageCss(spec) };
}

/** Icons, badges, gadgets: centred in the box with nothing cut off. */
async function containFit(art, spec, density) {
  const { width, height } = await sharp(art).metadata();
  const size = pixels(spec, Math.min(density, Math.max(1, width / spec.width, height / spec.height)));
  return { png: await sharp(art).ensureAlpha().resize({ ...size, fit: 'contain', background: CLEAR }).png().toBuffer(), ...size, css: imageCss(spec) };
}

/** Backgrounds, textures, illustrations: fill the box and cut off what sticks out. */
async function coverFit(art, spec, density) {
  const { width, height } = await sharp(art).metadata();
  const size = pixels(spec, Math.min(density, Math.max(1, Math.min(width / spec.width, height / spec.height))));
  const png = await sharp(art).removeAlpha().resize({ ...size, fit: 'cover' }).png().toBuffer();
  if (spec.type !== 'texture') return { png, ...size, css: imageCss(spec, 'cover') };
  const jump = await seamJump(png);
  return {
    png, ...size,
    css: `background:url("ASSET_ADDRESS") 0 0/${spec.width}px ${spec.height}px repeat;`,
    warnings: jump > 1.8 ? ['The edges do not match when the texture repeats, so lines may show. Use it once at full size (background-size:cover) or generate it again.'] : [],
  };
}

const pixels = (spec, density) => ({ width: Math.round(spec.width * density), height: Math.round(spec.height * density) });
const imageCss = (spec, size = '100% 100%') => `width:${spec.width}px; height:${spec.height}px; background:url("ASSET_ADDRESS") center/${size} no-repeat;`;

/** How the colour step across the wrap-around compares with the strongest lines inside the texture itself. */
async function seamJump(png) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const at = (x, y, c) => data[(y * w + x) * 3 + c];
  const strongest = (steps) => steps.sort((a, b) => a - b)[Math.floor(steps.length * 0.98)];
  const across = Array.from({ length: w }, (_, x) => { let s = 0; for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) s += Math.abs(at(x, y, c) - at((x + 1) % w, y, c)); return s / h; });
  const down = Array.from({ length: h }, (_, y) => { let s = 0; for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) s += Math.abs(at(x, y, c) - at(x, (y + 1) % h, c)); return s / w; });
  const jump = (steps) => { const wrap = steps.pop(); return (wrap + 3) / (strongest(steps) + 3); };
  return Math.max(jump(across), jump(down));
}

/** Best format that fits: lossless PNG, then PNG with fewer colours, then WebP (or JPEG when nothing is transparent). */
export async function encode(png, transparent, maxBytes) {
  if (png.length <= maxBytes) return { data: png, mime: 'image/png', ext: 'png' };
  // Fewer colours save about 3-4x at most, and trying is slow on detailed images.
  if (png.length <= maxBytes * 5) {
    const data = await sharp(png).png({ palette: true, quality: 100 }).toBuffer();
    if (data.length <= maxBytes) return { data, mime: 'image/png', ext: 'png' };
  }
  let tooBig;
  for (const quality of [90, 80]) {
    const data = await (transparent ? sharp(png).webp({ quality, alphaQuality: 100 }) : sharp(png).jpeg({ quality })).toBuffer();
    if (data.length <= maxBytes) return transparent ? { data, mime: 'image/webp', ext: 'webp' } : { data, mime: 'image/jpeg', ext: 'jpg' };
    tooBig = data.length;
  }
  return { tooBig };
}
