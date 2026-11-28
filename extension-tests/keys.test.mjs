// v0.3: keyboard helpers, template rotation/fuzzy picking, and the background's
// "never an empty template list" + "no silent full-page fallback" rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');

function makeChrome(store = {}) {
  const area = (obj) => ({
    get: async (k) => (typeof k === 'string' ? (k in obj ? { [k]: obj[k] } : {}) : { ...obj }),
    set: async (o) => { Object.assign(obj, o); },
    remove: async (k) => { delete obj[k]; },
  });
  const ev = { addListener() {} };
  return {
    storage: { local: area(store), session: area({}), onChanged: ev },
    tabs: { onRemoved: ev, query: async () => [] }, commands: { onCommand: ev }, runtime: { onInstalled: ev, onMessage: ev },
    contextMenus: { onClicked: ev }, action: {},
  };
}

function load(fetchImpl, store) {
  const ctx = vm.createContext({ URL, console, setTimeout, clearTimeout, AbortController, chrome: makeChrome(store), fetch: fetchImpl });
  vm.runInContext(read('common.js') + '\n' + read('background.js') + `
    this.api = { oclParseCombo, oclComboMatches, oclComboString, oclKeymap, oclKeymapErrors, oclIsTyping,
                 oclFuzzyFilter, oclRotate, oclTemplateToast, buildClip, templates };`, ctx);
  return ctx.api;
}

const json = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });
const TPLS = [{ key: 'wa', label: 'Article', target: '~/org/clips.org' }, { key: 'wr', label: 'Reading notes', target: '~/org/reading.org' },
  { key: 'wb', label: 'Bookmark', destination: { type: 'file', path: '~/org/bm.org', headline: 'Links' } }];

test('leader combos parse, need a modifier, and match by physical key', () => {
  const { oclParseCombo, oclComboMatches, oclComboString } = load(json(200, {}));
  const c = oclParseCombo('Alt+Shift+Space');
  assert.equal(oclComboString(c), 'Alt+Shift+Space');
  assert.equal(oclParseCombo('Shift+K'), null);
  assert.equal(oclParseCombo('k'), null);
  // macOS Option changes e.key; e.code still says Space / KeyL
  assert.ok(oclComboMatches({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: 'Space', key: '\u00a0' }, c));
  assert.ok(!oclComboMatches({ altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, code: 'Space', key: ' ' }, c));
  assert.ok(oclComboMatches({ altKey: false, shiftKey: false, ctrlKey: true, metaKey: false, code: 'KeyJ', key: 'j' }, oclParseCombo('ctrl+j')));
});

test('keymap overrides and conflicts', () => {
  const { oclKeymap, oclKeymapErrors } = load(json(200, {}));
  const km = oclKeymap({ keymap: { clip_full: 'F', bogus: 'x', clip_link: 'too long' } });
  assert.equal(km.clip_full, 'F');
  assert.equal(km.clip_link, 'l');
  assert.ok(!('bogus' in km));
  assert.deepEqual([...oclKeymapErrors(oclKeymap({}))], []);
  assert.match(oclKeymapErrors({ ...oclKeymap({}), clip: 'f' }).join(), /"f" is used by/);
  assert.match(oclKeymapErrors({ ...oclKeymap({}), clip: '3' }).join(), /colours/);
});

test('typing detection keeps single keys away from fields', () => {
  const { oclIsTyping } = load(json(200, {}));
  const node = (tagName, extra = {}) => ({ nodeType: 1, tagName, getAttribute: () => null, ...extra });
  assert.ok(oclIsTyping(node('INPUT', { type: 'text' })));
  assert.ok(!oclIsTyping(node('INPUT', { type: 'checkbox' })));
  assert.ok(oclIsTyping(node('TEXTAREA')));
  assert.ok(oclIsTyping(node('SPAN', { parentNode: node('DIV', { isContentEditable: true }) })));
  assert.ok(!oclIsTyping(node('BODY')));
});

test('template rotation wraps and the toast names the target', () => {
  const { oclRotate, oclTemplateToast, oclFuzzyFilter } = load(json(200, {}));
  assert.equal(oclRotate(TPLS, 'wb', 1), 'wa');
  assert.equal(oclRotate(TPLS, 'wa', -1), 'wb');
  assert.equal(oclRotate(TPLS, 'nope', 1), 'wa');
  assert.equal(oclTemplateToast(TPLS[1]), 'Template: Reading notes (wr) → ~/org/reading.org');
  assert.equal(oclTemplateToast(TPLS[2]), 'Template: Bookmark (wb) → ~/org/bm.org › Links');
  assert.deepEqual([...oclFuzzyFilter('rd', TPLS).map(t => t.key)], ['wr']);
  assert.equal(oclFuzzyFilter('wb', TPLS)[0].key, 'wb');
  assert.equal(oclFuzzyFilter('', TPLS).length, 3);
});

test('selection clip with nothing selected: highlights instead, or a clear error (no silent full page)', () => {
  const { buildClip } = load(json(200, {}));
  const page = { url: 'https://e.org/', title: 'T', content_html: '<p>whole page</p>', selection_html: '', highlights: [{ text: 'hl', color: 'yellow' }] };
  const c = buildClip(page, { template: 'wa', options: { include_content: 'selection' } });
  assert.equal(c.content_html, '');
  assert.equal(c.options.include_content, 'none');
  assert.equal(c.highlights.length, 1);
  assert.match(c.notice, /Nothing selected: clipped your 1 highlight/);
  assert.throws(() => buildClip({ ...page, highlights: [] }, { template: 'wa', options: { include_content: 'selection' } }), /Nothing is selected/);
  const sel = buildClip({ ...page, selection_html: '<p>x</p>', selection_text: 'x' }, { template: 'wa', options: { include_content: 'selection' } });
  assert.equal(sel.selection_text, 'x');
  assert.throws(() => buildClip({ ...page, highlights: [] }, { template: 'wa', options: { include_content: 'highlights' } }), /No highlights/);
});

test('templates: a failing or busy server never empties the list', async () => {
  const store = { settings: { mode: 'server' } };
  let reply = json(200, { ok: true, templates: TPLS, default: 'wa', cached: false });
  const { templates } = load((...a) => reply(...a), store);
  const fresh = await templates(true);
  assert.equal(fresh.state, 'ok');
  assert.equal(store.templates.data.templates.length, 3);
  reply = async () => { throw new TypeError('Failed to fetch'); };
  const off = await templates(true);
  assert.equal(off.ok, true);
  assert.equal(off.state, 'offline');
  assert.equal(off.templates.length, 3);
  reply = json(503, { ok: false, emacs_state: 'busy', error: 'Emacs is not answering' });
  const busy = await templates(true);
  assert.equal(busy.state, 'busy');
  assert.equal(busy.templates.length, 3);
  reply = json(200, { ok: true, templates: TPLS.slice(0, 1), cached: true, emacs_state: 'busy', warning: 'w' });
  const srvCache = await templates(true);
  assert.equal(srvCache.state, 'busy');
  assert.equal(store.templates.data.templates.length, 3, 'a server-side cached answer does not overwrite the good list');
});

test('templates: a timeout returns the cached list quickly', async () => {
  const store = { settings: { mode: 'server' } };
  let reply = json(200, { ok: true, templates: TPLS, cached: false });
  const { templates } = load((u, o) => reply(u, o), store);
  await templates(true);
  reply = (_u, o) => new Promise((_res, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const t0 = Date.now();
  const r = await templates(true, 300);
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(r.templates.length, 3);
  assert.equal(r.state, 'stale');
});

test('templates: a cached list from the other mode is never used (0.9 mode switch)', async () => {
  const local = { ok: true, local: true, templates: [{ key: 'wn', label: 'Local article' }], state: 'ok' };
  const store = { settings: { serverUrl: 'http://x', token: 't' }, templates: { at: Date.now(), mode: 'local', data: local } };
  const { templates } = load(json(200, { ok: true, templates: TPLS, default: 'wa', cached: false }), store);
  const r = await templates(false);
  assert.deepEqual(r.templates.map(t => t.key), ['wa', 'wr', 'wb'], 'Server mode asks the server, not the Local cache');
  assert.equal(store.templates.mode, 'server');
  const old = { settings: { token: 't' }, templates: { at: Date.now(), data: { ok: true, templates: TPLS, state: 'ok' } } };
  const { templates: t2 } = load(async () => { throw new Error('must not fetch'); }, old);
  assert.equal((await t2(false)).templates.length, 3, 'a pre-0.9 cache (no mode) still counts as a Server cache');
});
