// Gives the local server a public https address and keeps it working.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { UserError } from './errors.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Tunnel {
  /** @param {{settings, port: number, instance: string, stateDir: string, log, ngrok?}} parts ngrok can be replaced in tests */
  constructor({ settings, port, instance, stateDir, log, ngrok }) {
    Object.assign(this, { settings, port, instance, stateDir, log, ngrok });
    this.note = path.join(stateDir, 'tunnel.json');
  }

  /** Opens the tunnel, or keeps the one that still works. @returns {Promise<string|null>} the public address */
  async open() {
    const { mode } = this.settings;
    const last = fs.existsSync(this.note) ? JSON.parse(fs.readFileSync(this.note, 'utf8')) : {};
    if (mode === 'none' || mode === 'ngrok') {
      stopCloudflared(last.pid); // from before the setting was changed: it would keep a second address open
      fs.rmSync(this.note, { force: true });
      return mode === 'none' ? null : this.#openNgrok();
    }
    const fixed = mode === 'command' ? new URL(this.settings.url).origin : null;
    const known = fixed ?? last.url;
    if (known && (await this.reaches(known))) return known;
    if (!fixed) stopCloudflared(last.pid); // Cloudflare forgets quick tunnels that lost their connection; the program keeps trying in vain
    return this.#openProgram(fixed);
  }

  /** Checks the address from the outside and repairs it, for example after the computer slept. */
  watch(onChange, { every = 60_000 } = {}) {
    let url = null;
    let misses = 0;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy || this.settings.mode === 'none') return;
      busy = true;
      try {
        url ??= await this.open();
        if (await this.reaches(url)) { misses = 0; return; }
        if (++misses < 2) return; // one miss can be a hiccup
        this.log('the public address stopped answering, reopening the tunnel');
        const before = url;
        url = await this.open();
        misses = 0;
        this.log('the public address answers again');
        if (url !== before) onChange(url);
      } catch (err) {
        this.log(`tunnel: ${err.message}`); // probably offline: try again next time
      } finally {
        busy = false;
      }
    }, every);
    timer.unref();
    return () => clearInterval(timer);
  }

  /** True when the address answers with this very server's id. */
  async reaches(url) {
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(8000), cache: 'no-store', headers: { 'ngrok-skip-browser-warning': '1' } });
      return r.ok && (await r.text()) === this.instance;
    } catch {
      return false;
    }
  }

  async #openNgrok() {
    const url = `https://${this.settings.domain}`;
    if (this.listener && (await this.reaches(url))) return url;
    const ngrok = this.ngrok ?? (await import('@ngrok/ngrok')).default;
    await this.listener?.close().catch(() => {});
    try {
      this.listener = await ngrok.forward({ addr: this.port, authtoken: this.settings.authtoken, domain: this.settings.domain });
    } catch (err) {
      throw new UserError(`ngrok did not open the tunnel: ${String(err.message ?? err).replaceAll(this.settings.authtoken, '<token>')}`);
    }
    for (let i = 0; i < 15; i++) {
      if (await this.reaches(url)) return url;
      await sleep(1000);
    }
    throw new UserError(`ngrok is connected, but https://${this.settings.domain} does not reach this computer. Is that the domain shown in the ngrok dashboard?`);
  }

  /** Runs a tunnel program on its own, so restarting this server keeps the address. */
  async #openProgram(fixed) {
    const output = path.join(this.stateDir, 'tunnel.log');
    const [exe, ...args] = fixed ? this.settings.command : await this.#cloudflared();
    const fd = fs.openSync(output, 'w');
    const child = spawn(exe, args, { detached: true, windowsHide: true, stdio: ['ignore', fd, fd] });
    fs.closeSync(fd);
    let ended = null;
    child.on('error', (err) => { ended = err.message; });
    child.on('exit', (code) => { ended ??= `exit code ${code}`; });
    child.unref();
    fs.writeFileSync(this.note, JSON.stringify({ pid: child.pid })); // so the next start can stop it if this one is interrupted
    for (let i = 0; i < 60 && !ended; i++) {
      await sleep(1000);
      const url = fixed ?? fs.readFileSync(output, 'utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
      if (url && (await this.reaches(url))) {
        fs.writeFileSync(this.note, JSON.stringify({ url, pid: child.pid }));
        return url;
      }
    }
    if (!ended) child.kill();
    throw new UserError(`The tunnel did not come up (${ended ?? 'no answer within a minute'}). Its output is in ${output}.`);
  }

  async #cloudflared() {
    const { bin, install } = await import('cloudflared');
    if (!fs.existsSync(bin)) {
      this.log('downloading cloudflared (once)');
      await install(bin);
    }
    return [bin, 'tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`];
  }
}

/** Stops the tunnel program an earlier run started. Checks the name, because Windows reuses process ids. */
function stopCloudflared(pid) {
  if (!pid) return;
  try {
    if (/^cloudflared/i.test(execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8' }).replace(/^\s*"/, ''))) process.kill(pid);
  } catch { /* already gone */ }
}
