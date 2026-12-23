// Settings from config.json (personal, not committed), on top of these defaults.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { UserError } from './errors.mjs';

export const ROOT = path.resolve(import.meta.dirname, '..');

const provider = { enabled: z.boolean().default(true), maxPerDay: z.number().int().min(0).default(50) };
const schema = z.strictObject({
  port: z.number().int().default(8787),
  defaultProvider: z.enum(['chatgpt', 'gemini']).default('chatgpt'),
  chatgpt: z.strictObject({ ...provider }).prefault({}),
  gemini: z.strictObject({
    ...provider,
    accountIndex: z.number().int().min(0).default(0), // the N in gemini.google.com/u/N
    accountName: z.string().default(''), // checked before every request
    modes: z.strictObject({ standard: z.string().default(''), best: z.string().default('') }).prefault({}), // names in Gemini's mode menu; empty = leave as it is
  }).prefault({}),
  tunnel: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('quick') }), // free Cloudflare address, only for trying things out: it changes after sleep, a lost connection or a restart
    z.strictObject({ mode: z.literal('ngrok'), domain: z.string().regex(/^[a-z0-9.-]+\.[a-z]+$/i, 'only the domain, like your-name.ngrok-free.dev'), authtoken: z.string().min(20) }), // fixed address of a free ngrok account
    z.strictObject({ mode: z.literal('command'), command: z.array(z.string()).min(1), url: z.url() }), // any other tunnel program with a fixed address
    z.strictObject({ mode: z.literal('none') }),
  ]).default({ mode: 'quick' }),
  browserData: z.string().default(''), // user data folder of the browser; empty = Microsoft Edge
  exportFolder: z.string().default(''), // the only place export_images may write to, such as the picture folder of a project; empty = exports/ next to this program
  maxImageBytes: z.number().int().default(105_000), // claude.ai takes about 150,000 characters per tool result
  waitSeconds: z.number().int().max(200).default(95), // answer before the tunnel gives up; longer jobs are fetched with get_image
});

export function loadConfig(file = path.join(ROOT, 'config.json')) {
  let raw = {};
  if (fs.existsSync(file)) {
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new UserError(`${file} is not valid JSON: ${err.message}`);
    }
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new UserError(`${file} has a problem:\n${z.prettifyError(r.error)}`);
  return r.data;
}
