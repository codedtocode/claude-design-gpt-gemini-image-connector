import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Tunnel } from '../src/tunnel.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parts = (over) => ({ port: 1, instance: 'me', stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cdi-')), log: () => {}, ...over });
async function serve(answer) {
  const s = http.createServer((q, r) => r.end(answer()));
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${s.address().port}`, stop: () => { s.closeAllConnections(); s.close(); } };
}

test('only an address that leads to this very server counts', async () => {
  const mine = await serve(() => 'me');
  const other = await serve(() => 'someone else');
  const t = new Tunnel(parts({ settings: { mode: 'none' } }));
  assert.deepEqual([await t.reaches(mine.url), await t.reaches(other.url), await t.reaches('http://127.0.0.1:9')], [true, false, false]);
  mine.stop(); other.stop();
});

test('a working address is kept, without starting anything', async () => {
  const mine = await serve(() => 'me');
  const t = new Tunnel(parts({ settings: { mode: 'command', url: mine.url, command: ['this-program-does-not-exist'] } }));
  assert.equal(await t.open(), mine.url);
  mine.stop();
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

test('notices a dead address and opens a new one', async () => {
  let alive = true;
  const first = await serve(() => (alive ? 'me' : 'gone'));
  const second = await serve(() => 'me');
  const t = new Tunnel(parts({ settings: { mode: 'quick' } }));
  t.open = async () => (alive ? first.url : second.url);
  const changes = [];
  const stop = t.watch((url) => changes.push(url), { every: 30 });
  await sleep(200);
  assert.deepEqual(changes, []);
  alive = false;
  await sleep(400);
  assert.deepEqual(changes, [second.url]);
  stop(); first.stop(); second.stop();
});
