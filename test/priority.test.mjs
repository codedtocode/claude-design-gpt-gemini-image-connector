import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepResponsive } from '../src/browser/priority.mjs';

const MB = 1024 * 1024;
const [LOW, NORMAL] = [19, 0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Three browser processes; the page lives in process 2 and grows while it holds its mark. */
function browser({ alsoGrows = [] } = {}) {
  const levels = new Map([[1, LOW], [2, LOW], [3, NORMAL]]);
  let mark = 0;
  return {
    levels,
    tab: { cdp: async () => ({}), evaluate: async (fn, bytes) => { mark = bytes ?? 0; return true; } },
    options: {
      every: 10,
      list: async () => new Map([...levels.keys()].map((id) => [id, 100 * MB * id + (id === 2 || alsoGrows.includes(id) ? mark : 0)])),
      priority: { getPriority: (id) => levels.get(id), setPriority: (id, v) => { levels.set(id, v); } },
    },
    held: () => mark > 0,
  };
}

test('only the process of our own page is raised, kept up and put back', { skip: process.platform !== 'win32' }, async () => {
  const b = browser();
  const release = await keepResponsive(b.tab, 'https://site.test/', b.options);
  assert.deepEqual([...b.levels.values()], [LOW, NORMAL, NORMAL]);
  assert.equal(b.held(), false, 'the memory is given back');
  b.levels.set(2, LOW); // the browser lowers it on a page load
  await sleep(60);
  assert.equal(b.levels.get(2), NORMAL);
  release();
  assert.deepEqual([...b.levels.values()], [LOW, LOW, NORMAL]);
  await sleep(40);
  assert.equal(b.levels.get(2), LOW, 'left alone after the work');
});

test('nothing is touched when it is not clear which process is ours', { skip: process.platform !== 'win32' }, async () => {
  const b = browser({ alsoGrows: [1] });
  (await keepResponsive(b.tab, 'https://site.test/', b.options))();
  const lines = [];
  (await keepResponsive(b.tab, 'https://site.test/', { ...b.options, list: async () => { throw new Error('no list'); }, log: (l) => lines.push(l) }))();
  assert.deepEqual([...b.levels.values()], [LOW, LOW, NORMAL]);
  assert.deepEqual(lines, ['priority: no list']);
});
