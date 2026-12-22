import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findProcess, holdPriority } from '../src/browser/priority.mjs';

const MB = 1024 * 1024;
const [LOW, NORMAL] = [19, 0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const win = { skip: process.platform !== 'win32' };

/** Our new window's process 2 starts small and grows with its page and the mark. */
const memory = (grow) => { let call = 0; return async () => (call++ ? new Map(Object.entries(grow).map(([id, mb]) => [Number(id), mb * MB])) : new Map([[1, 900 * MB], [2, 30 * MB], [3, 400 * MB]])); };
const tab = { cdp: async () => ({}), evaluate: async () => true };
const find = (grow) => findProcess(tab, 'https://site.test/', { list: memory(grow) });

test('recognizes the process of our new window, also when it moves to another process', win, async () => {
  assert.equal(await find({ 1: 950, 2: 520, 3: 380 }), 2);
  assert.equal(await find({ 1: 950, 3: 400, 7: 480 }), 7);
});

test('says so when it is not clear which process is ours', win, async () => {
  assert.equal(await find({ 1: 1300, 2: 520, 3: 400 }), null);
  assert.equal(await find({ 1: 950, 2: 90, 3: 400 }), null);
  await assert.rejects(findProcess({ ...tab, cdp: async () => ({ errorText: 'offline' }) }, 'https://site.test/', { list: memory({}) }), /offline/);
});

test('only that process is raised, kept up and put back', async () => {
  const levels = new Map([[1, LOW], [2, LOW], [3, NORMAL]]);
  const priority = { getPriority: (id) => { if (!levels.has(id)) throw new Error('gone'); return levels.get(id); }, setPriority: (id, v) => { levels.set(id, v); } };
  const release = holdPriority(2, { priority, every: 10 });
  assert.deepEqual([...levels.values()], [LOW, NORMAL, NORMAL]);
  levels.set(2, LOW); // the browser lowers it after a page load
  await sleep(60);
  assert.equal(levels.get(2), NORMAL);
  release();
  await sleep(40);
  assert.deepEqual([...levels.values()], [LOW, LOW, NORMAL]);
  assert.equal(holdPriority(99, { priority }), null);
});
