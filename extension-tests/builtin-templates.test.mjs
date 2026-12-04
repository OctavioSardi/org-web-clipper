// v0.11: "Disable out-of-the-box templates" (Server mode). The background template loader
// (templates(), and the quick clip / leader flows that read it) against a fake receiver whose
// /templates answer carries Emacs' per-template `builtin` flag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const plain = (o) => JSON.parse(JSON.stringify(o));

// what Emacs answers with org-clipper-use-example-templates plus one template of the user's own
const EMACS = () => ({
  ok: true, default: 'wa', emacs_state: 'ok', cached: false,
  templates: [
    { key: 'wa', label: 'Article (full page)', builtin: true },
    { key: 'wb', label: 'Bookmark', builtin: true },
    { key: 'wr', label: 'Reading notes', builtin: true, sites: ['wikipedia.org'] },
    { key: 'mj', label: 'My journal', builtin: false },
  ],
});

function setup({ settings = {}, payload = EMACS(), localPayload, session = {} } = {}) {
  const data = { settings: { mode: 'server', serverUrl: 'http://srv', token: 'tok', ...settings } };
  const area = (obj) => ({
    get: async (k) => {
      if (k === null || k === undefined) return { ...obj };
      if (typeof k === 'string') return k in obj ? { [k]: obj[k] } : {};
      if (Array.isArray(k)) return Object.fromEntries(k.filter(x => x in obj).map(x => [x, obj[x]]));
      return {};
    },
    set: async (o) => { Object.assign(obj, o); },
    remove: async (k) => { for (const x of [].concat(k)) delete obj[x]; },
  });
  const ev = { addListener() {} };
  const sent = [];
  const chrome = {
    storage: { local: area(data), session: area(session), onChanged: ev },
    tabs: { onRemoved: ev, query: async () => [], sendMessage: async (id, m) => { sent.push(m); } },
    scripting: { executeScript: async () => [{ result: { title: 'T', url: 'https://en.wikipedia.org/wiki/X', highlights: [] } }] },
    commands: { onCommand: ev }, runtime: { onInstalled: ev, onMessage: ev, onStartup: ev }, contextMenus: { onClicked: ev },
    alarms: { create() {}, clear: async () => true, onAlarm: ev },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
  };
  const server = { up: true, payload, gets: 0, clips: [] };
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetch = async (url, o = {}) => {
    const path = new URL(url).pathname;
    if (!server.up) throw new TypeError('Failed to fetch');
    if (path === '/templates') { server.gets++; return json(200, plain(server.payload)); }
    if (path === '/clip') { const b = JSON.parse(o.body); server.clips.push(b); return json(200, { ok: true, file: '~/org/x.org', heading: b.title }); }
    if (path.startsWith('/health')) return json(200, { ok: true, version: '0.11.0', idempotent_clips: true, emacs_state: 'ok' });
    return json(404, { ok: false, error: 'not found' });
  };
  const ctx = vm.createContext({
    URL, console, AbortController, TextEncoder, Date, JSON, Map, Set, Promise, fetch, chrome,
    setTimeout: () => 0, clearTimeout: () => {},
    crypto: { randomUUID: () => '0b6f3a52-7c3e-4d1c-9a41-000000000001' },
  });
  if (localPayload) ctx.oclLocalFetch = async () => plain(localPayload);   // stands in for local.js
  vm.runInContext(read('common.js') + '\n' + read('queue.js') + '\n' + read('background.js') + `
    this.api = { templates, quickClip, leader, OCL_DEFAULTS, oclSaveSettings };`, ctx);
  return { api: ctx.api, data, server, sent };
}
const keys = (r) => (r.templates || []).map(t => t.key);

test('the setting exists and is off by default: every server template is offered, flags intact', async () => {
  const { api } = setup();
  assert.equal(api.OCL_DEFAULTS.disableBuiltinTemplates, false);
  const r = await api.templates(true);
  assert.equal(r.state, 'ok');
  assert.deepEqual(keys(r), ['wa', 'wb', 'wr', 'mj']);
  assert.equal(r.default, 'wa');
  assert.deepEqual(r.templates.map(t => t.builtin), [true, true, true, false]);
});

test('turned on: built-in templates are hidden, user and legacy (no flag) templates stay, the default moves to a visible one', async () => {
  const payload = EMACS();
  payload.templates.push({ key: 'old', label: 'From an older Emacs' });   // no `builtin` field
  const { api } = setup({ settings: { disableBuiltinTemplates: true }, payload });
  const r = await api.templates(true);
  assert.equal(r.ok, true);
  assert.equal(r.state, 'ok');
  assert.deepEqual(keys(r), ['mj', 'old']);
  assert.equal(r.default, 'mj');
  assert.equal(r.builtin_hidden, 3);
});

test('turned on with only built-ins in Emacs: an empty, live answer with a hint (not old cached built-ins, not "offline")', async () => {
  const payload = EMACS();
  payload.templates = payload.templates.filter(t => t.builtin);
  const { api, data } = setup({ settings: { disableBuiltinTemplates: true }, payload });
  data.templates = { at: Date.now() - 3600_000, mode: 'server', data: { ok: true, state: 'ok', templates: [{ key: 'zz', label: 'Old', builtin: false }] } };
  const r = await api.templates(true);
  assert.equal(r.ok, true);
  assert.equal(r.state, 'ok');
  assert.ok(!r.stale);
  assert.deepEqual(keys(r), []);
  assert.equal(r.default, null);
  assert.match(r.hint, /out-of-the-box/i);
  assert.match(r.hint, /org-clipper-add-template/);
});

test('an Emacs with no templates at all is still a live answer when nothing is hidden', async () => {
  const { api } = setup({ payload: { ok: true, default: null, templates: [], emacs_state: 'ok', cached: false } });
  const r = await api.templates(true);
  assert.equal(r.ok, true);
  assert.equal(r.state, 'ok');
  assert.deepEqual(keys(r), []);
});

test('toggling applies at once, from the fresh cache and from the stale cache while the receiver is down', async () => {
  const { api, server } = setup();
  assert.deepEqual(keys(await api.templates(true)), ['wa', 'wb', 'wr', 'mj']);
  await api.oclSaveSettings({ disableBuiltinTemplates: true });
  assert.deepEqual(keys(await api.templates()), ['mj']);           // fresh cache, no new request
  assert.equal(server.gets, 1);
  server.up = false;
  const off = await api.templates(true);                            // stale cache path
  assert.equal(off.stale, true);
  assert.deepEqual(keys(off), ['mj']);
  assert.equal(off.default, 'mj');
  await api.oclSaveSettings({ disableBuiltinTemplates: false });
  assert.deepEqual(keys(await api.templates(true)), ['wa', 'wb', 'wr', 'mj']);
});

test('Local mode is not affected by the setting', async () => {
  const local = { ok: true, local: true, default: 'a', emacs_state: 'ok', cached: false,
    templates: [{ key: 'a', label: 'Article', builtin: true }, { key: 'b', label: 'Bookmark' }] };
  const { api } = setup({ settings: { mode: 'local', disableBuiltinTemplates: true }, localPayload: local });
  const r = await api.templates(true);
  assert.deepEqual(keys(r), ['a', 'b']);
  assert.equal(r.default, 'a');
});

test('quick clip never files with a hidden built-in: not the remembered quick template, not a :sites match', async () => {
  const tab = { id: 3, url: 'https://en.wikipedia.org/wiki/X' };   // "wr" claims wikipedia.org
  const { api, server } = setup({ settings: { disableBuiltinTemplates: true, quickTemplate: 'wa', queue: false } });
  const r = await api.quickClip(tab);
  assert.equal(r.ok, true, r.error);
  assert.equal(server.clips.length, 1);
  assert.equal(server.clips[0].template, 'mj');
});

test('quick clip, setting off: the remembered quick template is still used', async () => {
  const { api, server } = setup({ settings: { quickTemplate: 'wb', queue: false } });
  const r = await api.quickClip({ id: 3, url: 'https://e.org/x' });
  assert.equal(r.ok, true, r.error);
  assert.equal(server.clips[0].template, 'wb');
});

test('leader and reader capture sheet: a remembered hidden built-in falls back to a visible template; built-ins cannot be picked', async () => {
  const tab = { id: 3, url: 'https://e.org/x' };
  const { api } = setup({ settings: { disableBuiltinTemplates: true, readerTemplate: 'wb' }, session: { 'active:3': 'wa' } });
  const st = await api.leader(tab, 'state');
  assert.deepEqual(st.templates.map(t => t.key), ['mj']);
  assert.equal(st.active, 'mj');
  const cap = await api.leader(tab, 'capture_state');
  assert.deepEqual(cap.templates.map(t => t.key), ['mj']);
  assert.equal(cap.active, 'mj');
  assert.equal((await api.leader(tab, 'next_template')).active, 'mj');
  assert.equal((await api.leader(tab, 'set_template', 'wa')).ok, false);
});

// ---- Ticket 02: empty states and remembered keys --------------------------------------------
const ONLY_BUILTINS = () => { const p = EMACS(); p.templates = p.templates.filter(t => t.builtin); return p; };

test('quick clip with every template hidden files nothing and says why (no remembered built-in is used)', async () => {
  const { api, server, sent } = setup({ payload: ONLY_BUILTINS(),
    settings: { disableBuiltinTemplates: true, quickTemplate: 'wa', lastTemplate: 'wb', queue: false } });
  const r = await api.quickClip({ id: 3, url: 'https://e.org/x' });
  assert.equal(r.ok, false);
  assert.equal(server.clips.length, 0);
  assert.match(r.error, /out-of-the-box/i);
  assert.ok(sent.some(m => m.type === 'ocl:toast' && /out-of-the-box/i.test(m.text)));
});

test('leader with every template hidden: the menu shows the hint, nothing is active, rotating explains why', async () => {
  const tab = { id: 3, url: 'https://e.org/x' };
  const { api } = setup({ payload: ONLY_BUILTINS(), settings: { disableBuiltinTemplates: true, lastTemplate: 'wa' }, session: { 'active:3': 'wb' } });
  const st = await api.leader(tab, 'state');
  assert.equal(st.ok, true);
  assert.deepEqual(plain(st.templates), []);
  assert.ok(!st.active);
  assert.match(st.text, /out-of-the-box/i);
  const next = await api.leader(tab, 'next_template');
  assert.equal(next.ok, false);
  assert.match(next.error, /out-of-the-box/i);
});

test('reader capture sheet with every template hidden: the sheet explains why instead of "No templates"', async () => {
  const { api } = setup({ payload: ONLY_BUILTINS(), settings: { disableBuiltinTemplates: true, readerTemplate: 'wa' } });
  const cap = await api.leader({ id: 3, url: 'https://e.org/x' }, 'capture_state');
  assert.equal(cap.ok, false);
  assert.deepEqual(plain(cap.templates), []);
  assert.match(cap.error, /out-of-the-box/i);
});

test('leader clip with a hidden built-in remembered for the tab (and as last used) files with a visible template', async () => {
  const { api, server } = setup({ settings: { disableBuiltinTemplates: true, lastTemplate: 'wb', queue: false }, session: { 'active:3': 'wa' } });
  const r = await api.leader({ id: 3, url: 'https://e.org/x' }, 'clip');
  assert.equal(r.ok, true, r.error);
  assert.equal(server.clips[0].template, 'mj');
});

test('leader template actions fail with the hint instead of running with template null when every template is hidden', async () => {
  const tab = { id: 3, url: 'https://e.org/x' };
  const { api } = setup({ payload: ONLY_BUILTINS(), settings: { disableBuiltinTemplates: true } });
  for (const [action, arg] of [['fields_state'], ['fields_set', { values: {} }], ['preview'], ['share_text'], ['tags_state'], ['tags_clear']]) {
    const r = await api.leader(tab, action, arg);
    assert.equal(r.ok, false, `${action} should fail when all templates are hidden`);
    assert.match(r.error, /out-of-the-box/i, `${action} should surface the hint`);
  }
});

test('leader state exposes hint from stale cache and filter exposes hidden built-in keys', async () => {
  const tab = { id: 3, url: 'https://e.org/x' };
  const { api, server } = setup({ payload: ONLY_BUILTINS(), settings: { disableBuiltinTemplates: true } });
  const live = await api.templates(true);
  assert.deepEqual(plain(live.builtin_hidden_keys), ['wa', 'wb', 'wr']);
  server.up = false;
  const st = await api.leader(tab, 'state');
  assert.equal(st.ok, true);
  assert.deepEqual(plain(st.templates), []);
  assert.match(st.hint, /out-of-the-box/i);
});
