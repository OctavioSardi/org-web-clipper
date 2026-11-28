// End-to-end test: real Chromium + unpacked extension + live server + live Emacs.
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = path.join(ROOT, 'extension');
const SHOTS = process.argv[2] || '/workspace/shots';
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
  if (name) await pop.screenshot({ path: path.join(SHOTS, name) });
  return pop;
}

async function clipFromPopup(pop, { template, mode, tags, note, shot }) {
  await pop.selectOption('#template', template);
  if (mode) await pop.check(`input[name=mode][value=${mode}]`, { force: true });
  if (tags !== undefined) await pop.fill('#tags', tags);
  if (note !== undefined) await pop.fill('#note', note);
  if (shot) await pop.screenshot({ path: path.join(SHOTS, shot.replace('.png', '-filled.png')) });
  await pop.click('#clip');
  await pop.waitForFunction(() => /msg (ok|err)/.test(document.getElementById('msg').className), null, { timeout: 90000 });
  const text = await pop.textContent('#msg');
  if (shot) await pop.screenshot({ path: path.join(SHOTS, shot) });
  log(template, '→', text);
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
  await p.screenshot({ path: path.join(SHOTS, name) });
  await p.close();
}

// ---------------------------------------------------------------- page 1: Wikipedia
// desktop en.wikipedia.org/wiki/Org-mode answers 429 to this box's automated browser; the mobile site serves the same article
const WIKI = process.env.E2E_WIKI || 'https://en.m.wikipedia.org/wiki/Org-mode';
const wiki = await ctx.newPage();
await wiki.goto(WIKI, { waitUntil: 'domcontentloaded' });
await wiki.waitForFunction(() => document.readyState === 'complete', null, { timeout: 30000 }).catch(() => {});
await wiki.waitForTimeout(800);
const wikiTab = await tabIdFor(wiki);

// (a) highlighter mode + real mouse drag on the first paragraph
await send(wikiTab, { type: 'ocl:toggle', on: true });
await send(wikiTab, { type: 'ocl:setColor', color: 'green' });
const box = await wiki.evaluate(() => {
  const p = [...document.querySelectorAll('#mw-content-text p')].find(p => p.textContent.trim().length > 120);
  if (!p) throw new Error('no paragraph: ' + document.title);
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
log('marks after mouse drag in highlighter mode:', results.dragMarks);
await wiki.screenshot({ path: path.join(SHOTS, 'clipper-highlighter-mode.png') });

// (b) programmatic selections + highlightSelection, then an annotation through the on-page editor
await send(wikiTab, { type: 'ocl:setColor', color: 'yellow' });
await select(wiki, '#mw-content-text', 'plain text');
await send(wikiTab, { type: 'ocl:highlightSelection' });
await send(wikiTab, { type: 'ocl:setColor', color: 'purple' });
await selectSpan(wiki, '#mw-content-text', 'document editing', 'authoring');
await send(wikiTab, { type: 'ocl:highlightSelection', askNote: true });
await wiki.waitForTimeout(300);
await wiki.keyboard.type('Org is a plain-text outliner: worth comparing with my own worldbuilding wiki.');
await wiki.keyboard.press('Control+Enter');
await wiki.waitForTimeout(300);
await send(wikiTab, { type: 'ocl:toggle', on: false });
const list1 = await send(wikiTab, { type: 'ocl:list' });
results.wikiHighlights = list1.highlights.map(h => ({ color: h.color, text: h.text.slice(0, 60), note: h.note }));
log('highlights', JSON.stringify(results.wikiHighlights));
await wiki.screenshot({ path: path.join(SHOTS, 'clipper-highlights-on-page.png') });

// (c) persistence: reload and count restored marks
const before = await marks(wiki);
await wiki.reload({ waitUntil: 'domcontentloaded' });
await wiki.waitForTimeout(2500);
results.marksBeforeReload = before;
results.marksAfterReload = await marks(wiki);
results.restoredIds = (await send(wikiTab, { type: 'ocl:list' })).highlights.filter(h => h.found).length;
log('marks before/after reload', before, results.marksAfterReload, 'found', results.restoredIds);

// (d) popup: reading notes (highlights) template
let pop = await openPopup(wikiTab, 'clipper-popup-wikipedia.png');
results.wr = await clipFromPopup(pop, { template: 'wr', tags: 'emacs org', note: 'Background reading for the clipper project.', shot: 'clipper-popup-clipped.png' });
await pop.close();

// (e) popup: worldbuilding reference (interactive) with a selection
await selectSpan(wiki, '#mw-content-text', 'was created by', 'own life and work');
pop = await openPopup(wikiTab);
results.ww = await clipFromPopup(pop, { template: 'ww', mode: 'selection', tags: 'lore', note: 'Idea: an in-world archive that works like Org.' });
await pop.close();
await new Promise(r => setTimeout(r, 1500));
await shotDoom('clipper-emacs-capture-buffer.png');
results.wwFinalize = elisp(`(let ((b (seq-find (lambda (b) (string-prefix-p "CAPTURE-" (buffer-name b))) (buffer-list)))) (if b (with-current-buffer b (org-capture-finalize) "finalized") "no capture buffer"))`);
log('ww interactive:', results.wwFinalize);

// ---------------------------------------------------------------- page 2: orgmode.org manual
const ORG = 'https://orgmode.org/manual/Capture-templates.html';
const man = await ctx.newPage();
await man.goto(ORG, { waitUntil: 'domcontentloaded' });
await man.waitForTimeout(1200);
const manTab = await tabIdFor(man);
await send(manTab, { type: 'ocl:setColor', color: 'blue' });
await select(man, 'body', 'templates for different types of capture items');
await send(manTab, { type: 'ocl:highlightSelection' });
await select(man, 'body', 'customize interface');
await send(manTab, { type: 'ocl:highlightSelection', askNote: true });
await man.waitForTimeout(300);
await man.keyboard.type('Doom binds capture to SPC X.');
await man.keyboard.press('Control+Enter');
await man.waitForTimeout(300);
pop = await openPopup(manTab, 'clipper-popup-orgmode.png');
await pop.click('#previewBtn');
await pop.waitForFunction(() => !document.getElementById('preview').hidden && document.getElementById('preview').textContent.length > 20, null, { timeout: 30000 });
await pop.screenshot({ path: path.join(SHOTS, 'clipper-popup-preview.png') });
await pop.click('#previewBtn');
results.wa = await clipFromPopup(pop, { template: 'wa', mode: 'article', tags: 'org manual', note: 'Reference for writing org-clipper templates.', shot: 'clipper-popup-orgmode-clipped.png' });
await pop.close();

// (f) quick clip (Alt+Shift+K path) as a bookmark, from the service worker
await sw.evaluate(async (id) => { const tab = await chrome.tabs.get(id); await quickClip(tab, 'bookmark'); }, manTab);
await man.waitForTimeout(800);
await man.screenshot({ path: path.join(SHOTS, 'clipper-quickclip-toast.png') });

await shotDoom('clipper-emacs-clips-org.png', '(progn (find-file "~/org/clips.org") (delete-other-windows) (goto-char (point-min)) (org-fold-show-all) (recenter 0) t)');
results.files = Object.fromEntries(['clips.org', 'reading.org', 'worldbuilding.org'].map(f => [f, fs.readFileSync(path.join(os.homedir(), 'org', f), 'utf8')]));
fs.writeFileSync(path.join(SHOTS, 'clipper-e2e-results.json'), JSON.stringify(results, null, 2));
await ctx.close();
fs.rmSync(profile, { recursive: true, force: true });
log('done');
