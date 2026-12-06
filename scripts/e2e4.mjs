// End-to-end test (v0.4): reader view in real Chromium + unpacked Chrome build + live server + live Emacs.
// Reader view from the leader key and the popup, settings and focus dimming, highlights made in
// reader view mapping back to the page (and the other way), clipping from reader view into a
// standalone file with [[hl:COLOR][...]][fn:: note] marks and the :reader: file tag, the touch UI
// (floating button + toolbar) under phone emulation, and the Options page.
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e4.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = process.argv[2] || '/workspace/shots';
const shot = (n) => path.join(SHOTS, 'reader-browser-' + n + '.png');
const SERVER = process.env.ORG_CLIPPER_URL || 'http://127.0.0.1:14580';
const TOKEN = fs.readFileSync(path.join(os.homedir(), '.config/org-clipper/token'), 'utf8').trim();
const ORG = path.join(os.homedir(), 'org');
const log = (...a) => console.log('[e2e4]', ...a);
const elisp = (form, timeout = 5000) => execFileSync('timeout', [String(Math.ceil(timeout / 1000)), 'emacsclient', '--eval', form], { encoding: 'utf8' }).trim();
const results = { checks: [], files: {} };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, what, timeout = 10000, step = 50) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await fn()) return; } catch (_) {}
    await sleep(step);
  }
  throw new Error('timed out waiting for: ' + what);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml' };
const site = http.createServer((req, res) => {
  const f = path.join(ROOT, 'scripts', 'e2e-site', path.basename(req.url.split('?')[0]) || 'reader.html');
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(8767, '127.0.0.1');
const PAGE = 'http://127.0.0.1:8767/reader.html';

fs.mkdirSync(SHOTS, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl4-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 860 }, colorScheme: 'dark',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
await sw.evaluate(async ([url, token]) => { await chrome.storage.local.set({ settings: { ...OCL_DEFAULTS, serverUrl: url, token } }); }, [SERVER, TOKEN]);
for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();

const tabIdFor = async (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
const inContent = (tabId, fn, arg) => sw.evaluate(async ([id, src, a]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('a', 'return (' + src + ')(a)'), args: [a ?? null] });
  return r.result;
}, [tabId, fn.toString(), arg]);
const rstate = (tabId) => inContent(tabId, () => window.__orgClipperReader.state());
async function select(page, text, within = 'body') {
  await page.evaluate(([t, sel]) => {
    const w = document.createTreeWalker(document.querySelector(sel), NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(t);
      if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length); getSelection().removeAllRanges(); getSelection().addRange(r); return; }
    }
    throw new Error('not found ' + t);
  }, [text, within]);
}
const newestClip = () => {
  const dir = path.join(ORG, 'clips');
  if (!fs.existsSync(dir)) return '';
  const fsx = fs.readdirSync(dir).filter(f => f.endsWith('.org')).map(f => [f, fs.statSync(path.join(dir, f)).mtimeMs]).sort((a, b) => b[1] - a[1]);
  return fsx.length ? path.join(dir, fsx[0][0]) : '';
};

const page = await ctx.newPage();
await page.goto(PAGE);
const tab = await tabIdFor(page);
await waitUntil(() => inContent(tab, () => !!(window.__orgClipperHL && window.__orgClipperReader)), 'content scripts ready');

// ------------------------------------------------- 1. a highlight made on the page
await select(page, 'The measure matters more than the font.');
await inContent(tab, () => !!window.__orgClipperHL.highlightSelection({ color: 'yellow' }));
expect(await page.locator('article mark.org-clipper-hl').count() === 1, 'page highlight created (yellow)');
await page.screenshot({ path: shot('chromium-page-before') });

// ------------------------------------------------- 2. leader r opens reader view
await page.keyboard.press('Alt+Shift+Space');
await waitUntil(() => inContent(tab, () => window.__orgClipperHL.keys().wkMode === 'root'), 'leader menu open');
await page.keyboard.press('r');
await page.waitForFunction(() => !!document.querySelector('org-clipper-reader .ocl-r-body p'), null, { timeout: 8000 });
await waitUntil(async () => (await rstate(tab)).on, 'reader view on');
let st = await rstate(tab);
expect(st.on && st.blocks > 10, `leader r → reader view on (${st.blocks} blocks)`);
const pageCheck = await page.evaluate(() => ({
  sheetsOff: [...document.styleSheets].filter(s => !s.ownerNode || !s.ownerNode.dataset || !s.ownerNode.dataset.oclReader).every(s => s.disabled),
  navHidden: getComputedStyle(document.querySelector('.nav')).display === 'none',
  cookieHidden: getComputedStyle(document.querySelector('.cookie')).display === 'none',
  noAds: !document.querySelector('org-clipper-reader .ad') && !/ADVERTISEMENT|Trending/.test(document.querySelector('org-clipper-reader .ocl-r-body').textContent),
  title: document.querySelector('org-clipper-reader h1').textContent,
  bg: getComputedStyle(document.querySelector('org-clipper-reader')).backgroundColor,
  hlInReader: document.querySelectorAll('org-clipper-reader mark.org-clipper-hl[data-ocl-color=yellow]').length,
  scripts: document.querySelectorAll('org-clipper-reader script, org-clipper-reader [style], org-clipper-reader [onclick]').length,
}));
expect(pageCheck.sheetsOff && pageCheck.navHidden && pageCheck.cookieHidden, 'page styles off, nav and cookie banner hidden');
expect(pageCheck.noAds, 'Readability dropped the ads and the sidebar');
expect(pageCheck.title === 'Reading Slowly on Fast Screens', 'article title shown');
expect(pageCheck.bg === 'rgb(40, 40, 40)', 'gruvbox dark background ' + pageCheck.bg);
expect(pageCheck.hlInReader === 1, 'the page highlight is re-anchored inside reader view');
expect(pageCheck.scripts === 0, 'no scripts / inline styles / handlers in the reader article');
await page.screenshot({ path: shot('chromium-dark') });

// ------------------------------------------------- 3. settings keys + focus dimming
const fs0 = await page.evaluate(() => getComputedStyle(document.querySelector('org-clipper-reader .ocl-r-body p')).fontSize);
await page.keyboard.press('+'); await page.keyboard.press('+'); await page.keyboard.press(']');
await page.keyboard.press('z');
await waitUntil(async () => {
  const s = await rstate(tab);
  return s.settings.size === 22 && s.settings.width === 72 && s.settings.focus === true;
}, 'reader settings applied in state');
st = await rstate(tab);
const fs1 = await page.evaluate(() => getComputedStyle(document.querySelector('org-clipper-reader .ocl-r-body p')).fontSize);
expect(st.settings.size === 22 && st.settings.width === 72 && st.settings.focus, `+ + ] z → size 22 (${fs0} → ${fs1}), width 72, focus on`);
await page.keyboard.press('j'); await page.keyboard.press('j'); await page.keyboard.press('j');
await page.waitForFunction(() => {
  const ps = [...document.querySelectorAll('org-clipper-reader [data-ocl-blk]')];
  const cur = ps.filter(p => p.classList.contains('ocl-cur'));
  const other = ps.find(p => !p.classList.contains('ocl-cur'));
  return cur.length === 1 && getComputedStyle(cur[0]).opacity === '1' && !!other && +getComputedStyle(other).opacity < 0.6;
}, null, { timeout: 5000 });
const dim = await page.evaluate(() => {
  const ps = [...document.querySelectorAll('org-clipper-reader [data-ocl-blk]')];
  const cur = ps.filter(p => p.classList.contains('ocl-cur'));
  return { cur: cur.length, curOpacity: cur[0] && getComputedStyle(cur[0]).opacity, other: getComputedStyle(ps.find(p => !p.classList.contains('ocl-cur'))).opacity };
});
expect(dim.cur === 1 && dim.curOpacity === '1' && +dim.other < 0.6, `focus dimming: current block opacity ${dim.curOpacity}, others ${dim.other}`);
await waitUntil(async () => {
  const r = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.reader);
  return r && r.size === 22 && r.width === 72 && r.focus === true;
}, 'reader settings persisted in storage');
const saved = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.reader);
expect(saved && saved.size === 22 && saved.width === 72 && saved.focus === true, 'reader settings persisted in storage');
await page.screenshot({ path: shot('chromium-focus') });

// ------------------------------------------------- 4. highlight + note inside reader view
await page.keyboard.press('h'); // reader key → highlighter on
await waitUntil(() => inContent(tab, () => window.__orgClipperHL.isOn()), 'highlighter on');
expect(await inContent(tab, () => window.__orgClipperHL.isOn()), 'reader key h turns the highlighter on');
await page.keyboard.press('3'); // green (colour 3)
await waitUntil(() => inContent(tab, () => window.__orgClipperHL.color() === 'green'), 'colour 3 picked green');
expect((await inContent(tab, () => window.__orgClipperHL.color())) === 'green', 'reader + highlighter: key 3 picks green');
await select(page, 'Highlighting is how slow reading leaves a trace.', 'org-clipper-reader .ocl-r-body');
await page.keyboard.press('y');
await page.waitForSelector('org-clipper-reader mark.org-clipper-hl[data-ocl-color=green]', { timeout: 5000 });
await page.keyboard.press('a'); // annotate last
await page.waitForFunction(() => {
  const h = document.querySelector('org-clipper-ui');
  const p = h && h.shadowRoot && h.shadowRoot.querySelector('.pop');
  return !!(p && !p.classList.contains('hidden'));
}, null, { timeout: 5000 });
await page.keyboard.type('Why notes beat bookmarks [really]');
await page.keyboard.press('Control+Enter');
await page.waitForFunction(() => {
  const h = document.querySelector('org-clipper-ui');
  const p = h && h.shadowRoot && h.shadowRoot.querySelector('.pop');
  return !p || p.classList.contains('hidden');
}, null, { timeout: 5000 });
await page.keyboard.press('6'); // purple
await waitUntil(() => inContent(tab, () => window.__orgClipperHL.color() === 'purple'), 'colour 6 picked purple');
await select(page, 'Colours work best when they mean something.', 'org-clipper-reader .ocl-r-body');
await page.keyboard.press('y');
await page.waitForSelector('org-clipper-reader mark.org-clipper-hl[data-ocl-color=purple]', { timeout: 5000 });
const inReader = await page.evaluate(() => [...document.querySelectorAll('org-clipper-reader mark.org-clipper-hl')].map(m => [m.dataset.oclColor, m.textContent, m.title]));
expect(inReader.some(([c, t, n]) => c === 'green' && /slow reading/.test(t) && /notes beat/.test(n)),
  'key 3 then a highlight produces the colour-3 (green) mark in reader view');
expect(inReader.some(([c]) => c === 'purple'), 'purple highlight made in reader view');
// AZERTY-like: physical Digit5 types '(' not '5', must still pick colour 5 (blue)
{
  const cdp = await ctx.newCDPSession(page);
  await inContent(tab, () => { window.__orgClipperHL.setColor('yellow'); return 1; });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 53, key: '(', code: 'Digit5', text: '(', unmodifiedText: '(' });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 53, key: '(', code: 'Digit5' });
  await waitUntil(() => inContent(tab, () => window.__orgClipperHL.color() === 'blue'), 'AZERTY Digit5 picked blue');
  expect((await inContent(tab, () => window.__orgClipperHL.color())) === 'blue', 'reader view: AZERTY-like Digit5 still picks colour 5 (blue)');
  await cdp.detach();
}
await page.keyboard.press('Escape'); // highlighter off
await waitUntil(async () => !(await inContent(tab, () => window.__orgClipperHL.isOn())), 'highlighter off');
await page.screenshot({ path: shot('chromium-highlights') });

// ------------------------------------------------- 5. light theme
await page.keyboard.press('b');
await page.waitForFunction(() => getComputedStyle(document.querySelector('org-clipper-reader')).backgroundColor === 'rgb(251, 241, 199)', null, { timeout: 5000 });
expect(await page.evaluate(() => getComputedStyle(document.querySelector('org-clipper-reader')).backgroundColor) === 'rgb(251, 241, 199)', 'b → gruvbox light');
await page.evaluate(() => scrollTo(0, 0));
await page.screenshot({ path: shot('chromium-light') });
await page.keyboard.press('Shift+F'); // sans
await waitUntil(async () => (await rstate(tab)).settings.font === 'sans', 'font switched to sans');
await page.screenshot({ path: shot('chromium-light-sans') });
await page.keyboard.press('Shift+F'); await page.keyboard.press('Shift+F'); // mono → serif
await waitUntil(async () => (await rstate(tab)).settings.font === 'serif', 'font switched back to serif');
await page.keyboard.press('b');
await waitUntil(async () => (await rstate(tab)).settings.theme === 'dark', 'theme switched back to dark');

// ------------------------------------------------- 6. clip from reader view → standalone file
const r = await inContent(tab, () => new Promise(res => chrome.runtime.sendMessage({ type: 'leader', action: 'set_template', arg: 'wn' }, res)));
expect(r && r.ok, 'active template: wn (standalone article)');
const before = newestClip();
await page.keyboard.press('c'); // reader key: clip with the active template
let file = '';
for (let i = 0; i < 60 && !file; i++) { await sleep(500); const f = newestClip(); if (f && f !== before) file = f; }
expect(file, 'clip from reader view filed: ' + file);
await sleep(500);
const org = fs.readFileSync(file, 'utf8');
results.files.chromium = file;
expect(/^#\+filetags: .*:reader:/m.test(org), 'standalone file has the :reader: file tag');
expect(/\[\[hl:yellow\]\[The measure matters more than the font\.\]\]/.test(org), 'page highlight became [[hl:yellow][...]] in the content');
expect(/\[\[hl:green\]\[Highlighting is how slow reading leaves a trace\.\]\]\[fn:: Why notes beat bookmarks \(really\)\]/.test(org), 'reader highlight + note became [[hl:green][...]][fn:: ...]');
expect(/\[\[hl:purple\]\[Colours work best when they mean something\.\]\]/.test(org), 'purple highlight inline too');
expect(!/ADVERTISEMENT|Trending|cookies/.test(org), 'clip has the reader content only (no ads, sidebar, banner)');
expect(/\[\[https:\/\/orgmode\.org\/\]\[Org mode\]\]/.test(org), 'links survive');

// ------------------------------------------------- 7. close: highlights map back to the page
await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.querySelector('org-clipper-reader'), null, { timeout: 5000 });
st = await rstate(tab);
const back = await page.evaluate(() => ({
  reader: !!document.querySelector('org-clipper-reader'),
  sheetsOn: [...document.styleSheets].some(s => !s.disabled),
  bg: getComputedStyle(document.body).backgroundColor,
  marks: [...document.querySelectorAll('article mark.org-clipper-hl')].map(m => m.dataset.oclColor),
}));
expect(!st.on && !back.reader && back.sheetsOn && back.bg === 'rgb(255, 79, 163)', 'Esc closes reader view; page styles back');
expect(back.marks.includes('green') && back.marks.includes('purple') && back.marks.includes('yellow'), 'highlights made in reader view are on the page now: ' + [...new Set(back.marks)].join(','));
await page.evaluate(() => document.querySelector('article mark[data-ocl-color=green]').scrollIntoView({ block: 'center' }));
await page.screenshot({ path: shot('chromium-page-after') });

// ------------------------------------------------- 8. popup: reader button / key, marks setting
let pop = await ctx.newPage();
await pop.setViewportSize({ width: 400, height: 760 });
await pop.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tab}`);
await pop.waitForFunction(() => document.getElementById('template').options.length > 1, null, { timeout: 15000 });
expect(await pop.inputValue('#hlMarks') === 'org', 'popup: highlight marks default to Org hl: links');
expect(await pop.isChecked('#o_reader_tag'), 'popup: reader tag on for the article template');
await pop.screenshot({ path: shot('chromium-popup') });
await pop.keyboard.press('v');
await page.waitForFunction(() => !!document.querySelector('org-clipper-reader .ocl-r-body p'), null, { timeout: 8000 });
await waitUntil(async () => (await rstate(tab)).on, 'popup key v reader state on');
expect((await rstate(tab)).on, 'popup key v opens reader view');
await pop.close();
await page.bringToFront();
await page.locator('org-clipper-reader h1').click();
await page.evaluate(() => window.focus());
await page.keyboard.press('q');
await page.waitForFunction(() => !document.querySelector('org-clipper-reader'), null, { timeout: 5000 });
expect(!(await rstate(tab)).on, 'reader key q closes it');

// ------------------------------------------------- 9. options page
const op = await ctx.newPage();
await op.setViewportSize({ width: 900, height: 1000 });
await op.goto(`chrome-extension://${extId}/options/options.html`);
await op.waitForSelector('#readerKeymap input');
await op.locator('#reader').scrollIntoViewIfNeeded();
await op.locator('#reader').screenshot({ path: shot('chromium-options') });
await op.fill('#readerKeymap input[data-raction=focus]', 'y');
await op.click('#saveReader');
expect(/highlighter key/.test(await op.textContent('#readerResult')), 'options: a reader key that clashes with the highlighter is refused');
await op.fill('#readerKeymap input[data-raction=focus]', 'Z');
await op.click('#saveReader');
await waitUntil(async () => {
  const rk = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.readerKeymap);
  return rk && rk.focus === 'Z';
}, 'options: readerKeymap.focus saved as Z');
const rk = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.readerKeymap);
expect(rk.focus === 'Z', 'options: reader key changed to Z and saved');
await op.close();

// ------------------------------------------------- 10. phone emulation: floating button + touch toolbar
const mob = await ctx.newPage();
const cdp = await ctx.newCDPSession(mob);
await mob.setViewportSize({ width: 412, height: 860 });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cdp.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0' });
const tap = async (x, y) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
await mob.goto(PAGE + '?m=1');
const mtab = await tabIdFor(mob);
await waitUntil(() => inContent(mtab, () => {
  const r = window.__orgClipperReader && window.__orgClipperReader._touchRects();
  return !!(r && r.fab && r.fab.width >= 44);
}), 'phone floating reader button ready');
let tr = await inContent(mtab, () => window.__orgClipperReader._touchRects());
expect(tr.fab && tr.fab.width >= 44, 'phone: floating reader button shown on a readerable page');
await mob.screenshot({ path: shot('mobile-fab') });
await tap(tr.fab.x + tr.fab.width / 2, tr.fab.y + tr.fab.height / 2);
await mob.waitForFunction(() => !!document.querySelector('org-clipper-reader .ocl-r-body p'), null, { timeout: 8000 });
await mob.screenshot({ path: shot('mobile-reader') });
await select(mob, 'On a phone, the same tools need bigger targets.', 'org-clipper-reader .ocl-r-body');
await waitUntil(() => inContent(mtab, () => window.__orgClipperReader._touchRects().toolbar.length >= 8), 'phone touch toolbar shown');
tr = await inContent(mtab, () => window.__orgClipperReader._touchRects());
expect(tr.toolbar.length >= 8 && tr.toolbar.every(b => b.rect.width >= 44 && b.rect.height >= 44), `phone: touch toolbar with ${tr.toolbar.length} buttons, all ≥ 44 px`);
await mob.screenshot({ path: shot('mobile-toolbar') });
const aqua = tr.toolbar.find(b => b.id === 'aqua');
await tap(aqua.rect.x + 22, aqua.rect.y + 22);
await mob.waitForSelector('org-clipper-reader mark[data-ocl-color=aqua]', { timeout: 5000 });
expect(await mob.evaluate(() => [...document.querySelectorAll('org-clipper-reader mark[data-ocl-color=aqua]')].some(m => /bigger targets/.test(m.textContent))), 'phone: tapping a colour highlights the selection');
await mob.screenshot({ path: shot('mobile-highlighted') });
await inContent(mtab, () => window.__orgClipperReader.exit());
await mob.close();

fs.writeFileSync(path.join(SHOTS, 'reader-e2e-chromium.json'), JSON.stringify(results, null, 2));
log(`PASS ${results.checks.length} checks`);
await ctx.close();
site.close();
