// End-to-end test (v0.2): real Chromium + unpacked Chrome build + live server + live Emacs.
// Covers per-template clip options, site rules (options page + Emacs :sites), destinations
// (note file, standalone .org, traversal refused), gruvbox dark/light, highlights + reload.
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = process.argv[2] || '/workspace/shots';
const SHOTPATH = (n) => path.join(SHOTS, 'clipper2-' + n + '.png');
const shot = (n) => path.join(SHOTS, 'clipper2-' + n + '.png');
const SERVER = process.env.ORG_CLIPPER_URL || 'http://127.0.0.1:14580';
const TOKEN = fs.readFileSync(path.join(os.homedir(), '.config/org-clipper/token'), 'utf8').trim();
const log = (...a) => console.log('[e2e]', ...a);
const elisp = (form) => execFileSync('emacsclient', ['--eval', form], { encoding: 'utf8' }).trim();

fs.mkdirSync(SHOTS, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 860 },
  colorScheme: 'dark',
  // Wikimedia answers 429 to the HeadlessChrome user agent
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
log('extension id', extId);
await sw.evaluate(async ([url, token]) => {
  await chrome.storage.local.set({ settings: { ...OCL_DEFAULTS, serverUrl: url, token } });
}, [SERVER, TOKEN]);
for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close(); // options tab opened on install

const tabIdFor = async (page) => {
  const u = page.url();
  const id = await sw.evaluate(async (u) => { const t = (await chrome.tabs.query({})).find(t => t.url === u); return t ? t.id : null; }, u);
  if (!id) throw new Error('no tab for ' + u);
  return id;
};
const send = (tabId, msg) => sw.evaluate(([id, m]) => chrome.tabs.sendMessage(id, m), [tabId, msg]);
const marks = (page) => page.evaluate(() => document.querySelectorAll('mark.org-clipper-hl').length);

// select the first occurrence of `text` inside `selector` (main world; selection is shared)
async function select(page, selector, text) {
  const ok = await page.evaluate(([sel, t]) => {
    const root = document.querySelector(sel);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(t);
      if (i >= 0) {
        const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true;
      }
    }
    return false;
  }, [selector, text]);
  if (!ok) throw new Error(`text not found: ${text}`);
}

// select from the start of `a` to the end of `b` (may cross elements)
async function selectSpan(page, selector, a, b) {
  await page.evaluate(([sel, a, b]) => {
    const root = document.querySelector(sel);
    const find = (t) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf(t); if (i >= 0) return [n, i]; } };
    const [n1, i1] = find(a), [n2, i2] = find(b);
    const r = document.createRange(); r.setStart(n1, i1); r.setEnd(n2, i2 + b.length);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  }, [selector, a, b]);
}

async function openPopup(tabId, name) {
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: 400, height: 640 });
  await pop.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tabId}`);
  await pop.waitForFunction(() => !document.getElementById('template').disabled && document.getElementById('template').options.length > 0, null, { timeout: 30000 });
  await pop.waitForTimeout(400);
  if (name) await pop.screenshot({ path: shot(name) });
  return pop;
}

async function clipFromPopup(pop, { template, content, opts = {}, dest, tags, note, shot, expectFail }) {
  if (template) await pop.selectOption('#template', template);
  if (content) await pop.check(`input[name=content][value=${content}]`, { force: true });
  for (const [k, v] of Object.entries(opts)) {
    if (k === 'highlight_style') await pop.selectOption('#o_highlight_style', v);
    else await pop.setChecked('#o_' + k, v);
  }
  if (dest) {
    await pop.selectOption('#destType', dest.type);
    await pop.waitForTimeout(300);
    await pop.fill('#destPath', dest.path);
    if (dest.headline !== undefined) await pop.fill('#destHeadline', dest.headline);
  }
  if (tags !== undefined) await pop.fill('#tags', tags);
  if (note !== undefined) await pop.fill('#note', note);
  if (shot) await pop.screenshot({ path: SHOTPATH(shot + '-filled') });
  await pop.click('#clip');
  await pop.waitForFunction(() => /msg (ok|err)/.test(document.getElementById('msg').className), null, { timeout: 90000 });
  const text = await pop.textContent('#msg');
  if (shot) await pop.screenshot({ path: SHOTPATH(shot) });
  log(template || '(auto)', '→', text);
  if (expectFail) { if (!/^Clip failed/.test(text)) throw new Error('expected a failure: ' + text); return text; }
  if (!/^(Clipped|Opened)/.test(text)) throw new Error('clip failed: ' + text);
  return text;
}

const results = {};
const XPRA_PW = fs.readFileSync(path.join(os.homedir(), '.config/xpra/tcp-auth'), 'utf8').trim();
async function shotDoom(name, form) {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1400, height: 860 });
  await p.goto(`http://127.0.0.1:${process.env.XPRA_PORT || 14500}/index.html?password=${encodeURIComponent(XPRA_PW)}&encoding=rgb&offscreen=false&floating_menu=false&autohide=true&sound=false`);
  await p.waitForTimeout(4000);
  if (form) { elisp(form); await p.waitForTimeout(2000); }
  await p.screenshot({ path: shot(name) });
  await p.close();
}


const ORG = path.join(os.homedir(), 'org');
const readOrg = (rel) => fs.readFileSync(path.join(ORG, rel), 'utf8');
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
results.checks = [];

// ---------------------------------------------------------------- options page: theme + a site rule
const opt = await ctx.newPage();
await opt.setViewportSize({ width: 900, height: 1100 });
await opt.goto(`chrome-extension://${extId}/options/options.html`);
await opt.waitForFunction(() => document.querySelectorAll('#quickTemplate option').length > 1, null, { timeout: 20000 });
await opt.fill('#rules tbody tr:first-child input', 'gnu.org/software/emacs');
await opt.selectOption('#rules tbody tr:first-child select', 'wn');
await opt.click('#addRule');
await opt.fill('#rules tbody tr:nth-child(2) input', String.raw`/news\.ycombinator\.com\/item/`);
await opt.selectOption('#rules tbody tr:nth-child(2) select', 'wb');
await opt.click('#saveRules');
await opt.fill('#testUrl', 'https://www.gnu.org/software/emacs/');
await opt.waitForTimeout(200);
results.ruleTest = await opt.textContent('#testResult');
expect(/wn/.test(results.ruleTest), 'options page: rule tester matches gnu.org/software/emacs → wn');
await opt.click('#emacsSites summary');
await opt.screenshot({ path: shot('options-dark'), fullPage: true });
await opt.selectOption('#theme', 'light');
await opt.waitForTimeout(200);
await opt.screenshot({ path: shot('options-light'), fullPage: true });
await opt.selectOption('#theme', 'auto'); // colorScheme: dark → gruvbox dark
const stored = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.siteRules);
expect(stored.length === 2 && stored[0].template === 'wn', 'site rules stored in extension storage');
await opt.close();

// ---------------------------------------------------------------- page 1: Wikipedia (Emacs :sites → wr)
const WIKI = process.env.E2E_WIKI || 'https://en.m.wikipedia.org/wiki/Org-mode';
const wiki = await ctx.newPage();
await wiki.goto(WIKI, { waitUntil: 'domcontentloaded' });
await wiki.waitForFunction(() => document.readyState === 'complete', null, { timeout: 30000 }).catch(() => {});
await wiki.waitForTimeout(800);
const wikiTab = await tabIdFor(wiki);

await send(wikiTab, { type: 'ocl:toggle', on: true });
await send(wikiTab, { type: 'ocl:setColor', color: 'green' });
const box = await wiki.evaluate(() => {
  const p = [...document.querySelectorAll('#mw-content-text p')].find(p => p.textContent.trim().length > 120);
  p.scrollIntoView({ block: 'center' });
  const b = p.getBoundingClientRect();
  return { x: b.left + 2, y: b.top + 8, x2: b.left + Math.min(420, b.width - 10), y2: b.top + 8 };
});
await wiki.mouse.move(box.x, box.y);
await wiki.mouse.down();
await wiki.mouse.move(box.x2, box.y2, { steps: 12 });
await wiki.mouse.up();
await wiki.waitForTimeout(500);
results.dragMarks = await marks(wiki);
expect(results.dragMarks > 0, 'mouse drag in highlighter mode creates a highlight');
await wiki.screenshot({ path: shot('highlighter-bar') });
await send(wikiTab, { type: 'ocl:setColor', color: 'orange' });
await select(wiki, '#mw-content-text', 'plain text');
await send(wikiTab, { type: 'ocl:highlightSelection' });
await send(wikiTab, { type: 'ocl:setColor', color: 'purple' });
await selectSpan(wiki, '#mw-content-text', 'document editing', 'authoring');
await send(wikiTab, { type: 'ocl:highlightSelection', askNote: true });
await wiki.waitForTimeout(300);
await wiki.screenshot({ path: shot('annotation-editor') });
await wiki.keyboard.type('How does this compare with my worldbuilding wiki?');
await wiki.keyboard.press('Control+Enter');
await wiki.waitForTimeout(300);
await send(wikiTab, { type: 'ocl:toggle', on: false });
await wiki.screenshot({ path: shot('highlights-on-page') });
const before = await marks(wiki);
await wiki.reload({ waitUntil: 'domcontentloaded' });
await wiki.waitForTimeout(2500);
results.marksBeforeReload = before; results.marksAfterReload = await marks(wiki);
results.restored = (await send(wikiTab, { type: 'ocl:list' })).highlights.filter(h => h.found).length;
expect(results.marksAfterReload === before && results.restored === 3, `3 highlights restored after reload (${before} marks)`);

let pop = await openPopup(wikiTab, 'popup-wikipedia-auto');
results.wikiWhy = await pop.textContent('#autoWhy');
expect(await pop.inputValue('#template') === 'wr' && /Emacs :sites.*wikipedia\.org/.test(results.wikiWhy), 'popup preselects wr from Emacs :sites and says why');
expect(await pop.inputValue('#o_highlight_style') === 'subheading' && await pop.isChecked('#o_color_as_tags'), 'popup toggles prefilled from wr options');
expect(await pop.inputValue('#tags') === 'reading', 'template default tags prefilled');
results.wr = await clipFromPopup(pop, {
  opts: { include_colors: false }, tags: 'reading emacs',
  dest: { type: 'file', path: '~/org/notes/emacs.org', headline: 'Org mode' },
  note: 'Background reading for the clipper project.', shot: 'popup-wikipedia-overrides' });
await pop.close();
const emacsNote = readOrg('notes/emacs.org');
expect(/^\* Org mode\n+\*\* Org-mode - Wikipedia/m.test(emacsNote), 'override destination: filed under * Org mode in notes/emacs.org');
expect(/:reading:emacs:.*idea.*:/.test(emacsNote) || /:reading:emacs:idea:todo:question:/.test(emacsNote), 'colour labels became tags on the entry');
expect(/^\*\*\*\* .+:question:$/m.test(emacsNote), 'subheading style with per-highlight colour tag');
expect(!/- Color ::/.test(emacsNote), 'include_colors override off: no Color lines');

// traversal: a destination outside the allowed roots is refused by Emacs
pop = await openPopup(wikiTab);
results.traversal = await clipFromPopup(pop, { template: 'wa', dest: { type: 'file', path: '~/org/../.bashrc-evil.org' }, expectFail: true });
expect(/outside the allowed roots/.test(results.traversal) && !fs.existsSync(path.join(os.homedir(), '.bashrc-evil.org')), 'destination outside org-clipper-allowed-roots refused');
await pop.close();

// ---------------------------------------------------------------- page 2: orgmode.org manual (Emacs :sites → wm, file destination)
const MAN = 'https://orgmode.org/manual/Capture-templates.html';
const man = await ctx.newPage();
await man.goto(MAN, { waitUntil: 'domcontentloaded' });
await man.waitForTimeout(1200);
const manTab = await tabIdFor(man);
await send(manTab, { type: 'ocl:setColor', color: 'blue' });
await select(man, 'body', 'templates for different types of capture items');
await send(manTab, { type: 'ocl:highlightSelection' });
await send(manTab, { type: 'ocl:setColor', color: 'aqua' });
await select(man, 'body', 'customize interface');
await send(manTab, { type: 'ocl:highlightSelection', askNote: true });
await man.waitForTimeout(300);
await man.keyboard.type('Doom binds capture to SPC X.');
await man.keyboard.press('Control+Enter');
await man.waitForTimeout(300);
pop = await openPopup(manTab, 'popup-orgmode-auto');
expect(await pop.inputValue('#template') === 'wm', 'orgmode.org/manual/ preselects wm (Emacs :sites path prefix)');
expect(/notes\/org-manual\.org.*Capture/.test(await pop.textContent('#destType')), 'template destination shown in the popup');
await pop.click('#previewBtn');
await pop.waitForFunction(() => !document.getElementById('preview').hidden && document.getElementById('preview').textContent.length > 20, null, { timeout: 30000 });
await pop.screenshot({ path: shot('popup-preview') });
await pop.click('#previewBtn');
results.wm = await clipFromPopup(pop, { note: 'Reference for writing org-clipper templates.' });
// pin this site to another template from the popup
await pop.selectOption('#template', 'wk');
await pop.click('#pinSite');
results.pinned = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.siteRules[0]);
expect(results.pinned.pattern === 'orgmode.org' && results.pinned.template === 'wk', '"pin to site" adds a domain rule');
await pop.close();
const manNote = readOrg('notes/org-manual.org');
expect(/^\* Capture\n+\*\* \[\[https:\/\/orgmode\.org\/manual\/Capture-templates\.html\]/m.test(manNote) && /:org:manual:/.test(manNote), 'wm filed as link entry under * Capture in notes/org-manual.org');
expect(/^- .*\(reference\)$/m.test(manNote) && !/Content/.test(manNote), 'list style with colour labels, no page content (include_content none)');
await sw.evaluate((id) => chrome.storage.local.remove('draft:' + id), manTab); // drop the draft the pin left
await sw.evaluate((id) => chrome.storage.session.remove('active:' + id), manTab); // and the tab's active pick (v0.3)
pop = await openPopup(manTab);
expect(await pop.inputValue('#template') === 'wk' && /site rule/.test(await pop.textContent('#autoWhy')), 'user rule now wins over Emacs :sites');
await pop.close();
// quick clip as bookmark (context menu path) → first non-interactive template with content none
await sw.evaluate(async (id) => { const tab = await chrome.tabs.get(id); await quickClip(tab, 'bookmark'); }, manTab);
await man.waitForTimeout(800);
await man.screenshot({ path: shot('quickclip-toast') });

// ---------------------------------------------------------------- page 3: gnu.org (options-page rule → wn standalone file)
const GNU = 'https://www.gnu.org/software/emacs/';
const gnu = await ctx.newPage();
await gnu.goto(GNU, { waitUntil: 'domcontentloaded' });
await gnu.waitForTimeout(1000);
const gnuTab = await tabIdFor(gnu);
await select(gnu, 'body', 'extensible');
await send(gnuTab, { type: 'ocl:highlightSelection' });
const clipsDir = path.join(ORG, 'clips');
const beforeFiles = fs.existsSync(clipsDir) ? fs.readdirSync(clipsDir) : [];
pop = await openPopup(gnuTab, 'popup-gnu-site-rule');
expect(await pop.inputValue('#template') === 'wn' && /site rule.*gnu\.org\/software\/emacs/.test(await pop.textContent('#autoWhy')), 'options-page rule preselects wn');
results.wn = await clipFromPopup(pop, { tags: 'article emacs', note: 'The editor itself.', shot: 'popup-standalone-clipped' });
await pop.close();
const newFiles = fs.readdirSync(clipsDir).filter(f => !beforeFiles.includes(f));
const standalone = newFiles.length === 1 ? fs.readFileSync(path.join(clipsDir, newFiles[0]), 'utf8') : '';
results.standaloneFile = newFiles[0];
expect(/^\d{8}-.*\.org$/.test(newFiles[0] || '') && /^:PROPERTIES:\n:ROAM_REFS: https:\/\/www\.gnu\.org\/software\/emacs\/\n:END:\n#\+title: /.test(standalone) && /#\+filetags: :article:emacs:/.test(standalone), 'standalone .org created with ROAM_REFS/#+title/#+filetags header');
expect(/^\* .+\n:PROPERTIES:/m.test(standalone) && /^\*\* Content/m.test(standalone), 'standalone file carries the entry and full page content');

// ---------------------------------------------------------------- light theme popup + Doom views
await sw.evaluate(async () => { const s = (await chrome.storage.local.get('settings')).settings; await chrome.storage.local.set({ settings: { ...s, theme: 'light' } }); });
await sw.evaluate((id) => chrome.storage.local.remove('draft:' + id), wikiTab);
pop = await openPopup(wikiTab, 'popup-light');
await pop.close();
await wiki.bringToFront();
await send(wikiTab, { type: 'ocl:toggle', on: true });
await wiki.waitForTimeout(300);
await wiki.screenshot({ path: shot('highlighter-bar-light') });
await send(wikiTab, { type: 'ocl:toggle', on: false });
await sw.evaluate(async () => { const s = (await chrome.storage.local.get('settings')).settings; await chrome.storage.local.set({ settings: { ...s, theme: 'auto' } }); });

await shotDoom('emacs-standalone', `(progn (find-file ${JSON.stringify(path.join(clipsDir, newFiles[0] || ''))}) (delete-other-windows) (goto-char (point-min)) (org-fold-show-all) t)`);
await shotDoom('emacs-notes', '(progn (find-file "~/org/notes/emacs.org") (delete-other-windows) (goto-char (point-min)) (org-fold-show-all) (split-window-right) (other-window 1) (find-file "~/org/notes/org-manual.org") (org-fold-show-all) (goto-char (point-min)) t)');
results.files = { 'notes/emacs.org': emacsNote, 'notes/org-manual.org': readOrg('notes/org-manual.org'), ['clips/' + newFiles[0]]: standalone, 'clips.org': readOrg('clips.org') };
fs.writeFileSync(path.join(SHOTS, 'clipper2-e2e-chromium.json'), JSON.stringify(results, null, 2));
await ctx.close();
fs.rmSync(profile, { recursive: true, force: true });
log(`done: ${results.checks.length} checks passed`);
