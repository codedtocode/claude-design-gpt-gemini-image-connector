// Runs one image job at a time: rules -> prompt -> website -> clean-up -> saved file.
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { UserError } from './errors.mjs';
import { finish } from './image/finish.mjs';
import { buildEdit, buildPrompt, buildSpec, nearestRatio } from './spec.mjs';

const clip = (s) => s.slice(-1500);
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export class Studio {
  /** @param {{config, store, references, providers: Record<string, {generate(request): Promise<{data: Buffer, mime: string, model?: string}>}>, log?}} parts */
  constructor({ config, store, references, providers, log = () => {} }) {
    Object.assign(this, { config, store, references, providers, log });
    this.jobs = new Map();
    this.last = Promise.resolve();
  }

  /** Checks everything that can be checked now and queues the job. Nothing has been sent when this throws. */
  start(input) {
    return this.#running(input.name) ?? this.#queue(buildSpec(input, this.store.styles()), input);
  }

  /** Changes an image made earlier. @param {object} input see editInput in spec.mjs */
  edit(input) {
    const running = this.#running(input.save_as ?? input.name);
    if (running) return running;
    if (!this.store.names().includes(input.name)) throw new UserError(`There is no image called "${input.name}" to change. Use list_images to see what exists.`);
    return this.#queue(buildEdit(input, this.store.get(input.name)), { ...input, replace: !input.save_as || input.save_as === input.name });
  }

  /** The same call arriving twice must not make two images. */
  #running(name) {
    return [...this.jobs.values()].find((j) => j.name === name && (j.status === 'queued' || j.status === 'running'));
  }

  #queue(spec, input) {
    if (spec.reference) this.references.check(spec.reference);
    const provider = input.provider ?? this.config.defaultProvider;
    const settings = this.config[provider];
    if (!settings.enabled) throw new UserError(`${provider} is turned off in config.json.`);
    if (this.store.has(spec.name) && !input.replace) {
      throw new UserError(`An image called "${spec.name}" already exists. Use get_image to fetch it, choose another name, or set replace to true to make a new version.`);
    }
    const waiting = [...this.jobs.values()].filter((j) => j.provider === provider && j.status === 'queued').length;
    if (this.store.usedToday(provider) + waiting >= settings.maxPerDay) {
      throw new UserError(`Today's limit of ${settings.maxPerDay} images for ${provider} is used up. The user can raise "maxPerDay" in config.json.`);
    }

    const job = { id: randomBytes(4).toString('hex'), name: spec.name, provider, status: 'queued', createdAt: Date.now() };
    this.jobs.set(job.id, job);
    job.done = this.last.then(() => this.#run(job, spec));
    this.last = job.done;
    return job;
  }

  async #run(job, spec) {
    job.status = 'running';
    job.startedAt = Date.now();
    this.log(`${job.id} ${job.provider} ${spec.type} "${spec.name}" started`);
    try {
      const prompt = buildPrompt(spec);
      const picture = spec.editOf ? await this.references.edit(spec.editOf) : spec.reference ? await this.references.style(spec.reference) : null;
      // The websites do not always follow the asked shape, so an edit goes by the picture that is really there.
      if (spec.editOf) spec.ratio = nearestRatio(await sharp(picture).metadata());
      const result = await this.providers[job.provider].generate({
        prompt, picture, ratio: spec.ratio, quality: spec.quality,
        onSent: () => this.store.countUse(job.provider), // it counts against the plan from here on, even if a later step fails
      });
      let finished;
      try {
        finished = await finish(result.data, spec, { maxBytes: this.config.maxImageBytes });
      } catch (err) {
        const file = this.store.keepFailed(spec.name, result.data, EXT[result.mime] ?? 'png');
        this.log(`${job.id} original kept at ${file}`);
        throw err;
      }
      this.store.save(spec.name, {
        original: result.data, originalExt: EXT[result.mime] ?? 'png', finished,
        meta: {
          type: spec.type, subject: spec.change ? clip(`${spec.subject} Changed: ${spec.change}`) : spec.subject, style: spec.style, ratio: spec.ratio, key: spec.key,
          reference: spec.reference, editOf: spec.editOf, provider: job.provider, model: result.model, width: spec.width, height: spec.height, border: spec.border,
          pixels: `${finished.width}x${finished.height}`, css: finished.css, notes: finished.notes, warnings: finished.warnings, prompt,
        },
      });
      job.status = 'done';
    } catch (err) {
      job.status = 'failed';
      job.error = err instanceof UserError ? err.message : 'Something went wrong on the user\'s computer. Details are in the server log.';
      this.log(`${job.id} failed: ${err instanceof UserError ? err.message : err.stack}`);
    }
    job.finishedAt = Date.now();
    this.log(`${job.id} ${job.status} after ${Math.round((job.finishedAt - job.startedAt) / 1000)}s`);
  }

  /** Waits for a job, but not longer than the tunnel and claude.ai allow. */
  async wait(job, seconds = this.config.waitSeconds) {
    let timer;
    await Promise.race([job.done, new Promise((r) => { timer = setTimeout(r, seconds * 1000); })]);
    clearTimeout(timer);
    return job;
  }

  find(idOrName) {
    return this.jobs.get(idOrName) ?? [...this.jobs.values()].findLast((j) => j.name === idOrName) ?? null;
  }
}
