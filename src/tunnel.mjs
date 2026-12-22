// Gives the local server a public https address. The tunnel runs on its own, so restarting the server keeps the address.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { bin as cloudflared, install } from 'cloudflared';
import { UserError } from './errors.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True when the address answers with this very server's id. */
export async function reaches(url, instance) {
  try {
    const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
    return r.ok && (await r.text()) === instance;
  } catch {
    return false;
  }
}

/** @returns {Promise<{url: string|null, isNew: boolean}>} */
export async function openTunnel({ config, port, instance, stateDir, log }) {
  const { tunnel } = config;
  if (tunnel.mode === 'none') return { url: null, isNew: false };
  const url = tunnel.mode === 'command' ? new URL(tunnel.url).origin : null;
  const note = path.join(stateDir, 'tunnel.json');
  const known = url ?? (fs.existsSync(note) ? JSON.parse(fs.readFileSync(note, 'utf8')).url : null);
  if (known && (await reaches(known, instance))) return { url: known, isNew: false };

  const output = path.join(stateDir, 'tunnel.log');
  const [exe, ...args] = tunnel.mode === 'command' ? tunnel.command : await quickTunnel(port, log);
  const fd = fs.openSync(output, 'w');
  const child = spawn(exe, args, { detached: true, windowsHide: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  let ended = null;
  child.on('error', (err) => { ended = err.message; });
  child.on('exit', (code) => { ended ??= `exit code ${code}`; });
  child.unref();

  const until = Date.now() + 60_000;
  while (Date.now() < until && !ended) {
    await sleep(1000);
    const found = url ?? fs.readFileSync(output, 'utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
    if (found && (await reaches(found, instance))) {
      fs.writeFileSync(note, JSON.stringify({ url: found, pid: child.pid }));
      return { url: found, isNew: found !== known };
    }
  }
  if (!ended) child.kill();
  throw new UserError(`The tunnel did not come up (${ended ?? 'no answer within a minute'}). Its output is in ${output}.`);
}

async function quickTunnel(port, log) {
  if (!fs.existsSync(cloudflared)) {
    log('downloading cloudflared (once)');
    await install(cloudflared);
  }
  return [cloudflared, 'tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];
}
