// The rules: what Claude must specify for every image, and how that becomes a prompt for ChatGPT or Gemini.
import { z } from 'zod';
import { UserError } from './errors.mjs';

/**
 * fit         how the result is brought to size (see image/finish.mjs)
 * transparent whether the artwork is cut out of its background
 * shape       the composition sentence of the prompt
 */
export const ASSET_TYPES = {
  frame: {
    use: '9-slice border and backing for modals, panels, windows, cards. One image stretches to any size.',
    fit: 'nine_slice', transparent: true,
    shape: 'a single rectangular panel seen perfectly front-on, centered, filling about 85% of the canvas. The border has the same thickness on all four sides, with four identical corners. All ornament stays inside the corners; between them the sides are straight, plain and uniform, so they can be stretched. The center is completely empty: one flat, solid, uniform color with no texture, no gradient and no vignette',
  },
  button: {
    use: 'An empty button plate; the label is real text placed on top in the design.',
    fit: 'exact', transparent: true,
    shape: 'a single empty horizontal button plate seen perfectly front-on, centered, filling about 90% of the canvas width, with a plain face that leaves room for a label',
  },
  icon: {
    use: 'One symbol or item, readable at small sizes.',
    fit: 'contain', transparent: true,
    shape: 'a single icon, centered, filling about 80% of the canvas, with a bold, simple silhouette that stays readable at small sizes',
  },
  badge: {
    use: 'Emblems, medals, ribbons, level markers, notification plates.',
    fit: 'contain', transparent: true,
    shape: 'a single badge seen front-on, centered, filling about 80% of the canvas, fully visible',
  },
  divider: {
    use: 'A thin ornamental line between sections.',
    fit: 'exact', transparent: true,
    shape: 'a single thin horizontal ornamental divider, symmetrical left to right, centered, spanning about 90% of the canvas width',
  },
  gadget: {
    use: 'Any other single UI object: sliders, knobs, gauges, chests, characters, props.',
    fit: 'contain', transparent: true,
    shape: 'a single object, centered, filling about 80% of the canvas, fully visible with nothing cut off',
  },
  background: {
    use: 'A full scene or backdrop behind the interface.',
    fit: 'cover', transparent: false,
    shape: 'a full-bleed background that fills the whole canvas, with calm, low-contrast areas where interface elements will sit on top',
  },
  texture: {
    use: 'A repeating surface such as wood, stone, parchment.',
    fit: 'cover', transparent: false,
    shape: 'a seamless, tileable surface texture that fills the whole canvas, evenly lit, with no focal point, and opposite edges that match exactly when repeated',
  },
  illustration: {
    use: 'A finished picture shown as content, not as interface.',
    fit: 'cover', transparent: false,
    shape: 'a finished illustration that fills the whole canvas',
  },
};

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Input of the generate_image tool. The descriptions are what Claude reads, so they carry the rules. */
export const imageInput = {
  name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(48).describe('Short unique file name in kebab-case, e.g. "settings-modal-frame".'),
  type: z.enum(Object.keys(ASSET_TYPES)).describe(Object.entries(ASSET_TYPES).map(([k, t]) => `${k}: ${t.use}`).join(' ')),
  subject: z.string().min(25).max(700).describe(
    'What this one image shows, in concrete visual terms: shape, parts, material of each part, ornaments, colours, wear. ' +
    'Good: "Dark walnut frame with a thin brass inner trim and brass corner plates with one round rivet each; empty centre in deep navy #1B2233". Bad: "a nice modal border". ' +
    'Describe ONE object. Do not mention text, the canvas or the background around the object.'),
  style: z.string().min(3).max(500).describe(
    'The name of a style saved with save_style, or a full style description (rendering technique, outline, shading, light direction, palette, mood). Use the same style for every image of one design.'),
  width: z.number().int().min(16).max(2048).describe('Width in CSS pixels at which the design shows the image. For a frame: the width of the usual panel.'),
  height: z.number().int().min(16).max(2048).describe('Height in CSS pixels, as for width.'),
  border: z.number().int().min(4).max(120).optional().describe('Frames only, required there: thickness of the straight sides in CSS pixels, usually 12 to 40.'),
  provider: z.enum(['chatgpt', 'gemini']).optional().describe("Leave out to use the user's default. Set it only if the user asks for ChatGPT or Gemini."),
  quality: z.enum(['standard', 'best']).optional().describe('"best" uses the slower, stronger mode. Default: standard.'),
  replace: z.boolean().optional().describe('Set to true only to make a new version of an image that already exists under this name.'),
};

const TEXT_WANTED = /\b(text|lettering|caption|saying|says|reads ["'“]|written|texto|escrito|escrita|legenda)(?!\p{L})/iu;
const TEXT_REFUSED = /\b(no|without|sem|nenhum|free of|empty of)\s+(any\s+|qualquer\s+)?(text|lettering|captions?|texto|legenda)\b/gi;
const SEVERAL = /\b(set|sheet|collection|pack|series|grid|sprite ?sheet|variations?|versions|conjunto|cole[cç][aã]o|varia[cç][oõ]es)\s+(of|de)\b|\b(two|three|four|five|six|\d+)\s+(\w+\s+)?(icons|buttons|frames|badges|images|variations|versions|[ií]cones|bot[oõ]es|molduras|imagens)\b/i;

/** Checks the rules that a schema cannot express and fills in the defaults. */
export function buildSpec(input, styles = {}) {
  const type = ASSET_TYPES[input.type];
  const saved = Object.hasOwn(styles, input.style) ? styles[input.style] : null;
  if (!saved && input.style.length < 25) {
    const known = Object.keys(styles);
    throw new UserError(`There is no saved style called "${input.style}"${known.length ? ` (saved: ${known.join(', ')})` : ''}, and it is too short to be a description. Describe rendering technique, outline, shading, light direction, palette and mood.`);
  }
  if (input.type === 'frame' && !input.border) throw new UserError('A frame needs "border": the thickness of its straight sides in CSS pixels, usually 12 to 40.');
  if (SEVERAL.test(input.subject)) throw new UserError('One image per call. Describe a single object, then call generate_image again for the next one.');
  if (TEXT_WANTED.test(input.subject.replace(TEXT_REFUSED, ''))) throw new UserError('Images must not contain text: image models misspell it and it cannot be edited or translated. Put the words in the design as real text on top of the image, and leave them out of "subject".');
  const style = clean(saved ?? input.style);
  return {
    name: input.name, type: input.type, subject: clean(input.subject), style,
    width: input.width, height: input.height, border: input.type === 'frame' ? input.border : undefined,
    quality: input.quality ?? 'standard', fit: type.fit, transparent: type.transparent,
    ratio: nearestRatio(input), key: type.transparent ? keyColour(`${input.subject} ${style}`) : null,
  };
}

/** One paragraph on purpose: the websites' text boxes treat line breaks differently. */
export function buildPrompt(spec) {
  const [w, h] = spec.ratio.split(':');
  const canvas = w === h ? 'square 1:1' : `${Number(w) > Number(h) ? 'landscape' : 'portrait'} ${spec.ratio}`;
  const proportion = spec.type === 'frame' || spec.type === 'button' || spec.type === 'divider'
    ? ` Proportions of the object: ${(spec.width / spec.height).toFixed(2)} times as wide as it is tall.` : '';
  const background = spec.transparent
    ? `Background around the object: completely flat, solid, pure ${spec.key.name} ${spec.key.hex}, reaching all four edges of the canvas, with no gradient, no shadow, no glow and no reflection on it. The object itself contains no ${spec.key.name}. Hard, clean edges.`
    : 'The picture reaches all four edges of the canvas, with no frame, no border and no margin.';
  return [
    `Generate exactly one image on a ${canvas} canvas, no variations.`,
    `Asset type: ${spec.type} for a game user interface.`,
    `Composition: ${ASSET_TYPES[spec.type].shape}.${proportion}`,
    `Subject: ${end(spec.subject)}`,
    `Style: ${end(spec.style)}`,
    background,
    'No text, no letters, no numbers, no watermark, no signature, no mockup scene, no extra objects.',
  ].join(' ');
}

const RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16'];
function nearestRatio({ width, height }) {
  const off = (r) => { const [w, h] = r.split(':').map(Number); return Math.abs(Math.log(width / height / (w / h))); };
  return RATIOS.reduce((best, r) => (off(r) < off(best) ? r : best));
}

const PINKISH = /\b(pink|magenta|purple|violet|fuchsia|lilac|lavender|amethyst|rosa|roxo|roxa|violeta|lil[aá]s|ametista)\b/gi;
const GREENISH = /\b(green|lime|emerald|jade|neon|toxic|slime|grass|leaf|leaves|vines?|verde|esmeralda|folhas?|musgo)\b/gi;
/** The background colour that gets removed must not be close to anything in the artwork. */
function keyColour(text) {
  const near = (hex, [r, g, b]) => Math.hypot(parseInt(hex.slice(1, 3), 16) - r, parseInt(hex.slice(3, 5), 16) - g, parseInt(hex.slice(5, 7), 16) - b) < 190;
  const colours = (text.match(/#[0-9a-fA-F]{6}\b/g) ?? []).filter((c) => HEX.test(c));
  const pink = (text.match(PINKISH) ?? []).length + colours.filter((c) => near(c, [255, 0, 255])).length;
  const green = (text.match(GREENISH) ?? []).length + colours.filter((c) => near(c, [0, 255, 0])).length;
  return pink > green ? { name: 'green', hex: '#00FF00' } : { name: 'magenta', hex: '#FF00FF' };
}

const clean = (s) => s.replace(/\s+/g, ' ').trim();
const end = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
