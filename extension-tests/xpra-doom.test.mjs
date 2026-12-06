import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildXpraUrl,
  connectXpra,
  redactSecrets,
  runDoomSequence,
  sanitizeError,
} from '../scripts/xpra-doom.mjs';

test('buildXpraUrl builds a password-free xpra HTML5 URL', () => {
  const url = buildXpraUrl({ port: 14500 });
  const parsed = new URL(url);
  assert.equal(parsed.protocol, 'http:');
  assert.equal(parsed.hostname, '127.0.0.1');
  assert.equal(parsed.port, '14500');
  assert.equal(parsed.pathname, '/index.html');
  assert.equal(parsed.searchParams.has('password'), false);
  assert.equal(parsed.searchParams.get('encoding'), 'rgb');
  assert.equal(parsed.searchParams.get('offscreen'), 'false');
  assert.equal(parsed.searchParams.get('floating_menu'), 'false');
  assert.equal(parsed.searchParams.get('autohide'), 'true');
  assert.equal(parsed.searchParams.get('sound'), 'false');
  assert.doesNotMatch(url, /password=/i);
});

test('redactSecrets strips raw password, URL-encoded password, and password= query strings', () => {
  const secret = 's3cr3t+p@ss/w=rd&1';
  const encoded = encodeURIComponent(secret);
  const input = [
    `page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:14500/index.html?password=${encoded}&encoding=rgb`,
    `raw=${secret}`,
    `other=http://127.0.0.1:14500/?password=anotherSecret123&foo=bar`,
  ].join('\n');

  const out = redactSecrets(input, secret);
  assert.equal(out.includes(secret), false, 'raw secret must be redacted');
  assert.equal(out.includes(encoded), false, 'URL-encoded secret must be redacted');
  assert.equal(out.includes('anotherSecret123'), false, 'any password= query param must be redacted');
  assert.match(out, /password=\[REDACTED\]/);
});

test('sanitizeError redacts secrets from error message and stack without mutating into a leak', () => {
  const secret = 'my+xpra/pw=99';
  const encoded = encodeURIComponent(secret);
  const rawErr = new Error(`goto failed: http://127.0.0.1:14500/index.html?password=${encoded}&encoding=rgb (${secret})`);
  const safeErr = sanitizeError(rawErr, secret);

  assert.ok(safeErr instanceof Error);
  assert.equal(safeErr.message.includes(secret), false);
  assert.equal(safeErr.message.includes(encoded), false);
  assert.equal((safeErr.stack || '').includes(secret), false);
  assert.equal((safeErr.stack || '').includes(encoded), false);
  assert.match(safeErr.message, /\[REDACTED\]/);
});

function makeMockPage({
  gotoError = null,
  hasPasswordInput = false,
  screenshotError = null,
} = {}) {
  const calls = { initScripts: [], gotos: [], fills: [], presses: [], screenshots: [], waits: [] };
  const pwInput = {
    isVisible: async () => hasPasswordInput,
    fill: async (val) => { calls.fills.push(val); },
    press: async (k) => { calls.presses.push(`pw:${k}`); },
  };
  const page = {
    addInitScript: async (fn, arg) => { calls.initScripts.push({ fn, arg }); },
    goto: async (url) => {
      calls.gotos.push(url);
      if (gotoError) throw gotoError;
    },
    locator: (sel) => ({
      first: () => (sel.includes('password') ? pwInput : { isVisible: async () => false }),
    }),
    waitForTimeout: async (ms) => { calls.waits.push(ms); },
    keyboard: {
      press: async (k) => { calls.presses.push(k); },
    },
    screenshot: async (opts) => {
      calls.screenshots.push(opts);
      if (screenshotError) throw screenshotError;
    },
  };
  return { page, calls };
}

test('connectXpra authenticates via sessionStorage init script and never puts password in URL', async () => {
  const secret = 'xpra-secret-42';
  const { page, calls } = makeMockPage({ hasPasswordInput: true });

  await connectXpra(page, { port: 14500, password: secret, waitMs: 10 });

  assert.equal(calls.gotos.length, 1);
  assert.doesNotMatch(calls.gotos[0], /password=/i);
  assert.equal(calls.initScripts.length, 1);
  assert.equal(calls.initScripts[0].arg, secret);
  assert.deepEqual(calls.fills, [secret]);
  assert.ok(calls.presses.includes('pw:Enter'));
});

test('connectXpra redacts password from navigation errors', async () => {
  const secret = 'secret+with/chars=1';
  const err = new Error(`goto failed for http://127.0.0.1:14500/index.html?password=${encodeURIComponent(secret)} (${secret})`);
  const { page } = makeMockPage({ gotoError: err });

  await assert.rejects(
    () => connectXpra(page, { port: 14500, password: secret, waitMs: 10 }),
    (thrown) => {
      assert.equal(thrown.message.includes(secret), false);
      assert.equal(thrown.message.includes(encodeURIComponent(secret)), false);
      assert.match(thrown.message, /\[REDACTED\]/);
      return true;
    },
  );
});

test('runDoomSequence decouples key sending from screenshot failure and redacts screenshot errors', async () => {
  const secret = 'pw-decouple-99';
  const { page, calls } = makeMockPage({
    screenshotError: new Error(`screenshot failed with ${secret}`),
  });

  const res = await runDoomSequence(page, {
    port: 14500,
    password: secret,
    key: 'Control+g',
    shotPath: '/tmp/doom-after-cg.png',
    waitMs: 10,
    afterKeyWaitMs: 10,
  });

  assert.equal(res.keySent, true);
  assert.equal(res.screenshotOk, false);
  assert.equal(calls.presses.includes('Control+g'), true);
  assert.equal(calls.screenshots.length, 1);
  assert.equal(res.screenshotError.includes(secret), false);
  assert.match(res.screenshotError, /\[REDACTED\]/);
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readScript = (name) => fs.readFileSync(path.join(ROOT, 'scripts', name), 'utf8');

test('xpra scripts never embed password= in URLs and never reference out-of-repo doom-key3', () => {
  for (const name of ['xpra-doom.mjs', 'shot-doom.mjs', 'e2e.mjs', 'e2e3.mjs', 'e2e3_firefox.py']) {
    const src = readScript(name);
    assert.doesNotMatch(src, /\?password=/i, `${name} must not put ?password= in URLs`);
    assert.doesNotMatch(src, /doom-key3/i, `${name} must not reference out-of-repo doom-key3`);
  }
});

test('shot-doom.mjs and e2e.mjs delegate xpra Doom connections to scripts/xpra-doom.mjs', () => {
  assert.match(readScript('shot-doom.mjs'), /xpra-doom\.mjs/);
  assert.match(readScript('e2e.mjs'), /xpra-doom\.mjs/);
});

test('e2e3.mjs and e2e3_firefox.py wrap y-or-n-p in with-timeout, use try/finally, and decouple Control+g from screenshots', () => {
  for (const name of ['e2e3.mjs', 'e2e3_firefox.py']) {
    const src = readScript(name);
    assert.match(src, /xpra-doom\.mjs/, `${name} must use xpra-doom.mjs`);
    assert.match(src, /\(with-timeout\s+\(60\s+nil\)\s+\(y-or-n-p\b/, `${name} must wrap y-or-n-p in (with-timeout (60 nil) ...)`);
    assert.match(src, /finally/, `${name} must wrap blocked-Emacs phase in try/finally`);
    assert.match(src, /Control\+g/, `${name} must send Control+g`);
    assert.match(src, /blocker\.kill\(\)/, `${name} must kill blocker in cleanup`);
  }
});
