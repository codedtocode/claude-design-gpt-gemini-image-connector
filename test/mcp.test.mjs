import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../src/config.mjs';
import { Exporter } from '../src/export.mjs';
import { createHttpServer } from '../src/http.mjs';
import { Library } from '../src/library.mjs';
import { buildMcpServer } from '../src/mcp.mjs';
import { References } from '../src/reference.mjs';
import { Store } from '../src/store.mjs';
import { Studio } from '../src/studio.mjs';
import { smallFrame } from './small-frame.mjs';

const frame = {
  name: 'settings-frame', type: 'frame', width: 720, height: 480, border: 24, style: 'tavern',
  subject: 'Dark walnut frame with a thin brass inner trim and brass corner plates; empty centre in deep navy',
};
let base;
let http;
let client;
let config;
let library;
let exporter;
let release = null; // when set, the fake website waits for it
const logs = [];

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-'));
  const store = new Store({ images: path.join(dir, 'images'), state: path.join(dir, 'state') });
  config = { ...loadConfig(path.join(dir, 'none')), waitSeconds: 30 };
  const provider = { generate: async (r) => { r.onSent(); if (release) await release; return { data: smallFrame, mime: 'image/png' }; } };
  const references = new References({ folder: path.join(dir, 'references'), store });
  library = new Library({ folder: path.join(dir, 'library'), maxBytes: config.maxImageBytes });
  fs.mkdirSync(path.join(dir, 'project'));
  exporter = new Exporter({ folder: path.join(dir, 'project'), store });
  const studio = new Studio({ config, store, references, providers: { chatgpt: provider, gemini: provider } });
  const log = (l) => logs.push(l);
  http = createHttpServer({ secret: 'test-secret', log, makeMcpServer: () => buildMcpServer({ studio, store, references, library, exporter, config, log, checkAccounts: async () => ({ chatgpt: 'logged in', gemini: 'logged in' }) }) }).server;
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${http.address().port}`;
  client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/test-secret`)));
});
after(async () => { await client.close(); http.close(); http.closeAllConnections(); });
const call = (name, args = {}) => client.callTool({ name, arguments: args });

test('nothing is reachable without the secret', async () => {
  for (const p of ['/', '/mcp', '/mcp/', '/mcp/wrong', '/mcp/test-secre', '/images', '/state']) assert.equal((await fetch(base + p, { method: 'POST' })).status, 404, p);
  assert.equal((await fetch(`${base}/mcp/test-secret`)).status, 405);
  assert.equal((await fetch(`${base}/mcp/test-secret`, { method: 'POST', body: '{oops' })).status, 400);
});

test('lists the tools, each with a description', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['generate_image', 'edit_image', 'get_image', 'list_images', 'list_library', 'open_library_file', 'measure_stretch', 'export_images', 'save_style', 'check_accounts']);
  for (const t of tools) assert.ok(t.description.length > 60, t.name);
});

test('from style to finished image, small enough for claude.ai', async () => {
  assert.match((await call('generate_image', frame)).content[0].text, /no saved style called "tavern"/);
  await call('save_style', { name: 'tavern', description: 'Hand-painted tavern style with thick dark outlines and warm candle light from the top left' });
  const r = await call('generate_image', frame);
  assert.ok(!r.isError, r.content[0].text);
  assert.match(r.content[0].text, /outputs\/settings-frame\.png/);
  assert.match(r.content[0].text, /border-image:url\("ASSET_ADDRESS"\)/);
  assert.equal(r.content[1].mimeType, 'image/png');
  assert.ok(JSON.stringify(r).length < 150_000, `${JSON.stringify(r).length} characters`);
  assert.match((await call('list_images')).content[0].text, /settings-frame: frame, 720x480px[\s\S]*tavern: Hand-painted/);
  assert.equal((await call('get_image', { name: 'settings-frame' })).content[1].type, 'image');
});

test('a slow image is picked up later with get_image', async () => {
  let go;
  release = new Promise((r) => { go = r; });
  config.waitSeconds = 1;
  const first = await call('generate_image', { ...frame, name: 'slow-frame' });
  config.waitSeconds = 30;
  assert.match(first.content[0].text, /still being made[\s\S]*get_image/);
  go();
  release = null;
  assert.equal((await call('get_image', { name: 'slow-frame' })).content[1].type, 'image');
});

test('mistakes come back as readable errors', async () => {
  for (const [args, message] of [[{ ...frame }, /already exists/], [{ ...frame, name: 'x', border: undefined }, /needs "border"/], [{ ...frame, name: '../../x' }, /name/]]) {
    const r = await call('generate_image', args).catch((e) => ({ isError: true, content: [{ text: e.message }] }));
    assert.ok(r.isError);
    assert.match(r.content[0].text, message);
  }
  assert.match((await call('get_image', { name: '../state' })).content[0].text, /no image called/);
});

test('reports accounts and usage', async () => {
  assert.match((await call('check_accounts')).content[0].text, /chatgpt \(default\): logged in\. Made today: 2 of 50/);
});

test('hands over files from the library, small enough for claude.ai', async () => {
  fs.mkdirSync(path.join(library.folder, 'ui'));
  fs.writeFileSync(path.join(library.folder, 'ui', 'frame.png'), smallFrame);
  fs.writeFileSync(path.join(library.folder, 'notes.md'), '"\\\n'.repeat(33_000)); // every character is escaped
  assert.match((await call('list_library')).content[0].text, /- notes\.md\n- ui\/frame\.png: \d+x\d+px/);
  const look = await call('open_library_file', { file: 'ui/frame.png' });
  assert.match(look.content[0].text, /only for looking/);
  assert.equal(look.content[1].type, 'image');
  const use = await call('open_library_file', { file: 'ui/frame.png', use_in_design: true });
  assert.match(use.content[0].text, /outputs\/frame\.png[\s\S]*ASSET_ADDRESS/);
  const note = await call('open_library_file', { file: 'notes.md' });
  for (const r of [look, use, note]) assert.ok(JSON.stringify(r).length < 150_000, `${JSON.stringify(r).length} characters`);
  const outside = await call('open_library_file', { file: '../state/styles.json' });
  assert.ok(outside.isError);
  assert.match(outside.content[0].text, /no file called/);
});

test('measures a library picture, with numbers, CSS and a preview', async () => {
  fs.writeFileSync(path.join(library.folder, 'panel.png'), smallFrame);
  const r = await call('measure_stretch', { file: 'panel.png', scale: 0.5 });
  assert.match(r.content[0].text, /stretches in both directions[\s\S]*left \d+, top \d+, right \d+, bottom \d+[\s\S]*border-image:url\("ASSET_ADDRESS"\)/);
  assert.equal(r.content[1].type, 'image');
  assert.ok(JSON.stringify(r).length < 150_000);
  assert.match((await call('measure_stretch', { file: '../x.png' })).content[0].text, /no file called/);
  assert.match((await call('measure_stretch', { file: 'notes.md' })).content[0].text, /not a picture/);
});

test('exports a finished image into the project folder, and not twice without asking', async () => {
  const request = {
    design: 'settings-page', images: [{ name: 'settings-frame', file: 'ui/settings_frame.png' }],
    placements: [{ screen: 'Settings, 1280x720', item: 'Window', image: 'ui/settings_frame.png', x: 280, y: 120, width: 720, height: 480 }],
  };
  const r = await call('export_images', request);
  assert.ok(!r.isError, r.content[0].text);
  assert.match(r.content[0].text, /ui\/settings_frame\.png: \d+x\d+px, stretch \d+px[\s\S]*settings-page\.layout\.json/);
  assert.ok(fs.existsSync(path.join(exporter.folder, 'ui', 'settings_frame.png')));
  assert.match((await call('export_images', request)).content[0].text, /already exists/);
});
