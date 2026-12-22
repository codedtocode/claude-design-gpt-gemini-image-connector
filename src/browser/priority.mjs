// Edge runs the pages of background windows at the lowest Windows priority. When other programs use the whole
// processor, such a page gets no time at all and seems frozen. While an image is being made, the process that shows
// OUR page is kept at normal priority. Other pages are left alone.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MB = 1024 * 1024;
const MARK = 313; // more than any other page is likely to grow within these few seconds
const { PRIORITY_LOW, PRIORITY_NORMAL } = os.constants.priority;

/**
 * Finds the process that shows a NEW window of ours: while its first page loads, that page reserves memory without using
 * it, and only its process grows by so much. (An open page would not do: loading another one frees memory. And it may
 * not even answer, because the browser gives background pages normal priority only while they load.)
 * @returns {Promise<number|null>} null when it is not clear which one it is
 */
export async function findProcess(tab, url, { list = privateMemory } = {}) {
  if (process.platform !== 'win32') return null;
  const before = await list();
  const { errorText } = await tab.cdp('Page.navigate', { url });
  if (errorText) throw new Error(errorText);
  await tab.evaluate((bytes) => { window.__cdiMark = new ArrayBuffer(bytes); return true; }, MARK * MB);
  const after = await list();
  tab.evaluate(() => delete window.__cdiMark).catch(() => {}); // not awaited: the page may be slow until its priority is raised. The next page load frees it too
  const growth = ([id, size]) => size - (before.get(id) ?? 0);
  const grown = [...after].filter((p) => growth(p) > (MARK - 15) * MB && growth(p) < (MARK + 900) * MB); // the page itself takes memory as well
  return grown.length === 1 ? grown[0][0] : null;
}

/** @returns {(() => void)|null} call it when the work is done, to put the priority back; null when the process is gone */
export function holdPriority(pid, { priority = os, every = 500 } = {}) {
  let timer = null;
  const set = (from, to) => {
    try {
      if (priority.getPriority(pid) === from) priority.setPriority(pid, to);
      return true;
    } catch {
      clearInterval(timer);
      return false;
    }
  };
  if (!set(PRIORITY_LOW, PRIORITY_NORMAL)) return null;
  timer = setInterval(() => set(PRIORITY_LOW, PRIORITY_NORMAL), every); // the browser lowers it again after every page load
  timer.unref();
  return () => { clearInterval(timer); set(PRIORITY_NORMAL, PRIORITY_LOW); };
}

/** Private memory of every browser process, by process id. */
async function privateMemory() {
  // "exit 0": PowerShell reports a failure when one of the two browsers is not running
  const { stdout } = await run('powershell', ['-NoProfile', '-Command',
    'Get-Process msedge,chrome -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.PrivateMemorySize64)" }; exit 0'], { windowsHide: true, timeout: 60_000 });
  return new Map(stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => l.split(' ').map(Number)));
}
