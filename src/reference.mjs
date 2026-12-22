// Pictures that go along with a prompt: an image made earlier, or one the user put into the references folder.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { UserError } from './errors.mjs';
import { cutOut } from './image/cutout.mjs';

const PICTURE = /\.(png|jpe?g|webp|avif|gif)$/i;
const MAX_SIDE = 1536;

export class References {
  constructor({ folder, store }) {
    Object.assign(this, { folder, store });
    fs.mkdirSync(folder, { recursive: true });
  }

  /** File names in the user's folder. */
  files() {
    return fs.readdirSync(this.folder, { withFileTypes: true }).filter((f) => f.isFile() && PICTURE.test(f.name)).map((f) => f.name);
  }

  /** Throws when there is no such picture. Only names from the two lists count, so nothing else on the computer can be sent. */
  check(name) {
    if (this.files().includes(name) || this.store.names().includes(name)) return name;
    const known = [...this.files(), ...this.store.names().slice(0, 20)];
    throw new UserError(`There is no picture called "${name}" to use as a reference. ${known.length ? `Available: ${known.join(', ')}.` : `The user can put one into ${this.folder}.`}`);
  }

  /** The picture that shows a style. New PNG without the original's metadata, such as camera or location details. */
  async style(name) {
    this.check(name);
    let picture;
    if (this.files().includes(name)) picture = fs.readFileSync(path.join(this.folder, name));
    else {
      const { data, transparent } = this.store.original(name);
      picture = transparent ? (await cutOut(data)).png : data; // the removed background colour must not rub off on the new image
    }
    try {
      return await sharp(picture).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#808080' }).png().toBuffer();
    } catch {
      throw new UserError(`The picture "${name}" could not be read. The user can save it again as PNG or JPG.`);
    }
  }

  /** The untouched original of an image made earlier, with its flat background, so an edit comes back ready to be cut out. */
  async edit(name) {
    return sharp(this.store.original(name).data).png().toBuffer();
  }
}
