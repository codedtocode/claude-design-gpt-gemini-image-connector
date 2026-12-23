// Saves finished images into the user's project, with a list of where each one goes. Writes only inside one folder, set in config.json.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { UserError } from './errors.mjs';
import { finish } from './image/finish.mjs';
import { ASSET_TYPES } from './spec.mjs';

const FORMATS = {
  png: (art) => art.png(),
  webp: (art) => art.webp({ lossless: true }),
  jpg: (art) => art.jpeg({ quality: 92 }),
};
const PART = /^[A-Za-z0-9_](?:[A-Za-z0-9 ._()-]*[A-Za-z0-9_()-])?$/; // no hidden folders, and nothing that Windows would change on its own
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const MADE_BY = 'claude-design-images';

export class Exporter {
  /** @param {{folder: string, store: import('./store.mjs').Store}} parts replaced files are kept next to the store's own old versions */
  constructor({ folder, store }) {
    Object.assign(this, { folder: path.resolve(folder), store });
  }

  /**
   * Everything is checked and prepared before the first file is written.
   * @param {{images: {name: string, file: string, scale?: number}[], design?: string, placements?: object[], replace?: boolean}} request
   */
  async save({ images = [], design, placements, replace = false }) {
    if (!fs.existsSync(this.folder)) throw new UserError('The export folder does not exist any more. The user can check "exportFolder" in config.json.');
    if (placements?.length && !design) throw new UserError('Placements need "design": the short name of the design, which becomes the name of the list.');
    if (!images.length && !(design && placements)) throw new UserError('Give at least one image, or a design with its placements.');
    const targets = images.map((i) => ({ ...i, target: this.#target(i.file) }));
    const same = (a, b) => `${b.target}${path.sep}`.toLowerCase().startsWith(`${a.target}${path.sep}`.toLowerCase()); // the same file, or a file used as a folder
    const clash = targets.find((a) => targets.some((b) => a !== b && same(a, b)));
    if (clash) throw new UserError(`Two images would be saved as "${clash.file}". Give each one its own file name.`);
    for (const { name, file, target } of targets) {
      if (!this.store.names().includes(name)) throw new UserError(`There is no image called "${name}". Use list_images to see what exists.`);
      if (fs.existsSync(target) && !fs.lstatSync(target).isFile()) throw new UserError(`"${file}" is a folder or a link, so it cannot be written.`);
      if (fs.existsSync(target) && !replace) throw new UserError(`"${file}" already exists. Nothing was saved. Ask the user, then set replace to true (the old file is kept) or choose another name.`);
    }
    const listFile = design && this.#target(`${design}.layout.json`, 'json');
    const list = design && readList(listFile, design);

    const ready = [];
    for (const t of targets) ready.push({ ...t, ...(await this.#prepare(t)) });

    for (const { target, data } of ready) this.#write(target, data);
    if (design) {
      const files = new Set(ready.map((r) => r.info.file.toLowerCase()));
      list.images = [...list.images.filter((i) => !files.has(String(i.file).toLowerCase())), ...ready.map((r) => r.info)];
      if (placements) list.placements = placements;
      this.#write(listFile, `${JSON.stringify(list, null, 2)}\n`);
    }
    return { images: ready.map(({ info, warnings }) => ({ ...info, warnings })), list: listFile, folder: this.folder };
  }

  async #prepare({ name, file, scale = 2 }) {
    const image = this.store.get(name);
    const { fit, transparent } = ASSET_TYPES[image.type];
    const ext = extension(file);
    if (transparent && ext === 'jpg') throw new UserError(`"${name}" has transparent parts, which JPG cannot hold. Save it as .png or .webp.`);
    const made = await finish(this.store.original(name).data, { ...image, fit, transparent }, { maxBytes: Infinity, density: scale });
    const { slice, corner, fill } = made.stretch ?? {};
    return {
      data: await FORMATS[ext](sharp(made.data)).toBuffer(),
      warnings: made.warnings,
      info: {
        file: file.replaceAll('\\', '/'), name, type: image.type, pixels: { width: made.width, height: made.height }, shown: { width: image.width, height: image.height },
        ...(slice && { stretch: { left: slice, top: slice, right: slice, bottom: slice, cornerShown: corner, ...(fill && { centreColour: fill }) } }),
      },
    };
  }

  /** The full path for a file name from Claude, or an error when it would leave the folder. */
  #target(file, only) {
    const parts = file.replaceAll('\\', '/').split('/');
    if (parts.length > 8 || parts.some((p) => !PART.test(p) || RESERVED.test(p))) throw new UserError(`"${file}" is not a usable file name. Give a path inside the export folder, such as "ui/gold_button.png".`);
    const ext = extension(file);
    if (only ? ext !== only : !Object.hasOwn(FORMATS, ext)) throw new UserError(`"${file}" must end in .png, .webp or .jpg.`);
    const target = path.join(this.folder, ...parts);
    // A link inside the project may point somewhere else, so compare the real place of the deepest folder that exists.
    let dir = path.dirname(target);
    while (!fs.existsSync(dir)) dir = path.dirname(dir);
    if (!fs.statSync(dir).isDirectory()) throw new UserError(`"${file}" is not possible, because "${path.basename(dir)}" is a file, not a folder.`);
    const inside = path.relative(fs.realpathSync(this.folder), fs.realpathSync(dir));
    if (inside.startsWith('..') || path.isAbsolute(inside)) throw new UserError(`"${file}" leads outside the export folder.`);
    return target;
  }

  #write(target, data) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target)) {
      const old = path.join(this.store.images, '_old');
      fs.mkdirSync(old, { recursive: true });
      fs.copyFileSync(target, path.join(old, `exported-${Date.now()}-${path.basename(target)}`));
    }
    const unfinished = `${target}.${process.pid}-${Date.now()}.tmp`;
    fs.writeFileSync(unfinished, data, { flag: 'wx' });
    fs.renameSync(unfinished, target); // never leaves a half-written file behind
  }
}

const extension = (file) => /\.([a-z]+)$/i.exec(file)?.[1].toLowerCase() ?? '';

function readList(file, design) {
  const empty = { madeBy: MADE_BY, design, about: 'pixels = size of the file; shown = size in the design; stretch = parts at the edges that keep their shape, in pixels of the file; placements are in pixels of the screen they name.', images: [], placements: [] };
  if (!fs.existsSync(file)) return empty;
  let old;
  try {
    old = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* handled below */ }
  if (old?.madeBy !== MADE_BY || !Array.isArray(old.images) || !Array.isArray(old.placements)) throw new UserError(`"${path.basename(file)}" exists and was not made by this program, so it stays as it is. Choose another name for "design".`);
  return { ...empty, images: old.images, placements: old.placements };
}
