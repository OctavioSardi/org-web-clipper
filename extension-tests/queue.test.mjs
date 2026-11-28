// v0.5: the offline clip queue (queue.js + clip() in background.js) against a fake receiver
// that behaves like the real one (ledger by clip_id, busy Emacs, refusals).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const plain = (o) => JSON.parse(JSON.stringify(o));
const CLIP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;   // same as the receiver

function setup({ settings = {}, store = {}, bytesInUse = false, noCrypto = false, templates } = {}) {
  const data = { settings: { serverUrl: 'http://srv', token: 'tok', ...settings }, ...store };
  data.templates = { at: Date.now(), data: { ok: true, state: 'ok', templates: templates || [
    { key: 'wa', label: 'Web article' }, { key: 'wk', label: 'Worldbuilding', interactive: true }] } };
  const failer = { fn: null };
  const area = (obj) => ({
    get: async (k) => {
      if (k === null || k === undefined) return { ...obj };
      if (typeof k === 'string') return k in obj ? { [k]: obj[k] } : {};
      if (Array.isArray(k)) return Object.fromEntries(k.filter(x => x in obj).map(x => [x, obj[x]]));
      return {};
    },
    set: async (o) => { if (failer.fn && failer.fn(o)) throw new Error('QUOTA_BYTES quota exceeded'); Object.assign(obj, o); },
    remove: async (k) => { for (const x of [].concat(k)) delete obj[x]; },
    ...(bytesInUse ? { getBytesInUse: async () => JSON.stringify(obj).length } : {}),
  });
  const local = area(data);
  const badge = { text: '', color: '', title: '', calls: [] };
  const alarms = { created: [], cleared: 0, create(name, info) { this.created.push({ name, ...info }); }, clear: async () => { alarms.cleared++; return true; } };
  const ev = { addListener() {} };
  const chrome = {
    storage: { local, session: area({}), onChanged: ev },
    tabs: { onRemoved: ev, query: async () => [{ id: 7, url: 'https://e.org/' }], sendMessage: async () => {} },
    commands: { onCommand: ev }, runtime: { onInstalled: ev, onMessage: ev, onStartup: ev }, contextMenus: { onClicked: ev },
    alarms: { ...alarms, onAlarm: ev },
    action: {
      setBadgeText: (o) => { badge.calls.push(o); if (o.tabId === undefined) badge.text = o.text; },
      setBadgeBackgroundColor: (o) => { badge.color = o.color; }, setTitle: (o) => { badge.title = o.title; },
    },
  };
  chrome.alarms.created = alarms.created;
  // a receiver with the real one's semantics
  const server = { up: true, emacs: 'ok', http: 0, refuse: false, lose: 0, bodies: [], filed: new Map(), fileOrder: [], probes: 0 };
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetch = async (url, o = {}) => {
    const path = new URL(url).pathname + new URL(url).search;
    if (!server.up) throw new TypeError('Failed to fetch');
    if (o.headers && o.headers.Authorization !== 'Bearer tok') return json(401, { ok: false, error: 'bad or missing token' });
    if (path.startsWith('/health')) { server.probes++; return json(200, { ok: true, version: '0.5.0', idempotent_clips: true, emacs_state: server.emacs }); }
    if (path === '/clip') {
      const b = JSON.parse(o.body);
      server.bodies.push(b);
      if (server.http) return json(server.http, { ok: false, error: server.http === 503 ? 'Emacs is busy' : 'refused', emacs_state: 'busy' });
      if (server.refuse) return json(422, { ok: false, error: 'template refused' });
      if (b.clip_id && server.filed.has(b.clip_id)) return json(200, { ...server.filed.get(b.clip_id), ok: true, duplicate: true });
      const res = { ok: true, file: '~/org/clips.org', heading: b.title, line: server.fileOrder.length + 1 };
      server.fileOrder.push(b.title);
      if (b.clip_id) server.filed.set(b.clip_id, res);
      if (server.lose > 0) { server.lose--; throw new TypeError('Failed to fetch'); }   // filed, but the answer never arrives
      return json(200, res);
    }
    return json(404, { ok: false, error: 'not found' });
  };
  const timers = [];
  const ctx = vm.createContext({
    URL, console, AbortController, TextEncoder, Date, JSON, Map, Set, Promise, fetch, chrome,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {},
    ...(noCrypto ? {} : { crypto: { randomUUID: () => '0b6f3a52-7c3e-4d1c-9a41-' + String(Math.random()).slice(2, 14).padEnd(12, '0') } }),
  });
  vm.runInContext(read('common.js') + '\n' + read('queue.js') + '\n' + read('background.js') + `
    this.api = { clip, oclQueueIndex, oclQueueProcess, oclQueueAction, oclQueueAdd, oclQueueSchedule, oclQueueBadge,
      oclRetryable, oclAuthError, oclBackoffMs, oclNewClipId, oclQueueSummary, oclQueueLimits, oclQueueClock, OCL_Q, OCL_DEFAULTS,
      oclQueueHooks, oclQueueText, oclQueueResetFailed };`, ctx);
  let now = 1_000_000;
  ctx.api.oclQueueClock.now = () => now;
  return { api: ctx.api, data, server, badge, alarms, timers, fail: failer, advance: (ms) => { now += ms; }, clock: () => now };
}

const build = (title, extra = {}) => ({ template: 'wa', title, url: 'https://e.org/' + title, domain: 'e.org', mode: 'article',
  options: { include_content: 'full' }, content_html: '<p>' + title + '</p>', highlights: [], tags: [], note: '', ...extra });
const idle = () => new Promise(r => setImmediate(r));

test('retry rules: network and "try later" are retried, refusals and auth errors are not', () => {
  const { api } = setup();
  assert.ok(api.oclRetryable({ ok: false, error: 'Cannot reach http://x: Failed to fetch' }));
  assert.ok(api.oclRetryable({ ok: false, error: 'Server timed out' }));
  for (const st of [408, 429, 502, 503, 504]) assert.ok(api.oclRetryable({ ok: false, status: st }), String(st));
  for (const st of [400, 401, 403, 404, 413, 422, 500]) assert.ok(!api.oclRetryable({ ok: false, status: st }), String(st));
  assert.ok(!api.oclRetryable({ ok: true }));
  assert.ok(!api.oclRetryable({ ok: false, config: true, error: 'Set the server URL' }));
  assert.ok(api.oclAuthError({ ok: false, status: 401 }) && api.oclAuthError({ ok: false, status: 403 }) && !api.oclAuthError({ ok: false, status: 503 }));
});

test('backoff: 5 s, 15 s, 1 min, 5 min, then every 15 min', () => {
  const { api } = setup();
  assert.deepEqual([1, 2, 3, 4, 5, 6, 40].map(api.oclBackoffMs), [5000, 15000, 60000, 300000, 900000, 900000, 900000]);
});

test('clip ids look like what the receiver accepts, with and without crypto.randomUUID', () => {
  for (const noCrypto of [false, true]) {
    const { api } = setup({ noCrypto });
    const ids = new Set(Array.from({ length: 50 }, () => api.oclNewClipId()));
    assert.equal(ids.size, 50);
    for (const id of ids) assert.match(id, CLIP_ID_RE);
  }
});

test('server down: the clip is queued (not lost), with its id, badge and a user-facing message', async () => {
  const t = setup();
  t.server.up = false;
  const r = await t.api.clip(build('Down'));
  assert.equal(r.ok, false); assert.equal(r.queued, true); assert.equal(r.count, 1);
  assert.match(r.text, /Queued \(1 waiting\)/);
  assert.match(r.error, /Saved to the queue/);
  const idx = plain(await t.api.oclQueueIndex());
  assert.equal(idx.length, 1);
  assert.match(idx[0].id, CLIP_ID_RE);
  assert.deepEqual([idx[0].title, idx[0].kind, idx[0].state, idx[0].attempts, idx[0].domain, idx[0].label], ['Down', 'full page', 'pending', 1, 'e.org', 'Web article']);
  assert.match(idx[0].lastError, /Cannot reach/);
  assert.equal(idx[0].nextAt, t.clock() + 5000);
  assert.ok(!('clip' in idx[0]) && !JSON.stringify(idx).includes('<p>'), 'the index holds no page bodies');
  assert.equal(t.data['queue:item:' + idx[0].id].clip.clip_id, idx[0].id);
  assert.equal(t.badge.text, '1');
  assert.match(t.badge.title, /1 clip waiting/);
  // only queue keys were added next to settings and the template cache
  assert.deepEqual(Object.keys(t.data).filter(k => k.startsWith('queue:')).sort(), ['queue:index', 'queue:item:' + idx[0].id, 'queue:status']);
  assert.ok(t.alarms.created.some(a => a.name === 'ocl-queue' && a.when >= t.clock()), 'an alarm wakes the worker');
});

test('server up: a clip goes through the queue and leaves it, same shape as before 0.5', async () => {
  const t = setup();
  const r = await t.api.clip(build('Up', { notice: 'N' }));
  assert.deepEqual([r.ok, r.file, r.heading, r.notice, r.queued], [true, '~/org/clips.org', 'Up', 'N', undefined]);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
  assert.deepEqual(Object.keys(t.data).filter(k => k.startsWith('queue:item')), []);
  assert.equal(t.server.bodies.length, 1);
  assert.match(t.server.bodies[0].clip_id, CLIP_ID_RE);
  assert.equal(t.data.settings.lastTemplate, 'wa');
  assert.equal(t.server.probes, 0, 'a clip made now is not probed first');
  assert.equal(t.badge.text, '');
});

test('retries wait for their backoff; "retry now" does not; delivered exactly once', async () => {
  const t = setup();
  t.server.up = false;
  await t.api.clip(build('A'));
  const id = plain(await t.api.oclQueueIndex())[0].id;
  t.server.up = true;
  const calls = () => t.server.bodies.length;
  let out = await t.api.oclQueueProcess();            // not due yet (5 s)
  assert.equal(out.stopped, 'not due'); assert.equal(calls(), 0);
  t.advance(5000);
  t.server.emacs = 'busy';
  out = await t.api.oclQueueProcess();                // due, but the probe says Emacs is busy: no upload
  assert.equal(calls(), 0); assert.equal(out.stopped, 'transient');
  let it = plain(await t.api.oclQueueIndex())[0];
  assert.equal(it.attempts, 2); assert.equal(it.nextAt, t.clock() + 15000); assert.match(it.lastError, /busy/i);
  t.server.emacs = 'ok';
  out = await t.api.oclQueueProcess();                // not due (15 s)
  assert.equal(out.stopped, 'not due');
  out = await t.api.oclQueueProcess({ force: true }); // "Retry now"
  assert.equal(out.delivered.length, 1); assert.equal(calls(), 1);
  assert.equal(t.server.bodies[0].clip_id, id);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
  assert.equal(t.badge.text, '');
  await t.api.oclQueueProcess({ force: true });
  assert.equal(calls(), 1, 'nothing is sent twice');
  assert.deepEqual(t.server.fileOrder, ['A']);
});

test('clips are delivered in the order they were made; a transient failure does not let later ones jump ahead', async () => {
  const t = setup();
  t.server.up = false;
  for (const x of ['one', 'two', 'three']) { await t.api.clip(build(x)); t.advance(1000); }
  assert.equal(plain(await t.api.oclQueueIndex()).length, 3);
  t.server.up = true; t.server.http = 503;
  let out = await t.api.oclQueueProcess({ force: true });   // the receiver says "busy": stop at the first
  assert.equal(out.stopped, 'transient'); assert.equal(t.server.bodies.length, 1); assert.equal(t.server.bodies[0].title, 'one');
  t.server.http = 0;
  out = await t.api.oclQueueProcess({ force: true });
  assert.deepEqual(plain(out.delivered.map(d => d.item.title)), ['one', 'two', 'three']);
  assert.deepEqual(t.server.fileOrder, ['one', 'two', 'three']);
});

test('a clip made while others wait goes behind them', async () => {
  const t = setup();
  t.server.up = false;
  await t.api.clip(build('old1')); t.advance(100); await t.api.clip(build('old2')); t.advance(100);
  t.server.up = true;
  const r = await t.api.clip(build('new'));
  assert.equal(r.ok, true); assert.equal(r.heading, 'new');
  assert.deepEqual(t.server.fileOrder, ['old1', 'old2', 'new']);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
});

test('a new clip is queued behind a stuck one when the server is still down', async () => {
  const t = setup();
  t.server.up = false;
  await t.api.clip(build('first')); t.advance(1);
  const r = await t.api.clip(build('second'));
  assert.equal(r.queued, true); assert.equal(r.count, 2);
  assert.deepEqual(plain(await t.api.oclQueueIndex()).map(x => x.title), ['first', 'second']);
});

test('LOST RESPONSE: filed but the answer never came; the retry is a duplicate and is not filed twice', async () => {
  const t = setup();
  t.server.lose = 1;                                   // the receiver files it, the answer is lost
  const r = await t.api.clip(build('Lost'));
  assert.equal(r.queued, true);
  assert.deepEqual(t.server.fileOrder, ['Lost']);      // it already is in Org
  const id = plain(await t.api.oclQueueIndex())[0].id;
  assert.equal(t.server.bodies[0].clip_id, id);
  const out = await t.api.oclQueueProcess({ force: true });
  assert.equal(out.delivered.length, 1);
  assert.equal(out.delivered[0].res.duplicate, true);
  assert.deepEqual(t.server.fileOrder, ['Lost'], 'still exactly one heading');
  assert.equal(t.server.bodies.length, 2); assert.equal(t.server.bodies[1].clip_id, id);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
});

test('refused clips (422) are not queued; a refusal during a retry parks the item as failed without blocking the rest', async () => {
  const t = setup();
  t.server.refuse = true;
  const r = await t.api.clip(build('Nope'));
  assert.deepEqual([r.ok, r.queued, r.status, r.error], [false, undefined, 422, 'template refused']);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
  // queued while down; the first is then refused, the second goes through
  t.server.refuse = false; t.server.up = false;
  await t.api.clip(build('bad')); t.advance(10); await t.api.clip(build('good')); t.advance(10);
  t.server.up = true;
  let first = true;
  const real = t.server;
  const origRefuse = Object.getOwnPropertyDescriptor(real, 'refuse');
  Object.defineProperty(real, 'refuse', { get: () => { const v = first; first = false; return v; }, configurable: true });
  const out = await t.api.oclQueueProcess({ force: true });
  Object.defineProperty(real, 'refuse', origRefuse);
  assert.equal(out.refused.length, 1); assert.equal(out.delivered.length, 1);
  assert.deepEqual(t.server.fileOrder, ['good']);
  const idx = plain(await t.api.oclQueueIndex());
  assert.deepEqual(idx.map(x => [x.title, x.state]), [['bad', 'failed']]);
  assert.equal(t.badge.text, '1'); assert.equal(t.badge.color, '#cc241d', 'red when something needs you');
  // later runs skip it; "retry" gives it another go
  await t.api.oclQueueProcess({ force: true });
  assert.equal(t.server.bodies.filter(b => b.title === 'bad').length, 1);
  const r2 = await t.api.oclQueueAction({ action: 'retry', id: idx[0].id });
  assert.equal(r2.delivered, 1); assert.equal(r2.total, 0);
  assert.deepEqual(t.server.fileOrder, ['good', 'bad']);
});

test('a wrong token stops the queue and is shown, it does not loop; a live clip just reports it', async () => {
  const t = setup({ settings: { token: 'wrong' } });
  const r = await t.api.clip(build('X'));
  assert.deepEqual([r.ok, r.queued, r.status], [false, undefined, 401]);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
  t.data.settings.token = 'tok'; t.server.up = false;
  await t.api.clip(build('Y'));
  t.data.settings.token = 'wrong'; t.server.up = true;
  const out = await t.api.oclQueueProcess({ force: true });
  assert.equal(out.stopped, 'auth');
  const it = plain(await t.api.oclQueueIndex())[0];
  assert.equal(it.state, 'failed'); assert.match(it.lastError, /token/);
});

test('no server URL set: reported, not queued forever', async () => {
  const t = setup({ settings: { serverUrl: '' } });
  const r = await t.api.clip(build('Z'));
  assert.equal(r.ok, false); assert.ok(!r.queued); assert.match(r.error, /server URL/);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
});

test('interactive templates and "queue off" go straight to the receiver, as before', async () => {
  let t = setup();
  t.server.up = false;
  let r = await t.api.clip(build('I', { template: 'wk' }));
  assert.ok(!r.queued); assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
  t = setup({ settings: { queue: false } });
  t.server.up = false;
  r = await t.api.clip(build('Off'));
  assert.ok(!r.queued); assert.match(r.error, /Cannot reach/);
  assert.deepEqual(Object.keys(t.data).filter(k => k.startsWith('queue:')), []);
});

test('quota: count limit refuses (and says why) instead of losing anything', async () => {
  const t = setup({ settings: { queueMaxItems: 2 } });
  t.server.up = false;
  await t.api.clip(build('1')); await t.api.clip(build('2'));
  const r = await t.api.clip(build('3'));
  assert.equal(r.queued, undefined); assert.match(r.error, /not queued: The offline queue is full: 2 clips are waiting \(limit 2\)/);
  assert.deepEqual(plain(await t.api.oclQueueIndex()).map(x => x.title), ['1', '2']);
});

test('quota: a too-big page body is dropped (title, link, note and highlights stay) and you are told', async () => {
  const t = setup({ settings: { queueMaxMB: 0.5 } });
  t.server.up = false;
  const big = 'x'.repeat(700 * 1024);
  const hl = [{ id: 'h1', text: 'kept', color: 'green', note: 'n' }];
  const r = await t.api.clip(build('Big', { content_html: big, highlights: hl, note: 'my note' }));
  assert.equal(r.queued, true); assert.match(r.text, /page body was too big to keep/);
  const it = plain(await t.api.oclQueueIndex())[0];
  assert.equal(it.slimmed, 'page body');
  const stored = t.data['queue:item:' + it.id].clip;
  assert.equal(stored.content_html, ''); assert.equal(stored.note, 'my note'); assert.equal(stored.highlights[0].text, 'kept');
  assert.equal(stored.clip_id, it.id);
  assert.ok(it.size < 100 * 1024);
});

test('quota: the 10 MB browser limit counts what is already stored (highlights, settings)', async () => {
  const t = setup({ bytesInUse: true, store: { 'hl:https://a.org/': { blob: 'h'.repeat(9_646_700) } } });
  t.server.up = false;
  const r = await t.api.clip(build('NoRoom', { content_html: 'y'.repeat(300_000) }));
  assert.ok(!r.queued); assert.match(r.error, /not queued: The offline queue is full/);
  assert.ok(t.data['hl:https://a.org/'], 'highlights were never touched');
  assert.deepEqual(Object.keys(t.data).filter(k => k.startsWith('queue:item')), []);
});

test('quota: "drop the oldest" makes room and says so; a storage error leaves no half-saved clip', async () => {
  let t = setup({ settings: { queueMaxItems: 2, queueOverflow: 'drop-oldest' } });
  t.server.up = false;
  await t.api.clip(build('1')); await t.api.clip(build('2'));
  const r = await t.api.clip(build('3'));
  assert.equal(r.queued, true); assert.equal(r.dropped, 1); assert.match(r.error, /oldest queued clip was dropped/);
  assert.deepEqual(plain(await t.api.oclQueueIndex()).map(x => x.title), ['2', '3']);
  assert.equal(Object.keys(t.data).filter(k => k.startsWith('queue:item')).length, 2);

  t = setup();
  t.server.up = false;
  t.fail.fn = (o) => Object.keys(o).some(k => k.startsWith('queue:item:'));
  const r2 = await t.api.clip(build('E'));
  assert.ok(!r2.queued); assert.match(r2.error, /not queued: Could not save the clip for later: .*QUOTA/);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
});

test('limits are clamped to sane values', () => {
  const { api } = setup();
  assert.deepEqual(plain(api.oclQueueLimits({})), { maxItems: 50, maxBytes: 6 * 1048576, dropOldest: false });
  assert.deepEqual(plain(api.oclQueueLimits({ queueMaxItems: 9999, queueMaxMB: 99, queueOverflow: 'drop-oldest' })), { maxItems: 500, maxBytes: 8 * 1048576, dropOldest: true });
  assert.deepEqual(plain(api.oclQueueLimits({ queueMaxItems: -3, queueMaxMB: 'x' })), { maxItems: 50, maxBytes: 6 * 1048576, dropOldest: false });
});

test('discard one / discard all remove the clip bodies too; retry_all revives refused clips', async () => {
  const t = setup();
  t.server.up = false;
  for (const x of ['a', 'b', 'c']) await t.api.clip(build(x));
  const ids = plain(await t.api.oclQueueIndex()).map(x => x.id);
  let r = await t.api.oclQueueAction({ action: 'discard', id: ids[1] });
  assert.equal(r.total, 2); assert.ok(!(('queue:item:' + ids[1]) in t.data));
  assert.equal(t.badge.text, '2');
  r = await t.api.oclQueueAction({ action: 'discard_all' });
  assert.equal(r.total, 0); assert.deepEqual(Object.keys(t.data).filter(k => k.startsWith('queue:item')), []);
  assert.equal(t.badge.text, '');
  assert.equal(t.alarms.cleared > 0, true, 'no alarm while the queue is empty');
  assert.equal((await t.api.oclQueueAction({ action: 'bogus' })).ok, false);
});

test('an index entry without its body is dropped quietly', async () => {
  const t = setup();
  t.data['queue:index'] = [{ id: 'orphan-0001', title: 'gone', state: 'pending', nextAt: 0, attempts: 0, createdAt: 1, size: 10 }];
  const out = await t.api.oclQueueProcess({ force: true });
  assert.equal(out.delivered.length, 0);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
  assert.equal(t.server.bodies.length, 0);
});

test('the clock: an alarm and a timer point at the first waiting clip', async () => {
  const t = setup();
  t.server.up = false;
  await t.api.clip(build('A'));
  const when = await t.api.oclQueueSchedule();
  assert.equal(when, t.clock() + 5000);
  const alarm = t.alarms.created.at(-1);
  assert.equal(alarm.name, 'ocl-queue'); assert.equal(alarm.when, t.clock() + 5000);
  assert.ok(t.timers.some(x => x.ms === 5000));
});

test('badge: count, yellow normally, red when a clip was refused, "99+" cap', () => {
  const t = setup();
  const mk = (n, failed = 0) => Array.from({ length: n }, (_, i) => ({ id: 'i' + i, state: i < failed ? 'failed' : 'pending', size: 1 }));
  t.api.oclQueueBadge(mk(3)); assert.deepEqual([t.badge.text, t.badge.color], ['3', '#d79921']);
  t.api.oclQueueBadge(mk(3, 1)); assert.deepEqual([t.badge.text, t.badge.color], ['3', '#cc241d']);
  t.api.oclQueueBadge(mk(120)); assert.equal(t.badge.text, '99+');
  t.api.oclQueueBadge([]); assert.equal(t.badge.text, '');
});

test('queue text for the UI', () => {
  const { api } = setup();
  assert.equal(api.oclQueueText({ ok: true, delivered: 2, pending: 1, error: 'busy' }), '2 filed · 1 still waiting (busy)');
  assert.equal(api.oclQueueText({ ok: true, pending: 0 }), 'Queue is empty');
});

test('defaults, manifest and builds', () => {
  const { api } = setup();
  assert.deepEqual(plain({ q: api.OCL_DEFAULTS.queue, i: api.OCL_DEFAULTS.queueMaxItems, m: api.OCL_DEFAULTS.queueMaxMB, o: api.OCL_DEFAULTS.queueOverflow }),
    { q: true, i: 50, m: 6, o: 'refuse' });
  const m = JSON.parse(read('manifest.json'));
  assert.ok(m.permissions.includes('alarms'));
  assert.match(fs.readFileSync(new URL('../scripts/build-extension.py', import.meta.url), 'utf8'), /"common\.js", "queue\.js", "org-convert\.js", "local-templates\.js", "local\.js", "background\.js"/);
  assert.match(read('background.js'), /importScripts\('queue\.js'\)/);
});

test('a worker start retries what is due (and only that)', async () => {
  const store = { 'queue:index': [{ id: 'boot-0001', title: 'due', state: 'pending', nextAt: 0, attempts: 1, createdAt: 1, size: 100, kind: 'link' }],
    'queue:item:boot-0001': { id: 'boot-0001', clip: build('due', { clip_id: 'boot-0001-aaaa' }) } };
  const t = setup({ store });
  await idle(); await idle(); await idle();
  assert.deepEqual(t.server.fileOrder, ['due']);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
});

test('ad-hoc tags stay on a queued clip and are sent on retry', async () => {
  const t = setup();
  t.server.up = false;
  const r = await t.api.clip(build('Tagged page', { tags: ['mine', 'emacs'] }));
  assert.equal(r.queued, true);
  const idx = plain(await t.api.oclQueueIndex());
  assert.deepEqual((t.data['queue:item:' + idx[0].id].clip.tags || []).slice().sort(), ['emacs', 'mine']);
  t.server.up = true;
  await t.api.oclQueueProcess({ force: true });
  assert.equal(t.server.bodies.length, 1);
  assert.deepEqual((t.server.bodies[0].tags || []).slice().sort(), ['emacs', 'mine']);
  assert.equal((await t.api.oclQueueIndex()).length, 0);
});

test('0.6 template fields ride in the queued clip and are re-sent unchanged (no re-prompt)', async () => {
  const t = setup();
  t.server.up = false;
  const fields = { status: 'reading', why: 'for the "gradient" talk' };
  const r = await t.api.clip(build('Fielded', { fields }));
  assert.equal(r.queued, true);
  const id = plain(await t.api.oclQueueIndex())[0].id;
  assert.deepEqual(plain(t.data['queue:item:' + id].clip.fields), fields);
  t.server.up = true;
  await t.api.oclQueueProcess({ force: true });
  assert.equal(t.server.bodies.length, 1);   // the first attempt never reached the server
  assert.deepEqual(plain(t.server.bodies[0].fields), fields);
  assert.equal(t.server.bodies[0].clip_id, id);
  assert.deepEqual(plain(await t.api.oclQueueIndex()), []);
});
