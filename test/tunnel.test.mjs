import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Tunnel } from '../src/tunnel.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parts = (over) => ({ port: 1, instance: 'me', stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-')), log: () => {}, ...over });
/** Closed after the test, also when it fails: an open server would keep this file running forever. */
async function serve(t, answer) {
  const s = http.createServer((q, r) => r.end(answer()));
  t.after(() => { s.closeAllConnections(); s.close(); });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${s.address().port}` };
}

test('only an address that leads to this very server counts', async (t) => {
  const mine = await serve(t, () => 'me');
  const other = await serve(t, () => 'someone else');
  const tunnel = new Tunnel(parts({ settings: { mode: 'none' } }));
  assert.deepEqual([await tunnel.reaches(mine.url), await tunnel.reaches(other.url), await tunnel.reaches('http://127.0.0.1:9')], [true, false, false]);
});

test('a working address is kept, without starting anything', async (t) => {
  const mine = await serve(t, () => 'me');
  const tunnel = new Tunnel(parts({ settings: { mode: 'command', url: mine.url, command: ['this-program-does-not-exist'] } }));
  assert.equal(await tunnel.open(), mine.url);
});

test('a tunnel program that fails is reported', async () => {
  const t = new Tunnel(parts({ settings: { mode: 'command', url: 'http://127.0.0.1:9', command: ['this-program-does-not-exist'] } }));
  await assert.rejects(t.open(), /did not come up.*ENOENT/);
});

test('ngrok: passes on the settings and never shows the token', async () => {
  const calls = [];
  const ngrok = { forward: async (o) => { calls.push(o); throw new Error(`bad token ${o.authtoken}`); } };
  const t = new Tunnel(parts({ settings: { mode: 'ngrok', domain: 'my-name.ngrok-free.app', authtoken: 'secret-token-1234567890' }, ngrok }));
  await assert.rejects(t.open(), (err) => /bad token <token>/.test(err.message));
  assert.deepEqual(calls, [{ addr: 1, authtoken: 'secret-token-1234567890', domain: 'my-name.ngrok-free.app' }]);
});

test('notices a dead address and opens a new one', async (t) => {
  let alive = true;
  const first = await serve(t, () => (alive ? 'me' : 'gone'));
  const second = await serve(t, () => 'me');
  const tunnel = new Tunnel(parts({ settings: { mode: 'quick' } }));
  tunnel.open = async () => (alive ? first.url : second.url);
  const changes = [];
  t.after(tunnel.watch((url) => changes.push(url), { every: 30 }));
  await sleep(200);
  assert.deepEqual(changes, []);
  alive = false;
  for (let i = 0; i < 200 && !changes.length; i++) await sleep(50); // a busy computer needs longer
  assert.deepEqual(changes, [second.url]);
});
