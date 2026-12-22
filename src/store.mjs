// Everything the server remembers, as plain files: finished images, saved styles and how many images were made today.
import fs from 'node:fs';
import path from 'node:path';

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
function writeJson(file, value) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  fs.renameSync(`${file}.tmp`, file); // never leaves a half-written file behind
}
const today = () => new Date().toLocaleDateString('sv'); // local date as YYYY-MM-DD

export class Store {
  constructor({ images, state }) {
    this.images = images;
    this.state = state;
    fs.mkdirSync(images, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
  }

  /** Keeps the original next to the finished file. An older image under the same name moves to _old/. */
  save(name, { original, originalExt, finished, meta }) {
    const dir = path.join(this.images, name);
    if (fs.existsSync(dir)) {
      const old = path.join(this.images, '_old');
      fs.mkdirSync(old, { recursive: true });
      fs.renameSync(dir, path.join(old, `${name}-${Date.now()}`));
    }
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, `original.${originalExt}`), original);
    fs.writeFileSync(path.join(dir, `${name}.${finished.ext}`), finished.data);
    writeJson(path.join(dir, 'info.json'), { ...meta, name, file: `${name}.${finished.ext}`, mime: finished.mime, createdAt: new Date().toISOString() });
    return this.get(name);
  }

  has(name) {
    return fs.existsSync(path.join(this.images, name, 'info.json'));
  }

  get(name) {
    if (!this.has(name)) return null;
    const dir = path.join(this.images, name);
    const info = readJson(path.join(dir, 'info.json'));
    return { ...info, dir, data: fs.readFileSync(path.join(dir, info.file)) };
  }

  list() {
    return fs.readdirSync(this.images).filter((n) => this.has(n))
      .map((n) => readJson(path.join(this.images, n, 'info.json')))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Raw results that could not be finished, kept so a paid-for image is never lost. */
  keepFailed(name, original, ext) {
    const dir = path.join(this.images, '_failed');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}-${Date.now()}.${ext}`);
    fs.writeFileSync(file, original);
    return file;
  }

  styles() {
    return readJson(path.join(this.state, 'styles.json'), {});
  }

  saveStyle(name, description) {
    writeJson(path.join(this.state, 'styles.json'), { ...this.styles(), [name]: description });
  }

  usedToday(provider) {
    const u = readJson(path.join(this.state, 'usage.json'), {});
    return u.date === today() ? (u.count?.[provider] ?? 0) : 0;
  }

  countUse(provider) {
    const u = readJson(path.join(this.state, 'usage.json'), {});
    const count = u.date === today() ? u.count : {};
    writeJson(path.join(this.state, 'usage.json'), { date: today(), count: { ...count, [provider]: (count[provider] ?? 0) + 1 } });
  }
}
