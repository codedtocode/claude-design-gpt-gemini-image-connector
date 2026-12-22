// The tools Claude sees. Their descriptions carry the workflow, because clients may not pass on server instructions.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { UserError } from './errors.mjs';
import { editInput, imageInput } from './spec.mjs';

const WORKFLOW =
  'Makes real raster images for a design with the ChatGPT or Gemini login on the user\'s computer. ' +
  'Use it whenever a design needs artwork (panel frames, buttons, icons, badges, backgrounds, textures, illustrations). Never imitate such artwork with SVG, CSS drawings or emoji. ' +
  'Rules: one image per call; the same style for every image of a design, and the first finished image as "reference" for the others; to change an image use edit_image; no text inside images, put real text on top; ' +
  'no separate hover, pressed or disabled versions, use CSS filter (brightness, saturate) on the same image; plain shapes, flat fills and simple lines stay CSS. ' +
  'Each image takes one to two minutes and uses the user\'s own plan, so plan the list first and ask before making more than 6.';

const HOW_TO_PLACE = (img) => [
  'How to put it into the design (designs cannot load images from this computer or from other websites):',
  '1. The image in this result was saved as a file in your environment, normally under /tmp/claude-tool-results/. Find it with: ls -t /tmp/claude-tool-results/*/* | head',
  `2. Copy it unchanged to /mnt/user-data/outputs/${img.file}. Uploading straight from the first folder is refused.`,
  '3. Upload that copy to the design as an image asset. It returns an address like /_blob/...',
  `4. Use this CSS with that address in place of ASSET_ADDRESS:\n${img.css}`,
  'Do not redraw, recolour or inline the image. If a step fails, tell the user which one and show the exact error.',
].join('\n');

function delivered(img) {
  const lines = [
    `"${img.name}" is ready: ${img.type}, ${img.pixels} pixels, ${Math.round(img.data.length / 1024)} KB, made with ${img.provider}${img.model ? ` (${img.model})` : ''}.`,
    ...(img.notes ?? []),
    ...(img.warnings ?? []).map((w) => `Warning: ${w}`),
    'Look at the image first. If it does not match the request, tell the user what is off before making another one.',
    HOW_TO_PLACE(img),
    `Full-size original on the user's computer: ${img.dir}`,
  ];
  return { content: [{ type: 'text', text: lines.join('\n') }, { type: 'image', data: img.data.toString('base64'), mimeType: img.mime }] };
}

const say = (text) => ({ content: [{ type: 'text', text }] });
const problem = (text) => ({ isError: true, content: [{ type: 'text', text }] });

export function buildMcpServer({ studio, store, references, config, checkAccounts, log }) {
  const server = new McpServer({ name: 'claude-design-images', title: 'Design images', version: '0.1.0' }, { instructions: WORKFLOW });

  /** Expected problems go to Claude as readable text; anything else is logged and kept short. */
  const guarded = (fn) => async (args) => {
    try {
      return await fn(args);
    } catch (err) {
      if (err instanceof UserError) return problem(err.message);
      log(err.stack);
      return problem("Something went wrong on the user's computer. Details are in the server log.");
    }
  };

  const outcome = (job) => {
    if (job.status === 'done') return delivered(store.get(job.name));
    if (job.status === 'failed') return problem(`"${job.name}" was not made: ${job.error}`);
    return say(`"${job.name}" is still being made (${job.status}). Call get_image with name "${job.name}" to wait for it. Do not ask for it again with generate_image or edit_image.`);
  };

  server.registerTool('generate_image', {
    title: 'Generate image',
    description: WORKFLOW,
    inputSchema: imageInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, guarded(async (input) => outcome(await studio.wait(studio.start(input)))));

  server.registerTool('edit_image', {
    title: 'Edit image',
    description: 'Changes one thing about an image made earlier (colour, material, an ornament) and keeps the rest. Use it when the user likes an image but wants something different about it. For a different object or shape, use generate_image. Takes as long as a new image and uses the user\'s own plan. Upload the result again: the design still shows the old one.',
    inputSchema: editInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, guarded(async (input) => outcome(await studio.wait(studio.edit(input)))));

  server.registerTool('get_image', {
    title: 'Get image',
    description: 'Waits for an image that is still being made, or fetches one made earlier, with the steps and CSS to place it. Makes nothing new.',
    inputSchema: { name: z.string().max(48).describe('The name given to generate_image.') },
    annotations: { readOnlyHint: true },
  }, guarded(async ({ name }) => {
    const job = studio.find(name);
    if (job) return outcome(await studio.wait(job));
    const img = /^[a-z0-9-]+$/.test(name) && store.get(name);
    if (!img) throw new UserError(`There is no image called "${name}". Use list_images to see what exists.`);
    return delivered(img);
  }));

  server.registerTool('list_images', {
    title: 'List images, styles and references',
    description: 'Lists the images made so far, the saved styles and the pictures in the user\'s references folder. Check it before starting a design, to reuse what exists.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, guarded(async () => {
    const images = store.list().slice(0, 60).map((i) => `- ${i.name}: ${i.type}, ${i.width}x${i.height}px, ${i.provider}, ${i.createdAt.slice(0, 10)}`);
    const styles = Object.entries(store.styles()).map(([n, s]) => `- ${n}: ${s.description}${s.reference ? ` (with picture: ${s.reference})` : ''}`);
    const files = references.files().map((f) => `- ${f}`);
    return say(`Images:\n${images.join('\n') || '(none yet)'}\n\nSaved styles:\n${styles.join('\n') || '(none yet)'}\n\nReference pictures from the user:\n${files.join('\n') || `(none; the user can put some into ${references.folder})`}`);
  }));

  server.registerTool('save_style', {
    title: 'Save style',
    description: 'Saves a style description under a short name, so that every image of a design looks like one set. Do this before the first image of a design, then pass the name as "style". Saving an existing name again changes it.',
    inputSchema: {
      name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(48).describe('Short name in kebab-case, e.g. "tavern-fantasy".'),
      description: z.string().min(40).max(500).describe('Rendering technique, outline, shading, light direction, palette with hex values, mood. No subject.'),
      reference: z.string().max(120).optional().describe('A picture that shows this style: a file from the user\'s references folder or the name of an image made earlier. It goes along with every image that uses the style.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, guarded(async ({ name, description, reference }) => {
    if (reference) references.check(reference);
    store.saveStyle(name, { description: description.replace(/\s+/g, ' ').trim(), reference });
    return say(`Saved. Pass "${name}" as "style" in generate_image.`);
  }));

  server.registerTool('check_accounts', {
    title: 'Check accounts',
    description: 'Checks whether ChatGPT and Gemini are reachable and logged in on the user\'s computer, and how many images were made today. Use it when generate_image reports an account or browser problem.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, guarded(async () => {
    const found = await checkAccounts();
    return say(['chatgpt', 'gemini'].map((id) => {
      const state = config[id].enabled ? found[id] : 'turned off in config.json';
      return `${id}${id === config.defaultProvider ? ' (default)' : ''}: ${state.replace(/\.$/, "")}. Made today: ${store.usedToday(id)} of ${config[id].maxPerDay}.`;
    }).join('\n'));
  }));

  return server;
}
