// v0.7: images saved locally - the option, buildClip, the 409 login fallback, status text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const plain = (o) => JSON.parse(JSON.stringify(o));

function load() {
  const ev = { addListener() {} };
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const chrome = { storage: { local: area, session: area, onChanged: ev }, tabs: { onRemoved: ev, query: async () => [] },
    commands: { onCommand: ev }, runtime: { onInstalled: ev, onMessage: ev }, contextMenus: { onClicked: ev }, action: {} };
  const ctx = vm.createContext({ URL, console, setTimeout, clearTimeout, AbortController, chrome, btoa, fetch: async () => ({}) });
  vm.runInContext(read('common.js') + '\n' + read('background.js') + `
    this.api = { oclTemplateOptions, buildClip, oclPostClip, oclFetchImagesForReceiver, oclImagesText, oclLooksLikeImage, OCL_IMG };`, ctx);
  return ctx.api;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const page = { url: 'https://e.org/a', title: 'A', content_html: '<p>x</p><img src="https://e.org/i.png">', highlights: [] };
const resp = (status, bytes, headers = {}) => ({ ok: status >= 200 && status < 300, status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null }, arrayBuffer: async () => new Uint8Array(bytes).buffer });

test('save_images: off by default, template value wins, auto = full content only', () => {
  const api = load();
  assert.equal(api.oclTemplateOptions({ key: 'wa', options: { include_content: 'full' } }).save_images, false);
  assert.equal(api.oclTemplateOptions({ key: 'wa', options: { include_content: 'full', save_images: true } }).save_images, true);
  assert.equal(api.oclTemplateOptions({ key: 'wa', options: { include_content: 'full', save_images: 'auto' } }).save_images, true);
  assert.equal(api.oclTemplateOptions({ key: 'wb', options: { include_content: 'none', save_images: 'auto' } }).save_images, false);
  assert.equal(api.oclTemplateOptions(null).save_images, false);
});

test('buildClip sends save_images and asks for the browser fallback only when saving', () => {
  const api = load();
  const on = api.buildClip(page, { template: 'wa', options: { include_content: 'full', save_images: true } });
  assert.equal(on.options.save_images, true);
  assert.equal(on.image_fallback, true);
  const off = api.buildClip(page, { template: 'wa', options: { include_content: 'full' } });
  assert.equal(off.options.save_images, false);
  assert.equal(off.image_fallback, undefined);
  const auto = api.buildClip(page, { template: 'wa', options: { include_content: 'none', save_images: 'auto' } });
  assert.equal(auto.options.save_images, false);
});

test('a 409 need_images is answered once with the browser-fetched bytes (cookies included)', async () => {
  const api = load();
  const calls = [], fetched = [];
  const send = async (path, opts) => {
    calls.push(plain(opts.body));
    return calls.length === 1 ? { ok: false, status: 409, need_images: ['https://e.org/i.png', 'file:///etc/passwd', 'https://e.org/login.html'] }
      : { ok: true, status: 200, images: { saved: 1 } };
  };
  const fetchFn = async (u, o) => {
    fetched.push([u, o.credentials]);
    return u.endsWith('.png') ? resp(200, PNG) : resp(200, [...Buffer.from('<html>login</html>')]);
  };
  const res = await api.oclPostClip(send, { template: 'wa', image_fallback: true }, 1000, fetchFn);
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].image_fallback, false);
  assert.deepEqual(Object.keys(calls[1].image_data), ['https://e.org/i.png']);   // the HTML page is dropped
  assert.equal(Buffer.from(calls[1].image_data['https://e.org/i.png'], 'base64')[0], 0x89);
  assert.deepEqual(fetched, [['https://e.org/i.png', 'include'], ['https://e.org/login.html', 'include']]);   // never file:
});

test('no second round without image_fallback, and none for other errors', async () => {
  const api = load();
  let n = 0;
  const send = async () => { n++; return { ok: false, status: 409, need_images: ['https://e.org/i.png'] }; };
  await api.oclPostClip(send, { template: 'wa' }, 1000, async () => resp(200, PNG));
  assert.equal(n, 1);
  n = 0;
  const s503 = async () => { n++; return { ok: false, status: 503 }; };
  await api.oclPostClip(s503, { template: 'wa', image_fallback: true }, 1000, async () => resp(200, PNG));
  assert.equal(n, 1);
});

test('browser fetch caps: size, count and failures keep the remote link', async () => {
  const api = load();
  const big = api.OCL_IMG.MAX_BYTES + 1;
  const urls = Array.from({ length: 14 }, (_, i) => `https://e.org/${i}.png`);
  let n = 0;
  const out = await api.oclFetchImagesForReceiver(urls, async (u) => {
    n++;
    if (u.endsWith('/0.png')) return resp(200, PNG, { 'content-length': String(big) });
    if (u.endsWith('/1.png')) return resp(403, []);
    if (u.endsWith('/2.png')) throw new TypeError('Failed to fetch');
    return resp(200, PNG);
  });
  assert.equal(n, api.OCL_IMG.MAX_URLS);
  assert.equal(Object.keys(out).length, api.OCL_IMG.MAX_URLS - 3);
});

test('status text', () => {
  const api = load();
  assert.equal(api.oclImagesText(undefined), '');
  assert.equal(api.oclImagesText({ saved: 0, reused: 0, skipped: 0 }), '');
  assert.equal(api.oclImagesText({ saved: 3, reused: 1, skipped: 0 }), '4 images saved locally');
  assert.equal(api.oclImagesText({ saved: 1, reused: 0, skipped: 2, reasons: { 'too large': 1, 'not an image': 1 } }),
    '1 image saved locally (2 skipped: too large, not an image)');
  assert.equal(api.oclImagesText({ saved: 0, skipped: 1, reasons: { 'HTTP 404': 1 } }), 'Images kept as remote links (1 skipped: HTTP 404)');
});

test('the popup has the toggle wired like the other options', () => {
  assert.match(read('popup/popup.js'), /BOOL_OPTS = \[[^\]]*'save_images'/);
  assert.match(read('popup/popup.html'), /data-opt="save_images"[^>]*><input type="checkbox" id="o_save_images">/);
  assert.match(read('queue.js'), /oclPostClip\(oclSend, clip/);
});
