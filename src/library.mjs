// Files the user already has (screenshots, finished artwork, notes), handed to Claude. They never go to ChatGPT or Gemini.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { UserError } from './errors.mjs';
import { encode } from './image/finish.mjs';
import { measureStretch, stretchCss, stretchPreview } from './image/stretch.mjs';

const PICTURE = /\.(png|jpe?g|webp|avif|gif)$/i;
const TEXT = /\.(md|txt|json|csv|svg)$/i;
const MAX_LISTED = 200;
const MAX_CHARACTERS = 140_000; // as sent, where quotes and line breaks take two; claude.ai takes about 150,000 per result
const MAX_LOOK = 2000; // longest side of a picture that is only looked at

export class Library {
  constructor({ folder, maxBytes }) {
    Object.assign(this, { folder, maxBytes });
    fs.mkdirSync(folder, { recursive: true });
  }

  /** Paths of everything that can be opened, with forward slashes. Links are not followed, so nothing outside the folder is reachable. */
  files() {
    const found = [];
    const walk = (dir) => {
      for (const f of fs.readdirSync(path.join(this.folder, dir), { withFileTypes: true })) {
        const at = dir ? `${dir}/${f.name}` : f.name;
        if (f.name.startsWith('.')) continue;
        if (f.isDirectory()) walk(at);
        else if (f.isFile() && (PICTURE.test(f.name) || TEXT.test(f.name))) found.push(at);
      }
    };
    walk('');
    return found.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  }

  /** What is in a folder, or in all of them. A long list becomes a list of folders. */
  async list(folder = '') {
    const inside = folder.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
    const all = this.files();
    const files = inside ? all.filter((f) => f.startsWith(`${inside}/`)) : all;
    if (!files.length) {
      if (!all.length) return `The library is empty. The user can put pictures and notes into ${this.folder}, in subfolders if they like.`;
      throw new UserError(`There is no folder called "${inside}" in the library. Folders: ${[...folders(all).keys()].join(', ') || '(none)'}.`);
    }
    if (files.length <= MAX_LISTED) return (await Promise.all(files.map(async (f) => `- ${f}${await this.#size(f)}`))).join('\n');
    const groups = [...folders(files)];
    if (groups.length > 1) return `${files.length} files. Call list_library with one of these folders:\n${groups.map(([name, n]) => `- ${name || '(top level)'}: ${n} files`).join('\n')}`;
    return `${files.map((f) => `- ${f}`).slice(0, MAX_LISTED).join('\n')}\n(and ${files.length - MAX_LISTED} more; the user can sort them into subfolders)`;
  }

  async #size(file) {
    if (!PICTURE.test(file)) return '';
    const { width, height } = await sharp(path.join(this.folder, file)).metadata().catch(() => ({}));
    return width ? `: ${width}x${height}px` : ': cannot be read';
  }

  /**
   * @param {{file: string, use_in_design?: boolean, area?: {left: number, top: number, width: number, height: number}}} request
   * @returns {Promise<{text: string} | {data: Buffer, mime: string, file: string, css: string, shown: string, notes: string[]}>}
   */
  async open({ file, use_in_design: use = false, area }) {
    const { name, source } = this.#find(file);
    if (TEXT.test(name)) {
      const text = fs.readFileSync(source, 'utf8');
      let part = text.slice(0, MAX_CHARACTERS);
      for (let sent; (sent = JSON.stringify(part).length) > MAX_CHARACTERS;) part = part.slice(0, Math.floor((part.length * MAX_CHARACTERS) / sent) - 1);
      return { text: part.length < text.length ? `${part}\n\n(Cut here: these are the first ${part.length} of ${text.length} characters. The user can split the file to share the rest.)` : text };
    }
    try {
      return await this.#picture(source, name, use, area);
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError(`The picture "${name}" could not be read. The user can save it again as PNG or JPG.`);
    }
  }

  /**
   * How a finished panel, button or bar can be stretched. The CSS fits the file that open() hands over for the design.
   * @param {{file: string, area?: object, scale?: number}} request
   */
  async measure({ file, area, scale = 1 }) {
    const { name, source } = this.#find(file);
    if (!PICTURE.test(name)) throw new UserError(`"${name}" is not a picture.`);
    try {
      const { art } = await this.#load(source, area);
      const size = await measureStretch(art);
      const sent = await sharp((await this.#picture(source, name, true, area)).data).metadata();
      const preview = size.sideways || size.upright ? await this.#smallLook(await stretchPreview(art, size)) : null;
      return { ...size, css: stretchCss(size, { scale, sent: sent.width / size.width }), preview };
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError(`The picture "${name}" could not be read. The user can save it again as PNG or JPG.`);
    }
  }

  async #smallLook(png) {
    for (let side = MAX_LOOK; side > 300; side *= 0.7) {
      const out = await encodeLook(await sharp(png).resize({ width: Math.round(side), height: Math.round(side), fit: 'inside', withoutEnlargement: true }).png().toBuffer(), this.maxBytes);
      if (out.data) return out;
    }
    return null;
  }

  #find(file) {
    const name = file.replaceAll('\\', '/').replace(/^\/+/, '');
    if (!this.files().includes(name)) throw new UserError(`There is no file called "${name}" in the library. Use list_library to see what exists.`);
    return { name, source: path.join(this.folder, name) };
  }

  /** The picture upright, or one area of it. Decoding and saving it anew also drops metadata such as the camera or the location. */
  async #load(source, area) {
    let art = await sharp(source).rotate().png().toBuffer();
    const whole = await sharp(art).metadata();
    if (area) {
      if (area.left + area.width > whole.width || area.top + area.height > whole.height) throw new UserError(`That area reaches outside the picture, which is ${whole.width}x${whole.height}px.`);
      art = await sharp(art).extract(area).toBuffer();
    }
    return { art, whole };
  }

  async #picture(source, name, use, area) {
    const { pages = 1 } = await sharp(source).metadata();
    const { whole, ...loaded } = await this.#load(source, area);
    let { art } = loaded;
    const { width, height } = area ?? whole;
    const transparent = whole.hasAlpha && !(await sharp(art).stats()).isOpaque;
    // White or black artwork would be invisible to Claude without something behind it.
    if (!use && transparent) art = await sharp(art).flatten({ background: '#808080' }).png().toBuffer();

    let scale = use ? 1 : Math.min(1, MAX_LOOK / Math.max(width, height));
    for (let attempt = 0; attempt < 8; attempt++) {
      const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
      const png = scale === 1 ? art : await sharp(art).resize({ ...size, fit: 'fill' }).png().toBuffer();
      const out = await (use ? encode(png, transparent, this.maxBytes) : encodeLook(png, this.maxBytes));
      if (out.data) {
        const notes = [];
        if (scale < 1) notes.push(use
          ? `It was reduced to ${size.width}x${size.height}px to be small enough to send. Stretch numbers (border-image slices) that the user gives in pixels of the original must be multiplied by ${(size.width / width).toFixed(4)}.`
          : `It is shown at ${size.width}x${size.height}px. To see small details, open it again with "area", in pixels of the original.`);
        if (pages > 1) notes.push('It is an animation; only the first picture of it is here.');
        return {
          data: out.data, mime: out.mime, notes, shown: `${area ? `an area of ${width}x${height}px, from a picture of ` : ''}${whole.width}x${whole.height}px`,
          file: `${path.posix.basename(name).replace(/\.[^.]+$/, '').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'picture'}.${out.ext}`,
          css: `width:${width}px; height:${height}px; background:url("ASSET_ADDRESS") center/100% 100% no-repeat;`,
        };
      }
      scale *= Math.min(0.9, Math.sqrt(this.maxBytes / out.tooBig) * 0.95);
    }
    throw new UserError(`The picture "${name}" could not be made small enough to send.`);
  }
}

/** For looking, seeing the whole layout large matters more than perfect pixels: compress harder before making it smaller. */
async function encodeLook(png, maxBytes) {
  if (png.length <= maxBytes) return { data: png, mime: 'image/png', ext: 'png' };
  let tooBig;
  for (const quality of [85, 70, 55]) {
    const data = await sharp(png).webp({ quality }).toBuffer();
    if (data.length <= maxBytes) return { data, mime: 'image/webp', ext: 'webp' };
    tooBig = data.length;
  }
  return { tooBig };
}

/** Folder name -> number of files directly in it. */
function folders(files) {
  const count = new Map();
  for (const f of files) {
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
    count.set(dir, (count.get(dir) ?? 0) + 1);
  }
  return count;
}
