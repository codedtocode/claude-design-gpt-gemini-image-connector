// Edge runs the pages of background windows at the lowest Windows priority. When other programs use the whole
// processor, such a page gets no time at all and seems frozen. While an image is being made, the process that shows
// OUR page is kept at normal priority. Other pages are left alone.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MB = 1024 * 1024;
const MARK = 313; // an unusual amount, so no other page is likely to grow by it at the same moment
const { PRIORITY_LOW, PRIORITY_NORMAL } = os.constants.priority;

/**
 * @param {string} url page of our site to load for this; the work can open another one afterwards
 * @returns {Promise<() => void>} call it when the work is done: the process goes back to the priority the browser chose
 */
export async function keepResponsive(tab, url, { log = () => {}, list = privateMemory, priority = os, every = 500 } = {}) {
  if (process.platform !== 'win32') return () => {};
  let pid = null;
  try {
    pid = await processOf(tab, url, list);
  } catch (err) {
    log(`priority: ${err.message}`);
  }
  if (!pid) return () => {}; // not sure which process it is: touch nothing
  const set = (from, to) => {
    try {
      if (priority.getPriority(pid) === from) priority.setPriority(pid, to);
    } catch { clearInterval(timer); } // the process is gone
  };
  const timer = setInterval(() => set(PRIORITY_LOW, PRIORITY_NORMAL), every); // the browser lowers it again on every page load
  timer.unref();
  set(PRIORITY_LOW, PRIORITY_NORMAL);
  return () => { clearInterval(timer); set(PRIORITY_NORMAL, PRIORITY_LOW); };
}

/**
 * The page reserves memory for a moment, without using it, and its process is the only one that grows by so much.
 * The page is loaded first, because the browser gives a page normal priority only while it loads: a starved page may not answer for minutes.
 */
async function processOf(tab, url, list) {
  const before = await list();
  const { errorText } = await tab.cdp('Page.navigate', { url });
  if (errorText) throw new Error(errorText);
  await tab.evaluate((bytes) => { window.__cdiMark = new ArrayBuffer(bytes); return true; }, MARK * MB);
  const after = await list();
  tab.evaluate(() => delete window.__cdiMark).catch(() => {}); // not awaited: it may have to wait for the new priority. The next page load frees it too
  const growth = ([id, size]) => size - (before.get(id) ?? 0); // the page may have moved to a new process
  const grown = [...after].filter((p) => growth(p) > (MARK - 15) * MB && growth(p) < (MARK + 600) * MB); // loading the page takes memory as well
  return grown.length === 1 ? grown[0][0] : null;
}

/** Private memory of every browser process, by process id. */
async function privateMemory() {
  const { stdout } = await run('powershell', ['-NoProfile', '-Command',
    // "exit 0": PowerShell reports a failure when one of the two is not running
    'Get-Process msedge,chrome -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.PrivateMemorySize64)" }; exit 0'], { windowsHide: true, timeout: 60_000 });
  return new Map(stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => l.split(' ').map(Number)));
}
