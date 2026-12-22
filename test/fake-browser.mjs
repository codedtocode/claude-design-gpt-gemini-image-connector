// Starts the fake sites and a blank headless Edge with its own profile, for the website driver tests.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserSession } from '../src/browser/session.mjs';
import { startFakeSites } from './fake-sites.mjs';

export const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
export const PROMPT = 'Generate exactly one image: a wooden frame, "brass" corners & no text.';
export const quick = { settle: 300, timeout: 9000, poll: 150, loadTimeout: 1200, attachTimeout: 2500, priority: { find: async () => null, hold: () => null, needed: false } };

export async function startFakeBrowser() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-edge-'));
  const sites = await startFakeSites();
  const browser = spawn(edge, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dataDir}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 200 && !fs.existsSync(path.join(dataDir, 'DevToolsActivePort')); i++) await new Promise((r) => setTimeout(r, 100));
  const session = new BrowserSession({ dataDir });
  return {
    sites, session,
    reset: () => { Object.assign(sites.state, { loggedIn: true, scenario: 'image', stalls: 0, account: 'Conta do Google: Test Person (test@example.com)' }); sites.state.prompts.length = 0; },
    stop: async () => { await session.close(); browser.kill(); sites.close(); },
  };
}
