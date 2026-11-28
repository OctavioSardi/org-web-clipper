// End-to-end test (v0.8, themes): real Chromium + unpacked Chrome build + live Doom Emacs (only for the popup's template list).
//   1. default is Gruvbox everywhere: popup, options, page marks, on-page UI, reader
//   2. every built-in theme, picked in Options -> Appearance, repaints the popup, the open page's marks and UI (live, no reload) and the reader;
//      dark / light / follow-system; per-surface overrides; the reader's own b key still wins for the reader
//   3. highlights recolour but stay semantic: the stored colour name and the Org export do not change
//   4. custom theme: duplicate, edit tokens / shape / highlight style / CSS, contrast warning, export, import (also a hostile file), delete, reset
//   5. a page with a strict CSP still gets its marks painted; custom CSS never reaches the web page
//   6. touch toolbar / floating button follow the theme
//   Screenshots of every built-in theme (dark and light) in the popup and the reader view.
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e8.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = process.argv[2] || '/workspace/shots';
const TH = path.join(SHOTS, 'themes');
const RPORT = 14597, SPORT = 8774;
const log = (...a) => console.log('[e2e8]', ...a);
const results = { checks: [] };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(150); } };
const rgb = (hex) => { const h = hex.replace('#', ''); return `rgb(${[0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).join(', ')})`; };
const rgba = (hex, a) => rgb(hex).replace('rgb(', 'rgba(').replace(')', `, ${a})`);

// the theme module, loaded in node for the expected values
import vm from 'node:vm';
const tctx = vm.createContext({}); vm.runInContext(fs.readFileSync(path.join(ROOT, 'extension/theme.js'), 'utf8'), tctx);
const T = tctx.OclTheme;
const THEMES = JSON.parse(JSON.stringify(T.BUILTIN));

// ---- local site: the article, plus the same page behind a strict CSP
const site = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  const f = path.join(ROOT, 'scripts', 'e2e-site', 'article.html');
  const headers = { 'Content-Type': 'text/html; charset=utf-8' };
  if (p === '/csp.html') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'none'; script-src 'unsafe-inline'";
  res.writeHead(200, headers); fs.createReadStream(f).pipe(res);
}).listen(SPORT, '127.0.0.1');
const PAGE = `http://127.0.0.1:${SPORT}/article.html`, CSPPAGE = `http://127.0.0.1:${SPORT}/csp.html`;

// ---- isolated receiver
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl8-'));
const tokenFile = path.join(tmp, 'token');
fs.writeFileSync(tokenFile, 'e2e8-token-' + crypto.randomBytes(8).toString('hex') + '\n', { mode: 0o600 });
const TOKEN = fs.readFileSync(tokenFile, 'utf8').trim();
let receiver = null;
async function startReceiver() {
  receiver = spawn('python3', [path.join(ROOT, 'server/org_clipper_server.py'), '--port', String(RPORT), '--token-file', tokenFile,
    '--elisp', path.join(ROOT, 'emacs/org-clipper.el'), '--spool', path.join(tmp, 'state/spool'), '-v'],
  { env: { ...process.env, XDG_STATE_HOME: path.join(tmp, 'state') }, stdio: ['ignore', 'ignore', fs.openSync(path.join(tmp, 'receiver.log'), 'a')] });
  for (let i = 0; i < 50; i++) { try { const r = await fetch(`http://127.0.0.1:${RPORT}/health`); if (r.ok) return; } catch (_) { /* not yet */ } await sleep(100); }
  throw new Error('receiver did not start');
}
process.on('exit', () => { try { if (receiver) receiver.kill(); } catch (_) {} });

fs.mkdirSync(TH, { recursive: true });
await startReceiver();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl8-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1100, height: 760 }, colorScheme: 'dark', acceptDownloads: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
const setSettings = (patch, replace = false) => sw.evaluate(async ([url, token, p, rep]) => {
  const cur = rep ? {} : ((await chrome.storage.local.get('settings')).settings || {});
  await chrome.storage.local.set({ settings: { ...OCL_DEFAULTS, ...cur, serverUrl: url, token, ...p } });
}, [`http://127.0.0.1:${RPORT}`, TOKEN, patch, replace]);
const getSettings = () => sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
await setSettings({}, true);
for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();
await sw.evaluate(() => templates(true));

const tabIdFor = (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
const inContent = (tabId, fn, arg) => sw.evaluate(async ([id, src, a]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('a', 'return (' + src + ')(a)'), args: [a === undefined ? null : a] });
  return r.result;
}, [tabId, fn.toString(), arg]);
const cssVar = (page, name) => page.evaluate((n) => document.documentElement.style.getPropertyValue(n), name);
const bgOf = (page, sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).backgroundColor, sel);

const page = await ctx.newPage();
await page.goto(PAGE);
const tab = await tabIdFor(page);
const selectText = (pg, text) => pg.evaluate((t) => {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(t); if (i < 0) continue;
    if (n.parentElement.closest('org-clipper-ui')) continue;
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length);
    getSelection().removeAllRanges(); getSelection().addRange(r); return true;
  }
  return false;
}, text);
const highlight = async (pg, tabId, text, color) => {
  expect(await selectText(pg, text), 'selected: ' + text);
  await inContent(tabId, (c) => window.__orgClipperHL.highlightSelection({ color: c }), color);
};
async function openPopup() {
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: 400, height: 640 });
  await pop.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tab}`);
  await pop.waitForFunction(() => { const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value; }, null, { timeout: 20000 });
  return pop;
}
const rootVar = (pg, n) => pg.evaluate((k) => document.documentElement.style.getPropertyValue(k), n);
const modeOf = (pg) => pg.evaluate(() => document.documentElement.dataset.theme);

// ------------------------------------------------- 1. default: Gruvbox everywhere
const G = THEMES[0];
for (const c of ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple']) {
  const phrase = { yellow: 'live on the keyboard', orange: 'breaks the flow', green: 'leader key opens', aqua: 'which-key in Doom Emacs', blue: 'mark the sentences', purple: 'one key is faster' }[c];
  await highlight(page, tab, phrase, c);
}
const orgBefore = await inContent(tab, () => JSON.stringify(window.__orgClipperHL.exportHighlights()));
expect(JSON.parse(orgBefore).map(h => h.color).join() === 'yellow,orange,green,aqua,blue,purple', 'six highlights, stored with their semantic colour names');
let th = await inContent(tab, () => window.__orgClipperHL._theme());
expect(th.mark && th.root.yellow === G.dark['hl-yellow'], 'page marks: gruvbox yellow painted on <html> (' + th.root.yellow + ')');
await inContent(tab, () => window.__orgClipperHL.setMode(true));
th = await inContent(tab, () => window.__orgClipperHL._theme());
expect(th.ui && th.ui.id === 'gruvbox' && th.ui.mode === 'dark' && th.ui.bar === rgb(G.dark.bg), 'highlighter bar: gruvbox dark background ' + th.ui.bar);
expect(th.ui.swYellow === rgb(G.dark['hl-yellow']), 'the bar swatch is the highlight colour');
await inContent(tab, () => window.__orgClipperHL.setMode(false));

let pop = await openPopup();
expect(await rootVar(pop, '--bg') === G.dark.bg && await modeOf(pop) === 'dark', 'popup: gruvbox dark');
expect(await pop.evaluate(() => getComputedStyle(document.body).backgroundColor) === rgb(G.dark.bg), 'popup body painted with gruvbox bg');
await pop.screenshot({ path: path.join(TH, 'gruvbox-dark-popup.png') });

// ------------------------------------------------- 2. options -> appearance: cards
const opt = await ctx.newPage();
await opt.setViewportSize({ width: 1100, height: 900 });
await opt.goto(`chrome-extension://${extId}/options/options.html`);
await opt.waitForSelector('#themeCards .card');
const cards = await opt.$$eval('#themeCards .card', els => els.map(e => ({ id: e.dataset.id, on: e.getAttribute('aria-checked'), text: e.textContent })));
expect(cards.map(c => c.id).join() === THEMES.map(t => t.id).join(), 'options lists the six built-in themes: ' + cards.map(c => c.id).join(', '));
expect(cards[0].on === 'true' && cards.slice(1).every(c => c.on === 'false'), 'gruvbox is the selected card by default');
expect(await opt.evaluate(() => document.getElementById('editor').hidden === false && document.getElementById('edName').disabled), 'built-in selected: editor is read-only');
expect(await opt.locator('#contrast .hd').first().textContent().then(t => /Contrast/.test(t)), 'contrast summary is shown');
await opt.locator('#appearance').screenshot({ path: path.join(TH, 'options-appearance-gruvbox.png') });

const reader = async (on) => inContent(tab, async (on) => { const R = window.__orgClipperReader; if (R.isOn() !== on) await R.toggle(); return R.isOn(); }, on);
for (const t of THEMES.slice(1)) {
  await opt.click(`#themeCards .card[data-id="${t.id}"]`);
  await waitFor(async () => (await rootVar(opt, '--bg')) === t.dark.bg, t.id + ' repaints the options page');
  expect(await modeOf(opt) === 'dark', `${t.id}: options page follows the (dark) system`);
  await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).root.yellow === t.dark['hl-yellow'], t.id + ' recolours the open page\'s marks live');
  th = await inContent(tab, () => window.__orgClipperHL._theme());
  expect(th.mark.bg === rgba(t.dark['hl-yellow'], t.highlight.opacity), `${t.id}: mark background is the theme's yellow (${th.mark.bg})`);
  const hlNow = await inContent(tab, () => JSON.stringify(window.__orgClipperHL.exportHighlights()));
  expect(hlNow === orgBefore, `${t.id}: stored highlights / Org export unchanged by the theme`);
  await inContent(tab, () => window.__orgClipperHL.setMode(true));
  th = await inContent(tab, () => window.__orgClipperHL._theme());
  expect(th.ui.id === t.id && th.ui.bar === rgb(t.dark.bg) && th.ui.swYellow === rgb(t.dark['hl-yellow']), `${t.id}: on-page UI painted (bar ${th.ui.bar})`);
  await inContent(tab, () => window.__orgClipperHL.setMode(false));
}

// ------------------------------------------------- 2b. every theme x mode: popup + reader shots and checks
expect(await reader(true), 'reader view opens');
await highlight(page, tab, 'Emacs users', 'yellow').catch(() => {});
for (const [c, phrase] of [['orange', 'one thing and then'], ['green', 'send only those'], ['aqua', 'three or four capture'], ['blue', 'own shortcuts'], ['purple', 'worth keeping']]) await highlight(page, tab, phrase, c);
await setSettings({ theme: 'dark' });
for (const t of THEMES) for (const mode of ['dark', 'light']) {
  await setSettings({ themeId: t.id, theme: mode, surfaces: {}, reader: {} });
  await waitFor(async () => (await rootVar(pop, '--bg')) === t[mode].bg, `${t.id}/${mode} popup`);
  expect(await modeOf(pop) === mode, `${t.id} ${mode}: popup variant`);
  await pop.screenshot({ path: path.join(TH, `${t.id}-${mode}-popup.png`) });
  await waitFor(async () => { const r = (await inContent(tab, () => window.__orgClipperReader._theme())).reader; return r && r.id === t.id && r.mode === mode; }, `${t.id}/${mode} reader`);
  const rt = await inContent(tab, () => window.__orgClipperReader._theme());
  expect(rt.reader.bg === rgb(t[mode].bg) && rt.reader.page === rgb(t[mode].bg), `${t.id} ${mode}: reader and page background ${rt.reader.bg}`);
  expect(rt.reader.fg === rgb(t[mode].fg), `${t.id} ${mode}: reader text colour`);
  expect(rt.mark && rt.mark.bg.startsWith('rgba('), `${t.id} ${mode}: reader marks tinted (${rt.mark.bg})`);
  await page.bringToFront();
  await page.screenshot({ path: path.join(TH, `${t.id}-${mode}-reader.png`) });
}
await reader(false);
await pop.bringToFront();

// ------------------------------------------------- 2c. light / dark / follow-system, via the options page controls
await opt.bringToFront();
await opt.click('#themeCards .card[data-id="nord"]');
await opt.selectOption('#theme', 'light');
await waitFor(async () => (await modeOf(opt)) === 'light', 'options: light');
expect(await rootVar(opt, '--bg') === THEMES[2].light.bg, 'nord light on the options page');
await waitFor(async () => (await rootVar(pop, '--bg')) === THEMES[2].light.bg, 'popup follows the mode');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).root.yellow === THEMES[2].light['hl-yellow'], 'page marks follow the mode');
await opt.selectOption('#theme', 'auto');
await waitFor(async () => (await modeOf(opt)) === 'dark', 'auto + dark system -> dark');
await page.emulateMedia({ colorScheme: 'light' }); await opt.emulateMedia({ colorScheme: 'light' }); await pop.emulateMedia({ colorScheme: 'light' });
await waitFor(async () => (await modeOf(opt)) === 'light', 'auto follows the system when it turns light (live)');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).root.yellow === THEMES[2].light['hl-yellow'], 'page marks follow the system change');
await page.emulateMedia({ colorScheme: 'dark' }); await opt.emulateMedia({ colorScheme: 'dark' }); await pop.emulateMedia({ colorScheme: 'dark' });
await waitFor(async () => (await modeOf(opt)) === 'dark', 'back to dark');

// per-surface overrides
await opt.click('#surfaces summary');
await opt.selectOption('#sf_popup_theme', 'dracula');
await opt.selectOption('#sf_page_mode', 'light');
await opt.selectOption('#sf_reader_theme', 'tokyo-night');
await waitFor(async () => (await rootVar(pop, '--bg')) === THEMES[3].dark.bg, 'popup override: dracula');
expect(await rootVar(opt, '--bg') === THEMES[2].dark.bg, 'options page keeps the global theme (nord)');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).root.yellow === THEMES[2].light['hl-yellow'], 'page surface override: nord, light');
expect(await reader(true), 'reader opens');
let rt = await inContent(tab, () => window.__orgClipperReader._theme());
expect(rt.reader.id === 'tokyo-night' && rt.reader.mode === 'dark', 'reader surface override: tokyo-night (' + rt.reader.id + ' ' + rt.reader.mode + ')');
await page.bringToFront();
await page.keyboard.press('b');     // the reader's own dark/light key still works
await waitFor(async () => (await inContent(tab, () => window.__orgClipperReader._theme())).reader.mode === 'light', 'reader key b flips the reader to light');
rt = await inContent(tab, () => window.__orgClipperReader._theme());
expect(rt.reader.id === 'tokyo-night' && rt.reader.bg === rgb(THEMES[5].light.bg), 'reader light = tokyo-night day');
await reader(false);
await page.keyboard.press('b').catch(() => {});
await setSettings({ reader: {}, surfaces: {} });

// ------------------------------------------------- 3. custom theme: duplicate, edit, contrast, css
await opt.bringToFront();
await opt.click('#themeCards .card[data-id="gruvbox"]');
await opt.click('#thDup');
await waitFor(async () => (await opt.$$('#themeCards .card')).length === 7, 'a 7th card (custom) appears');
const cid = await opt.$eval('#themeCards .card[aria-checked="true"]', e => e.dataset.id);
expect(/^custom-gruvbox/.test(cid), 'duplicate: selected custom theme ' + cid);
expect(await opt.evaluate(() => !document.getElementById('edName').disabled && !document.getElementById('edDelete').hidden), 'custom: editor enabled');
await opt.fill('#edName', 'Midnight test');
const setColor = (k, v) => opt.evaluate(([key, val]) => { const i = document.querySelector(`#edTokens input[type=color][data-k="${key}"]`); i.value = val; i.dispatchEvent(new Event('input', { bubbles: true })); }, [k, v]);
await setColor('bg', '#101820'); await setColor('accent', '#ff3366'); await setColor('hl-yellow', '#00ff88'); await setColor('on-accent', '#101820');
await waitFor(async () => (await rootVar(opt, '--bg')) === '#101820', 'the options page repaints live while editing');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).root.yellow === '#00ff88', 'open page: mark colour follows the editor');
expect(await rootVar(pop, '--bg') === '#101820' && await rootVar(pop, '--accent') === '#ff3366', 'popup: edited colours applied');
expect(await opt.evaluate(() => getComputedStyle(document.getElementById('pv')).getPropertyValue('--bg').trim()) === '#101820', 'the preview shows the working copy');
// contrast warning on a text token
await setColor('fg', '#202830');
await waitFor(async () => (await opt.$$('#contrast .cb.fail')).length > 0, 'contrast warning appears for unreadable text');
const warn = await opt.$eval('#contrast', e => e.textContent);
expect(/Text on background/.test(warn) && /needs 4\.5:1/.test(warn), 'warning names the pairing and the ratio: ' + warn.slice(0, 90));
expect(await opt.$eval('#edTokens .tok[data-k="fg"] .w', e => e.textContent) === '⚠', 'the fg token row carries ⚠');
await setColor('fg', '#e8eef5');
await waitFor(async () => (await opt.$$('#contrast .cb.fail')).length === 0, 'warning clears once readable');
// hex field
await opt.fill('#edTokens input[type=text][data-k="red"]', 'zzz'); await opt.press('#edTokens input[type=text][data-k="red"]', 'Tab');
expect(await opt.$eval('#edTokens input[type=text][data-k="red"]', e => e.classList.contains('bad')), 'invalid hex is flagged');
await opt.fill('#edTokens input[type=text][data-k="red"]', 'e04050'); await opt.press('#edTokens input[type=text][data-k="red"]', 'Tab');
await waitFor(async () => (await getSettings()).customThemes[cid].dark.red === '#e04050', 'hex without # accepted and saved');
// shape + highlight style
await opt.$eval('#edRadius', (e) => { e.value = 0; e.dispatchEvent(new Event('input', { bubbles: true })); });
await opt.$eval('#edSpace', (e) => { e.value = 1.4; e.dispatchEvent(new Event('input', { bubbles: true })); });
await opt.selectOption('#edHlStyle', 'underline');
await opt.fill('#edFontMono', '"Fira Code", monospace');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).mark.line.includes('underline'), 'marks switch to the underline style');
th = await inContent(tab, () => window.__orgClipperHL._theme());
expect(th.mark.bg === 'rgba(0, 0, 0, 0)', 'underline style: no background fill (' + th.mark.bg + ')');
await inContent(tab, () => window.__orgClipperHL.setMode(true));
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).ui.barBorder === '0px', 'on-page UI: radius 0');
await inContent(tab, () => window.__orgClipperHL.setMode(false));
expect(await rootVar(opt, '--ocl-space') === '1.4' && await rootVar(pop, '--ocl-radius') === '0px', 'spacing and radius reach the popup and options page');
expect(/Fira Code/.test(await rootVar(opt, '--ocl-font-mono')), 'monospace font applied');
// css snippet
await opt.fill('#edCss', '.bar { border-width: 3px; }\n.wk { font-size: 15px; }\n.x { background: url(http://evil.example/p.png); }\n@import "http://evil.example/x.css";');
await waitFor(async () => /Removed/.test(await opt.textContent('#edCssNotes')), 'sanitizer reports what it removed');
expect(/url\(\)/.test(await opt.textContent('#edCssNotes')) && /@import/.test(await opt.textContent('#edCssNotes')), 'notes mention url() and @import');
await inContent(tab, () => window.__orgClipperHL.setMode(true));
await waitFor(async () => /border-width: 3px/.test((await inContent(tab, () => window.__orgClipperHL._theme())).ui.custom), 'custom CSS reaches the on-page UI shadow root');
th = await inContent(tab, () => window.__orgClipperHL._theme());
expect(!/evil|url\(|@import/.test(th.ui.custom), 'no remote url() or @import survives in the applied CSS: ' + JSON.stringify(th.ui.custom).slice(0, 80));
await inContent(tab, () => window.__orgClipperHL.setMode(false));
const stored = (await getSettings()).customThemes[cid];
expect(!/evil|url\(|@import/.test(stored.css) && /border-width: 3px/.test(stored.css), 'stored theme holds only the sanitized CSS');
// the web page itself is untouched by the snippet
expect(await page.evaluate(() => [...document.styleSheets].every(s => !(s.ownerNode && /border-width: 3px/.test(s.ownerNode.textContent || '')))), 'no clipper CSS leaks into the page\'s own stylesheets');
await opt.locator('#appearance').screenshot({ path: path.join(TH, 'options-appearance-custom-editor.png') });
await sleep(400);

// ------------------------------------------------- 3b. export / import
const [dl] = await Promise.all([opt.waitForEvent('download'), opt.click('#thExport')]);
const exported = path.join(tmp, 'exported.json');
await dl.saveAs(exported);
const ej = JSON.parse(fs.readFileSync(exported, 'utf8'));
expect(ej.format === 'org-web-clipper-theme' && ej.name === 'Midnight test' && ej.dark.bg === '#101820' && ej.highlight.style === 'underline', 'export: theme JSON with the edits (' + dl.suggestedFilename() + ')');
await opt.setInputFiles('#thImport', exported);
await waitFor(async () => (await opt.$$('#themeCards .card')).length === 8, 'import adds a card (never overwrites)');
const iid = await opt.$eval('#themeCards .card[aria-checked="true"]', e => e.dataset.id);
expect(iid !== cid, 'imported under a new id: ' + iid);
// hostile and broken files
const evil = path.join(tmp, 'evil.json');
fs.writeFileSync(evil, JSON.stringify({ format: 'org-web-clipper-theme', id: 'gruvbox', name: '<b>Evil</b>', dark: { bg: 'javascript:alert(1)', fg: '#ffffff' }, css: '.a{background:url(https://evil.example/t.png)} @import url(x);', shape: { fontUi: 'x; background: url(y)' } }));
await opt.setInputFiles('#thImport', evil);
await waitFor(async () => (await opt.$$('#themeCards .card')).length === 9, 'a hostile file imports as a plain custom theme');
const eid = await opt.$eval('#themeCards .card[aria-checked="true"]', e => e.dataset.id);
const es = (await getSettings()).customThemes[eid];
expect(eid !== 'gruvbox' && !/[<>]/.test(es.name) && es.css === '' && es.shape.fontUi === '' && /^#[0-9a-f]{6}$/.test(es.dark.bg), 'hostile import neutralised (id, name, css, font, colour)');
const junk = path.join(tmp, 'junk.json'); fs.writeFileSync(junk, '{"format":"nope"}');
await opt.setInputFiles('#thImport', junk);
await waitFor(async () => /Import failed/.test(await opt.textContent('#thMsg')), 'a foreign file is refused with a message');
expect((await opt.$$('#themeCards .card')).length === 9, 'refused import adds nothing');

// ------------------------------------------------- 3c. delete + reset
await opt.click(`#themeCards .card[data-id="${eid}"]`);
await opt.click('#edDelete');
expect(/again/.test(await opt.textContent('#edDelete')), 'delete asks for a second click');
await opt.click('#edDelete');
await waitFor(async () => (await opt.$$('#themeCards .card')).length === 8, 'deleted');
expect(await opt.$eval('#themeCards .card[aria-checked="true"]', e => e.dataset.id) === 'gruvbox', 'falls back to gruvbox after deleting the selected theme');
await opt.click(`#themeCards .card[data-id="${cid}"]`);
await opt.selectOption('#sf_popup_theme', 'nord');
await waitFor(async () => (await rootVar(pop, '--bg')) === THEMES[2].dark.bg, 'override applied');
await opt.click('#thReset');
await waitFor(async () => (await rootVar(opt, '--bg')) === G.dark.bg, 'reset: options back to gruvbox');
const st = await getSettings();
expect(st.themeId === 'gruvbox' && st.theme === 'auto' && Object.keys(st.surfaces).length === 0 && Object.keys(st.customThemes).length === 2, 'reset: gruvbox, follow system, no overrides, custom themes kept (' + Object.keys(st.customThemes).length + ')');
await waitFor(async () => (await rootVar(pop, '--bg')) === G.dark.bg, 'reset: popup back to gruvbox');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL._theme())).root.yellow === G.dark['hl-yellow'], 'reset: marks back to gruvbox yellow');
expect(await inContent(tab, () => JSON.stringify(window.__orgClipperHL.exportHighlights())) === orgBefore, 'highlights still identical after all of it');
await opt.locator('#appearance').screenshot({ path: path.join(TH, 'options-appearance-gruvbox-after-reset.png') });

// ------------------------------------------------- 4. strict CSP page
await setSettings({ themeId: 'catppuccin', theme: 'dark' });
const csp = await ctx.newPage();
await csp.goto(CSPPAGE);
const ctab = await tabIdFor(csp);
await highlight(csp, ctab, 'live on the keyboard', 'orange');
th = await inContent(ctab, () => window.__orgClipperHL._theme());
expect(th.mark.bg.startsWith('rgba(250, 179, 135'), 'strict-CSP page: mark painted in catppuccin orange (' + th.mark.bg + ')');
expect(th.root.yellow === THEMES[1].dark['hl-yellow'], 'strict-CSP page: custom properties set through the CSSOM');
await csp.close();

// ------------------------------------------------- 5. touch UI follows the theme
await setSettings({ themeId: 'dracula', theme: 'dark', reader: { fab: 'on', toolbar: 'on' } });
await page.bringToFront();
await waitFor(async () => (await inContent(tab, () => window.__orgClipperReader._theme())).touch, 'floating button exists');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperReader._theme())).touch.id === 'dracula', 'touch UI repainted: dracula');
rt = await inContent(tab, () => window.__orgClipperReader._theme());
expect(rt.touch.fab === rgb(THEMES[3].dark.accent), 'floating button is the accent colour (' + rt.touch.fab + ')');
await selectText(page, 'mark the sentences');
await page.mouse.up();
await sleep(300);
await setSettings({ themeId: 'nord', theme: 'light' });
await waitFor(async () => (await inContent(tab, () => window.__orgClipperReader._theme())).touch.mode === 'light', 'touch UI: nord light');
rt = await inContent(tab, () => window.__orgClipperReader._theme());
expect(rt.touch.fab === rgb(THEMES[2].light.accent), 'floating button follows the light variant');

// a reader custom CSS rule
await setSettings({ themeId: 'gruvbox', theme: 'dark', reader: {}, customThemes: { 'custom-x': { name: 'RCSS', basedOn: 'gruvbox', dark: THEMES[0].dark, light: THEMES[0].light, css: '.ocl-r-head h1 { letter-spacing: 7px; }' } } });
await setSettings({ themeId: 'custom-x' });
expect(await reader(true), 'reader opens with a custom CSS theme');
await waitFor(async () => (await page.evaluate(() => getComputedStyle(document.querySelector('org-clipper-reader h1')).letterSpacing)) === '7px', 'reader: custom CSS applied (scoped to the reader)');
expect(await page.evaluate(() => getComputedStyle(document.querySelector('org-clipper-reader').parentElement).letterSpacing) !== '7px', 'custom CSS did not leak out of the reader');
await reader(false);

log('ALL OK:', results.checks.length, 'checks');
await ctx.close(); site.close(); receiver.kill();
console.log(JSON.stringify({ checks: results.checks.length, shots: fs.readdirSync(TH).length }));
