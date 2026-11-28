// End-to-end test (v0.9.2), real Chromium + unpacked Chrome build, no receiver:
//   A. the chosen folder survives a browser restart (persistent profile): same name, still Local/folder mode,
//      no onboarding, no permission request when the popup opens
//   B. the folder is deleted / moved: a clear message, no permission loop, "Choose folder" (opens Options),
//      clips wait in the queue, picking a folder again files them
//   C. "Always show the floating reader button": present on desktop, comes back when a page script removes it,
//      survives a replaced <body>, page CSS that hides everything, SPA navigation, a selection toolbar, and
//      is switched on live in a tab that was already open
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e10.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = path.join(process.argv[2] || '/workspace/shots', 'v092');
const SPORT = 8776;
const log = (...a) => console.log('[e2e10]', ...a);
const results = { checks: [] };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(120); } };
const shot = (n) => path.join(SHOTS, n + '.png');
fs.mkdirSync(SHOTS, { recursive: true });

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(path.join(ROOT, 'scripts', 'e2e-site', 'article.html')).pipe(res);
}).listen(SPORT, '127.0.0.1');
const PAGE = `http://127.0.0.1:${SPORT}/article.html`;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl10-profile-'));

let ctx, sw, extId;
const EXTURL = (p) => `chrome-extension://${extId}/${p}`;
// count requestPermission() calls in every extension page: the popup must not fire it on open
const COUNT_RP = () => {
  const p = globalThis.FileSystemHandle && FileSystemHandle.prototype;
  if (!p || p.__counted) return;
  const orig = p.requestPermission; p.__counted = true;
  p.requestPermission = function (...a) { window.__rp = (window.__rp || 0) + 1; return orig.apply(this, a); };
};
async function launch() {
  ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 1100, height: 800 }, colorScheme: 'dark',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  await ctx.addInitScript(COUNT_RP);
  [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  extId = new URL(sw.url()).host;
}
const getSettings = () => sw.evaluate(async () => ({ ...OCL_DEFAULTS, ...((await chrome.storage.local.get('settings')).settings || {}) }));
const setSettings = (patch) => sw.evaluate(async (p) => { await oclSaveSettings(p); await chrome.storage.local.remove('templates'); }, patch);
const tabIdFor = (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
async function openPopup(tabId, w = 400) {
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: w, height: 680 });
  await pop.goto(EXTURL(`popup/popup.html?tab=${tabId}`));
  await pop.waitForFunction(() => { const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value; }, null, { timeout: 20000 });
  return pop;
}

let page = null;
const ONLY_FAB = !!process.env.ONLY_FAB;     // run against an older build to see section C fail
if (ONLY_FAB) await launch();
else {
// =========================================================== A. restart
await launch();
const onb = await waitFor(() => ctx.pages().find(p => p.url().includes('/onboarding/onboarding.html')), 'onboarding on first install', 10000);
await onb.waitForSelector('#pick:not([hidden])');
await onb.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const d = await root.getDirectoryHandle('myorg', { create: true });
  window.showDirectoryPicker = async () => d;       // the native picker cannot be driven headless
});
await onb.click('#pick');
await onb.waitForSelector('#done:not([hidden])');
let st = await sw.evaluate(() => oclLocalState());
expect(st.writer === 'folder' && st.folder === 'myorg' && st.permission === 'granted' && !st.issue, 'before the restart: folder “myorg” is connected');
expect(await sw.evaluate(async () => (await chrome.storage.local.get('local:folderName'))['local:folderName']) === 'myorg', 'the folder name is stored next to the handle');
const settingsBefore = await getSettings();
await ctx.close();
await sleep(500);

await launch();     // same profile: a browser restart
await sleep(1500);
expect(!ctx.pages().some(p => p.url().includes('/onboarding/onboarding.html')), 'after the restart: the welcome page does not come back');
const settingsAfter = await getSettings();
expect(settingsAfter.mode === 'local' && settingsAfter.localWriter === 'auto' && JSON.stringify(settingsAfter) === JSON.stringify(settingsBefore), 'after the restart: settings are exactly as before (nothing reset to defaults)');
st = await sw.evaluate(() => oclLocalState());
expect(st.writer === 'folder' && st.folder === 'myorg' && !st.issue, 'after the restart: the service worker still has the folder “myorg” (not the Downloads default)');
page = await ctx.newPage();
await page.goto(PAGE);
const tab = await tabIdFor(page);
let pop = await openPopup(tab);
await waitFor(async () => /writing to the folder “myorg”/.test(await pop.textContent('#connText')) || (await pop.isHidden('#conn')), 'popup shows the remembered folder');
expect(!/Downloads\/org-clips/.test(await pop.textContent('#connText')), 'popup: not the Downloads default');
expect(await pop.evaluate(() => (window.__rp || 0)) === 0, 'popup open: requestPermission was NOT called (no prompt on open)');
const opt = await ctx.newPage();
await opt.goto(EXTURL('options/options.html'));
await opt.waitForFunction(() => document.getElementById('folderName').textContent !== 'none');
expect(await opt.textContent('#folderName') === 'myorg', 'Options: the folder name is remembered after the restart');
await pop.close();

// =========================================================== B. the folder is gone
await opt.evaluate(async () => { const r = await navigator.storage.getDirectory(); await r.removeEntry('myorg', { recursive: true }); });
st = await sw.evaluate(() => oclLocalState());
expect(st.issue === 'missing' && st.folder === 'myorg' && st.writer === 'folder' && st.permission === 'none', 'a deleted folder is detected: issue “missing”, still the folder writer (no silent Downloads)');
pop = await openPopup(tab);
await waitFor(async () => /no longer exists or was moved/.test(await pop.textContent('#connText')), 'popup says the folder no longer exists');
expect(await pop.isVisible('#chooseFolder') && await pop.isHidden('#reconnect'), 'popup: “Choose folder” is offered, no “Reconnect folder”');
expect(await pop.evaluate(() => (window.__rp || 0)) === 0, 'popup open with a missing folder: no permission request');
await pop.screenshot({ path: shot('popup-folder-missing') });
const mpop = await openPopup(tab, 412);
await mpop.screenshot({ path: shot('phone-popup-folder-missing') });
await mpop.close();
// clip anyway: it waits in the queue, with the clear message, and no permission request
await pop.fill('#title', 'Kept while the folder is gone');
await pop.click('#clip');
await pop.waitForFunction(() => /queue|no longer exists/i.test(document.getElementById('msg').textContent), null, { timeout: 15000 });
const m = await pop.textContent('#msg');
expect(/no longer exists or was moved/.test(m), 'clip with a missing folder: the message says why: ' + m.slice(0, 80));
const q = await sw.evaluate(async () => (await chrome.storage.local.get('queue:index'))['queue:index'] || []);
expect(q.length === 1, 'the clip waits in the queue');
expect(await pop.evaluate(() => (window.__rp || 0)) === 0, 'clicking Clip with a missing folder does not ask for permission');
// Options shows it too
await opt.reload();
await opt.waitForFunction(() => /no longer exists or was moved/.test(document.getElementById('folderState').textContent));
expect(await opt.isHidden('#reconnectFolder') && await opt.isVisible('#pickFolder'), 'Options: Choose folder, no Reconnect');
await opt.locator('#folderBox').screenshot({ path: shot('options-folder-missing') });
// popup → Choose folder opens Options at the Local section
const before = ctx.pages().length;
const [optTab] = await Promise.all([ctx.waitForEvent('page'), pop.click('#chooseFolder')]);
await optTab.waitForLoadState();
expect(/options\/options\.html#localSection/.test(optTab.url()), 'Choose folder opens Options at the Local mode section');
await optTab.close();
// pick another folder: the issue clears and the waiting clip is filed
await opt.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const d = await root.getDirectoryHandle('neworg', { create: true });
  window.showDirectoryPicker = async () => d;
});
await opt.click('#pickFolder');
await opt.waitForFunction(() => document.getElementById('folderName').textContent === 'neworg');
await waitFor(async () => (await sw.evaluate(async () => (await chrome.storage.local.get('queue:index'))['queue:index'] || [])).length === 0, 'the queue empties after the new folder is chosen', 20000);
const filed = await sw.evaluate(async () => {
  const out = {};
  const walk = async (d, rel) => { for await (const [n, h] of d.entries()) { if (h.kind === 'directory') await walk(h, rel + n + '/'); else out[rel + n] = await (await h.getFile()).text(); } };
  await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('neworg'), '');
  return out;
});
expect(Object.values(filed).some(t => /Kept while the folder is gone/.test(t)), 'the waiting clip was filed into the newly chosen folder');
st = await sw.evaluate(() => oclLocalState());
expect(!st.issue && st.folder === 'neworg' && st.permission === 'granted', 'state is healthy again');
await pop.close(); await opt.close();

}

// =========================================================== C. the floating button, always on
await setSettings({ reader: { ...((await getSettings()).reader || {}), fab: 'auto' } });
if (page) await page.close();     // tabIdFor() finds a tab by URL: keep one tab on this URL
const fp = await ctx.newPage();
await fp.goto(PAGE);
const ftab = await tabIdFor(fp);
const R = (fn, arg) => sw.evaluate(async ([id, src, a]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('a', 'return (' + src + ')(a)'), args: [a === undefined ? null : a] });
  return r.result;
}, [ftab, fn.toString(), arg]);
await sleep(800);
expect(await R(() => !window.__orgClipperReader.state().fab), 'desktop, “auto”: no floating button (as designed)');
await setSettings({ reader: { ...((await getSettings()).reader || {}), fab: 'on' } });
await waitFor(() => R(() => window.__orgClipperReader.state().fab), 'the button appears LIVE in a tab that was already open (no reload)');
const present = () => R(() => {
  const r = window.__orgClipperReader._touchRects().fab;
  if (!r || r.width < 44) return false;
  const hit = document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return hit.some(e => e.localName === 'org-clipper-ui');
});
expect(await present(), 'the button is on screen and hit-testable');
expect(await R(() => document.querySelector('org-clipper-ui').parentNode === document.documentElement), 'the host sits under <html>, outside <body>');
// 1. a page script removes it
await fp.evaluate(() => document.querySelector('org-clipper-ui').remove());
await waitFor(() => present(), 'removed by the page: the button is put back', 6000);
// 2. SPA re-render replaces the whole body
await fp.evaluate(() => { const b = document.createElement('body'); b.innerHTML = '<p>new view</p>'; document.body.replaceWith(b); history.pushState({}, '', '/next'); });
await sleep(400);
expect(await present(), 'the body is replaced by a SPA and the URL changes: the button is still there');
// 3. hostile page CSS
await fp.evaluate(() => { const s = document.createElement('style'); s.textContent = 'org-clipper-ui{display:none!important;visibility:hidden!important;opacity:0!important} body>*{display:none!important} html *{visibility:hidden!important}'; document.head.appendChild(s); });
await waitFor(() => present(), 'page CSS tries to hide it with !important: still visible', 6000);
await fp.evaluate(() => document.querySelectorAll('style').forEach(x => x.remove()));
// 4. selection toolbar comes and goes (desktop: the toolbar is opt-in)
await setSettings({ reader: { ...((await getSettings()).reader || {}), fab: 'on', toolbar: 'on' } });
await fp.evaluate(() => { document.body.innerHTML = '<article><p id="p">Select this sentence to open the toolbar.</p></article>'; });
await sleep(300);
await fp.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('p')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
await waitFor(() => R(() => window.__orgClipperReader.state().toolbar), 'selecting text opens the toolbar', 5000);
await fp.evaluate(() => { getSelection().removeAllRanges(); });
await waitFor(() => present(), 'after the selection ends the floating button is back', 5000);
// 5. back-forward cache style restore + tab switch events
await fp.evaluate(() => { document.querySelector('org-clipper-ui').remove(); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
await waitFor(() => present(), 'pageshow (restore) re-attaches the button', 4000);
await fp.screenshot({ path: shot('desktop-fab-always') });
// 6. the background can inject into open tabs without duplicating the button
await sw.evaluate(() => oclInjectReaderEverywhere());
await sleep(500);
expect(await fp.evaluate(() => document.querySelectorAll('org-clipper-ui').length) === 1, 'injecting into open tabs does not add a second button');
// switching it off removes it again
await setSettings({ reader: { ...((await getSettings()).reader || {}), fab: 'off' } });
await waitFor(() => R(() => !window.__orgClipperReader.state().fab), 'fab off hides it live', 5000);

log(`PASS ${results.checks.length} checks; shots in ${SHOTS}`);
fs.writeFileSync(path.join(SHOTS, 'e2e10-results.json'), JSON.stringify(results, null, 1));
await ctx.close();
site.close();
process.exit(0);
