// End-to-end test (v0.5, offline queue): real Chromium + unpacked Chrome build + live Doom Emacs.
// An isolated receiver (own port, token and state dir) sits behind scripts/lossy_proxy.py:
//   receiver stopped -> clips (selection, full page, link via the popup; link via the leader key;
//   selection via the phone toolbar) are queued, badge/lists show them -> receiver started ->
//   delivered exactly once, in order -> LOST RESPONSE: filed but the answer dropped -> the retry
//   is a duplicate (receiver ledger) -> same with the ledger wiped (Emacs' own clip-id memory).
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e5.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = process.argv[2] || '/workspace/shots';
const shot = (n) => path.join(SHOTS, 'clipper5-' + n + '.png');
const ORG = path.join(os.homedir(), 'org');
const RPORT = 14591, PPORT = 14592;
const log = (...a) => console.log('[e2e5]', ...a);
const results = { checks: [] };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const readClips = () => { try { return fs.readFileSync(path.join(ORG, 'clips.org'), 'utf8'); } catch (_) { return ''; } };
const count = (s, needle) => s.split(needle).length - 1;

// ---- isolated receiver + proxy
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl5-'));
const tokenFile = path.join(tmp, 'token');
fs.writeFileSync(tokenFile, 'e2e5-token-' + Math.random().toString(36).slice(2) + '\n', { mode: 0o600 });
const TOKEN = fs.readFileSync(tokenFile, 'utf8').trim();
const stateDir = path.join(tmp, 'state');
let receiver = null;
async function startReceiver() {
  receiver = spawn('python3', [path.join(ROOT, 'server/org_clipper_server.py'), '--port', String(RPORT), '--token-file', tokenFile,
    '--elisp', path.join(ROOT, 'emacs/org-clipper.el'), '--spool', path.join(stateDir, 'org-clipper/spool'), '-v'],
  { env: { ...process.env, XDG_STATE_HOME: stateDir }, stdio: ['ignore', 'ignore', fs.openSync(path.join(tmp, 'receiver.log'), 'a')] });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${RPORT}/health`); if (r.ok) return; } catch (_) { /* not yet */ }
    await sleep(100);
  }
  throw new Error('receiver did not start');
}
async function stopReceiver() { if (receiver) { receiver.kill('SIGTERM'); await new Promise(r => receiver.once('exit', r)); receiver = null; } }
const proxy = spawn('python3', [path.join(ROOT, 'scripts/lossy_proxy.py'), String(PPORT), String(RPORT)], { stdio: 'ignore' });
process.on('exit', () => { try { proxy.kill(); } catch (_) {} try { if (receiver) receiver.kill(); } catch (_) {} });
const ctl = async (q) => (await fetch(`http://127.0.0.1:${PPORT}/__ctl?${q}`)).json();
const ledgerFile = path.join(stateDir, 'org-clipper/clip-ids.json');

const site = http.createServer((req, res) => {
  const f = path.join(ROOT, 'scripts', 'e2e-site', path.basename(req.url.split('?')[0]) || 'article.html');
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(f).pipe(res);
}).listen(8768, '127.0.0.1');
const PAGE = 'http://127.0.0.1:8768/article.html';

execFileSync(path.join(ROOT, 'scripts/reset-e2e-org.sh'), { encoding: 'utf8' });
fs.mkdirSync(SHOTS, { recursive: true });
await sleep(300);
await new Promise(r => setTimeout(r, 200));
await startReceiver();

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl5-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 820 }, colorScheme: 'dark',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
await sw.evaluate(async ([url, token]) => { await chrome.storage.local.set({ settings: { ...OCL_DEFAULTS, serverUrl: url, token } }); }, [`http://127.0.0.1:${PPORT}`, TOKEN]);
for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();

const tabIdFor = async (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
const inContent = (tabId, fn) => sw.evaluate(async ([id, src]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('return (' + src + ')()') });
  return r.result;
}, [tabId, fn.toString()]);
const queue = () => sw.evaluate(async () => ((await chrome.storage.local.get('queue:index'))['queue:index'] || []).map(x => ({ title: x.title, kind: x.kind, state: x.state, attempts: x.attempts, id: x.id })));
const badge = () => sw.evaluate(() => chrome.action.getBadgeText({}));
async function select(page, text) {
  await page.evaluate((t) => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(t);
      if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length); getSelection().removeAllRanges(); getSelection().addRange(r); return; }
    }
    throw new Error('not found ' + t);
  }, text);
}
async function openPopup(tabId) {
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: 400, height: 760 });
  await pop.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tabId}`);
  await pop.waitForFunction(() => { const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value; }, null, { timeout: 20000 });
  return pop;
}
const waitMsg = (pop) => pop.waitForFunction(() => /msg (ok|err|warn)/.test(document.getElementById('msg').className), null, { timeout: 60000 })
  .then(async () => ({ cls: await pop.getAttribute('#msg', 'class'), text: await pop.textContent('#msg') }));
async function popupClip(tabId, title, content) {
  const pop = await openPopup(tabId);
  await pop.selectOption('#template', 'wa');
  await pop.check(`input[name=content][value=${content}]`, { force: true });
  await pop.fill('#title', title);
  await pop.click('#clip');
  const m = await waitMsg(pop);
  return { pop, ...m };
}
const waitFor = async (fn, what, ms = 30000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(200); } };

const page = await ctx.newPage();
await page.goto(PAGE);
await page.waitForTimeout(800);
const tab = await tabIdFor(page);

// ------------------------------------------------- 0. warm-up: a normal clip works through the queue code path
{
  await select(page, 'Emacs users live on the keyboard.');
  const r = await popupClip(tab, 'E2E5 warmup', 'selection');
  expect(/^Clipped/.test(r.text) && /msg ok/.test(r.cls), 'receiver up: a clip is filed at once, message unchanged: ' + r.text);
  expect(count(readClips(), 'E2E5 warmup') === 1, 'warm-up clip is in clips.org once');
  expect((await queue()).length === 0 && (await badge()) === '', 'nothing queued, no badge');
  await r.pop.close();
}

// ------------------------------------------------- 1. receiver stopped: clips are queued
await stopReceiver();
log('receiver stopped');
const titles = ['E2E5 one selection', 'E2E5 two full page', 'E2E5 three link'];
const kinds = ['selection', 'full', 'none'];
for (let i = 0; i < 3; i++) {
  if (kinds[i] === 'selection') await select(page, 'The leader key opens a small menu of single keys');
  const r = await popupClip(tab, titles[i], kinds[i]);
  expect(/msg warn/.test(r.cls) && /Saved to the queue/.test(r.text), `popup ${kinds[i]} clip while the receiver is down is queued: ${r.text.slice(0, 90)}`);
  if (i === 2) {
    await r.pop.screenshot({ path: shot('popup-queued') });
    expect(await r.pop.isVisible('#queueBox') && /3 clips waiting/.test(await r.pop.textContent('#queueText')), 'popup shows "3 clips waiting"');
  }
  await r.pop.close();
}
expect((await badge()) === '3', 'toolbar badge shows 3');
// leader key: Alt+Shift+Space then l (link only)
await page.bringToFront();
await page.evaluate(() => { document.title = 'E2E5 four leader'; });
await page.keyboard.press('Alt+Shift+Space');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL.keys().wkMode)) === 'menu', 'leader menu');
await page.keyboard.press('l');
const toast = await waitFor(async () => { const t = await inContent(tab, () => window.__orgClipperHL._toast()); return t && /Queued/.test(t.text) ? t : null; }, 'queued toast');
expect(/warn/.test(toast.kind) && /Queued \(4 waiting\)/.test(toast.text), 'leader key clip: toast says queued (4 waiting): ' + toast.text);
await page.screenshot({ path: shot('leader-queued-toast') });
expect((await badge()) === '4', 'badge shows 4');

// phone toolbar clip (touch emulation)
const mob = await ctx.newPage();
const cdp = await ctx.newCDPSession(mob);
await mob.setViewportSize({ width: 412, height: 860 });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cdp.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0' });
const tap = async (x, y) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
await mob.goto(PAGE + '?phone=1');
await mob.waitForTimeout(1200);
await mob.evaluate(() => { document.title = 'E2E5 five phone'; });
const mtab = await tabIdFor(mob);
await select(mob, 'Most people have three or four capture templates');
await mob.waitForTimeout(700);
let tr = await inContent(mtab, () => window.__orgClipperReader._touchRects());
const clipBtn = tr.toolbar.find(b => b.id === 'clip');
expect(!!clipBtn && clipBtn.rect.width >= 44 && clipBtn.rect.height >= 44, 'phone: Clip button on the touch toolbar (≥ 44 px)');
await tap(clipBtn.rect.x + 22, clipBtn.rect.y + 22);
await waitFor(async () => (await queue()).length === 5, 'phone clip queued');
await mob.waitForTimeout(500);
await mob.evaluate(() => getSelection().removeAllRanges());
tr = await waitFor(async () => { const r = await inContent(mtab, () => window.__orgClipperReader._touchRects()); return r.queueChip ? r : null; }, 'phone queue chip');
expect(tr.queueChip.text === '⏳ 5' && tr.queueChip.width >= 44 && tr.queueChip.height >= 44, 'phone: "⏳ 5" chip (≥ 44 px) shows the queue count');
await mob.screenshot({ path: shot('mobile-queue-chip') });

let q = await queue();
expect(q.map(x => x.title).join('|') === ['E2E5 one selection', 'E2E5 two full page', 'E2E5 three link', 'E2E5 four leader', 'E2E5 five phone'].join('|'), 'queue holds the 5 clips in the order they were made');
expect(JSON.stringify(q.map(x => x.kind)) === JSON.stringify(['selection', 'full page', 'link', 'link', 'selection']), 'kinds: selection, full page, link, link, selection: ' + q.map(x => x.kind));
expect(count(readClips(), 'E2E5 one selection') === 0, 'nothing was filed while the receiver was down');

// ------------------------------------------------- 2. UI: leader q overlay, popup retry/discard
await page.bringToFront();
await page.keyboard.press('Alt+Shift+Space');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL.keys().wkMode)) === 'menu', 'leader menu');
await page.keyboard.press('q');
const panel = await waitFor(async () => { const p = await inContent(tab, () => window.__orgClipperHL._panel()); return p && p.items.length === 5 ? p : null; }, 'leader queue overlay');
expect(/Offline queue/.test(panel.text) && panel.items[0] === 'E2E5 one selection', 'leader q: overlay lists the 5 queued clips');
await page.screenshot({ path: shot('leader-queue') });
await page.keyboard.press('Escape');
{
  const pop = await openPopup(tab);
  const before = (await queue())[0].attempts;
  await pop.click('#queueRetry');                           // receiver still down: stays queued, backoff grows
  await waitFor(async () => (await queue())[0].attempts > before, 'the head clip\'s attempt counter grows');
  expect((await queue()).length === 5, '"Retry now" with the receiver down keeps all 5 queued');
  await pop.click('#queueReview');
  await pop.screenshot({ path: shot('popup-queue-list') });
  await select(page, 'The page itself may have its own shortcuts');
  await pop.close();
  const r = await popupClip(tab, 'E2E5 six discard me', 'selection');
  const pop2 = r.pop;
  await pop2.click('#queueReview');
  await pop2.waitForFunction(() => document.querySelectorAll('#queueList li').length === 6);
  const li = pop2.locator('#queueList li', { hasText: 'E2E5 six discard me' });
  await li.locator('button', { hasText: 'Discard' }).click();
  await waitFor(async () => (await queue()).length === 5, 'discard');
  expect(!(await queue()).some(x => /six/.test(x.title)) && (await badge()) === '5', 'popup Discard removes one clip (badge back to 5)');
  await pop2.close();
}

// ------------------------------------------------- 3. phone: the chip opens the list, touch Retry works (receiver still down)
tr = await inContent(mtab, () => window.__orgClipperReader._touchRects());
await tap(tr.queueChip.x + 20, tr.queueChip.y + 20);          // phone: chip opens the queue list
await waitFor(async () => { const p = await inContent(mtab, () => window.__orgClipperHL._panel()); return p && p.items.length === 5 ? p : null; }, 'phone queue panel');
await mob.waitForTimeout(800);
await mob.screenshot({ path: shot('mobile-queue-panel') });
const mp2 = await inContent(mtab, () => window.__orgClipperHL._panel());
const retry1 = mp2.buttons.filter(b => b.text === 'Retry')[0];
expect(retry1.rect.width >= 44 && retry1.rect.height >= 44, 'phone: Retry/Discard buttons in the queue panel are ≥ 44 px');
{
  const before = (await queue())[0].attempts;
  await tap(retry1.rect.x + 20, retry1.rect.y + 20);
  await waitFor(async () => (await queue())[0].attempts > before, 'touch Retry reached the queue (receiver down: one more failed attempt)');
  expect((await queue()).length === 5, 'phone: tapping Retry with the receiver down keeps all 5 queued');
  const cb = (await inContent(mtab, () => window.__orgClipperHL._panel())).buttons.find(b => b.text === '✕');
  await tap(cb.rect.x + 20, cb.rect.y + 20);
  await waitFor(async () => !(await inContent(mtab, () => window.__orgClipperHL._panel())), 'phone panel closed with the ✕ button');
}

// ------------------------------------------------- 4. receiver back: Retry now (forced) files them exactly once, in order
// Opening the list only retries clips whose backoff is due; after several failed
// attempts that can be minutes, so the test uses the same "Retry now" the user would.
await startReceiver();
log('receiver started');
{
  const pop = await openPopup(tab);
  await pop.click('#queueRetry');
  await waitFor(async () => (await queue()).length === 0, 'queue drains after Retry now', 90000);
  await pop.close();
}

const clips = readClips();
const all = ['E2E5 one selection', 'E2E5 two full page', 'E2E5 three link', 'E2E5 four leader', 'E2E5 five phone'];
expect(all.every(t => count(clips, t) === 1), 'each of the 5 clips is in clips.org exactly once');
const pos = all.map(t => clips.indexOf(t));
expect(pos.every((p, i) => i === 0 || p > pos[i - 1]), 'and in the order they were made: ' + pos.join(' < '));
expect(count(clips, 'E2E5 six discard me') === 0, 'the discarded clip was never filed');
expect((await badge()) === '' && (await queue()).length === 0, 'badge cleared, queue empty');
expect(/Edited|E2E5 warmup/.test(clips) && count(clips, 'E2E5 warmup') === 1, 'earlier clips untouched');

// ------------------------------------------------- 5. LOST RESPONSE: filed, answer dropped, retry = duplicate
await ctl('lose=1');
await select(page, 'Highlights are the heart of reading notes');
{
  const r = await popupClip(tab, 'E2E5 seven lost answer', 'selection');
  expect(/msg warn/.test(r.cls), 'lost answer: the extension saw a failure and queued the clip: ' + r.text.slice(0, 80));
  expect(count(readClips(), 'E2E5 seven lost answer') === 1, 'but the clip WAS filed once (the receiver did its job)');
  expect((await queue()).length === 1, 'and it waits in the queue');
  await r.pop.close();
  const pop = await openPopup(tab);
  await pop.click('#queueRetry');
  await waitFor(async () => (await queue()).length === 0, 'retry delivered');
  await pop.close();
  const stats = await ctl('stats');
  expect(stats.lost === 1 && stats.clips >= 2, `proxy: ${stats.lost} answer dropped, retry reached the receiver (${stats.clips} clip requests)`);
  expect(count(readClips(), 'E2E5 seven lost answer') === 1, 'after the retry: still exactly ONE heading (receiver ledger answered "duplicate")');
}
expect(fs.existsSync(ledgerFile) && (fs.statSync(ledgerFile).mode & 0o777) === 0o600, 'receiver ledger is a mode-600 file');

// ------------------------------------------------- 6. same, receiver ledger gone: Emacs remembers the id
await stopReceiver(); fs.rmSync(ledgerFile, { force: true }); await startReceiver();
await ctl('lose=1');
await select(page, 'Rotating through them with one key');
{
  const r = await popupClip(tab, 'E2E5 eight lost answer, no ledger', 'selection');
  expect(/msg warn/.test(r.cls) && count(readClips(), 'E2E5 eight lost answer, no ledger') === 1, 'second lost answer: queued, filed once');
  await r.pop.close();
  await stopReceiver(); fs.rmSync(ledgerFile, { force: true }); await startReceiver();   // receiver forgot everything
  const pop = await openPopup(tab);
  await pop.click('#queueRetry');
  await waitFor(async () => (await queue()).length === 0, 'retry delivered (no ledger)');
  await pop.close();
  expect(count(readClips(), 'E2E5 eight lost answer, no ledger') === 1, 'receiver ledger wiped: Emacs recognised the clip id, still ONE heading');
}
expect(elispOk(), 'Emacs not left in a prompt');
function elispOk() { return execFileSync('emacsclient', ['--eval', '(recursion-depth)'], { encoding: 'utf8', timeout: 5000 }).trim() === '0'; }

// ------------------------------------------------- 7. Options page shows the queue settings
{
  const op = await ctx.newPage();
  await op.goto(`chrome-extension://${extId}/options/options.html`);
  await op.fill('#queueMaxItems', '12'); await op.fill('#queueMaxMB', '3'); await op.selectOption('#queueOverflow', 'drop-oldest');
  await op.click('#saveQueue');
  await op.waitForTimeout(300);
  const s = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  expect(s.queueMaxItems === 12 && s.queueMaxMB === 3 && s.queueOverflow === 'drop-oldest' && s.queue === true, 'options: queue limits saved');
  await op.screenshot({ path: shot('options-queue'), fullPage: true });
  await op.close();
}

fs.writeFileSync(path.join(SHOTS, 'queue-e2e-chromium.json'), JSON.stringify(results, null, 2));
log(`PASS ${results.checks.length} checks`);
await ctx.close(); await stopReceiver(); proxy.kill(); site.close();
