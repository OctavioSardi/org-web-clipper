// End-to-end test (v0.6.0, template fields): real Chromium + unpacked Chrome build + live Emacs.
//  1. popup: a choice field and a text field are filled, the filed Org contains them; Preview shows them;
//     a required field blocks Clip (error, focus) until filled; answers carry across a template change
//  2. leader step-through: one required text field (type, Enter) files the clip; leader e sets answers
//     (choice list ↓ + Enter, text) for the next leader clip
//  3. quick clip uses the defaults and opens no form; a required field with no default blocks it with a visible error
//  4. fields survive the offline queue (server down -> queued -> retried -> the filed Org contains them)
//  5. phone: Clip opens a full-width form (native controls, >= 44 px buttons), filing with the typed value
//  6. a non-interactive template that asks %^{} in Emacs is refused with a clear message
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e6.mjs [shots-dir]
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
const shot = (n) => path.join(SHOTS, 'clipper6-' + n + '.png');
const SERVER = process.env.ORG_CLIPPER_URL || 'http://127.0.0.1:14580';
const TOKEN = fs.readFileSync(path.join(os.homedir(), '.config/org-clipper/token'), 'utf8').trim();
const ORG = path.join(os.homedir(), 'org');
const log = (...a) => console.log('[e2e6]', ...a);
const elisp = (form, timeout = 8000) => execFileSync('emacsclient', ['--eval', form], { encoding: 'utf8', timeout }).trim();
const readOrg = (rel) => { try { return fs.readFileSync(path.join(ORG, rel), 'utf8'); } catch (_) { return ''; } };
const results = { checks: [] };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(200); } };

const site = http.createServer((req, res) => {
  const f = path.join(ROOT, 'scripts', 'e2e-site', path.basename(req.url.split('?')[0]) || 'article.html');
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(f).pipe(res);
}).listen(8770, '127.0.0.1');
const PAGE = 'http://127.0.0.1:8770/article.html';

execFileSync(path.join(ROOT, 'scripts/reset-e2e-org.sh'), { encoding: 'utf8' });
fs.mkdirSync(SHOTS, { recursive: true });

// test-only templates (removed at the end); "wf" (choice + text, both optional) comes from the box config
const TPL = String.raw`(progn
  (org-clipper-add-template "e6r" "E2E6 rated"
    '(entry (file+headline "~/org/reading.org" "E2E6") "* %(org-clipper :link) %(org-clipper :tags)\n- Rating :: %(org-clipper :var \"rating\")\n- Why :: %(org-clipper :var \"why\")")
    :include-content 'none
    :fields '((rating "Rating" :choices ("1" "2" "3") :required t) (why "Why clip this?")))
  (org-clipper-add-template "e6t" "E2E6 topic"
    '(entry (file+headline "~/org/reading.org" "E2E6") "* %(org-clipper :link) %(org-clipper :tags)\n- Topic :: %(org-clipper :var \"topic\")")
    :include-content 'none
    :fields '((topic "Topic" :required t)))
  (org-clipper-add-template "e6p" "E2E6 prompts"
    '(entry (file+headline "~/org/reading.org" "E2E6") "* %^{Ask} %(org-clipper :title)")
    :include-content 'none)
  "ok")`;
const UNTPL = `(progn (dolist (k '("e6r" "e6t" "e6p")) (setq org-clipper-templates (assoc-delete-all k org-clipper-templates) org-capture-templates (assoc-delete-all k org-capture-templates))) "ok")`;
elisp(TPL);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl6-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 820 }, colorScheme: 'dark',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
const setSettings = (patch) => sw.evaluate(async ([url, token, p]) => { await chrome.storage.local.set({ settings: { ...OCL_DEFAULTS, serverUrl: url, token, ...p } }); }, [SERVER, TOKEN, patch]);
await setSettings({});
for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();
await sw.evaluate(() => templates(true));

const tabIdFor = async (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
const inContent = (tabId, fn) => sw.evaluate(async ([id, src]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('return (' + src + ')()') });
  return r.result;
}, [tabId, fn.toString()]);
const wkMode = (tab) => inContent(tab, () => window.__orgClipperHL.keys().wkMode);
const toastOf = (tab) => inContent(tab, () => { const t = window.__orgClipperHL._toast && window.__orgClipperHL._toast(); return t && JSON.stringify(t); });
const setActive = (tab, key) => sw.evaluate(([t, k]) => setActive(t, k), [tab, key]);
async function openPopup(tabId) {
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: 400, height: 860 });
  await pop.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tabId}`);
  await pop.waitForFunction(() => { const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value; }, null, { timeout: 20000 });
  return pop;
}
const waitMsg = (pop) => pop.waitForFunction(() => /msg (ok|err|warn)/.test(document.getElementById('msg').className), null, { timeout: 60000 })
  .then(() => pop.textContent('#msg'));
const openLeader = async (page, tab) => { await page.keyboard.press('Alt+Shift+Space'); await waitFor(async () => (await wkMode(tab)) === 'menu', 'leader menu'); };

try {
  const page = await ctx.newPage();
  await page.goto(PAGE);
  await page.waitForTimeout(800);
  const tab = await tabIdFor(page);

  // --- 1. popup
  let pop = await openPopup(tab);
  await pop.selectOption('#template', 'wf');
  await pop.waitForSelector('#fieldsBox', { state: 'visible', timeout: 10000 });
  expect(await pop.isVisible('#fieldsBox'), 'popup shows the Template fields box for wf');
  expect((await pop.inputValue('#fieldsList select')) === 'to-read', 'choice field is prefilled with its default (to-read)');
  await pop.fill('#title', 'E2E6 popup fields');
  await pop.selectOption('#fieldsList select', 'reading');
  await pop.fill('#fieldsList input[type=text]', 'for the e2e6 talk');
  await pop.click('#previewBtn');
  await waitFor(async () => /Status: reading/.test(await pop.textContent('#preview')), 'preview lists the field values');
  expect(/Why clip this\?: for the e2e6 talk/.test(await pop.textContent('#preview')), 'preview shows the text value too');
  await pop.screenshot({ path: shot('popup-fields') });
  await pop.click('#previewBtn');
  await pop.click('#clip');
  let msg = await waitMsg(pop);
  expect(/^Clipped/.test(msg), 'popup clip filed: ' + msg);
  let reading = readOrg('reading.org');
  expect(/\* .*E2E6 popup fields/.test(reading) || /Status :: reading/.test(reading), 'reading.org has the clip');
  expect(/- Status :: reading\n- Why :: for the e2e6 talk/.test(reading), 'the filed Org contains the chosen status and the typed text');
  await pop.close();

  // required field blocks Clip; answers carry over a template change
  pop = await openPopup(tab);
  await pop.selectOption('#template', 'wf');
  await pop.selectOption('#fieldsList select', 'done');
  await pop.fill('#fieldsList input[type=text]', 'carry me');
  await pop.selectOption('#template', 'e6r');
  await pop.waitForSelector('#fieldsList [data-fid=rating]', { timeout: 10000 });
  expect(await pop.inputValue('#fieldsList input[type=text]') === 'carry me', 'the Why answer is kept when the template changes (same id)');
  expect(await pop.locator('#fieldsList select').count() === 1 && await pop.inputValue('#fieldsList select') === '', 'the Status answer is dropped (no such field) and Rating starts empty');
  await pop.fill('#title', 'E2E6 required');
  await pop.click('#clip');
  msg = await waitMsg(pop);
  expect(/Fill in: Rating/.test(msg), 'required field blocks Clip with a message: ' + msg);
  expect(await pop.evaluate(() => document.activeElement && document.activeElement.dataset.fid) === 'rating', 'focus moves to the missing field');
  expect(await pop.locator('#fieldsList .ff.bad').count() === 1, 'the missing field is marked');
  expect(!/E2E6 required/.test(readOrg('reading.org')), 'nothing was filed');
  await pop.screenshot({ path: shot('popup-required') });
  await pop.selectOption('#fieldsList select', '3');
  await pop.click('#clip');
  msg = await waitMsg(pop);
  expect(/^Clipped/.test(msg), 'filed once Rating is chosen: ' + msg);
  await pop.close();
  reading = readOrg('reading.org');
  expect(/- Rating :: 3\n- Why :: carry me/.test(reading), 'filed Org has Rating 3 and the carried Why');

  // --- 2. leader step-through
  await page.bringToFront();
  await setActive(tab, 'e6t');
  await openLeader(page, tab);
  await page.keyboard.press('l');
  await waitFor(async () => (await wkMode(tab)) === 'fields', 'leader l with a required field opens the step-through');
  let panel = await inContent(tab, () => window.__orgClipperHL._panel());
  expect(/Topic \*/.test(panel.text) && /1\/1/.test(panel.text), 'overlay asks the Topic field (required, 1/1)');
  await page.keyboard.press('Enter');
  expect(/required/.test((await inContent(tab, () => window.__orgClipperHL._panel())).text), 'Enter on an empty required field is refused');
  await page.keyboard.type('leader topic e2e6', { delay: 30 });
  await page.screenshot({ path: shot('leader-fields') });
  await page.keyboard.press('Enter');
  await waitFor(() => /- Topic :: leader topic e2e6/.test(readOrg('reading.org')), 'leader step-through clip landed', 30000);
  expect(await wkMode(tab) === null, 'overlay closed after the last field');

  // leader e: choice list (down, Enter) then text, then a clip with them
  await setActive(tab, 'wf');
  await openLeader(page, tab);
  await page.keyboard.press('e');
  await waitFor(async () => (await wkMode(tab)) === 'fields', 'leader e opens the fields overlay');
  panel = await inContent(tab, () => window.__orgClipperHL._panel());
  expect(/to-read/.test(panel.text) && /reading/.test(panel.text) && /done/.test(panel.text), 'choice list shows the template choices');
  await sleep(200);
  await page.keyboard.press('ArrowDown');   // to-read -> reading
  await page.keyboard.press('ArrowDown');   // -> done
  await page.keyboard.press('Enter');
  await sleep(300);
  await page.keyboard.type('set with e', { delay: 30 });
  await page.keyboard.press('Enter');
  await waitFor(async () => (await wkMode(tab)) === null, 'overlay closed');
  expect(/Fields: Status: done/.test((await toastOf(tab)) || ''), 'toast names the answers: ' + (await toastOf(tab)));
  await openLeader(page, tab);
  await page.keyboard.press('l');
  await waitFor(() => /- Status :: done\n- Why :: set with e/.test(readOrg('reading.org')), 'leader clip used the answers set with e', 30000);

  // --- 3. quick clip: defaults, no form; required without default: blocked with a visible error
  await setSettings({ quickTemplate: 'wf' });
  await sw.evaluate(async (id) => { await quickClip(await chrome.tabs.get(id)); }, tab);
  await waitFor(() => /- Status :: to-read\n- Why ::\n/.test(readOrg('reading.org')), 'quick clip filed with the default status and an empty optional field', 30000);
  expect(await wkMode(tab) === null, 'quick clip opened no form');
  const before = readOrg('reading.org');
  await setSettings({ quickTemplate: 'e6t' });
  await sw.evaluate(async (id) => { await quickClip(await chrome.tabs.get(id)); }, tab);
  const t3 = JSON.parse(await waitFor(async () => { const t = await toastOf(tab); return t && /needs Topic/.test(t) ? t : null; }, 'blocked quick clip shows a toast'));
  expect(/err/.test(t3.kind) && /Template “E2E6 topic” needs Topic — open the popup/.test(t3.text), 'visible error: ' + t3.text);
  expect(readOrg('reading.org') === before, 'nothing was filed by the blocked quick clip');
  expect(await wkMode(tab) === null, 'and no form opened');
  expect(elisp('(recursion-depth)') === '0', 'Emacs not left in a prompt');

  // --- 4. offline queue keeps the answers
  await setSettings({});
  pop = await openPopup(tab);
  await pop.selectOption('#template', 'wf');
  await pop.fill('#title', 'E2E6 queued');
  await pop.selectOption('#fieldsList select', 'reading');
  await pop.fill('#fieldsList input[type=text]', 'queued answer');
  await setSettings({ serverUrl: 'http://127.0.0.1:1' });
  await pop.click('#clip');
  msg = await waitMsg(pop);
  expect(/queue/i.test(msg), 'server unreachable: clip queued: ' + msg);
  expect(!/queued answer/.test(readOrg('reading.org')), 'not filed yet');
  await setSettings({});
  await sw.evaluate(() => oclQueueProcess({ force: true }));
  await waitFor(() => /- Status :: reading\n- Why :: queued answer/.test(readOrg('reading.org')), 'queued clip filed later with its answers', 30000);
  await pop.close();

  // --- 6. %^{} in a non-interactive template: refused, clearly (before the phone part, via HTTP)
  const res = await fetch(SERVER + '/clip', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ template: 'e6p', title: 'E2E6 prompts', url: 'https://e.org/p', clip_id: 'e2e6-prompts-' + Date.now() }) });
  const body = await res.json();
  expect(res.status === 422 && /asks a question in Emacs/.test(body.error) && /:fields/.test(body.error) && /:interactive t/.test(body.error), 'non-interactive %^{} refused clearly: ' + body.error);
  expect(elisp('(recursion-depth)') === '0', 'Emacs not blocked by the refused template');

  // --- 5. phone form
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
  const mtab = await tabIdFor(mob);
  await setActive(mtab, 'e6t');
  await mob.evaluate(() => { const p = [...document.querySelectorAll('p')].find(x => /capture templates/.test(x.textContent)); const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await mob.waitForTimeout(700);
  const tr = await inContent(mtab, () => window.__orgClipperReader._touchRects());
  const clipBtn = tr.toolbar.find(b => b.id === 'clip');
  expect(!!clipBtn, 'phone toolbar has the Clip button');
  await tap(clipBtn.rect.x + 22, clipBtn.rect.y + 22);
  await waitFor(async () => (await wkMode(mtab)) === 'fields', 'phone Clip opens the fields form (required field, no default)');
  const st = await inContent(mtab, () => window.__orgClipperHL.keys());
  const ks = await sw.evaluate(async (id) => new Promise(res => chrome.tabs.sendMessage(id, { type: 'ocl:keystate' }, res)), mtab);
  expect(ks.fields && ks.fields.form === true, 'it is the full-width form, not the keyboard step-through');
  const pp = await inContent(mtab, () => window.__orgClipperHL._panel());
  expect(/Topic \*/.test(pp.text), 'form shows the required Topic');
  const small = pp.buttons.filter(b => b.rect.width < 44 || b.rect.height < 44);
  expect(small.length === 0, 'every button in the phone form is >= 44 px: ' + pp.buttons.map(b => `${b.text}:${Math.round(b.rect.width)}x${Math.round(b.rect.height)}`).join(' '));
  await mob.screenshot({ path: shot('mobile-fields') });
  const goBtn = pp.buttons.find(b => b.text === 'Clip');
  await tap(goBtn.rect.x + 20, goBtn.rect.y + 20);
  await sleep(500);
  expect(/Topic is required/.test((await inContent(mtab, () => window.__orgClipperHL._panel())).text), 'empty required field: the form says so and stays open');
  await inContent(mtab, () => { const p = window.__orgClipperHL; return p.keys(); });
  // type into the shadow-root input through the page keyboard (the form focuses the first empty required field)
  await mob.keyboard.type('phone topic e2e6', { delay: 30 });
  const pp2 = await inContent(mtab, () => window.__orgClipperHL._panel());
  expect(pp2.inputs.includes('phone topic e2e6'), 'typed value is in the form input: ' + JSON.stringify(pp2.inputs));
  const goBtn2 = pp2.buttons.find(b => b.text === 'Clip');
  await tap(goBtn2.rect.x + 20, goBtn2.rect.y + 20);
  await waitFor(() => /- Topic :: phone topic e2e6/.test(readOrg('reading.org')), 'phone form clip landed', 30000);
  expect(elisp('(recursion-depth)') === '0', 'Emacs still not left in a prompt');
} finally {
  try { elisp(UNTPL); } catch (_) { /* tidy */ }
  await ctx.close(); site.close();
}

fs.writeFileSync(path.join(SHOTS, 'fields-e2e-chromium.json'), JSON.stringify(results, null, 2));
log(`PASS ${results.checks.length} checks`);
