// End-to-end test (v0.3): real Chromium + unpacked Chrome build + live server + live Doom Emacs.
// 1. the "blank template dropdown" bug: changed-on-disk target, blocked Emacs (a real
//    minibuffer prompt), selection clip with nothing selected;
// 2. the keyboard layer: in-page leader menu, template rotation + picker, highlighter keys,
//    clip-as keys, preview, popup keys, Options → Keyboard, no clobbering of page keys.
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e3.mjs [shots-dir]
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
const shot = (n) => path.join(SHOTS, 'clipper3-' + n + '.png');
const SERVER = process.env.ORG_CLIPPER_URL || 'http://127.0.0.1:14580';
const TOKEN = fs.readFileSync(path.join(os.homedir(), '.config/org-clipper/token'), 'utf8').trim();
const ORG = path.join(os.homedir(), 'org');
const log = (...a) => console.log('[e2e3]', ...a);
const elisp = (form, timeout = 5000) => execFileSync('emacsclient', ['--eval', form], { encoding: 'utf8', timeout }).trim();
const readOrg = (rel) => { try { return fs.readFileSync(path.join(ORG, rel), 'utf8'); } catch (_) { return ''; } };
const results = { checks: [], timings: {} };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// local test page
const site = http.createServer((req, res) => {
  const f = path.join(ROOT, 'scripts', 'e2e-site', path.basename(req.url.split('?')[0]) || 'article.html');
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(f).pipe(res);
}).listen(8766, '127.0.0.1');
const PAGE = 'http://127.0.0.1:8766/article.html';

fs.mkdirSync(SHOTS, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl3-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 820 }, colorScheme: 'dark',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
try {
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
await sw.evaluate(async ([url, token]) => { await chrome.storage.local.set({ settings: { ...OCL_DEFAULTS, serverUrl: url, token } }); }, [SERVER, TOKEN]);
for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();

const tabIdFor = async (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
const inContent = (tabId, fn) => sw.evaluate(async ([id, src]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('return (' + src + ')()') });
  return r.result;
}, [tabId, fn.toString()]);
const keysState = (tabId) => inContent(tabId, () => window.__orgClipperHL.keys());
const marks = (page) => page.evaluate(() => document.querySelectorAll('mark.org-clipper-hl').length);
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
  await pop.setViewportSize({ width: 400, height: 700 });
  await pop.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tabId}`);
  return pop;
}
const waitMsg = (pop, timeout = 60000) => pop.waitForFunction(() => /msg (ok|err|warn)/.test(document.getElementById('msg').className), null, { timeout })
  .then(() => pop.textContent('#msg'));
const activeKey = (tabId) => sw.evaluate(async (id) => (await (chrome.storage.session || chrome.storage.local).get('active:' + id))['active:' + id] || '', tabId);

const page = await ctx.newPage();
await page.goto(PAGE);
await page.waitForFunction(() => document.documentElement && true);
await page.waitForTimeout(800);
const tab = await tabIdFor(page);

// ------------------------------------------------- 1a. target changed on disk (the original trigger)
elisp('(progn (find-file-noselect "~/org/clips.org") t)');
await sleep(1100);
fs.appendFileSync(path.join(ORG, 'clips.org'), '\n* Edited on another machine (synced)\n');
const fut = new Date(Date.now() + 3000); fs.utimesSync(path.join(ORG, 'clips.org'), fut, fut);
await select(page, 'Emacs users live on the keyboard.');
let pop = await openPopup(tab);
await pop.waitForFunction(() => document.getElementById('template').options.length > 1, null, { timeout: 15000 });
await pop.selectOption('#template', 'wa');
await pop.check('input[name=content][value=selection]', { force: true });
let t0 = Date.now();
await pop.click('#clip');
let text = await waitMsg(pop);
results.timings.stale_target_clip_ms = Date.now() - t0;
await pop.screenshot({ path: shot('selection-clip-after-disk-change') });
expect(/^Clipped/.test(text), `selection clip into a changed-on-disk clips.org works (${results.timings.stale_target_clip_ms} ms): ${text}`);
expect(results.timings.stale_target_clip_ms < 5000, 'and it is fast (no 20 s clipboard wait, no prompt)');
const clips = readOrg('clips.org');
expect(clips.includes('Edited on another machine') && clips.includes('Emacs users live on the keyboard'), 'clips.org keeps the external edit and gets the selection');
expect(elisp('(recursion-depth)') === '0', 'Emacs is not left waiting in a prompt');
await pop.close();

// ------------------------------------------------- 1b. selection clip with nothing selected
await page.evaluate(() => getSelection().removeAllRanges());
pop = await openPopup(tab);
await pop.waitForFunction(() => document.getElementById('template').options.length > 1);
await pop.selectOption('#template', 'wa');
await pop.check('input[name=content][value=selection]', { force: true });
await pop.click('#clip');
text = await waitMsg(pop);
await pop.screenshot({ path: shot('selection-nothing-selected') });
expect(/Nothing is selected/.test(text), 'no selection and no highlights: clear error, no silent full-page clip: ' + text);
await pop.close();
await select(page, 'Highlights are the heart of reading notes');
await inContent(tab, () => !!window.__orgClipperHL.highlightSelection());
pop = await openPopup(tab);
await pop.waitForFunction(() => document.getElementById('template').options.length > 1);
await pop.selectOption('#template', 'wa');
await pop.check('input[name=content][value=selection]', { force: true });
await pop.click('#clip');
text = await waitMsg(pop);
expect(/Nothing selected: clipped your 1 highlight instead/.test(text) && /Clipped/.test(text), 'no selection but a highlight: clips the highlight and says so: ' + text);
await pop.close();

// ------------------------------------------------- 1c. Emacs blocked in a real minibuffer prompt
log('blocking Emacs with a y-or-n-p prompt…');
const blocker = spawn('emacsclient', ['--eval', '(with-timeout (60 nil) (y-or-n-p "OCL e2e: simulated prompt, really edit the buffer? "))'], { stdio: 'ignore' });
let unblockAt = Date.now();
try {
  await sleep(1500);
  pop = await openPopup(tab);
  t0 = Date.now();
  await pop.waitForFunction(() => document.getElementById('template').options.length > 1 && !document.getElementById('template').disabled, null, { timeout: 3000 });
  results.timings.dropdown_filled_while_blocked_ms = Date.now() - t0;
  expect(true, `dropdown filled from the saved list ${results.timings.dropdown_filled_while_blocked_ms} ms after opening, Emacs blocked`);
  await pop.waitForFunction(() => /busy/.test(document.getElementById('conn').className), null, { timeout: 10000 });
  results.timings.busy_shown_ms = Date.now() - t0;
  const connText = await pop.textContent('#connText');
  await pop.screenshot({ path: shot('popup-emacs-busy') });
  expect(/prompt is probably waiting/.test(connText), `status line says Emacs is busy after ${results.timings.busy_shown_ms} ms: ${connText}`);
  await pop.check('input[name=content][value=full]', { force: true });
  t0 = Date.now();
  await pop.click('#clip');
  text = await waitMsg(pop, 15000);
  results.timings.clip_error_while_blocked_ms = Date.now() - t0;
  await pop.screenshot({ path: shot('popup-clip-while-busy') });
  expect(/minibuffer/.test(text), `clip while blocked fails fast (${results.timings.clip_error_while_blocked_ms} ms) with the reason: ${text}`);
  expect(results.timings.clip_error_while_blocked_ms < 6000, 'clip error within 6 s');
  // 0.5: a clip that fails because Emacs is busy is now queued (warn) with the same reason; drop it so it is not filed later
  expect((await sw.evaluate(async () => ((await chrome.storage.local.get('queue:index'))['queue:index'] || []).length)) === 1, 'the blocked clip waits in the offline queue (0.5)');
  await sw.evaluate(() => oclQueueClear());
} finally {
  // answer the prompt in Doom the way a user would (C-g), through the xpra HTML5 client
  log('pressing C-g in Doom…');
  unblockAt = Date.now();
  try {
    execFileSync('node', [path.join(ROOT, 'scripts', 'xpra-doom.mjs'), 'key', 'Control+g', '--shot', shot('doom-after-cg')], { stdio: 'inherit', timeout: 60000 });
  } catch (err) {
    log('xpra-doom cleanup warning:', err.message);
  }
  try { blocker.kill(); } catch (_) {}
  for (let i = 0; i < 10; i += 1) {
    if (elisp('(recursion-depth)') === '0') break;
    await sleep(200);
  }
}
expect(elisp('(recursion-depth)') === '0', 'Emacs answers again after C-g');
await pop.waitForFunction(() => document.getElementById('conn').hidden, null, { timeout: 30000 });
results.timings.self_heal_after_unblock_ms = Date.now() - unblockAt;
await pop.screenshot({ path: shot('popup-healed') });
expect(true, `popup healed on its own ${results.timings.self_heal_after_unblock_ms} ms after the prompt was answered (includes ~7 s of driving xpra)`);
await pop.close();

// ------------------------------------------------- 2a. leader menu, rotation, picker
await page.bringToFront();
await page.click('h1');
await page.evaluate(() => { window.pageKeys = []; });
await page.keyboard.press('t');
let ks = await keysState(tab);
expect(!ks.wkMode && (await page.evaluate(() => window.pageKeys)).includes('t'), 'without the leader, plain keys go to the page untouched');
await page.keyboard.press('Alt+Shift+Space');
await page.waitForTimeout(700);
ks = await keysState(tab);
expect(ks.wkMode === 'menu', 'Alt+Shift+Space opens the leader menu');
await page.screenshot({ path: shot('leader-menu') });
const before = await sw.evaluate(async (id) => { const r = await new Promise(res => chrome.runtime.onMessage.hasListeners && res(null)); return r; }, tab).catch(() => null);
await page.keyboard.press('t');
await page.waitForTimeout(700);
const a1 = await activeKey(tab);
ks = await keysState(tab);
expect(ks.wkMode === 'menu' && /^Template: .+ \(\w+\) → /.test(ks.text), 't rotates the template, the menu stays open and names it: ' + ks.text);
await page.screenshot({ path: shot('leader-rotate-toast') });
await page.keyboard.press('t');
await page.waitForTimeout(500);
const a2 = await activeKey(tab);
await page.keyboard.press('Shift+T');
await page.waitForTimeout(500);
expect(a1 !== a2 && (await activeKey(tab)) === a1, `t / T go forward and back (${a1} → ${a2} → ${a1})`);
await page.keyboard.press('/');
await page.waitForTimeout(600);
await page.keyboard.type('read');
await page.waitForTimeout(300);
await page.screenshot({ path: shot('leader-template-picker') });
await page.keyboard.press('Enter');
await page.waitForTimeout(600);
expect((await activeKey(tab)) === 'wr', '/ opens the fuzzy picker; "read" + Enter picks Reading notes (wr)');
pop = await openPopup(tab);
await pop.waitForFunction(() => document.getElementById('template').options.length > 1);
await pop.waitForTimeout(300);
const popTpl = await pop.inputValue('#template'), popWhy = await pop.textContent('#autoWhy');
expect(popTpl === 'wr', `the popup opens on the template picked with the keys (${popTpl}: ${popWhy})`);
await pop.close();

// ------------------------------------------------- 2b. highlighter keys
await page.bringToFront();
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
await page.keyboard.press('h'); await page.waitForTimeout(300);
ks = await keysState(tab);
expect(ks.mode === true && !ks.wkMode, 'leader h turns the highlighter on');
await page.keyboard.press('2');
ks = await keysState(tab);
expect(ks.color === 'orange', 'in highlighter mode, 2 picks orange');
const m0 = await marks(page);
await page.evaluate(() => { const s = getSelection(); s.removeAllRanges(); }); // mouseup auto-highlight not used here
await select(page, 'Rotating through them with one key');
await page.keyboard.press('y');
await page.waitForTimeout(300);
expect((await marks(page)) === m0 + 1 && await page.evaluate(() => [...document.querySelectorAll('mark.org-clipper-hl')].some(m => m.dataset.oclColor === 'orange')), 'y highlights the selection in orange');
await page.keyboard.press('a'); await page.waitForTimeout(400);
await page.keyboard.type('rotation beats dropdowns');
await page.screenshot({ path: shot('highlighter-annotate') });
await page.keyboard.press('Control+Enter'); await page.waitForTimeout(300);
const notes = await inContent(tab, () => window.__orgClipperHL.exportHighlights().map(h => h.note || ''));
expect(notes.includes('rotation beats dropdowns'), 'a annotates the last highlight (typed text is not taken as keys)');
await page.click('#pageSearch');
await page.keyboard.type('yd');
expect((await page.inputValue('#pageSearch')) === 'yd' && (await marks(page)) === m0 + 1, 'in a page text field the keys type normally (y/d do nothing)');
await page.click('h1');
await select(page, 'only listens while its menu is open');
await page.keyboard.press('y'); await page.waitForTimeout(200);
const m2 = await marks(page);
await page.keyboard.press('d'); await page.waitForTimeout(300);
expect((await marks(page)) === m2 - 1, 'd deletes the last highlight');
await page.keyboard.press('Escape'); await page.waitForTimeout(200);
expect((await keysState(tab)).mode === false, 'Esc leaves highlighter mode');

// colour 3 (green) from the number-row key, then a new highlight must be green
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
await page.keyboard.press('h'); await page.waitForTimeout(200);
await page.keyboard.press('3');
ks = await keysState(tab);
expect(ks.mode && ks.color === 'green', 'in highlighter mode, 3 picks green');
await select(page, 'Emacs users live on the keyboard');
await page.keyboard.press('y');
await page.waitForTimeout(300);
expect(await page.evaluate(() => [...document.querySelectorAll('mark.org-clipper-hl')].some(m => m.dataset.oclColor === 'green' && /Emacs users live/.test(m.textContent))),
  'key 3 then a highlight produces the colour-3 (green) mark on the page');
// same, but as on AZERTY: the 4 key types a quote, not the digit "4"
const cdp = await ctx.newCDPSession(page);
await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 52, key: "'", code: 'Digit4', text: "'", unmodifiedText: "'" });
await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 52, key: "'", code: 'Digit4' });
await page.waitForTimeout(200);
expect((await keysState(tab)).color === 'aqua', 'AZERTY-like Digit4 (event.key is not \"4\") still picks colour 4, aqua');
await cdp.detach();
await page.keyboard.press('Escape');

// ------------------------------------------------- 2c. clip-as keys + preview
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
await page.keyboard.press('p');
await page.waitForFunction(() => true);
await page.waitForTimeout(2500);
await page.screenshot({ path: shot('leader-preview') });
expect((await keysState(tab)).wkMode === 'preview', 'leader p shows the Org preview on the page');
await page.keyboard.press('Escape');
const reading0 = readOrg('reading.org').length;
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
await page.keyboard.press('Shift+H');
await page.waitForTimeout(3000);
await page.screenshot({ path: shot('leader-clip-highlights-toast') });
const reading = readOrg('reading.org');
expect(reading.length > reading0 && reading.includes('Rotating through them with one key') && reading.includes('rotation beats dropdowns'), 'leader H clips the highlights (with the annotation) to reading.org');
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
await page.keyboard.press('Shift+T'); await page.waitForTimeout(500); // wr -> previous one
await page.keyboard.press('Escape');
await sw.evaluate(async (id) => { await (chrome.storage.session || chrome.storage.local).set({ ['active:' + id]: 'wb' }); }, tab);
const clips0 = readOrg('clips.org').length;
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
await page.keyboard.press('l');
await page.waitForTimeout(2500);
const clipsNow = readOrg('clips.org');
expect(clipsNow.length > clips0 && clipsNow.slice(clips0).includes('Keyboard Clipping Field Notes') && !clipsNow.slice(clips0).includes('which-key'), 'leader l clips the link only (no page text)');
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
await page.keyboard.press('f');
await page.waitForTimeout(3500);
expect(readOrg('clips.org').slice(clipsNow.length).includes('which-key'), 'leader f clips the full page with the active template');
await page.screenshot({ path: shot('leader-clip-full-toast') });
// the browser command (Alt+Shift+L in the manifest) sends ocl:leader
await sw.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'ocl:leader' }), tab);
await page.waitForTimeout(400);
expect((await keysState(tab)).wkMode === 'menu', 'the manifest leader command opens the same menu');
await page.keyboard.press('Escape');

// ------------------------------------------------- 2d. popup keys
pop = await openPopup(tab);
await pop.waitForFunction(() => document.getElementById('template').options.length > 1);
await pop.waitForTimeout(400);
await pop.keyboard.press('s');
expect(await pop.isChecked('input[name=content][value=selection]'), 'popup: s → Selection');
await pop.keyboard.press('Escape'); // leave the radio (it is not a text field; Esc only blurs text fields)
await pop.keyboard.press('l');
expect(await pop.isChecked('input[name=content][value=none]'), 'popup: l → Link only');
await pop.keyboard.press('f');
expect(await pop.isChecked('input[name=content][value=full]'), 'popup: f → Full page');
const tv = await pop.inputValue('#template');
await pop.keyboard.press('t');
const tv2 = await pop.inputValue('#template');
expect(tv !== tv2 && /Template: /.test(await pop.textContent('#msg')), `popup: t rotates the template (${tv} → ${tv2}) with a notice`);
await pop.keyboard.press('Shift+T');
expect((await pop.inputValue('#template')) === tv, 'popup: T goes back');
await pop.keyboard.press('n');
expect(await pop.evaluate(() => document.activeElement.id) === 'note', 'popup: n focuses the note');
await pop.keyboard.type('typed: f s l t');
expect((await pop.inputValue('#note')) === 'typed: f s l t' && await pop.isChecked('input[name=content][value=full]'), 'popup: letters typed in the note stay text');
await pop.keyboard.press('Escape');
await pop.keyboard.press('Shift+?');
await pop.screenshot({ path: shot('popup-keys-help'), fullPage: true });
expect(!(await pop.isHidden('#keyHelp')), 'popup: ? shows the key help');
await pop.keyboard.press('j'); await pop.keyboard.press('j');
expect(await pop.evaluate(() => document.activeElement !== document.body), 'popup: j moves focus');
await pop.evaluate(() => document.activeElement.blur());
await pop.selectOption('#template', 'wb');
await pop.keyboard.press('l');
await pop.keyboard.press('Enter');
text = await waitMsg(pop);
expect(/^Clipped/.test(text), 'popup: l then Enter clips: ' + text);
await pop.close();

// ------------------------------------------------- 2e. Options → Keyboard
const opt = await ctx.newPage();
await opt.setViewportSize({ width: 900, height: 1000 });
await opt.goto(`chrome-extension://${extId}/options/options.html#keyboard`);
await opt.waitForTimeout(800);
await opt.locator('#keyboard').scrollIntoViewIfNeeded();
await opt.locator('#keyboard').screenshot({ path: shot('options-keyboard') });
expect(/Alt\+Shift\+O/.test(await opt.textContent('#commands')) && /Alt\+Shift\+L/.test(await opt.textContent('#commands')), 'options list the browser shortcuts (Alt+Shift+O, …, Alt+Shift+L)');
await opt.fill('#keymap input[data-action=clip]', 'f');
await opt.click('#saveKeys');
expect(/is used by/.test(await opt.textContent('#keysResult')), 'a duplicate key is refused');
await opt.fill('#keymap input[data-action=clip]', 'c');
await opt.click('#leader');
await opt.keyboard.press('Control+Alt+K');
expect((await opt.inputValue('#leader')) === 'Ctrl+Alt+K', 'the leader is captured from a key press');
await opt.fill('#keymap input[data-action=clip_link]', 'b');
await opt.click('#saveKeys');
expect(/Saved/.test(await opt.textContent('#keysResult')), 'keys saved');
await page.bringToFront();
await page.waitForTimeout(300);
await page.keyboard.press('Alt+Shift+Space'); await page.waitForTimeout(300);
expect(!(await keysState(tab)).wkMode, 'the old leader no longer opens the menu');
await page.keyboard.press('Control+Alt+K'); await page.waitForTimeout(500);
expect((await keysState(tab)).wkMode === 'menu', 'the new leader (Ctrl+Alt+K) opens it, without reloading the page');
await page.screenshot({ path: shot('leader-menu-custom') });
await page.keyboard.press('Escape');
await opt.bringToFront();
await opt.click('#resetKeys'); await opt.click('#saveKeys');

fs.writeFileSync(path.join(SHOTS, 'clipper3-e2e-chromium.json'), JSON.stringify(results, null, 2));
log(`${results.checks.length} checks passed`, JSON.stringify(results.timings));
} finally {
  await ctx.close().catch(() => {});
  site.close();
}
