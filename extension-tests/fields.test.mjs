// v0.6: template fields. Pure helpers (common.js) and the background's clip policy:
// quick clip / context menu use defaults and never ask; the leader asks only when a required field has no default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const plain = (o) => JSON.parse(JSON.stringify(o));

const STATUS = { id: 'status', label: 'Status', choices: ['to-read', 'reading', 'done'], default: 'to-read', default_from: '', required: false, multiline: false };
const WHY = { id: 'why', label: 'Why clip this?', choices: [], default: '', default_from: '', required: false, multiline: false };
const RATING = { id: 'rating', label: 'Rating', choices: ['1', '2', '3'], default: '', default_from: '', required: true, multiline: false };
const FROM = { id: 'from', label: 'From', choices: [], default: '', default_from: 'site', required: false, multiline: false };
const T_OPT = { key: 'wr', label: 'Reading notes', fields: [STATUS, WHY, FROM] };
const T_REQ = { key: 'wq', label: 'Rated', fields: [STATUS, RATING] };
const T_REQ_DEFAULTED = { key: 'wd', label: 'Defaulted', fields: [{ ...RATING, default: '2' }] };
const T_PLAIN = { key: 'wa', label: 'Article' };
const T_INTERACTIVE = { key: 'wi', label: 'Opens Emacs', interactive: true, fields: [RATING] };
const PAGE = { url: 'https://e.org/a', title: 'A post', site: 'E Site', domain: 'e.org', author: 'Ada', content_html: '<p>x</p>', highlights: [], selection_html: '' };

function setup(templates = [T_OPT, T_REQ, T_REQ_DEFAULTED, T_PLAIN, T_INTERACTIVE]) {
  const data = { settings: { serverUrl: 'http://srv', token: 'tok', queue: false },
    templates: { at: Date.now(), data: { ok: true, state: 'ok', templates } } };
  const area = (obj) => ({
    get: async (k) => (typeof k === 'string' ? (k in obj ? { [k]: obj[k] } : {}) : { ...obj }),
    set: async (o) => { Object.assign(obj, o); },
    remove: async (k) => { for (const x of [].concat(k)) delete obj[x]; },
  });
  const toasts = [], bodies = [], badge = [];
  const ev = { addListener() {} };
  const chrome = {
    storage: { local: area(data), session: area({}), onChanged: ev },
    tabs: { onRemoved: ev, query: async () => [{ id: 7, url: 'https://e.org/a' }], get: async () => ({ id: 7, url: 'https://e.org/a' }),
      sendMessage: async (id, m) => { if (m && m.type === 'ocl:toast') toasts.push({ text: m.text, kind: m.kind }); } },
    commands: { onCommand: ev }, runtime: { onInstalled: ev, onMessage: ev, onStartup: ev }, contextMenus: { onClicked: ev },
    action: { setBadgeText: (o) => badge.push(o), setBadgeBackgroundColor() {}, setTitle() {} },
    scripting: { executeScript: async (o) => (o.args ? [{ result: PAGE }] : o.func ? [{ result: true }] : []), insertCSS: async () => {} },
  };
  const fetch = async (url, o = {}) => {
    const path = new URL(url).pathname;
    const json = (st, b) => ({ ok: st < 400, status: st, json: async () => b });
    if (path === '/clip') { const b = JSON.parse(o.body); bodies.push(b); return json(200, { ok: true, file: '~/org/reading.org', heading: b.title }); }
    return json(404, { ok: false });
  };
  const ctx = vm.createContext({ URL, console, AbortController, TextEncoder, Date, JSON, Map, Set, Promise, fetch, chrome,
    setTimeout, clearTimeout, crypto: { randomUUID: () => '0b6f3a52-7c3e-4d1c-9a41-123456789012' } });
  vm.runInContext(read('common.js') + '\n' + read('queue.js') + '\n' + read('background.js') + `
    this.api = { quickClip, leader, buildClip, oclFieldsOf, oclFieldDefault, oclFieldValues, oclCarryFields, oclFieldsError, oclFieldsLine,
                 setActive, getTabFields, OCL_KEYMAP_DEFAULTS, OCL_ACTION_LABELS, oclKeymapErrors, oclKeymap };`, ctx);
  return { api: ctx.api, toasts, bodies, data };
}
const TAB = { id: 7, url: 'https://e.org/a' };

test('field normalisation drops junk, keeps defaults and choices', () => {
  const { api } = setup();
  const got = plain(api.oclFieldsOf({ fields: [STATUS, { id: '1bad', label: 'x' }, { id: 'ok', label: 'Ok', choices: [1, 2] }, null, STATUS, { id: 'df', default_from: 'evil' }] }));
  assert.deepEqual(got.map(f => f.id), ['status', 'ok', 'df']);
  assert.deepEqual(got[1].choices, ['1', '2']);
  assert.equal(got[2].default_from, '');
  assert.deepEqual(plain(api.oclFieldsOf(null)), []);
  assert.deepEqual(plain(api.oclFieldsOf({})), []);
});

test('defaults, skipped optional fields, default_from and required validation', () => {
  const { api } = setup();
  let r = plain(api.oclFieldValues(T_OPT, null, PAGE));
  assert.deepEqual(r.values, { status: 'to-read', why: '', from: 'E Site' });
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.defaults, ['status', 'from']);
  // given values win; a choice that is not on the list falls back to the default
  r = plain(api.oclFieldValues(T_OPT, { status: 'done', why: ' because\n it matters ', from: '' }, PAGE));
  assert.deepEqual(r.values, { status: 'done', why: 'because it matters', from: '' });
  r = plain(api.oclFieldValues(T_OPT, { status: 'bogus' }, PAGE));
  assert.equal(r.values.status, 'to-read');
  // required without default is missing; with a default it is satisfied
  r = plain(api.oclFieldValues(T_REQ, null, PAGE));
  assert.deepEqual(r.missing.map(f => f.id), ['rating']);
  assert.deepEqual(plain(api.oclFieldValues(T_REQ, { rating: '3' }, PAGE)).missing, []);
  assert.deepEqual(plain(api.oclFieldValues(T_REQ_DEFAULTED, null, PAGE)).values, { rating: '2' });
  assert.deepEqual(plain(api.oclFieldValues(T_PLAIN, { x: 'y' }, PAGE)), { values: {}, missing: [], defaults: [] });
});

test('changing template keeps the answers whose ids still fit, drops the rest', () => {
  const { api } = setup();
  assert.deepEqual(plain(api.oclCarryFields({ status: 'reading', why: 'x', gone: 'y' }, T_OPT)), { status: 'reading', why: 'x' });
  assert.deepEqual(plain(api.oclCarryFields({ status: 'nonsense', rating: '3' }, T_REQ)), { rating: '3' });   // bad choice dropped
  assert.deepEqual(plain(api.oclCarryFields({ status: 'reading' }, T_PLAIN)), {});
});

test('buildClip carries fields, and only when there are some', () => {
  const { api } = setup();
  assert.deepEqual(plain(api.buildClip(PAGE, { template: 'wr', fields: { status: 'done' } }).fields), { status: 'done' });
  assert.ok(!('fields' in plain(api.buildClip(PAGE, { template: 'wr', fields: {} }))));
  assert.ok(!('fields' in plain(api.buildClip(PAGE, { template: 'wr' }))));
});

test('quick clip uses the defaults and never asks', async () => {
  const t = setup();
  await t.api.setActive(7, 'wr');
  const r = await t.api.quickClip(TAB, null, false);           // quick clip / context menu: not "useActive"
  assert.equal(r.ok, true);
});

test('quick clip with the template picked by mode sends its defaults', async () => {
  const t = setup([T_OPT]);
  const r = await t.api.quickClip(TAB, 'article', false);
  assert.equal(r.ok, true);
  assert.deepEqual(plain(t.bodies[0].fields), { status: 'to-read', why: '', from: 'E Site' });
  assert.match(t.toasts[0].text, /Clipping to Org with Reading notes… \(Status: to-read · From: E Site\)/);
});

test('a required field with no default blocks a quick clip with a clear toast and sends nothing', async () => {
  const t = setup([T_REQ]);
  const r = await t.api.quickClip(TAB, 'article', false);
  assert.equal(r.ok, false);
  assert.match(r.error, /Template “Rated” needs Rating — open the popup/);
  assert.equal(t.bodies.length, 0);
  assert.equal(t.toasts.at(-1).kind, 'err');
  assert.match(t.toasts.at(-1).text, /needs Rating/);
});

test('leader clip: all-defaulted goes out at once; a missing required field asks first; answers are then sent', async () => {
  const t = setup([T_OPT, T_REQ]);
  await t.api.setActive(7, 'wr');
  let r = plain(await t.api.leader(TAB, 'clip_full'));
  assert.equal(r.ok, true);
  assert.equal(t.bodies.length, 1);
  await t.api.setActive(7, 'wq');
  r = plain(await t.api.leader(TAB, 'clip_full'));
  assert.equal(r.ok, false);
  assert.equal(r.needs_fields, true);
  assert.equal(t.bodies.length, 1, 'nothing was clipped yet');
  assert.equal(r.label, 'Rated');
  assert.deepEqual(r.fields.map(f => [f.id, f.required]), [['status', false], ['rating', true]]);
  assert.deepEqual(r.values, { status: 'to-read', rating: '' });
  r = plain(await t.api.leader(TAB, 'clip_full', { fields: { status: 'done', rating: '3' } }));
  assert.equal(r.ok, true);
  assert.deepEqual(plain(t.bodies[1].fields), { status: 'done', rating: '3' });
  // answers that still miss a required field never reach Emacs
  const bad = plain(await t.api.leader(TAB, 'clip_full', { fields: { status: 'done' } }));
  assert.equal(bad.ok, false);
  assert.equal(t.bodies.length, 2);
});

test('leader e stores answers for the next leader clip only', async () => {
  const t = setup([T_REQ]);
  await t.api.setActive(7, 'wq');
  let s = plain(await t.api.leader(TAB, 'fields_state'));
  assert.equal(s.ok, true);
  assert.equal(s.fields.length, 2);
  const set = plain(await t.api.leader(TAB, 'fields_set', { values: { status: 'reading', rating: '1' } }));
  assert.match(set.text, /Status: reading · Rating: 1/);
  s = plain(await t.api.leader(TAB, 'fields_state'));
  assert.deepEqual(s.values, { status: 'reading', rating: '1' });
  const r = plain(await t.api.leader(TAB, 'clip_full'));
  assert.equal(r.ok, true);
  assert.deepEqual(plain(t.bodies[0].fields), { status: 'reading', rating: '1' });
  assert.equal(await t.api.getTabFields(7), null, 'used once');
  // a quick clip (no leader) ignores stored answers
  await t.api.leader(TAB, 'fields_set', { values: { rating: '3' } });
  const q = await t.api.quickClip(TAB, 'article', false);
  assert.equal(q.ok, false);
});

test('a template without fields: e says so, clips are unchanged', async () => {
  const t = setup([T_PLAIN]);
  await t.api.setActive(7, 'wa');
  const s = plain(await t.api.leader(TAB, 'fields_state'));
  assert.equal(s.ok, false);
  assert.match(s.error, /has no fields/);
  await t.api.leader(TAB, 'clip_full');
  assert.ok(!('fields' in t.bodies[0]));
});

test('an interactive template never blocks on a required field (Emacs can finish it)', async () => {
  const t = setup([T_INTERACTIVE]);
  await t.api.setActive(7, 'wi');
  const r = plain(await t.api.leader(TAB, 'clip_full'));
  assert.equal(r.needs_fields, undefined);
  assert.equal(r.ok, true);
});

test('the leader key for fields is e and does not clash', () => {
  const { api } = setup();
  assert.equal(api.OCL_KEYMAP_DEFAULTS.edit_fields, 'e');
  assert.ok(api.OCL_ACTION_LABELS.edit_fields);
  assert.deepEqual([...api.oclKeymapErrors(api.oclKeymap({}))], []);
});
