// End-to-end test (v0.10.0), real Chromium + unpacked Chrome build, no receiver. Local mode, Downloads writer.
//   Phone (412x915, touch emulation, Android UA):
//     A. the floating button is there by default, even on a page that is not an article; it is >= 64 px, in the
//        bottom-right corner within thumb reach; it can be dragged and the spot is remembered; 'off' removes it
//     B. tap -> reader view; the top bar has big targets and the capture button; the capture sheet is a bottom sheet
//        with the template picker, the destination (Downloads/org-clips) and the Syncthing hint, highlighter, Clip
//     C. the template choice is remembered (settings.readerTemplate) and active in a new tab; Clip files a real
//        .org file into Downloads/org-clips
//     D. the toolbar popup is a small launcher that opens reader view (no full form, no folder prompt)
//   Desktop: the popup is still the full form; the floating button stays off in auto mode; the capture sheet opens as a dropdown
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e11.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = path.join(process.argv[2] || '/workspace/shots', 'v0100');
const SPORT = 8777;
const log = (...a) => console.log('[e2e11]', ...a);
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(120); } };
const shot = (n) => path.join(SHOTS, n + '.png');
fs.mkdirSync(SHOTS, { recursive: true });

const site = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  const f = path.join(ROOT, 'scripts', 'e2e-site', p === '/plain.html' ? 'plain.html' : 'article.html');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(f).pipe(res);
}).listen(SPORT, '127.0.0.1');
const ARTICLE = `http://127.0.0.1:${SPORT}/article.html`;
const PLAIN = `http://127.0.0.1:${SPORT}/plain.html`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl11-'));
const DL = path.join(tmp, 'downloads'); fs.mkdirSync(DL);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl11-profile-'));
fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: DL, prompt_for_download: false, directory_upgrade: true }, savefile: { default_directory: DL } }));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1100, height: 800 }, colorScheme: 'dark', acceptDownloads: false,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
const EXTURL = (p) => `chrome-extension://${extId}/${p}`;
await sleep(800);
for (const p of ctx.pages()) if (p.url() !== 'about:blank' && !p.url().includes('onboarding')) await p.close();
{ const c = await ctx.newCDPSession(ctx.pages()[0]); await c.send('Browser.setDownloadBehavior', { behavior: 'default' }); }
const setSettings = (patch) => sw.evaluate(async (p) => { await oclSaveSettings(p); await chrome.storage.local.remove('templates'); }, patch);
const getSettings = () => sw.evaluate(async () => ({ ...OCL_DEFAULTS, ...((await chrome.storage.local.get('settings')).settings || {}) }));
const tabIdFor = (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).filter(t => t.url === u).pop().id, page.url());
const inContent = (tabId, fn, arg) => sw.evaluate(async ([id, src, a]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('a', 'return (' + src + ')(a)'), args: [a ?? null] });
  return r.result;
}, [tabId, fn.toString(), arg]);
await setSettings({ mode: 'local', localWriter: 'downloads', localDownloadsDir: 'org-clips' });

// ------------------------------------------------------------ a phone tab
async function phone(url) {
  const pg = await ctx.newPage();
  const cdp = await ctx.newCDPSession(pg);
  await pg.setViewportSize({ width: 412, height: 915 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0' });
  await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' }).catch(() => {});
  const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const tap = async (x, y) => { await touch('touchStart', x, y); await sleep(40); await touch('touchEnd'); };
  const drag = async (x0, y0, x1, y1) => { await touch('touchStart', x0, y0); for (let i = 1; i <= 8; i++) { await touch('touchMove', x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8); await sleep(20); } await touch('touchEnd'); };
  await pg.goto(url);
  await sleep(1200);
  return { pg, cdp, tap, drag, id: await tabIdFor(pg) };
}
const rects = (id) => inContent(id, () => window.__orgClipperReader._touchRects());
const center = (r) => [r.x + r.width / 2, r.y + r.height / 2];

// ============================================================ A. FAB by default, on a page that is not an article
let m = await phone(PLAIN);
let tr = await rects(m.id);
expect(tr.fab && tr.fab.width >= 64 && tr.fab.height >= 64, `phone: the floating button is on a non-article page by default, ${Math.round(tr.fab.width)}x${Math.round(tr.fab.height)} px`);
expect(tr.fab.x + tr.fab.width > 412 - 30 && tr.fab.y + tr.fab.height > 915 - 120, 'phone: the button sits bottom-right, within thumb reach');
await m.pg.screenshot({ path: shot('01-fab-plain-page') });
expect((await getSettings()).reader.fab === undefined || (await getSettings()).reader.fab === 'auto', 'the setting is still the default (auto): nothing was switched on');
// drag it to the middle left and see it move without opening reader view
const [fx, fy] = center(tr.fab);
await m.drag(fx, fy, 70, 500);
await sleep(300);
let tr2 = await rects(m.id);
expect(tr2.fab && tr2.fab.x < 150 && Math.abs(tr2.fab.y - 468) < 80, `phone: dragging moves the button (now at ${Math.round(tr2.fab.x)},${Math.round(tr2.fab.y)})`);
expect(!(await m.pg.$('org-clipper-reader')), 'phone: a drag does not open reader view');
await m.pg.screenshot({ path: shot('02-fab-dragged') });
const saved = await sw.evaluate(async () => (await chrome.storage.local.get('fabPos')).fabPos);
expect(saved && Number.isFinite(saved.r) && Number.isFinite(saved.b), 'the spot is remembered: ' + JSON.stringify(saved));
await m.pg.reload(); await sleep(1200);
tr2 = await rects(m.id);
expect(tr2.fab && tr2.fab.x < 150, 'after a reload the button is where it was left');
await m.tap(...center(tr2.fab));
await waitFor(async () => !!(await m.pg.$('org-clipper-reader')), 'a tap opens reader view');
// back to the corner for the rest
await sw.evaluate(() => chrome.storage.local.remove('fabPos'));
await m.pg.close();
// 'off' removes it
await setSettings({ reader: { fab: 'off' } });
m = await phone(PLAIN);
expect((await rects(m.id)).fab === null, "phone: fab 'off' keeps the button away");
await m.pg.close();
await setSettings({ reader: {} });

// ============================================================ B. reader view: bar + capture sheet
m = await phone(ARTICLE);
tr = await rects(m.id);
expect(tr.fab && tr.fab.width >= 64, 'phone: the button is on the article page');
await m.pg.screenshot({ path: shot('03-fab-article') });
await m.tap(...center(tr.fab));
await m.pg.waitForSelector('org-clipper-reader', { timeout: 8000 });
await sleep(700);
const bar = await m.pg.evaluate(() => {
  const top = document.querySelector('org-clipper-reader .ocl-r-top').getBoundingClientRect();
  const bs = [...document.querySelectorAll('org-clipper-reader .ocl-r-top button')].filter(b => b.offsetParent).map(b => { const r = b.getBoundingClientRect(); return { k: b.dataset.k || b.textContent, w: r.width, h: r.height, right: r.right }; });
  return { top: { w: top.width, h: top.height }, bs, over: document.documentElement.scrollWidth > innerWidth };
});
expect(bar.bs.length >= 5 && bar.bs.every(b => b.w >= 44 && b.h >= 44 && b.right <= 413), `phone: top bar has ${bar.bs.length} buttons, all >= 44 px and on screen`);
expect(bar.bs.some(b => b.k === 'cap') && bar.bs.some(b => b.k === 'clip'), 'phone: the bar has the capture (📋) and Clip buttons');
expect(!bar.over, 'phone: no sideways scroll');
await m.pg.screenshot({ path: shot('04-reader-bar') });
// the button in reader view is the capture button
let tr3 = await rects(m.id);
expect(tr3.fab && tr3.fab.width >= 64, 'phone: the corner button stays in reader view');
await m.tap(...center(tr3.fab));
await waitFor(() => m.pg.isVisible('org-clipper-reader .ocl-r-sheet'), 'the corner button opens the capture sheet');
await sleep(500);
const sheet = await m.pg.evaluate(() => {
  const s = document.querySelector('org-clipper-reader .ocl-r-sheet').getBoundingClientRect();
  const ctl = [...document.querySelectorAll('org-clipper-reader .ocl-r-sheet select, org-clipper-reader .ocl-r-sheet button')].filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return { n: e.dataset.k || e.textContent, w: r.width, h: r.height }; });
  return { rect: { x: s.x, y: s.y, w: s.width, h: s.height, bottom: s.bottom }, ctl };
});
sheet.api = await inContent(m.id, () => window.__orgClipperReader._sheet());
expect(Math.abs(sheet.rect.bottom - 915) < 2 && sheet.rect.w >= 410, `phone: the sheet is a bottom sheet (${Math.round(sheet.rect.w)}x${Math.round(sheet.rect.h)} at the bottom edge)`);
expect(sheet.ctl.every(c => c.h >= 44), 'phone: every control in the sheet is >= 44 px high: ' + sheet.ctl.map(c => c.n + ':' + Math.round(c.h)).join(' '));
expect(sheet.api.templates.length >= 3 && sheet.api.template, `the sheet lists the templates (${sheet.api.templates.join(', ')}), active: ${sheet.api.template}`);
expect(/Downloads\/org-clips/.test(sheet.api.destText) && /Syncthing/.test(sheet.api.hint), `the destination is shown with the hint: ${sheet.api.destText} · ${sheet.api.hint}`);
expect(sheet.api.dest === '', 'on a browser without folder access there is no destination choice, just the indicator');
await m.pg.screenshot({ path: shot('05-capture-sheet') });
// Share to app (0.10.1): shown on touch; this Chromium has no share sheet, so the Org text is copied (the fallback)
expect(await m.pg.isVisible('org-clipper-reader .ocl-r-sheet [data-k=share]'), 'phone: the sheet has “Share to app”');
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://127.0.0.1:${SPORT}` });
await m.pg.click('org-clipper-reader .ocl-r-sheet [data-k=share]');
const shared = await waitFor(async () => { const t = await m.pg.evaluate(() => navigator.clipboard.readText().catch(() => '')); return /^http:\/\/127\.0\.0\.1/.test(t) ? t : ''; }, 'the clip text is copied when there is no share sheet');
expect(shared.split('\n')[0] === ARTICLE && /^\* /.test(shared.split('\n')[1]), 'shared text: page URL on the first line, then the Org entry: ' + JSON.stringify(shared.split('\n').slice(0, 2)));
await waitFor(async () => !(await m.pg.isVisible('org-clipper-reader .ocl-r-sheet')) || true, 'ok');
await sleep(300);
if (!(await m.pg.isVisible('org-clipper-reader .ocl-r-sheet'))) await m.tap(...center((await rects(m.id)).fab));
await waitFor(() => m.pg.isVisible('org-clipper-reader .ocl-r-sheet'), 'the sheet is open again');

// ============================================================ C. remembered template, a real clip
const options = sheet.api.templates;
const other = options.find(k => k !== sheet.api.template);
await m.pg.selectOption('org-clipper-reader .ocl-r-sheet select[data-k=tpl]', other);
await waitFor(async () => (await getSettings()).readerTemplate === other, 'the template choice is saved');
const active = await sw.evaluate(async (id) => (await chrome.storage.session.get('active:' + id))['active:' + id], m.id);
expect(active === other, `the tab's active template is “${other}”`);
await m.pg.close();
m = await phone(ARTICLE);       // a new tab, nothing chosen in it
await m.tap(...center((await rects(m.id)).fab));
await m.pg.waitForSelector('org-clipper-reader', { timeout: 8000 });
await waitFor(async () => (await sw.evaluate(async (id) => (await chrome.storage.session.get('active:' + id))['active:' + id], m.id)) === other, 'the next reader view starts with the remembered template');
expect(true, 'a new tab starts with the remembered template “' + other + '”');
await m.tap(...center((await m.pg.evaluate(() => document.querySelector('org-clipper-reader .ocl-r-top [data-k=cap]').getBoundingClientRect().toJSON()))));
await waitFor(() => m.pg.isVisible('org-clipper-reader .ocl-r-sheet'), 'the 📋 button in the bar opens the sheet');
const sel = (await inContent(m.id, () => window.__orgClipperReader._sheet())).template;
expect(sel === other, 'the sheet shows the remembered template');
// Clip page from the sheet
const before = await sw.evaluate(async () => (await chrome.downloads.search({})).length);
await m.pg.click('org-clipper-reader .ocl-r-sheet [data-k=clippage]');
const dl = await waitFor(async () => { const l = await sw.evaluate(async () => await chrome.downloads.search({ orderBy: ['-startTime'] })); return l.length > before && l[0].state === 'complete' ? l[0] : null; }, 'a clip is downloaded', 20000);
expect(/org-clips\/.*\.org$/.test(dl.filename) && fs.existsSync(dl.filename), 'Clip page filed a real file: ' + dl.filename.replace(DL, 'Downloads'));
expect(/Keyboard Clipping Field Notes/.test(fs.readFileSync(dl.filename, 'utf8')), 'the file holds the article');
await m.pg.screenshot({ path: shot('06-after-clip') });
await m.pg.close();

// ============================================================ D. popup on a phone
const pp = await ctx.newPage();
const pc = await ctx.newCDPSession(pp);
await pp.setViewportSize({ width: 412, height: 915 });
await pc.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await pc.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0' });
await pp.goto(EXTURL('popup/popup.html'));
await pp.waitForSelector('body.mini');
await sleep(500);
const mini = await pp.evaluate(() => ({ mini: !document.getElementById('mini').hidden, main: getComputedStyle(document.querySelector('main')).display, clip: getComputedStyle(document.querySelector('footer')).display,
  hint: document.getElementById('miniHint').textContent, btn: document.getElementById('miniReader').getBoundingClientRect().height, w: document.body.getBoundingClientRect().width }));
expect(mini.mini && mini.main === 'none' && mini.clip === 'none', 'phone popup: a small launcher, not the full form ' + JSON.stringify(mini));
expect(/Downloads\/org-clips/.test(mini.hint) && mini.btn >= 48 && mini.w <= 413, `phone popup: hint "${mini.hint}", button ${Math.round(mini.btn)} px, fits the screen`);
await pp.screenshot({ path: shot('07-phone-popup') });
await pp.close();

// ============================================================ desktop is unchanged
const d = await ctx.newPage();
await d.goto(ARTICLE); await sleep(1200);
const dt = await rects(await tabIdFor(d));
expect(dt.fab === null, 'desktop: no floating button in auto mode');
const dtab = await tabIdFor(d);
const dpop = await ctx.newPage();
await dpop.setViewportSize({ width: 400, height: 680 });
await dpop.goto(EXTURL(`popup/popup.html?tab=${dtab}`));
await dpop.waitForFunction(() => { const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value; }, null, { timeout: 20000 });
expect(!(await dpop.evaluate(() => document.body.classList.contains('mini'))) && await dpop.isVisible('#clip'), 'desktop: the popup is the full form');
await dpop.close();
// a Chromium with folder access: pick a folder (the native picker cannot be driven headless: an OPFS directory stands in)
const onb = await ctx.newPage();
await onb.goto(EXTURL('onboarding/onboarding.html'));
await onb.waitForSelector('#pick:not([hidden])');
await onb.evaluate(async () => { const r = await navigator.storage.getDirectory(); const h = await r.getDirectoryHandle('myorg', { create: true }); window.showDirectoryPicker = async () => h; });
await onb.click('#pick');
await onb.waitForSelector('#done:not([hidden])');
await onb.close();
await d.bringToFront();
await inContent(dtab, () => window.__orgClipperReader.enter());
await d.waitForSelector('org-clipper-reader');
await d.click('org-clipper-reader .ocl-r-top [data-k=cap]');
await waitFor(() => d.isVisible('org-clipper-reader .ocl-r-sheet'), 'desktop: the capture sheet opens');
const dsheet = await d.evaluate(() => { const r = document.querySelector('org-clipper-reader .ocl-r-sheet').getBoundingClientRect(); return { w: r.width, right: r.right, bottom: r.bottom }; });
expect(dsheet.w <= 361 && dsheet.bottom < 600, 'desktop: the sheet is a dropdown under the bar, not a bottom sheet');
expect(!(await d.isVisible('org-clipper-reader .ocl-r-sheet [data-k=share]')), 'desktop: no “Share to app” button');
await d.screenshot({ path: shot('08-desktop-sheet') });
let ds = await inContent(dtab, () => window.__orgClipperReader._sheet());
expect(ds.dest === 'auto' && /myorg/.test(await d.textContent('org-clipper-reader .ocl-r-sheet [data-k=dest]')), 'desktop Chromium: the sheet offers the folder “myorg” and Downloads, folder selected');
await d.selectOption('org-clipper-reader .ocl-r-sheet select[data-k=dest]', 'downloads');
await waitFor(async () => (await getSettings()).localWriter === 'downloads', 'choosing Downloads in the sheet is saved (localWriter)');
await waitFor(async () => (await inContent(dtab, () => window.__orgClipperReader._sheet())).dest === 'downloads', 'the sheet follows');
await d.selectOption('org-clipper-reader .ocl-r-sheet select[data-k=dest]', 'auto');
await waitFor(async () => (await getSettings()).localWriter === 'auto', 'choosing the folder again is saved too');
await d.keyboard.press('Escape');
await waitFor(async () => !(await d.isVisible('org-clipper-reader .ocl-r-sheet')), 'Esc closes the sheet');

log('ALL OK');
await ctx.close();
site.close();
