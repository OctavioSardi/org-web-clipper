// v0.4: reader-view settings and keys, highlight-mark modes, the reader tag,
// and the copies of the defaults that the content scripts keep in sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');

function load() {
  const ev = { addListener() {} };
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const chrome = { storage: { local: area, session: area, onChanged: ev }, tabs: { onRemoved: ev, query: async () => [] },
    commands: { onCommand: ev }, runtime: { onInstalled: ev, onMessage: ev }, contextMenus: { onClicked: ev }, action: {} };
  const ctx = vm.createContext({ URL, console, setTimeout, clearTimeout, AbortController, chrome, fetch: async () => ({}) });
  vm.runInContext(read('common.js') + '\n' + read('background.js') + `
    this.api = { OCL_READER_DEFAULTS, OCL_READER_KEYMAP_DEFAULTS, OCL_READER_KEY_LABELS, OCL_KEYMAP_DEFAULTS, OCL_ACTION_LABELS,
      oclReaderSettings, oclReaderKeymap, oclReaderKeymapErrors, oclPopupReaderKeyError, oclHighlightMarks,
      oclTemplateOptions, oclKeymapErrors, buildClip };`, ctx);
  return ctx.api;
}

// `const NAME = { ... };` literal from a content script
function literal(src, name) {
  const m = src.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\});`));
  assert.ok(m, name + ' not found');
  return plain(vm.runInNewContext('(' + m[1] + ')'));
}
const plain = (o) => JSON.parse(JSON.stringify(o));

test('content scripts keep the same defaults as common.js', () => {
  const api = load();
  const reader = read('content/reader.js'), hl = read('content/highlighter.js');
  assert.deepEqual(literal(reader, 'DEFAULTS'), plain(api.OCL_READER_DEFAULTS));
  assert.deepEqual(literal(reader, 'KEYS_DEFAULTS'), plain(api.OCL_READER_KEYMAP_DEFAULTS));
  assert.deepEqual(literal(hl, 'KM_DEFAULTS'), plain(api.OCL_KEYMAP_DEFAULTS));
  assert.deepEqual(Object.keys(literal(hl, 'KM_LABELS')).sort(), Object.keys(api.OCL_ACTION_LABELS).sort());
  assert.deepEqual(Object.keys(api.OCL_READER_KEY_LABELS).sort(), Object.keys(api.OCL_READER_KEYMAP_DEFAULTS).sort());
});

test('leader: r toggles the reader view, in its own group', () => {
  const api = load();
  assert.equal(api.OCL_KEYMAP_DEFAULTS.toggle_reader, 'r');
  assert.deepEqual(plain(api.oclKeymapErrors(api.OCL_KEYMAP_DEFAULTS)), []);
  assert.match(read('content/highlighter.js'), /\['Reader', \['toggle_reader'\]\]/);
});

test('reader settings are clamped and validated', () => {
  const { oclReaderSettings } = load();
  assert.deepEqual(plain(oclReaderSettings({})), plain(load().OCL_READER_DEFAULTS));
  const r = oclReaderSettings({ reader: { size: 99, width: 5, lineHeight: 'x', font: 'comic', theme: 'neon', fab: 'yes', focus: 1 } });
  assert.equal(r.size, 40); assert.equal(r.width, 30); assert.equal(r.lineHeight, 1.65);
  assert.equal(r.font, 'serif'); assert.equal(r.theme, 'auto'); assert.equal(r.fab, 'auto'); assert.equal(r.focus, true);
});

test('reader keys: overrides, conflicts with the highlighter keys, popup key', () => {
  const api = load();
  const km = api.oclReaderKeymap({ readerKeymap: { focus: 'f', bogus: 'x', close: 'too long' } });
  assert.equal(km.focus, 'f'); assert.equal(km.close, 'q'); assert.ok(!('bogus' in km));
  assert.deepEqual(plain(api.oclReaderKeymapErrors(api.OCL_READER_KEYMAP_DEFAULTS)), []);
  assert.ok(api.oclReaderKeymapErrors({ ...api.OCL_READER_KEYMAP_DEFAULTS, focus: 'y' }).some(e => /highlighter/.test(e)));
  assert.ok(api.oclReaderKeymapErrors({ ...api.OCL_READER_KEYMAP_DEFAULTS, focus: 'j' }).some(e => /used by/.test(e)));
  assert.ok(api.oclReaderKeymapErrors({ ...api.OCL_READER_KEYMAP_DEFAULTS, focus: '3' }).some(e => /colours/.test(e)));
  // highlighter key moved: the reader's own h follows
  assert.deepEqual(plain(api.oclReaderKeymapErrors({ ...api.OCL_READER_KEYMAP_DEFAULTS, highlighter: 'h' }, { ...api.OCL_KEYMAP_DEFAULTS, toggle_highlighter: 'h' })), []);
  assert.equal(api.oclPopupReaderKeyError('v'), '');
  assert.match(api.oclPopupReaderKeyError('r'), /popup key/);
  assert.match(api.oclPopupReaderKeyError('vv'), /one character/);
});

test('highlight marks: org by default, legacy inlineHighlights means bold', () => {
  const { oclHighlightMarks } = load();
  assert.equal(oclHighlightMarks({}), 'org');
  assert.equal(oclHighlightMarks({ highlightMarks: '', inlineHighlights: true }), 'bold');
  assert.equal(oclHighlightMarks({ highlightMarks: 'off', inlineHighlights: true }), 'off');
  assert.equal(oclHighlightMarks({ highlightMarks: 'nope' }), 'org');
});

test('clips carry the mark mode and the reader tag', () => {
  const { buildClip, oclTemplateOptions } = load();
  const page = { url: 'https://e.x/a', title: 'A', content_html: '<p><mark data-hl="green">x</mark></p>', highlights: [], highlight_marks: 'org' };
  let c = buildClip(page, { template: 'wa', options: oclTemplateOptions({ key: 'wa', options: { include_content: 'full' } }), highlightMarks: 'org' });
  assert.equal(c.inline_highlights, 'org');
  assert.equal(c.options.reader_tag, true);
  c = buildClip(page, { template: 'wb', options: oclTemplateOptions({ key: 'wb', options: { include_content: 'none' } }), highlightMarks: 'bold' });
  assert.equal(c.inline_highlights, true);
  assert.equal(c.options.reader_tag, false);
  c = buildClip(page, { template: 'wa', options: { include_content: 'full', reader_tag: false }, inlineHighlights: false });
  assert.equal(c.inline_highlights, false);
  assert.equal(c.options.reader_tag, false);
  // no explicit mode: whatever the page was extracted with
  c = buildClip(page, { template: 'wa', options: { include_content: 'full' } });
  assert.equal(c.inline_highlights, 'org');
  // templates from Emacs < 0.4 (no reader_tag): same auto rule as org-clipper.el
  assert.equal(oclTemplateOptions({ options: { include_content: 'full' } }).reader_tag, true);
  assert.equal(oclTemplateOptions({ options: { include_content: 'full', reader_tag: false } }).reader_tag, false);
  assert.equal(oclTemplateOptions({ mode: 'bookmark' }).reader_tag, false);
});

test('manifest: reader script loads after the highlighter; reader command has no default key', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.deepEqual(m.content_scripts[0].js, ['theme.js', 'content/color-key.js', 'content/highlighter.js', 'lib/Readability-readerable.js', 'content/reader.js']);
  assert.ok(m.commands.toggle_reader && !m.commands.toggle_reader.suggested_key);
  assert.ok(Object.values(m.commands).filter(c => c.suggested_key).length <= 4);
});
