// End-to-end test (v0.7, local images): real Chromium + unpacked Chrome build + live Doom Emacs.
// An isolated receiver (own port, token, spool) may fetch images from the local image site only
// (--image-allow-host 127.0.0.1:8772); everything else private stays blocked, its own port too.
//   1. template opt-in (:save-images t, org-attach): quick clip -> attachment: links, files in the
//      heading's attach dir, the login-only image via the browser fallback (409 + cookies),
//      too-large / not-an-image / private-address images keep their web link
//   2. popup toggle on a standalone-file template: preview note, [[file:attachments/...]] links,
//      a second clip reuses the same files (hash names)
//   3. offline queue: receiver down -> queued -> receiver up -> images downloaded at delivery
//   4. reader view clip keeps its images
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e7.mjs [shots-dir]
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
const shot = (n) => path.join(SHOTS, 'clipper7-' + n + '.png');
const ORG = path.join(os.homedir(), 'org');
const RPORT = 14595, IPORT = 8772;
const log = (...a) => console.log('[e2e7]', ...a);
const results = { checks: [] };
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); results.checks.push(what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const elisp = (form, timeout = 8000) => execFileSync('emacsclient', ['--eval', form], { encoding: 'utf8', timeout }).trim();
const readOrg = (rel) => { try { return fs.readFileSync(path.join(ORG, rel), 'utf8'); } catch (_) { return ''; } };
const waitFor = async (fn, what, ms = 30000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(200); } };
const hash16 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16);
const IMG = path.join(ROOT, 'scripts/e2e-site/img');
const H = { diagram: hash16(path.join(IMG, 'diagram.png')), photo: hash16(path.join(IMG, 'photo.jpg')), secret: hash16(path.join(IMG, 'secret.png')) };

// ---- image site: page + images; secret.png needs the cookie the page sets
const hits = {};
const site = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  hits[p] = (hits[p] || 0) + 1;
  if (p === '/' || p.endsWith('.html')) {
    const html = fs.readFileSync(path.join(ROOT, 'scripts/e2e-site/images.html'), 'utf8').replace('RECEIVER_PROBE', `http://127.0.0.1:${RPORT}/health`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'ocl_e2e=ok; Path=/' });
    return res.end(html);
  }
  if (p === '/img/huge.png') {
    const b = Buffer.alloc(6 * 1024 * 1024); fs.readFileSync(path.join(IMG, 'diagram.png')).copy(b);
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': b.length }); return res.end(b);
  }
  if (p === '/img/fake.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end('<html>not an image</html>'); }
  if (p === '/img/secret.png' && !/(^|;\s*)ocl_e2e=ok/.test(req.headers.cookie || '')) { res.writeHead(403); return res.end('login first'); }
  const f = path.join(IMG, path.basename(p === '/img/diagram-copy.png' ? 'diagram.png' : p));
  if (!p.startsWith('/img/') || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': f.endsWith('.jpg') ? 'image/jpeg' : 'image/png' }); fs.createReadStream(f).pipe(res);
}).listen(IPORT, '127.0.0.1');
const PAGE = `http://127.0.0.1:${IPORT}/images.html`;

// ---- isolated receiver
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl7-'));
const tokenFile = path.join(tmp, 'token');
fs.writeFileSync(tokenFile, 'e2e7-token-' + crypto.randomBytes(8).toString('hex') + '\n', { mode: 0o600 });
const TOKEN = fs.readFileSync(tokenFile, 'utf8').trim();
const stateDir = path.join(tmp, 'state');
const spool = path.join(stateDir, 'org-clipper/spool');
let receiver = null;
async function startReceiver() {
  receiver = spawn('python3', [path.join(ROOT, 'server/org_clipper_server.py'), '--port', String(RPORT), '--token-file', tokenFile,
    '--elisp', path.join(ROOT, 'emacs/org-clipper.el'), '--spool', spool, '--image-allow-host', `127.0.0.1:${IPORT}`, '-v'],
  { env: { ...process.env, XDG_STATE_HOME: stateDir }, stdio: ['ignore', 'ignore', fs.openSync(path.join(tmp, 'receiver.log'), 'a')] });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${RPORT}/health`); if (r.ok) return; } catch (_) { /* not yet */ }
    await sleep(100);
  }
  throw new Error('receiver did not start');
}
async function stopReceiver() { if (receiver) { receiver.kill('SIGTERM'); await new Promise(r => receiver.once('exit', r)); receiver = null; } }
process.on('exit', () => { try { if (receiver) receiver.kill(); } catch (_) {} });

execFileSync(path.join(ROOT, 'scripts/reset-e2e-org.sh'), { encoding: 'utf8' });
fs.mkdirSync(SHOTS, { recursive: true });
const TPL = String.raw`(progn
  (org-clipper-add-template "e7a" "E2E7 article + images"
    '(entry (file+headline "~/org/clips.org" "E2E7") "* %(org-clipper :title)\n%(org-clipper :properties)\n%(org-clipper :section \"Content\" :body)")
    :include-content 'full :save-images t :reader-tag nil)
  (org-clipper-add-template "e7n" "E2E7 standalone"
    '(entry (file "~/org/clips.org") "* %(org-clipper :title)\n%(org-clipper :properties)\n%(org-clipper :section \"Content\" :body)")
    :include-content 'full :reader-tag nil
    :destination '(directory "~/org/clips/"))
  "ok")`;
const UNTPL = `(progn (dolist (k '("e7a" "e7n")) (setq org-clipper-templates (assoc-delete-all k org-clipper-templates) org-capture-templates (assoc-delete-all k org-capture-templates))) "ok")`;
await startReceiver();
elisp(`(load ${JSON.stringify(path.join(ROOT, 'emacs/org-clipper.el'))} nil t)`);   // this checkout's org-clipper.el in the live Emacs
elisp(TPL);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl7-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 820 }, colorScheme: 'dark',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
const setSettings = (patch) => sw.evaluate(async ([url, token, p]) => { await chrome.storage.local.set({ settings: { ...OCL_DEFAULTS, serverUrl: url, token, ...p } }); }, [`http://127.0.0.1:${RPORT}`, TOKEN, patch]);
await setSettings({});
for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();
await sw.evaluate(() => templates(true));

const tabIdFor = async (page) => sw.evaluate(async (u) => (await chrome.tabs.query({})).find(t => t.url === u).id, page.url());
const inContent = (tabId, fn) => sw.evaluate(async ([id, src]) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function('return (' + src + ')()') });
  return r.result;
}, [tabId, fn.toString()]);
const toastOf = (tab) => inContent(tab, () => { const t = window.__orgClipperHL._toast && window.__orgClipperHL._toast(); return t && JSON.stringify(t); });
async function openPopup(tabId) {
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: 400, height: 900 });
  await pop.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tabId}`);
  await pop.waitForFunction(() => { const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value; }, null, { timeout: 20000 });
  return pop;
}
const waitMsg = (pop) => pop.waitForFunction(() => /msg (ok|err|warn)/.test(document.getElementById('msg').className), null, { timeout: 60000 })
  .then(() => pop.textContent('#msg'));
const quick = (tab, key) => sw.evaluate(async ([id, k]) => {
  const s = (await chrome.storage.local.get('settings')).settings;
  await chrome.storage.local.set({ settings: { ...s, quickTemplate: k } });
  return quickClip(await chrome.tabs.get(id));
}, [tab, key]);
const entries = () => readOrg('clips.org').split(/^(?=\*\* )/m).filter(e => e.startsWith('** '));
const attachDirOf = (id) => elisp(`(let ((default-directory "${ORG}/")) (expand-file-name (org-attach-dir-from-id "${id}")))`).replace(/^"|"$/g, '');
function checkAttachEntry(e, what) {
  const id = (e.match(/^\s*:ID:\s+(\S+)/m) || [])[1];
  expect(!!id, what + ': the entry got an org-attach ID');
  const dir = attachDirOf(id);
  for (const [k, h] of [['diagram', H.diagram + '.png'], ['photo', H.photo + '.jpg'], ['secret', H.secret + '.png']]) {
    expect(e.includes(`[[attachment:${h}]]`), `${what}: ${k} linked as attachment:${h}`);
    expect(fs.existsSync(path.join(dir, h)), `${what}: ${k} file exists in ${dir.replace(os.homedir(), '~')}`);
  }
  expect(e.includes(`[[http://127.0.0.1:${IPORT}/img/huge.png]]`), what + ': too-large image keeps its web link');
  expect(e.includes(`[[http://127.0.0.1:${IPORT}/img/fake.png]]`), what + ': not-an-image keeps its web link');
  expect(e.includes(`[[http://127.0.0.1:${RPORT}/health]]`), what + ': private-address image (the receiver itself) keeps its web link');
  expect(!e.includes('img/diagram-copy.png'), what + ': the copy of the diagram is linked to the same file');
  expect(fs.readdirSync(dir).length === 3, what + ': 3 files in the attach dir (dedupe by hash)');
  return dir;
}

try {
  const page = await ctx.newPage();
  await page.goto(PAGE);
  await page.waitForTimeout(800);
  const tab = await tabIdFor(page);

  // --- 1. template opt-in, org-attach, cookie fallback
  let res = await quick(tab, 'e7a');
  expect(res.ok, 'quick clip with the e7a template (:save-images t) filed: ' + (res.error || res.file));
  expect(res.images && res.images.saved === 3, 'receiver/Emacs report 3 saved images: ' + JSON.stringify(res.images));
  expect(res.images.skipped === 3, '3 images skipped (too large, not an image, blocked address)');
  expect((hits['/img/secret.png'] || 0) >= 2, 'the login-only image was asked twice: receiver (403), then the browser with cookies');
  const t1 = await waitFor(async () => { const t = await toastOf(tab); return t && /saved locally/.test(t) ? t : null; }, 'toast with the image summary');
  expect(/3 images saved locally \(3 skipped/.test(t1), 'toast: ' + JSON.parse(t1).text);
  let es = entries();
  expect(es.length === 1, 'one entry in clips.org');
  checkAttachEntry(es[0], 'attach');
  expect(fs.readdirSync(spool).filter(n => n.startsWith('img-')).length === 0, 'receiver spool is empty after the clip');
  await page.screenshot({ path: shot('toast') });

  // --- 2. popup toggle, standalone file, attachments/ and reuse
  let pop = await openPopup(tab);
  await pop.selectOption('#template', 'e7n');
  await sleep(400);
  expect(!(await pop.isChecked('#o_save_images')), 'Save images is off for a template without :save-images');
  await pop.check('#o_save_images');
  expect(await pop.evaluate(() => document.querySelector('[data-opt=save_images]').classList.contains('changed')), 'the toggle is marked as changed from the template');
  await pop.fill('#title', 'E2E7 standalone one');
  await pop.click('#previewBtn');
  await waitFor(async () => /# images: 7 will be saved locally/.test(await pop.textContent('#preview')), 'preview notes the images to save');
  await pop.click('#previewBtn');
  await pop.click('#clip');
  let msg = await waitMsg(pop);
  expect(/^Clipped/.test(msg) && /3 images saved locally/.test(msg), 'popup: ' + msg);
  await pop.screenshot({ path: shot('popup') });
  await pop.close();
  const clipsDir = path.join(ORG, 'clips');
  let files = fs.readdirSync(clipsDir).filter(f => f.endsWith('.org'));
  expect(files.length === 1, 'a standalone file in ~/org/clips/');
  const sa = fs.readFileSync(path.join(clipsDir, files[0]), 'utf8');
  for (const h of [H.diagram + '.png', H.photo + '.jpg', H.secret + '.png']) {
    expect(sa.includes(`[[file:attachments/${h}]]`), `standalone: relative link file:attachments/${h}`);
    expect(fs.existsSync(path.join(clipsDir, 'attachments', h)), `standalone: attachments/${h} exists`);
  }
  expect(/:IMAGE: file:attachments\//.test(sa), 'standalone: the og:image property points at the local copy');
  const mode = fs.statSync(path.join(clipsDir, 'attachments', H.diagram + '.png')).mode & 0o777;
  expect((mode & 0o077) === (0o644 & 0o077) || mode === 0o644 || mode === 0o664, 'image file mode follows the umask: ' + mode.toString(8));
  pop = await openPopup(tab);
  await pop.selectOption('#template', 'e7n');
  await sleep(400);
  await pop.check('#o_save_images');
  await pop.fill('#title', 'E2E7 standalone two');
  await pop.click('#clip');
  msg = await waitMsg(pop);
  expect(/3 images saved locally/.test(msg), 'second standalone clip: ' + msg);
  await pop.close();
  expect(fs.readdirSync(clipsDir).filter(f => f.endsWith('.org')).length === 2, 'second standalone file');
  expect(fs.readdirSync(path.join(clipsDir, 'attachments')).length === 3, 'attachments/ still holds 3 files (reused by hash)');

  // --- 3. offline queue: images are fetched at delivery time
  await stopReceiver();
  const before = hits['/img/photo.jpg'] || 0;
  res = await quick(tab, 'e7a');
  expect(res.queued, 'receiver down: the clip is queued');
  expect((hits['/img/photo.jpg'] || 0) === before, 'nothing downloaded while queued');
  await startReceiver();
  await sw.evaluate(() => oclQueueProcess({ force: true }));
  await waitFor(() => entries().length === 2, 'queued clip delivered', 40000);
  expect((hits['/img/photo.jpg'] || 0) > before, 'images downloaded at delivery time');
  checkAttachEntry(entries()[1], 'queued');

  // --- 4. reader view
  await sw.evaluate(async (id) => toggleReader(await chrome.tabs.get(id)), tab);
  await waitFor(() => inContent(tab, () => !!document.querySelector('org-clipper-reader')), 'reader view on', 10000);
  expect(true, 'reader view is on (org-clipper-reader element)');
  await page.waitForTimeout(800);
  await page.screenshot({ path: shot('reader') });
  res = await quick(tab, 'e7a');
  expect(res.ok && res.images && res.images.saved + res.images.reused === 3, 'reader-view clip saved its images: ' + JSON.stringify(res.images));
  await waitFor(() => entries().length === 3, 'reader clip filed');
  checkAttachEntry(entries()[2], 'reader view');

  results.ok = true;
} catch (e) {
  results.ok = false; results.error = String(e && e.stack || e);
  console.error(e);
} finally {
  try { elisp(UNTPL); } catch (_) {}
  await ctx.close();
  site.close();
  await stopReceiver();
  fs.writeFileSync(path.join(SHOTS, 'e2e7-results.json'), JSON.stringify(results, null, 2));
  log(results.ok ? `PASS (${results.checks.length} checks)` : 'FAIL');
  process.exit(results.ok ? 0 : 1);
}
