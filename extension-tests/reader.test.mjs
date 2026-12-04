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
  assert.deepEqual(m.content_scripts[0].js, ['theme.js', 'content/color-key.js', 'content/highlighter.js', 'content/reader.js']);
  assert.ok(m.commands.toggle_reader && !m.commands.toggle_reader.suggested_key);
  assert.ok(Object.values(m.commands).filter(c => c.suggested_key).length <= 4);
});

function loadReader({ fab = 'auto', touch = false, readerable = false, noBody = false, nav = {}, send = null, sendMessage = null } = {}) {
  const store = { settings: { reader: { fab } } };
  let n = 0;
  const el = () => {
    const e = { hidden: true, classList: { toggle() {} }, textContent: '', title: '', dataset: {}, parentNode: null, isConnected: false, kids: [],
      style: { setProperty() {}, getPropertyValue() { return ''; }, getPropertyPriority() { return ''; } },
      setAttribute() {}, getAttribute: () => '', addEventListener() {}, append() {},
      appendChild(c) { c.parentNode = e; c.isConnected = e.isConnected; e.kids.push(c); return c; },
      querySelectorAll: () => [], querySelector: () => null,
      attachShadow() { return { append() {}, appendChild() {} }; }, getBoundingClientRect: () => ({}) };
    return e;
  };
  const document = {
    body: noBody ? null : el(), documentElement: Object.assign(el(), { isConnected: true }), readyState: 'complete',
    addEventListener() {}, createElement: () => el(),
    createTreeWalker() { return { nextNode() { return null; } }; },
  };
  const chrome = {
    storage: {
      local: {
        get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { settings: store.settings }),
        set: async (o) => Object.assign(store, o),
      },
      onChanged: { addListener() {} },
    },
    runtime: { onMessage: { addListener() {} }, sendMessage: sendMessage || ((m, cb) => { if (send && cb) cb(send(m)); }), getURL: (p) => p },
  };
  const ctx = vm.createContext({
    document, chrome, console, setTimeout, clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    matchMedia: (q) => ({ matches: touch && /coarse/.test(q), addEventListener() {}, addListener() {} }),
    navigator: { userAgent: touch ? 'Mozilla/5.0 (Android 15; Mobile)' : 'Mozilla/5.0 (X11; Linux x86_64)', ...nav },
    isProbablyReaderable: () => { n += 1; return !!ctx.__readerable; },
    URL, NodeFilter: { SHOW_TEXT: 4 },
    addEventListener() {},
    setTimeout: (fn, ms) => ((ms || 0) > 100 ? 0 : setTimeout(fn, ms)),
    window: null,
  });
  ctx.window = ctx;
  ctx.__readerable = readerable;
  ctx.__calls = () => n;
  vm.runInContext(read('theme.js') + '\n' + read('content/reader.js'), ctx);
  return ctx;
}

test('fab on: the floating button is wanted on desktop and on a page that is not readerable', async () => {
  const ctx = loadReader({ fab: 'on', touch: false, readerable: false });
  await new Promise(r => setTimeout(r, 20));
  const api = ctx.window.__orgClipperReader;
  assert.ok(api, 'reader API is on the window');
  assert.equal(api._fabWanted(), true);
});

test('fab auto (0.10): a touch screen always gets the button, readerable or not; desktop does not', async () => {
  const phone = loadReader({ fab: 'auto', touch: true, readerable: false });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(phone.window.__orgClipperReader._fabWanted(), true, 'empty, non-article page on a phone: the button is there');
  assert.equal(phone.__calls(), 0, 'isProbablyReaderable is no longer consulted');
  const desk = loadReader({ fab: 'auto', touch: false, readerable: true });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(desk.window.__orgClipperReader._fabWanted(), false, 'desktop keeps auto = off');
});

test('fab auto on a phone mounts the host under <html>', async () => {
  const ctx = loadReader({ fab: 'auto', touch: true, readerable: false });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ctx.document.documentElement.kids.length, 1);
});

test('fab off is never wanted', async () => {
  const ctx = loadReader({ fab: 'off', touch: true, readerable: true });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ctx.window.__orgClipperReader._fabWanted(), false);
});


test('fab on: mounted under <html> even when document.body does not exist (yet); a removed button comes back', async () => {
  const ctx = loadReader({ fab: 'on', touch: false, readerable: false, noBody: true });
  await new Promise(r => setTimeout(r, 20));
  const api = ctx.window.__orgClipperReader;
  const html = ctx.document.documentElement;
  assert.equal(html.kids.length, 1, 'the host element is a child of <html>, not of a body that is missing');
  assert.equal(ctx.document.body, null);
  const host = html.kids[0];
  host.isConnected = true;                                // as a browser would report after the append
  assert.equal(api._keepFab(), true);
  assert.equal(html.kids.length, 1, 'still there: nothing is added twice');
  host.isConnected = false; host.parentNode = null;       // a page script (SPA re-render) removed it
  api._keepFab();
  assert.equal(host.parentNode, html, 'the keeper puts the same host back');
});

test('fab off: the keeper never mounts anything', async () => {
  const ctx = loadReader({ fab: 'off', touch: true, readerable: true });
  await new Promise(r => setTimeout(r, 20));
  ctx.window.__orgClipperReader._keepFab();
  assert.equal(ctx.document.documentElement.kids.length, 0);
});

test('reader.js and common.js agree on the reader defaults', () => {
  const m = read('content/reader.js').match(/const DEFAULTS = (\{[^}]*\});/);
  assert.ok(m);
  const copy = JSON.parse(JSON.stringify(vm.runInNewContext('(' + m[1] + ')')));
  const common = vm.runInNewContext(read('common.js') + '\n;OCL_READER_DEFAULTS');
  assert.deepEqual(copy, JSON.parse(JSON.stringify(common)));
});

test('reader bar (0.10): capture button, capture sheet with template, destination, clip actions, and bottom-sheet CSS for touch', () => {
  const src = read('content/reader.js');
  for (const k of ["data-k=cap", "k = 'cap'", "k = 'tpl'", "k = 'dest'", "k = 'destchip'", "k = 'hint'", "k = 'clippage'", "k = 'clipsel'"]) assert.ok(src.includes(k.replace('data-k=', '')) || src.includes(k), k);
  assert.match(src, /bg\('capture_template'/);
  assert.match(src, /bg\('capture_writer'/);
  assert.match(src, /bg\('capture_state'\)/);
  assert.match(src, /@media \(pointer: coarse\), \(max-width: 600px\)/);
  assert.match(src, /\.ocl-r-sheet[^{]*\{[^}]*position: fixed;[^}]*bottom: 0/);
  assert.match(src, /min-width: 44px; height: 44px/);
  assert.match(src, /\.fab\.big \{ width: 64px; height: 64px/);
});

test('common helpers: touch and Android detection', () => {
  const run = (ua, coarse) => JSON.parse(JSON.stringify(vm.runInNewContext(read('common.js') + '\n;[oclIsTouch(), oclIsAndroid()]',
    { navigator: { userAgent: ua }, matchMedia: () => ({ matches: coarse }), chrome: { storage: { local: {} } }, console })));
  assert.deepEqual(run('Mozilla/5.0 (Android 15; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0', true), [true, true]);
  assert.deepEqual(run('Mozilla/5.0 (X11; Linux x86_64) Chrome/130', false), [false, false]);
  assert.deepEqual(run('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', false), [true, false]);
});

test('Share to app (0.10.1): the Org text goes to the share sheet; a failure or no share sheet falls back to the clipboard', async () => {
  const reply = { ok: true, title: 'A page', text: 'https://example.com/a\n* A page\nBody' };
  const run = async (nav) => {
    const got = { shared: [], copied: [], msgs: [] };
    const full = { ...nav };
    if (nav.share) full.share = async (d) => { got.shared.push(d); return nav.share(d); };
    full.clipboard = { writeText: async (t) => { got.copied.push(t); } };
    const ctx = loadReader({ touch: true, nav: full, send: (m) => { got.msgs.push(m); return reply; } });
    await new Promise(r => setTimeout(r, 20));
    await ctx.window.__orgClipperReader._share();
    return got;
  };
  let g = await run({ share: async () => {} });
  assert.equal(g.msgs[0].type + '/' + g.msgs[0].action, 'leader/share_text');
  assert.deepEqual(JSON.parse(JSON.stringify(g.shared)), [{ title: 'A page', text: reply.text }]);
  assert.equal(g.copied.length, 0, 'shared: nothing copied');
  g = await run({ share: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); } });
  assert.deepEqual(g.copied, [reply.text], 'share refused: the text is copied');
  g = await run({ share: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); } });
  assert.equal(g.copied.length, 0, 'the user closed the share sheet: no fallback');
  g = await run({});
  assert.deepEqual(g.copied, [reply.text], 'no navigator.share: copied');
});

test('oclShareText: the page URL is the first line, then the Org entry; a bare title becomes a heading', () => {
  const run = (o) => JSON.parse(JSON.stringify(vm.runInNewContext(read('common.js') + '\n;oclShareText(' + JSON.stringify(o) + ')', { navigator: {}, chrome: { storage: { local: {} } }, console })));
  let r = run({ url: ' https://example.com/post?a=1 ', title: ' A\n  page ', org: '* A page\n:PROPERTIES:\n:URL: https://example.com/post?a=1\n:END:\nBody\r\n' });
  assert.equal(r.title, 'A page');
  assert.equal(r.text.split('\n')[0], 'https://example.com/post?a=1', 'first line = the URL (Bloom: %shared_url)');
  assert.equal(r.text.split('\n')[1], '* A page');
  assert.ok(!r.text.includes('\r') && !r.text.endsWith('\n'));
  assert.match(r.text.match(/https?:\/\/\S+/)[0], /^https:\/\/example\.com\/post\?a=1$/, 'the first URL in the text is the page URL');
  r = run({ url: 'https://example.com/', title: 'T', org: '' });
  assert.equal(r.text, 'https://example.com/\n* T');
  r = run({ title: 'Only title' });
  assert.equal(r.text, '* Only title');
  r = run({ url: 'https://e.com', org: 'x'.repeat(300000) });
  assert.ok(r.text.length <= 200000 && r.title === 'https://e.com');
});

// v0.11.1: when Readability cannot be loaded on demand, the toast says why
async function readerLoadFailure(sendMessage) {
  const ctx = loadReader({ fab: 'off', sendMessage });
  const toasts = [];
  ctx.window.__orgClipperHL = { toast: (t, kind) => toasts.push({ t, kind }) };
  await new Promise(r => setTimeout(r, 20));
  const opened = await ctx.window.__orgClipperReader.toggle();
  return { opened, toasts };
}

test('Readability load: the background worker\'s scripting/permission error is surfaced', async () => {
  const { opened, toasts } = await readerLoadFailure(async (m) => (m.type === 'reader:lib'
    ? { ok: false, error: 'Cannot access contents of the page. Extension manifest must request permission.' } : undefined));
  assert.equal(opened, false);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].t, /Cannot access contents of the page/);
  assert.equal(toasts[0].kind, 'err');
});

test('Readability load: an invalidated (reloaded) extension context says to refresh the page', async () => {
  const { opened, toasts } = await readerLoadFailure(async (m) => {
    if (m.type === 'reader:lib') throw new Error('Extension context invalidated.');
  });
  assert.equal(opened, false);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].t, /Extension was reloaded: refresh the page/);
  assert.equal(toasts[0].kind, 'err');
});

test('Readability load: other messaging errors surface their message instead of assuming a reload', async () => {
  const ctx = loadReader({
    fab: 'off',
    sendMessage: async (m) => { if (m.type === 'reader:lib') throw new Error('The message port closed before a response was received.'); },
  });
  ctx.chrome.runtime.id = 'test-ext-id';
  const toasts = [];
  ctx.window.__orgClipperHL = { toast: (t, kind) => toasts.push({ t, kind }) };
  await new Promise(r => setTimeout(r, 20));
  const opened = await ctx.window.__orgClipperReader.toggle();
  assert.equal(opened, false);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].t, /message port closed/);
  assert.doesNotMatch(toasts[0].t, /reloaded/);
  assert.equal(toasts[0].kind, 'err');
});
