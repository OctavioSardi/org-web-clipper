// End-to-end test (v0.10.1), real Chromium + unpacked Chrome build.
//   A. Downloads subfolder: Options field (nested path, bad paths refused), a clip lands in Downloads/org/inbox/...,
//      the reader capture sheet shows the path with "Change folder…" (opens Options) and "Copy path"
//   B. Server mode against a REMOTE https URL: the real receiver (fake emacsclient) behind a TLS reverse proxy that answers
//      to the host name vps.test (host-resolver rule), URL path /org-clipper, bearer token, a clip while the proxy answers
//      503 is queued and filed exactly once when it recovers; the token is in no log
// Usage: PLAYWRIGHT_DIR=/path/with/node_modules node scripts/e2e12.mjs [shots-dir]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

const require = createRequire((process.env.PLAYWRIGHT_DIR || process.cwd()) + '/');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = process.env.EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const SHOTS = path.join(process.argv[2] || '/workspace/shots', 'v0101');
const SPORT = 8779, RPORT = 14597, PPORT = 14596;
const ALIAS = 'vps.test';
const log = (...a) => console.log('[e2e12]', ...a);
const expect = (cond, what) => { if (!cond) throw new Error('expectation failed: ' + what); log('ok:', what); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(150); } };
const shot = (n) => path.join(SHOTS, n + '.png');
fs.mkdirSync(SHOTS, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl12-'));
const DL = path.join(tmp, 'downloads'); fs.mkdirSync(DL);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ocl12-profile-'));
fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: DL, prompt_for_download: false, directory_upgrade: true }, savefile: { default_directory: DL } }));

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(path.join(ROOT, 'scripts', 'e2e-site', 'article.html')).pipe(res);
}).listen(SPORT, '127.0.0.1');
const ARTICLE = `http://127.0.0.1:${SPORT}/article.html`;

// ---- the receiver (real code, fake emacsclient) and the TLS reverse proxy in front of it
const TOKEN = 'e2e12-' + crypto.randomBytes(24).toString('hex');
const tokenFile = path.join(tmp, 'token'); fs.writeFileSync(tokenFile, TOKEN + '\n', { mode: 0o600 });
const EMACS_LOG = path.join(tmp, 'emacs-clips.jsonl'), PROXY_LOG = path.join(tmp, 'proxy.jsonl'), FAIL = path.join(tmp, 'fail-clips'), RLOG = path.join(tmp, 'receiver.log'), PLOG = path.join(tmp, 'proxy.log');
const procs = [];
process.on('exit', () => procs.forEach(p => { try { p.kill(); } catch (_) {} }));
procs.push(spawn('python3', [path.join(ROOT, 'server/org_clipper_server.py'), '--port', String(RPORT), '--token-file', tokenFile, '--base-path', '/org-clipper',
  '--emacsclient', path.join(ROOT, 'scripts/fake-emacsclient.py'), '--spool', path.join(tmp, 'state/spool'), '-v'],
{ env: { ...process.env, XDG_STATE_HOME: path.join(tmp, 'state'), FAKE_EMACS_LOG: EMACS_LOG }, stdio: ['ignore', 'ignore', fs.openSync(RLOG, 'a')] }));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem'), '-days', '2', '-subj', `/CN=${ALIAS}`, '-addext', `subjectAltName=DNS:${ALIAS}`], { stdio: 'ignore' });
procs.push(spawn('python3', [path.join(ROOT, 'scripts/tls_proxy.py'), String(PPORT), String(RPORT), path.join(tmp, 'c.pem'), path.join(tmp, 'k.pem'), PROXY_LOG, FAIL],
  { stdio: ['ignore', fs.openSync(PLOG, 'a'), fs.openSync(PLOG, 'a')] }));
await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${RPORT}/org-clipper/health`)).ok; } catch (_) { return false; } }, 'receiver starts');
await waitFor(() => fs.existsSync(PLOG) && /proxy ready/.test(fs.readFileSync(PLOG, 'utf8')), 'proxy starts');
const REMOTE = `https://${ALIAS}:${PPORT}/org-clipper`;

const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1100, height: 800 }, colorScheme: 'dark', acceptDownloads: false,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, `--host-resolver-rules=MAP ${ALIAS} 127.0.0.1`, '--ignore-certificate-errors'],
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
const lines = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];

// ============================================================ A. the Downloads subfolder
await setSettings({ mode: 'local', localWriter: 'auto' });
const op = await ctx.newPage();
await op.goto(EXTURL('options/options.html'));
await op.waitForSelector('#localDownloadsDir');
await waitFor(() => op.isVisible('#dlDirBox'), 'Options shows the Downloads subfolder while the downloads writer is active');
expect(await op.inputValue('#localDownloadsDir') === 'org-clips', 'the default is org-clips');
await op.fill('#localDownloadsDir', '../../etc');
expect(/not allowed/.test(await op.textContent('#localResult')), 'a path with .. is flagged as you type: ' + (await op.textContent('#localResult')).slice(0, 70));
await op.click('#saveLocal');
await waitFor(async () => (await getSettings()).localDownloadsDir === 'org-clips', 'saving it stores the default instead');
expect(await op.inputValue('#localDownloadsDir') === 'org-clips', 'the field shows org-clips again');
await op.fill('#localDownloadsDir', '/org//inbox/');
await op.click('#saveLocal');
await waitFor(async () => (await getSettings()).localDownloadsDir === 'org/inbox', 'a messy nested path is saved cleaned: org/inbox');
expect(/Saved as Downloads\/org\/inbox/.test(await op.textContent('#localResult')), 'Options says what it saved');
expect(await op.textContent('#dlDirPath') === 'Downloads/org/inbox', 'the Syncthing path shown is Downloads/org/inbox');
await op.screenshot({ path: shot('options-downloads-subfolder') });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: EXTURL('') }).catch(() => {});
await op.click('#copyDlPath');
await waitFor(async () => /Copied|Could not copy/.test(await op.textContent('#localResult')), 'copy path answers');
log('copy in Options: ' + (await op.textContent('#localResult')));
await op.close();

let page = await ctx.newPage();
await page.goto(ARTICLE); await sleep(1200);
let tab = await tabIdFor(page);
await inContent(tab, () => window.__orgClipperReader.enter());
await page.waitForSelector('org-clipper-reader');
await page.click('org-clipper-reader .ocl-r-top [data-k=cap]');
await waitFor(() => page.isVisible('org-clipper-reader .ocl-r-sheet'), 'capture sheet opens');
await waitFor(async () => /org\/inbox/.test(await page.textContent('org-clipper-reader .ocl-r-sheet [data-k=destchip]')), 'the sheet shows the configured subfolder');
const chip = await page.textContent('org-clipper-reader .ocl-r-sheet [data-k=destchip]');
const hint = await page.textContent('org-clipper-reader .ocl-r-sheet [data-k=hint]');
expect(/Downloads\/org\/inbox/.test(chip) && /Downloads\/org\/inbox.*Syncthing/.test(hint), `sheet: ${chip.trim()} · ${hint.trim()}`);
expect(await page.isVisible('org-clipper-reader .ocl-r-sheet [data-k=dlchange]') && await page.isVisible('org-clipper-reader .ocl-r-sheet [data-k=dlcopy]'), 'sheet: “Change folder…” and “Copy path” are there');
await page.screenshot({ path: shot('sheet-downloads-subfolder') });
const [optTab] = await Promise.all([ctx.waitForEvent('page'), page.click('org-clipper-reader .ocl-r-sheet [data-k=dlchange]')]);
await optTab.waitForLoadState();
expect(/options\/options\.html#localDownloadsDir$/.test(optTab.url()), 'Change folder… opens Options at the subfolder field');
await optTab.close();
await page.bringToFront();
await page.click('org-clipper-reader .ocl-r-sheet [data-k=clippage]');
const dl1 = await waitFor(async () => (await sw.evaluate(async () => await chrome.downloads.search({ orderBy: ['-startTime'] }))).find(d => d.state === 'complete'), 'a clip is downloaded', 25000);
const rel = path.relative(DL, dl1.filename);
expect(/^org\/inbox\/clips\/\d{8}-keyboard-clipping-field-notes\.org$/.test(rel) && fs.existsSync(dl1.filename), 'the clip landed in Downloads/' + rel);
await page.close();

// ============================================================ B. Server mode against a remote https URL
await setSettings({ mode: 'server', serverUrl: '', token: '' });
const so = await ctx.newPage();
await so.goto(EXTURL('options/options.html'));
await so.waitForSelector('#serverUrl');
await so.fill('#serverUrl', `http://${ALIAS}:${PPORT}/org-clipper`);
expect(/unencrypted/.test(await so.textContent('#serverUrlWarn')), 'plain http to a remote host: a warning is shown');
await so.fill('#serverUrl', `${REMOTE}/`);
expect(await so.isHidden('#serverUrlWarn'), 'https: no warning');
await so.fill('#token', TOKEN);
await so.click('#save');
await so.waitForFunction(() => /OK ·|Cannot reach|not allowed|error|HTTP/i.test(document.getElementById('result').textContent), null, { timeout: 30000 });
const res = await so.textContent('#result');
expect(/^OK · 2 template\(s\)/.test(res), 'Save + test against the remote URL: ' + res.slice(0, 60));
expect(await so.inputValue('#serverUrl') === REMOTE, 'the URL is stored normalised (no trailing slash): ' + REMOTE);
const st = await getSettings();
expect(st.serverUrl === REMOTE && !/127\.0\.0\.1|localhost/.test(st.serverUrl), 'the configured server is not localhost');
await so.screenshot({ path: shot('options-server-remote') });
await so.close();
let plog = lines(PROXY_LOG);
expect(plog.length > 0 && plog.every(l => l.host === `${ALIAS}:${PPORT}` && l.path.startsWith('/org-clipper/')), `requests reached the proxy under /org-clipper by host name (${plog.length})`);
expect(plog.filter(l => l.path.startsWith('/org-clipper/templates')).every(l => l.auth === 'Bearer' && l.has_token && (l.origin === '' || /^chrome-extension:\/\//.test(l.origin))), 'the token travelled as a Bearer header (extension origin or none)');

page = await ctx.newPage();
await page.goto(ARTICLE); await sleep(1200);
tab = await tabIdFor(page);
await inContent(tab, () => window.__orgClipperReader.enter());
await page.waitForSelector('org-clipper-reader');
await page.click('org-clipper-reader .ocl-r-top [data-k=cap]');
await waitFor(async () => (await inContent(tab, () => window.__orgClipperReader._sheet())).templates.includes('wa'), 'the sheet lists the remote receiver\'s templates');
const sh = await inContent(tab, () => window.__orgClipperReader._sheet());
expect(/Emacs \(server\)/.test(sh.destText), 'sheet destination in server mode: ' + sh.destText);
// a clip while the proxy says 503: it must wait in the queue
fs.writeFileSync(FAIL, '1');
await page.click('org-clipper-reader .ocl-r-sheet [data-k=clippage]');
await waitFor(async () => (await sw.evaluate(async () => (await chrome.storage.local.get('queue:index'))['queue:index'] || [])).length === 1, 'with the receiver down the clip is queued');
expect(lines(EMACS_LOG).length === 0, 'nothing reached Emacs yet');
fs.unlinkSync(FAIL);
await sw.evaluate(async () => { await chrome.runtime.sendMessage({ type: 'queue', action: 'retry_all' }).catch(() => {}); });
await waitFor(() => lines(EMACS_LOG).length >= 1, 'the queued clip is filed once the proxy is back', 30000);
await sleep(1500);
const filed = lines(EMACS_LOG);
expect(filed.length === 1 && /Keyboard Clipping Field Notes/.test(filed[0].title || ''), 'filed exactly once: ' + JSON.stringify(filed));
await waitFor(async () => (await sw.evaluate(async () => (await chrome.storage.local.get('queue:index'))['queue:index'] || [])).length === 0, 'the queue is empty again');
await page.screenshot({ path: shot('sheet-server-remote') });
plog = lines(PROXY_LOG);
const posts = plog.filter(l => l.method === 'POST' && l.path === '/org-clipper/clip');
expect(posts.length >= 2 && posts.every(l => l.auth === 'Bearer' && l.has_token && (l.origin === '' || /^chrome-extension:\/\//.test(l.origin))), `clip POSTs (${posts.length}: the 503 one and the retry) carried the Bearer token`);
const leaked = [PROXY_LOG, RLOG, PLOG, EMACS_LOG].filter(f => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(TOKEN));
expect(leaked.length === 0, 'the token is in none of the logs (proxy, receiver, fake Emacs)');
log('ALL OK');
await ctx.close();
site.close();
procs.forEach(p => p.kill());
