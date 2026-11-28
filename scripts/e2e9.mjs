// End-to-end test (v0.9, local-first): real Chromium + unpacked Chrome build, NO receiver for steps 1-9.
//   1. a fresh install opens the onboarding page; choosing a folder (the picker stubbed with an OPFS folder) sets Local mode
//   2. popup in Local mode: built-in templates, "Local · writing to the folder", Save images disabled (Server only), exact preview
//   3. clips are written by the extension itself: standalone file (wn), date tree (wa), bookmarks under a heading (wb, twice),
//      reading notes with highlights as subheadings + colour tags (wr), quick clip (Alt+Shift+K path), template fields
//   4. folder access lost: the clip waits in the queue, Reconnect (or Clip) in the popup is the user gesture and flushes the queue
//   5. Downloads mode: each clip is its own file in Downloads/<subfolder>/, conflict-safe names, notice for "under a heading" templates
//   6. Options -> Local templates: list, editor with live preview and validation (no Lisp), save, export, import, reset
//   7. reader view + highlights + tags work in Local mode; phone emulation: onboarding and popup touch targets
//   8. import templates from a receiver (one-shot) and switch to Server mode and back (needs the live Doom Emacs)
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e9.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = path.join(process.argv[2] || '/workspace/shots', 'local');
const RPORT = 14598, SPORT = 8775;
const log = (...a) => console.log('[e2e9]', ...a);
const results = { checks: [] };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(150); } };
const shot = (n) => path.join(SHOTS, n + '.png');
fs.mkdirSync(SHOTS, { recursive: true });

const site = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  const f = path.join(ROOT, 'scripts', 'e2e-site', p === '/reader.html' ? 'reader.html' : 'article.html');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(f).pipe(res);
}).listen(SPORT, '127.0.0.1');
const PAGE = `http://127.0.0.1:${SPORT}/article.html`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl9-'));
const DL = path.join(tmp, 'downloads');
fs.mkdirSync(DL);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl9-profile-'));
// downloads go straight to DL (the extension's chrome.downloads, no Playwright interception)
fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: DL, prompt_for_download: false, directory_upgrade: true }, savefile: { default_directory: DL } }));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1100, height: 800 }, colorScheme: 'dark', acceptDownloads: false,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let receiver = null;
process.on('exit', () => { try { if (receiver) receiver.kill(); } catch (_) {} });
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
const EXTURL = (p) => `chrome-extension://${extId}/${p}`;
const getSettings = () => sw.evaluate(async () => ({ ...OCL_DEFAULTS, ...((await chrome.storage.local.get('settings')).settings || {}) }));
const setSettings = (patch) => sw.evaluate(async (p) => { await oclSaveSettings(p); await chrome.storage.local.remove('templates'); }, patch);
const tabIdFor = (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
const inContent = (tabId, fn, arg) => sw.evaluate(async ([id, src, a]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('a', 'return (' + src + ')(a)'), args: [a === undefined ? null : a] });
  return r.result;
}, [tabId, fn.toString(), arg]);

// ------------------------------------------------- 1. onboarding on first install
const onb = await waitFor(() => ctx.pages().find(p => p.url().includes('/onboarding/onboarding.html')), 'the onboarding tab opens on install', 10000);
await onb.setViewportSize({ width: 1000, height: 800 });
await onb.waitForSelector('#pick:not([hidden])');
let s0 = await getSettings();
expect(!s0.mode && !s0.token, 'fresh install: no mode, no token yet');
expect(await sw.evaluate(() => oclMode({ ...OCL_DEFAULTS })) === 'local', 'a fresh install defaults to Local mode');
expect(await onb.isVisible('#cardLocal') && await onb.isVisible('#cardServer') && /recommended/.test(await onb.textContent('#cardLocal h2')), 'onboarding: Local (recommended) and Server (advanced) choices');
await onb.screenshot({ path: shot('onboarding') });
// the native folder picker cannot be driven headless: hand it an OPFS folder (same handle type, same origin)
await onb.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const d = await root.getDirectoryHandle('org', { create: true });
  window.showDirectoryPicker = async () => d;
});
await onb.click('#pick');
await onb.waitForSelector('#done:not([hidden])');
expect(/writes|written to “org”/.test(await onb.textContent('#doneText')), 'onboarding: folder chosen, done: ' + (await onb.textContent('#doneText')).slice(0, 60));
s0 = await getSettings();
expect(s0.mode === 'local' && s0.localWriter === 'auto', 'settings: mode local, writer auto (folder)');
const st = await sw.evaluate(() => oclLocalState());
expect(st.writer === 'folder' && st.folder === 'org' && st.permission === 'granted', 'service worker sees the folder handle (IndexedDB) with permission granted');

// files in the OPFS "org" folder, read from an extension page
const files = () => sw.evaluate(async () => {
  const out = {};
  const walk = async (d, rel) => { for await (const [n, h] of d.entries()) { if (h.kind === 'directory') await walk(h, rel + n + '/'); else out[rel + n] = await (await h.getFile()).text(); } };
  await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('org'), '');
  return out;
});
expect(Object.keys(await files()).length === 0, 'the folder starts empty');

// ------------------------------------------------- 2. popup in Local mode
const page = await ctx.newPage();
await page.goto(PAGE);
await page.waitForTimeout(400);
const tab = await tabIdFor(page);
async function openPopup(tabId = tab, w = 400) {
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: w, height: 680 });
  await pop.goto(EXTURL(`popup/popup.html?tab=${tabId}`));
  await pop.waitForFunction(() => { const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value; }, null, { timeout: 20000 });
  return pop;
}
async function clipFrom(pop, key, fill = {}) {
  await pop.selectOption('#template', key);
  await pop.waitForTimeout(150);
  for (const [sel, v] of Object.entries(fill)) await pop.fill(sel, v);
  await pop.click('#clip');
  await pop.waitForFunction(() => /Clipped|failed|queue|Fill in/i.test(document.getElementById('msg').textContent), null, { timeout: 20000 });
  return pop.textContent('#msg');
}
let pop = await openPopup();
const keys = await pop.$$eval('#template option', os => os.map(o => o.value));
expect(keys.join() === 'wn,wa,wb,wk,wr', 'popup: the built-in local templates ' + keys.join(','));
await waitFor(async () => /Local · writing to the folder “org”/.test(await pop.textContent('#connText')), 'popup: Local status line');
expect(await pop.isDisabled('#o_save_images') && await pop.isVisible('#saveImagesNote'), 'popup: Save images is disabled with "(Server mode)"');
expect(await pop.isHidden('#reconnect'), 'popup: no Reconnect button while access is granted');
expect(await pop.isVisible('#readerBar') && await pop.isVisible('#readerBtn'), 'Reader view button is at the top of the popup, above the scrolling area');
expect(await pop.evaluate(() => { const r = document.getElementById('readerBtn').getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight && r.top < 140; }), 'Reader view button is visible without scrolling');
expect(await pop.isVisible('#fabAlways'), 'popup: “Always show floating 📖” is next to the Reader button');
await pop.click('#previewBtn');
await pop.waitForFunction(() => !document.getElementById('preview').hidden && document.getElementById('preview').textContent.length > 40);
const pv = await pop.textContent('#preview');
expect(/^# → clips\/\d{8}-keyboard-clipping-field-notes\.org/m.test(pv) && /^\* Keyboard Clipping Field Notes$/m.test(pv) && /:URL: +http/.test(pv), 'popup preview: the exact entry and target file');
await pop.click('#previewBtn');
await pop.screenshot({ path: shot('popup-local') });

// ------------------------------------------------- 3. clipping writes files
const ymd = (() => { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; })();
let m = await clipFrom(pop, 'wn', { '#tags': 'emacs clipping', '#note': 'My *own* note.' });
expect(/Clipped → org\/clips\/\d{8}-keyboard-clipping-field-notes\.org/.test(m), 'wn: ' + m);
let f = await files();
const wn = f[`clips/${ymd}-keyboard-clipping-field-notes.org`];
expect(wn && /^:PROPERTIES:\n:ROAM_REFS: http:\/\/127\.0\.0\.1:\d+\/article\.html\n:END:\n#\+title: Keyboard Clipping Field Notes\n#\+filetags: :emacs:clipping:reader:\n/.test(wn), 'wn: standalone file with ROAM_REFS, #+title, #+filetags');
expect(/^\* Keyboard Clipping Field Notes\n:PROPERTIES:\n:URL: /m.test(wn) && /^:AUTHOR: +Test Author$/m.test(wn) && /^My \*own\* note\.$/m.test(wn), 'wn: heading, properties (author from the page), the note');
expect(/^\*\* Content\n/m.test(wn) && /^\*\*\* Why rotation matters$/m.test(wn) && /Emacs users live on the keyboard/.test(wn), 'wn: content converted to Org (headings shifted under Content)');
await pop.close();
pop = await openPopup();
m = await clipFrom(pop, 'wn');
expect(/-2\.org/.test(m), 'wn again: a conflict-safe name, nothing overwritten (' + m.replace(/^.*→ /, '') + ')');
await pop.close();

// highlights
const selectText = (pg, text) => pg.evaluate((t) => {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { const i = n.data.indexOf(t); if (i < 0) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length); getSelection().removeAllRanges(); getSelection().addRange(r); return true; }
  return false;
}, text);
await sw.evaluate((id) => ensureHighlighter(id), tab);
for (const [t, c] of [['live on the keyboard', 'green'], ['mark the sentences worth keeping', 'red']]) {
  expect(await selectText(page, t), 'selected: ' + t);
  await inContent(tab, (c) => window.__orgClipperHL.highlightSelection({ color: c }), c);
}
await inContent(tab, () => getSelection().removeAllRanges());
pop = await openPopup();
m = await clipFrom(pop, 'wr');
expect(/Clipped → org\/reading\.org · Reading notes \/ Keyboard Clipping Field Notes/.test(m), 'wr: ' + m);
f = await files();
expect(/^\* Reading notes\n\n\*\* Keyboard Clipping Field Notes +:reading:.*\n/m.test(f['reading.org']), 'wr: under "Reading notes", template tag');
expect(/^\*\*\*\* live on the keyboard +:green:$/m.test(f['reading.org']) && /^\*\*\*\* mark the sentences worth keeping +:red:$/m.test(f['reading.org']), 'wr: highlights as subheadings with colour tags');
await pop.close();
for (const [i, t] of [[1, 'first'], [2, 'second']]) {
  pop = await openPopup();
  m = await clipFrom(pop, 'wb', { '#title': 'Bookmark ' + t, '#note': 'note ' + i });
  expect(/Clipped → org\/clips\.org · Bookmarks/.test(m), `wb #${i}: ` + m);
  await pop.close();
}
pop = await openPopup();
m = await clipFrom(pop, 'wa');
expect(/Clipped → org\/clips\.org · \d{4} \/ \d{4}-\d\d \w+ \/ \d{4}-\d\d-\d\d \w+/.test(m), 'wa (date tree): ' + m);
await pop.close();
f = await files();
const clips = f['clips.org'];
expect((clips.match(/^\*\* \[\[http[^\]]+\]\[Bookmark (first|second)\]\]/gm) || []).length === 2, 'wb: both bookmarks under one "Bookmarks" heading');
expect(/^\* \d{4}\n\*\* \d{4}-\d\d \w+\n\*\*\* \d{4}-\d\d-\d\d \w+\n\n\*\*\*\* Keyboard Clipping Field Notes/m.test(clips), 'wa: date tree year / month / day created');
// quick clip (Alt+Shift+K, context menu: the same function)
const q = await sw.evaluate(async (id) => quickClip(await chrome.tabs.get(id), 'bookmark'), tab);
expect(q.ok && /clips\.org/.test(q.file), 'quick clip (no popup) in Local mode: ' + q.file);
// template fields: a local template with a choice + a required field
await sw.evaluate(async () => {
  const l = await oclLocalTemplates();
  l.push({ key: 'wf', label: 'With fields', mode: 'bookmark', options: { include_content: 'none' }, destination: { type: 'file', path: 'notes/fields.org', olp: ['Inbox', 'Web'] },
    fields: [{ id: 'status', label: 'Status', choices: ['to-read', 'read'], default: 'to-read' }, { id: 'why', label: 'Why', required: true }],
    template: '* %(org-clipper :var "status") %(org-clipper :link)\n- Why :: %(org-clipper :var "why")' });
  await oclLocalSaveTemplates(l);
});
pop = await openPopup();
await pop.selectOption('#template', 'wf');
await pop.waitForSelector('#fieldsList [data-fid="why"]');
await pop.click('#clip');
await pop.waitForFunction(() => /Fill in/.test(document.getElementById('msg').textContent));
expect(true, 'fields: a required field is asked before clipping');
await pop.fill('#fieldsList [data-fid="why"]', 'it is relevant');
m = await clipFrom(pop, 'wf');
f = await files();
expect(/^\* Inbox\n\*\* Web\n\n\*\*\* to-read \[\[http/m.test(f['notes/fields.org']) && /- Why :: it is relevant/.test(f['notes/fields.org']), 'fields + outline path: notes/fields.org › Inbox › Web (' + m + ')');
await pop.close();
const tagsRes = await sw.evaluate(() => tagSuggestions(true));
expect(tagsRes.tags.includes('emacs') && tagsRes.tags.includes('reading'), 'tag suggestions in Local mode: used tags + folder tags');

// ------------------------------------------------- 4. folder access lost -> queue -> reconnect in the popup
// close other extension pages so a page-side write cannot sneak past the stub
for (const pg of ctx.pages()) {
  if (pg !== page && pg.url().startsWith('chrome-extension://')) await pg.close().catch(() => {});
}
await sw.evaluate(() => {
  self.__perm = oclLocalPermission; self.__ask = oclLocalAskPageWrite;
  oclLocalPermission = async () => 'prompt';
  oclLocalAskPageWrite = async () => null;   // no other granted page
});
pop = await openPopup();
await waitFor(async () => !(await pop.isHidden('#reconnect')), 'popup: Reconnect folder button appears');
expect(/needs reconnecting/.test(await pop.textContent('#connText')), 'popup: says the folder needs reconnecting');
m = await clipFrom(pop, 'wb', { '#title': 'While disconnected' });
expect(/Saved to the queue/.test(m) && /the folder/.test(m), 'clip while disconnected: queued, ' + m.slice(0, 80));
await pop.screenshot({ path: shot('popup-reconnect') });
let qn = await sw.evaluate(async () => (await oclQueueIndex()).length);
expect(qn === 1, 'queue holds the clip');
await sw.evaluate(() => { oclLocalPermission = self.__perm; oclLocalAskPageWrite = self.__ask; });
const nPages = ctx.pages().length;
await pop.click('#reconnect');
await pop.waitForTimeout(400);
expect(ctx.pages().length === nPages, 'Reconnect stays in the popup (no extra tab)');
await waitFor(async () => (await sw.evaluate(async () => (await oclQueueIndex()).length)) === 0, 'the queue is filed after Reconnect in the popup');
f = await files();
expect(/While disconnected/.test(f['clips.org']), 'the waiting clip landed in clips.org');
await pop.screenshot({ path: shot('popup-reconnected') });

// ------------------------------------------------- 5. Downloads mode
{ // Playwright denies downloads by default; give them back to the browser (its own download dir = DL, from Preferences)
  const c = await ctx.newCDPSession(page);
  await c.send('Browser.setDownloadBehavior', { behavior: 'default' });
}
await setSettings({ localWriter: 'downloads', localDownloadsDir: 'org-clips' });
pop = await openPopup();
await waitFor(async () => /Downloads\/org-clips/.test(await pop.textContent('#connText')), 'popup: Local · downloads status');
m = await clipFrom(pop, 'wn');
const dl1 = await sw.evaluate(async () => (await chrome.downloads.search({ orderBy: ['-startTime'] }))[0]);
log('clip:', m, JSON.stringify(dl1));
expect(dl1 && dl1.state === 'complete' && /org-clips\/clips\/\d{8}-keyboard-clipping-field-notes\.org$/.test(dl1.filename), 'downloads: ' + dl1.filename.replace(DL, 'Downloads'));
expect(fs.existsSync(dl1.filename) && /#\+title: Keyboard Clipping Field Notes/.test(fs.readFileSync(dl1.filename, 'utf8')), 'downloads: the file is on disk with the Org text');
await pop.close();
pop = await openPopup();
m = await clipFrom(pop, 'wn');
const dl2 = await sw.evaluate(async () => (await chrome.downloads.search({ orderBy: ['-startTime'] }))[0]);
expect(dl2.filename !== dl1.filename && fs.existsSync(dl2.filename), 'downloads: the same name again is uniquified (' + path.basename(dl2.filename) + ')');
await pop.close();
pop = await openPopup();
m = await clipFrom(pop, 'wb');
expect(/own file/.test(m), 'downloads + "under a heading" template: its own file, with a notice');
await pop.screenshot({ path: shot('popup-downloads') });
await pop.close();
await setSettings({ localWriter: 'auto' });

// ------------------------------------------------- 6. Options: Local templates
const op = await ctx.newPage();
await op.setViewportSize({ width: 1100, height: 1000 });
await op.goto(EXTURL('options/options.html'));
await op.waitForSelector('#ltList tbody tr');
expect(await op.isChecked('input[name=mode][value=local]') && await op.isVisible('#localSection'), 'options: Local mode selected, Local section shown');
expect((await op.textContent('#folderName')) === 'org' && /ready/.test(await op.textContent('#folderState')), 'options: folder "org", ready');
const rows = await op.$$eval('#ltList tbody tr td:first-child', t => t.map(x => x.textContent));
expect(rows.join() === 'wn,wa,wb,wk,wr,wf', 'options: local templates listed ' + rows.join());
await op.locator('#localSection').screenshot({ path: shot('options-local') });
await op.click('#ltList tbody tr:nth-child(3) button:has-text("Edit")');
await op.waitForSelector('#ltEditor:not([hidden])');
expect((await op.inputValue('#ltKey')) === 'wb' && (await op.inputValue('#ltHeadline')) === 'Bookmarks', 'editor: wb loaded (heading Bookmarks)');
await op.fill('#ltHeadline', 'Links/Web');
await op.waitForFunction(() => /Links \/ Web/.test(document.getElementById('ltPreview').textContent));
expect(/^\* Links\n\*\* Web\n\*\*\* \[\[https:\/\/example\.com/m.test(await op.textContent('#ltPreview')), 'editor: live preview follows the outline path');
await op.fill('#ltText', '* %(org-clipper :title)\n%(shell-command "id")');
await op.waitForFunction(() => /only \(org-clipper/.test(document.getElementById('ltErrors').textContent));
expect(await op.isDisabled('#ltSave'), 'editor: a non-org-clipper %(...) form is refused (no Lisp), Save disabled');
await op.locator('#ltEditor').screenshot({ path: shot('options-editor-error') });
await op.fill('#ltText', '* %(org-clipper :link) %(org-clipper :tags)\n%(org-clipper :properties)\n%(org-clipper :note)');
await op.waitForFunction(() => !document.getElementById('ltSave').disabled);
await op.locator('#ltEditor').screenshot({ path: shot('options-editor') });
await op.click('#ltSave');
await op.waitForSelector('#ltEditor', { state: 'hidden' });
const wbNow = await sw.evaluate(async () => (await oclLocalTemplates()).find(t => t.key === 'wb').destination);
expect(JSON.stringify(wbNow.olp) === '["Links","Web"]', 'editor: saved (wb now files under Links › Web)');
await op.click('#ltExport');
const expDl = await waitFor(async () => { const d = await sw.evaluate(async () => (await chrome.downloads.search({ filenameRegex: 'org-clipper-local-templates' }))[0]); return d && d.state === 'complete' && d; }, 'the export download');
const exported = JSON.parse(fs.readFileSync(expDl.filename, 'utf8'));
expect(Array.isArray(exported) && exported.length === 6, 'export: a JSON array of 6 templates');
const impFile = path.join(tmp, 'import.json');
fs.writeFileSync(impFile, JSON.stringify([{ key: 'wz', label: 'Imported', destination: { type: 'directory', path: 'inbox' }, template: '* %(org-clipper :title)\n%(org-clipper :body)' }]));
await op.setInputFiles('#ltImport', impFile);
await op.waitForFunction(() => /Imported 1/.test(document.getElementById('ltMsg').textContent));
expect((await op.$$eval('#ltList tbody tr td:first-child', t => t.map(x => x.textContent))).includes('wz'), 'import: a template file adds wz');
fs.writeFileSync(impFile, JSON.stringify([{ key: 'evil', template: '* %(delete-file "~/.emacs")' }]));
await op.setInputFiles('#ltImport', impFile);
await op.waitForFunction(() => /Import failed/.test(document.getElementById('ltMsg').textContent));
expect(true, 'import: a template with Lisp in it is refused');
await op.selectOption('#ltDefault', 'wb');
await op.waitForTimeout(300);
expect((await getSettings()).localDefaultTemplate === 'wb', 'default template chosen in Options');

// ------------------------------------------------- 7. reader view + phone
const R = (fn) => inContent(tab, fn);
await R(async () => { if (!window.__orgClipperReader.isOn()) await window.__orgClipperReader.toggle(); });
await page.waitForSelector('org-clipper-reader');
expect(await R(() => window.__orgClipperReader.isOn()), 'reader view opens in Local mode');
const rq = await sw.evaluate(async (id) => quickClip(await chrome.tabs.get(id), 'highlights'), tab);
expect(rq.ok && /live on the keyboard/.test((await files())[rq.file.replace(/^org\//, '')] || ''), 'highlights clip while the reader view is open (Local): ' + rq.file);
await R(() => window.__orgClipperReader.exit());
expect(await R(() => !window.__orgClipperReader.state().fab), 'desktop, fab auto: no floating button on this page');
await op.evaluate(() => document.getElementById('fabAlways')?.scrollIntoView({ block: 'center' }));
await op.check('#fabAlways');
await op.click('#saveReader');
await waitFor(async () => (await getSettings()).reader?.fab === 'on' && await R(() => window.__orgClipperReader.state().fab), 'fab=on: the floating button appears on this desktop page');
expect(await R(() => { const r = window.__orgClipperReader._touchRects().fab; return r && r.width >= 44 && r.height >= 44; }), 'desktop FAB is at least 44 px');
await page.screenshot({ path: shot('desktop-fab') });
expect(await op.isVisible('#fabAlways') && await op.isChecked('#fabAlways'), 'Options: “Always show the floating reader button” is prominent and checked');
await op.locator('#reader').screenshot({ path: shot('options-fab') });
await setSettings({ reader: { ...((await getSettings()).reader || {}), fab: 'auto' } });
const mob = await ctx.newPage();
const cdp = await ctx.newCDPSession(mob);
await mob.setViewportSize({ width: 412, height: 900 });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await mob.goto(EXTURL('onboarding/onboarding.html'));
await mob.waitForSelector('#useDownloads');
const sizes = await mob.$$eval('button', bs => bs.filter(b => b.offsetParent).map(b => ({ id: b.id, h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width })));
expect(sizes.filter(b => ['pick', 'useDownloads'].includes(b.id)).every(b => b.h >= 44), 'phone: onboarding main buttons are ≥ 44 px tall');
expect(await mob.evaluate(() => document.documentElement.scrollWidth <= 412), 'phone: onboarding fits a 412 px screen (no sideways scroll)');
await mob.screenshot({ path: shot('phone-onboarding'), fullPage: true });
await mob.goto(PAGE + '?m=1');
const mtab = await tabIdFor(mob);
const mpop = await openPopup(mtab, 412);
const mpopCdp = await ctx.newCDPSession(mpop);
await mpopCdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
expect(await mpop.evaluate(() => document.documentElement.scrollWidth <= 412), 'phone: popup fits 412 px');
expect(await mpop.isVisible('#readerBtn') && await mpop.evaluate(() => {
  const r = document.getElementById('readerBtn').getBoundingClientRect();
  return r.top >= 0 && r.bottom <= window.innerHeight && r.height >= 44;
}), 'phone: Reader view button is visible without scrolling and at least 44 px tall');
await mpop.screenshot({ path: shot('phone-popup-local') });
await mpop.close();
await mob.close();

// ------------------------------------------------- 8. receiver import + Server mode (live Emacs)
const tokenFile = path.join(tmp, 'token');
fs.writeFileSync(tokenFile, 'e2e9-token-' + crypto.randomBytes(8).toString('hex') + '\n', { mode: 0o600 });
const TOKEN = fs.readFileSync(tokenFile, 'utf8').trim();
receiver = spawn('python3', [path.join(ROOT, 'server/org_clipper_server.py'), '--port', String(RPORT), '--token-file', tokenFile,
  '--elisp', path.join(ROOT, 'emacs/org-clipper.el'), '--spool', path.join(tmp, 'state/spool'), '--allow-any-extension-origin', '-v'],
{ env: { ...process.env, XDG_STATE_HOME: path.join(tmp, 'state') }, stdio: ['ignore', 'ignore', fs.openSync(path.join(tmp, 'receiver.log'), 'a')] });
await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${RPORT}/health`)).ok; } catch (_) { return false; } }, 'receiver starts');
await op.fill('#serverUrl', `http://127.0.0.1:${RPORT}`);
await op.fill('#token', TOKEN);
await op.click('#save');
await op.waitForTimeout(300);
expect((await getSettings()).mode === 'local', 'saving a server URL + token does not leave Local mode');
await op.click('#ltFromServer');
await op.waitForFunction(() => /Imported \d+ template\(s\) from the receiver|did not answer/.test(document.getElementById('ltMsg').textContent), null, { timeout: 30000 });
const imsg = await op.textContent('#ltMsg');
expect(/Imported \d+ template\(s\) from the receiver/.test(imsg), 'import from receiver: ' + imsg.slice(0, 90));
await op.check('input[name=mode][value=server]');
await waitFor(async () => (await getSettings()).mode === 'server', 'mode: server');
pop = await openPopup();
await waitFor(async () => /Connected · Emacs/.test(await pop.textContent('#connText')), 'popup in Server mode talks to Emacs');
expect(!(await pop.isDisabled('#o_save_images')), 'Server mode: Save images available again');
await pop.close();
await op.check('input[name=mode][value=local]');
await waitFor(async () => (await getSettings()).mode === 'local', 'back to Local');
pop = await openPopup();
await waitFor(async () => /Local ·/.test(await pop.textContent('#connText')), 'popup back in Local mode');
await pop.close();
await op.click('#ltReset').catch(() => {});

log(`PASS ${results.checks.length} checks; shots in ${SHOTS}`);
fs.writeFileSync(path.join(SHOTS, 'e2e9-results.json'), JSON.stringify(results, null, 1));
await ctx.close();
site.close();
receiver.kill();
process.exit(0);
