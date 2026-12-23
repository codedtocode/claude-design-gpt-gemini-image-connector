#!/usr/bin/env node
// Starts the connector: a local MCP server for claude.ai, reachable through a tunnel at one secret address.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { BrowserSession } from './browser/session.mjs';
import { ROOT, loadConfig } from './config.mjs';
import { UserError } from './errors.mjs';
import { Exporter } from './export.mjs';
import { createHttpServer } from './http.mjs';
import { Library } from './library.mjs';
import { buildMcpServer } from './mcp.mjs';
import { ChatGPT } from './providers/chatgpt.mjs';
import { Gemini } from './providers/gemini.mjs';
import { References } from './reference.mjs';
import { Store } from './store.mjs';
import { Studio } from './studio.mjs';
import { Tunnel } from './tunnel.mjs';

const stateDir = path.join(ROOT, 'state');

async function main() {
  const config = loadConfig();
  const store = new Store({ images: path.join(ROOT, 'design-assets'), state: stateDir });
  const references = new References({ folder: path.join(ROOT, 'references'), store });
  const library = new Library({ folder: path.join(ROOT, 'library'), maxBytes: config.maxImageBytes });
  const exporter = new Exporter({ folder: exportFolder(config), store });
  const secret = readSecret();
  const logFile = path.join(stateDir, 'server.log');
  const log = (line) => {
    const out = `${new Date().toISOString()} ${String(line).replaceAll(secret, '<secret>')}`;
    console.log(out);
    fs.appendFileSync(logFile, `${out}\n`);
  };

  const session = new BrowserSession({ dataDir: config.browserData, log });
  const providers = { chatgpt: new ChatGPT(session), gemini: new Gemini(session, config.gemini) };
  const studio = new Studio({ config, store, references, providers, log });
  // One after the other and in line with the image jobs, because both use the same windows.
  const checkAccounts = () => {
    const check = studio.last.then(async () => ({
      chatgpt: config.chatgpt.enabled && (await providers.chatgpt.status()),
      gemini: config.gemini.enabled && (await providers.gemini.status()),
    }));
    studio.last = check.catch(() => {});
    return check;
  };

  const { server, instance } = createHttpServer({ secret, log, makeMcpServer: () => buildMcpServer({ studio, store, references, library, exporter, config, checkAccounts, log }) });
  await new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new UserError(`Port ${config.port} is in use. Is the connector already running? Otherwise set another "port" in config.json.`) : err));
    server.listen(config.port, '127.0.0.1', resolve);
  });
  log(`listening on http://127.0.0.1:${config.port}`);

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      await session.close().catch(() => {});
      process.exit(0);
    });
  }

  const addressFile = path.join(stateDir, 'address.txt');
  const show = (url) => {
    const address = `${url ?? `http://127.0.0.1:${config.port}`}/mcp/${secret}`;
    const same = fs.existsSync(addressFile) && fs.readFileSync(addressFile, 'utf8').trim() === address;
    fs.writeFileSync(addressFile, `${address}\n`);
    console.log(`\nConnector address (private, anyone who has it can use your plans):\n\n  ${address}\n`);
    console.log(same ? 'Same address as before; nothing to change in claude.ai.\n' : 'This address is NEW. Add it at https://claude.ai/customize/connectors and remove the old one.\n');
  };
  const tunnel = new Tunnel({ settings: config.tunnel, port: config.port, instance, stateDir, log });
  show(await tunnel.open());
  tunnel.watch(show);
}

/** A folder from config.json must exist already: creating a mistyped one would hide the mistake. */
function exportFolder(config) {
  if (!config.exportFolder) {
    fs.mkdirSync(path.join(ROOT, 'exports'), { recursive: true });
    return path.join(ROOT, 'exports');
  }
  const folder = path.resolve(ROOT, config.exportFolder);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new UserError(`The "exportFolder" in config.json does not exist: ${folder}`);
  return folder;
}

function readSecret() {
  const file = path.join(stateDir, 'secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(24).toString('base64url'));
  return fs.readFileSync(file, 'utf8').trim();
}

main().catch((err) => {
  console.error(err instanceof UserError ? `\n${err.message}\n` : err);
  process.exit(1);
});
