// v0.11.1: tabs that get the highlighter on demand (open before an install / update / reload, or
// Firefox/Zen active-tab access) must get the whole content-script set, so the leader menu's keys work.
// The background's ensureHighlighter() runs against a simulated page: its executeScript calls really
// execute (func and files) inside a page `vm` context with a small fake DOM, and the page's leader menu
// is then driven through its real message and keydown listeners.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const flush = () => new Promise(r => setImmediate(r));

// the manifest's content-script order, without the reader (ensureReader injects that one)
const MANIFEST_ORDER = JSON.parse(read('manifest.json')).content_scripts[0].js.filter(f => f !== 'content/reader.js');

// ------------------------------------------------------------------ a page with just enough DOM
function fakeEl(tag = 'div') {
  const found = new Map();
  const listeners = {};
  const e = {
    tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), nodeType: 1, isConnected: false, parentNode: null,
    className: '', textContent: '', value: '', dataset: {}, childNodes: [],
    style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
    get classList() {
      const list = () => e.className.split(/\s+/).filter(Boolean);
      return {
        contains: (c) => list().includes(c),
        add: (...cs) => { e.className = [...new Set([...list(), ...cs])].join(' '); },
        remove: (...cs) => { e.className = list().filter(x => !cs.includes(x)).join(' '); },
        toggle: (c, on) => { const has = list().includes(c); const want = on === undefined ? !has : !!on;
          if (want && !has) e.classList.add(c); if (!want && has) e.classList.remove(c); return want; },
      };
    },
    attachShadow: () => fakeEl('#shadow'),
    append: (...ns) => { for (const n of ns) if (n && typeof n === 'object') { n.parentNode = e; n.isConnected = e.isConnected; e.childNodes.push(n); } },
    appendChild: (n) => { e.append(n); return n; },
    replaceChildren: (...ns) => { e.childNodes = []; e.append(...ns); },
    remove: () => { e.parentNode = null; e.isConnected = false; },
    contains: () => false,
    // the overlay's parts (.bar, .pop, .toast, .wk, ...) are found once and kept; like the static
    // markup in ensureUI, they start hidden
    querySelector: (s) => { if (!found.has(s)) { const n = fakeEl(); n.className = 'hidden'; found.set(s, n); } return found.get(s); },
    querySelectorAll: () => [],
    addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); },
    removeEventListener() {}, setAttribute() {}, getAttribute: () => null, closest: () => null,
    focus() {}, blur() {}, click() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { return this; } }),
  };
  return e;
}

function page() {
  const listeners = { window: {}, document: {} };
  const sent = [];                     // what the page asked the background
  const onMessage = [];
  const documentElement = fakeEl('html'); documentElement.isConnected = true;
  const body = fakeEl('body'); body.isConnected = true;
  const document = {
    documentElement, body, title: 'A page', activeElement: body,
    createElement: (t) => fakeEl(t),
    createTreeWalker: () => ({ nextNode: () => null }),
    createRange: () => ({ setStart() {}, collapse() {} }),
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (t, fn) => { (listeners.document[t] ||= []).push(fn); },
  };
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const chrome = {
    storage: { local: area, onChanged: { addListener() {} } },
    runtime: {
      onMessage: { addListener: (fn) => onMessage.push(fn) },
      sendMessage: (m, cb) => { sent.push(m); cb(m.action === 'state' ? { ok: true, templates: [], active: 'wa', text: 'Article', state: 'ok' } : { ok: true }); },
    },
  };
  const ctx = vm.createContext({
    console, URL, Promise, Map, Set, JSON, Date, Math, chrome, document,
    location: { href: 'https://www.reddit.com/r/x/comments/1/a_post/' },
    navigator: { userAgent: 'test' },
    CSS: { escape: (s) => String(s) },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    DOMParser: class { parseFromString() { return { body: { childNodes: [] } }; } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getSelection: () => ({ rangeCount: 0, isCollapsed: true, removeAllRanges() {} }),
    setTimeout: () => 0, clearTimeout: () => {},    // timers never fire: toasts stay up, no late restores
    innerWidth: 1280, innerHeight: 800,
  });
  ctx.window = ctx;
  ctx.addEventListener = (t, fn) => { (listeners.window[t] ||= []).push(fn); };
  ctx.focus = () => {};
  const run = (src) => vm.runInContext(src, ctx);
  return {
    ctx, sent, run,
    // a message from the background (chrome.tabs.sendMessage)
    message: async (msg) => { let out; for (const fn of onMessage) fn(msg, {}, (r) => { out = r; }); await flush(); return out; },
    // a real (trusted) key press; window capture listeners first, like the browser
    key: async (key, code = '') => {
      const e = { type: 'keydown', key, code, isTrusted: true, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
        isComposing: false, target: body, preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} };
      for (const fn of listeners.window.keydown || []) fn(e);
      for (const fn of listeners.document.keydown || []) fn(e);
      await flush();
    },
  };
}

// ------------------------------------------------------------------ the background, wired to that page
function background(pg) {
  const injected = [];
  const ev = { addListener() {} };
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const chrome = {
    storage: { local: area, session: area, onChanged: ev },
    tabs: { onRemoved: ev, query: async () => [] },
    commands: { onCommand: ev }, runtime: { onInstalled: ev, onMessage: ev, onStartup: ev }, contextMenus: { onClicked: ev },
    alarms: { create() {}, clear: async () => true, onAlarm: ev }, action: {},
    scripting: {
      insertCSS: async () => {},
      executeScript: async ({ func, files, args = [] }) => {
        if (files) { for (const f of files) { injected.push(f); pg.run(read(f)); } return [{ result: undefined }]; }
        pg.ctx.__args = args;
        return [{ result: pg.run(`(${func.toString()})(...__args)`) }];
      },
    },
  };
  const ctx = vm.createContext({ URL, console, setTimeout, clearTimeout, AbortController, chrome, fetch: async () => ({}) });
  vm.runInContext(read('common.js') + '\n' + read('queue.js') + '\n' + read('background.js') + `
    this.api = { ensureHighlighter };`, ctx);
  return { api: ctx.api, injected };
}

test('a fresh tab: ensureHighlighter injects the manifest scripts in order, and leader r asks for the reader view', async () => {
  const pg = page();
  const { api, injected } = background(pg);
  await api.ensureHighlighter(1);
  assert.deepEqual(injected, MANIFEST_ORDER);

  await pg.message({ type: 'ocl:leader' });
  await pg.key('r', 'KeyR');
  assert.ok(pg.sent.some(m => m.type === 'leader' && m.action === 'reader_toggle'), 'reader_toggle reached the background');
});

test('a tab injected by an older build (highlighter without color-key.js) heals on the next ensureHighlighter', async () => {
  const pg = page();
  pg.run(read('theme.js')); pg.run(read('content/highlighter.js'));    // what 0.11.0 injected on demand
  const before = pg.ctx.__orgClipperHL;
  const { api, injected } = background(pg);
  await api.ensureHighlighter(1);
  assert.ok(injected.includes('content/color-key.js'), 'the missing helper was injected');
  assert.equal(pg.ctx.__orgClipperHL, before, 'the highlighter instance was kept, not duplicated');

  await pg.message({ type: 'ocl:leader' });
  await pg.key('r', 'KeyR');
  assert.ok(pg.sent.some(m => m.type === 'leader' && m.action === 'reader_toggle'));
});

test('with color-key.js missing, leader and highlighter-mode keys still dispatch instead of throwing', async () => {
  const pg = page();
  pg.run(read('theme.js')); pg.run(read('content/highlighter.js'));    // no ensureHighlighter on this path
  const HL = pg.ctx.__orgClipperHL;

  await pg.message({ type: 'ocl:leader' });
  await assert.doesNotReject(pg.key('r', 'KeyR'));
  assert.ok(pg.sent.some(m => m.type === 'leader' && m.action === 'reader_toggle'));

  await pg.message({ type: 'ocl:toggle', on: true });
  assert.equal(HL.isOn(), true);
  await assert.doesNotReject(pg.key('h', 'KeyH'));                     // toggle_highlighter, from highlighter mode
  assert.equal(HL.isOn(), false);
});

test('a fresh tab: 1-6 pick colours by physical key in the leader menu and in highlighter mode (AZERTY, numpad)', async () => {
  const pg = page();
  const { api } = background(pg);
  await api.ensureHighlighter(1);
  const HL = pg.ctx.__orgClipperHL;

  await pg.message({ type: 'ocl:leader' });
  await pg.key('"', 'Digit3');                                         // AZERTY number row: 3 types "
  assert.equal(HL.color(), 'green');

  await pg.key('Escape', 'Escape');
  await pg.message({ type: 'ocl:toggle', on: true });
  await pg.key('6', 'Numpad6');
  assert.equal(HL.color(), 'purple');
});
