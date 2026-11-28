// End-to-end test (v0.5.1, per-clip tags): real Chromium + unpacked Chrome build + live Emacs.
// Popup types an ad-hoc tag (autocomplete from GET /tags); the heading contains it.
// Leader g then H files a highlights-only clip with that tag and the template defaults.
// Phone Tags button (≥ 44 px) opens the same overlay.
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e51.mjs [shots-dir]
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
const shot = (n) => path.join(SHOTS, 'clipper51-' + n + '.png');
const SERVER = process.env.ORG_CLIPPER_URL || 'http://127.0.0.1:14580';
const TOKEN = fs.readFileSync(path.join(os.homedir(), '.config/org-clipper/token'), 'utf8').trim();
const ORG = path.join(os.homedir(), 'org');
const log = (...a) => console.log('[e2e51]', ...a);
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
elisp('(progn (push \'("e2e51sug") org-tag-alist) "ok")');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl51-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 820 }, colorScheme: 'dark',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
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
  .then(() => pop.textContent('#msg'));

try {
  const page = await ctx.newPage();
  await page.goto(PAGE);
  await page.waitForTimeout(800);
  const tab = await tabIdFor(page);

  // --- 1. GET /tags suggestions in the popup, type an ad-hoc tag, clip a heading
  await select(page, 'Emacs users live on the keyboard.');
  let pop = await openPopup(tab);
  await pop.selectOption('#template', 'wa');
  await pop.check('input[name=content][value=selection]', { force: true });
  await pop.fill('#title', 'E2E51 popup tags');
  await pop.click('#tags');
  await pop.press('#tags', 'End');
  await pop.type('#tags', ' e2e51', { delay: 40 });
  const sug = await waitFor(async () => {
    const open = await pop.evaluate(() => !document.getElementById('tagsSuggest').hidden);
    const items = await pop.evaluate(() => [...document.querySelectorAll('#tagsSuggest li')].map(li => li.textContent));
    return open && items.some(t => t.includes('e2e51sug')) ? items : null;
  }, 'popup suggestions include e2e51sug');
  expect(sug.some(t => t.includes('e2e51sug')), 'popup autocomplete shows GET /tags suggestions: ' + sug.join(', '));
  await pop.screenshot({ path: shot('popup-tags-suggest') });
  await pop.click('#tagsSuggest li', { hasText: 'e2e51sug' });
  await pop.type('#tags', ' e2e51mine');
  await pop.press('#tags', ' ');
  const field = await pop.inputValue('#tags');
  expect(/\be2e51mine\b/.test(field) && /\be2e51sug\b/.test(field), 'popup field holds the new tag and the accepted suggestion: ' + field);
  expect(/heading tags/i.test(await pop.textContent('#tagsHint')), 'hint says heading tags for a note file');
  await pop.click('#clip');
  const msg = await waitMsg(pop);
  expect(/^Clipped/.test(msg), 'popup clip filed: ' + msg);
  await pop.close();
  const clips = readOrg('clips.org');
  expect(/^\*\*\*\* E2E51 popup tags +:.+:e2e51mine:/m.test(clips) || /E2E51 popup tags +:.+:e2e51mine:/.test(clips),
    'heading contains the ad-hoc tag e2e51mine: ' + (clips.split('E2E51 popup tags')[1] || '').slice(0, 80));
  expect(/E2E51 popup tags +:[^\n]*e2e51sug:/.test(clips), 'heading also contains the accepted suggestion e2e51sug');
  expect(/E2E51 popup tags +:[^\n]*clip:/.test(clips), 'and the template default tag clip');

  // --- 2. leader g then H: highlights-only clip with tab tags + template defaults
  await page.bringToFront();
  await select(page, 'Highlights are the heart of reading notes');
  await inContent(tab, () => window.__orgClipperHL.setMode(true));
  await inContent(tab, () => window.__orgClipperHL.highlightSelection());
  expect((await page.locator('mark.org-clipper-hl').count()) >= 1, 'a highlight is on the page');
  await page.keyboard.press('Alt+Shift+Space');
  await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL.keys().wkMode)) === 'menu', 'leader menu');
  await page.keyboard.press('g');
  await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL.keys().wkMode)) === 'tags', 'leader g opens the tags overlay');
  // type a fresh tag; also check a suggestion appears
  await page.keyboard.type('e2e51', { delay: 50 });
  const panel = await waitFor(async () => {
    const p = await inContent(tab, () => window.__orgClipperHL._panel && window.__orgClipperHL._panel());
    return p && /e2e51sug/.test(p.text) ? p : null;
  }, 'leader suggestions include e2e51sug');
  expect(/e2e51sug/.test(panel.text), 'leader g completions include e2e51sug');
  await page.keyboard.press('Enter'); // add the first match (e2e51sug) or the typed token
  await page.keyboard.type('e2e51lead', { delay: 40 });
  await page.keyboard.press('Enter');
  await page.screenshot({ path: shot('leader-tags') });
  const ks = await inContent(tab, () => window.__orgClipperHL.keys());
  // keys() may not include tags; keystate does
  const st = await sw.evaluate(async (id) => {
    return await new Promise(res => chrome.tabs.sendMessage(id, { type: 'ocl:keystate' }, res));
  }, tab);
  expect((st.tags || []).includes('e2e51lead'), 'leader overlay holds e2e51lead: ' + JSON.stringify(st.tags));
  await page.keyboard.press('Escape'); // keep the set
  await waitFor(async () => /Tags:/.test((await inContent(tab, () => {
    const t = window.__orgClipperHL._toast && window.__orgClipperHL._toast();
    return t && t.text;
  })) || ''), 'toast names the tags', 8000);
  await page.keyboard.press('Alt+Shift+Space');
  await waitFor(async () => (await inContent(tab, () => window.__orgClipperHL.keys().wkMode)) === 'menu', 'leader menu again');
  await page.keyboard.press('H');
  await waitFor(() => /E2E51|Highlights are the heart|Keyboard Clipping/.test(readOrg('clips.org')) &&
    /:e2e51lead:/.test(readOrg('clips.org')), 'highlights clip with e2e51lead landed', 30000);
  const after = readOrg('clips.org');
  expect(/:e2e51lead:/.test(after), 'highlights-only clip heading has the leader tag e2e51lead');
  expect(elisp('(recursion-depth)') === '0', 'Emacs not left in a prompt');

  // --- 3. phone Tags button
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
  await select(mob, 'Most people have three or four capture templates');
  await mob.waitForTimeout(700);
  const tr = await inContent(mtab, () => window.__orgClipperReader._touchRects());
  const tagsBtn = tr.toolbar.find(b => b.id === 'tags');
  expect(!!tagsBtn && tagsBtn.rect.width >= 44 && tagsBtn.rect.height >= 44, 'phone: Tags button on the touch toolbar (≥ 44 px)');
  await tap(tagsBtn.rect.x + 22, tagsBtn.rect.y + 22);
  await waitFor(async () => (await inContent(mtab, () => window.__orgClipperHL.keys().wkMode)) === 'tags', 'phone Tags opens the overlay');
  await mob.screenshot({ path: shot('mobile-tags') });
  const p2 = await inContent(mtab, () => window.__orgClipperHL._panel());
  expect(p2 && /Tags for this tab/.test(p2.text), 'phone overlay is the same tags prompt');
  const close = (p2.buttons || []).find(b => b.text === '✕');
  expect(close && close.rect.width >= 44 && close.rect.height >= 44, 'phone: close button in the tags overlay is ≥ 44 px');

  expect(elisp('(recursion-depth)') === '0', 'Emacs still not left in a prompt');
} finally {
  try { elisp('(progn (setq org-tag-alist (cl-remove "e2e51sug" org-tag-alist :key (lambda (x) (if (consp x) (car x) x)) :test #\'equal)) "ok")'); } catch (_) { /* tidy */ }
  await ctx.close(); site.close();
}

fs.writeFileSync(path.join(SHOTS, 'tags-e2e-chromium.json'), JSON.stringify(results, null, 2));
log(`PASS ${results.checks.length} checks`);
