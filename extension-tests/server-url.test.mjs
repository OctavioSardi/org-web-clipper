// 0.10.1: a remote receiver (https://your-vps/org-clipper): URL handling, host access, the token header, errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../extension/common.js', import.meta.url), 'utf8');
function load({ granted = false, allow = true, fetchImpl } = {}) {
  const calls = { contains: [], request: [], fetch: [] };
  const chrome = {
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    permissions: {
      contains: async (q) => { calls.contains.push(q); return granted; },
      request: async (q) => { calls.request.push(q); if (allow) granted = true; return allow; },
    },
  };
  const ctx = vm.createContext({ URL, console, chrome, AbortController, setTimeout, clearTimeout,
    fetch: async (url, init) => { calls.fetch.push({ url, init }); return fetchImpl ? fetchImpl(url, init) : { ok: true, status: 200, json: async () => ({ ok: true, templates: [] }) }; } });
  vm.runInContext(src, ctx);
  return { ctx, calls };
}
const plain = (v) => JSON.parse(JSON.stringify(v));

test('server URL: https remote with a path is kept, a trailing slash is dropped, mistakes are explained', () => {
  const { ctx } = load();
  const info = (u) => plain(vm.runInContext('oclServerUrlInfo(' + JSON.stringify(u) + ')', ctx));
  let i = info('https://your-vps.example.com/org-clipper/');
  assert.deepEqual([i.ok, i.url, i.origin, i.https, i.loopback, i.warning], [true, 'https://your-vps.example.com/org-clipper', 'https://your-vps.example.com', true, false, undefined]);
  i = info('  vps.example.com/clip ');
  assert.equal(i.url, 'https://vps.example.com/clip', 'no scheme: https is assumed');
  i = info('http://127.0.0.1:14580');
  assert.deepEqual([i.ok, i.url, i.loopback, i.warning], [true, 'http://127.0.0.1:14580', true, undefined]);
  i = info('http://vps.example.com/clip');
  assert.ok(i.ok && /unencrypted/.test(i.warning), 'plain http to a remote host is allowed but flagged');
  for (const bad of ['', 'ftp://x.example/clip', 'https://user:pw@x.example/clip', 'https://']) assert.equal(info(bad).ok, false, JSON.stringify(bad));
  assert.match(info('https://user:pw@x.example/clip').error, /Token field/);
});

test('server access: asks the browser for exactly the receiver origin, only when told to (a click), and reports a refusal', async () => {
  let { ctx, calls } = load({ granted: false, allow: true });
  let r = plain(await vm.runInContext('oclServerAccess("https://your-vps.example.com/org-clipper")', ctx));
  assert.deepEqual([r.ok, r.granted], [true, false]);
  assert.equal(calls.request.length, 0, 'no prompt without a user gesture');
  r = plain(await vm.runInContext('oclServerAccess("https://your-vps.example.com/org-clipper", { request: true })', ctx));
  assert.equal(r.granted, true);
  assert.deepEqual(plain(calls.request), [{ origins: ['https://your-vps.example.com/*'] }], 'one origin, not <all_urls>');
  ({ ctx, calls } = load({ granted: true }));
  r = plain(await vm.runInContext('oclServerAccess("https://a.example.com", { request: true })', ctx));
  assert.equal(r.granted, true); assert.equal(calls.request.length, 0, 'already granted: no second prompt');
  ({ ctx, calls } = load({ granted: false, allow: false }));
  r = plain(await vm.runInContext('oclServerAccess("https://a.example.com", { request: true })', ctx));
  assert.equal(r.granted, false); assert.match(r.error, /was not allowed/);
  r = plain(await vm.runInContext('oclServerAccess("nonsense url", { request: true })', ctx));
  assert.equal(r.ok, false);
});

test('server fetch: Bearer token, JSON, no cookies, under the proxy path; the token never appears in an error', async () => {
  const { ctx, calls } = load();
  await vm.runInContext('oclServerFetch("/templates", {}, { serverUrl: "https://your-vps.example.com/org-clipper/", token: "SECRET-TOKEN-123" })', ctx);
  const c = calls.fetch[0];
  assert.equal(c.url, 'https://your-vps.example.com/org-clipper/templates');
  assert.equal(c.init.headers.Authorization, 'Bearer SECRET-TOKEN-123');
  assert.equal(c.init.credentials, 'omit');
  const down = load({ granted: false, fetchImpl: async () => { throw new TypeError('NetworkError when attempting to fetch resource.'); } });
  const r = plain(await vm.runInContext('oclServerFetch("/clip", { method: "POST", body: { a: 1 } }, { serverUrl: "https://your-vps.example.com/org-clipper", token: "SECRET-TOKEN-123" })', down.ctx));
  assert.equal(r.ok, false);
  assert.match(r.error, /^Cannot reach https:\/\/your-vps\.example\.com\/org-clipper\/clip/);
  assert.match(r.error, /not been given access to https:\/\/your-vps\.example\.com/, 'a missing host permission is named as the likely cause');
  assert.ok(!JSON.stringify(r).includes('SECRET-TOKEN-123'));
  const ok = load({ granted: true, fetchImpl: async () => { throw new TypeError('NetworkError'); } });
  const r2 = plain(await vm.runInContext('oclServerFetch("/clip", {}, { serverUrl: "https://your-vps.example.com", token: "t" })', ok.ctx));
  assert.ok(!/not been given access/.test(r2.error), 'with access granted the message does not blame permissions');
});

test('a remote (non-loopback) receiver failing is retried by the queue like any down receiver', async () => {
  const { ctx } = load();
  const down = plain(await vm.runInContext('oclServerFetch("/clip", {}, { serverUrl: "https://your-vps.example.com/x", token: "t" })', load({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }).ctx));
  assert.match(down.error, /Cannot reach/);
  const q = vm.runInContext(fs.readFileSync(new URL('../extension/queue.js', import.meta.url), 'utf8') + '\n;typeof oclRetryable === "function" ? oclRetryable : null', vm.createContext({ console, chrome: { storage: { local: {} } }, URL }));
  if (q) assert.ok(q({ ok: false, error: down.error }), 'the queue retries it');
  void ctx;
});
