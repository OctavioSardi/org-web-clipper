// v0.11.1: the leader (which-key) menu on real-world pages: focus stuck in an iframe,
// a UI host removed by a SPA re-render, and reader-toggle failures that must reach a toast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const tick = () => new Promise(r => setTimeout(r, 0));

// A small fake DOM: enough of the element API for the highlighter's UI layer.
function makeEl(tag = 'div') {
  const cls = new Set();
  const kids = [];
  const listeners = {};
  const byQuery = {};
  const e = {
    tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), nodeType: 1, dataset: {}, style: {}, parentNode: null,
    get isConnected() { let n = e; while (n.parentNode) n = n.parentNode; return !!n.isRoot; },
    get className() { return [...cls].join(' '); },
    set className(v) { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
    classList: { add: (...c) => c.forEach(x => cls.add(x)), remove: (...c) => c.forEach(x => cls.delete(x)),
      contains: (c) => cls.has(c), toggle: (c, on) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); } },
    textContent: '', kids,
    append(...cs) { for (const c of cs) if (c && typeof c === 'object') { c.parentNode = e; kids.push(c); } },
    appendChild(c) { e.append(c); return c; },
    remove() { if (e.parentNode) { const k = e.parentNode.kids; k.splice(k.indexOf(e), 1); e.parentNode = null; } },
    replaceChildren(...cs) { kids.length = 0; e.append(...cs); },
    contains(n) { for (; n; n = n.parentNode) if (n === e) return true; return false; },
    querySelector(q) { return byQuery[q] || (byQuery[q] = makeEl(/^[a-z]+$/.test(q) ? q : 'div')); },
    querySelectorAll() { return []; },
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
    setAttribute() {}, getAttribute: () => null, focus() {}, blur() {},
    fire(t) { for (const f of (listeners[t] || [])) f({ target: e }); },
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, right: 0, toJSON() { return {}; } }),
    attachShadow() { return makeEl('shadow'); },
  };
  return e;
}

// Loads the content scripts in manifest order (minus theme.js, which only paints) into a fake page.
function loadPage({ storage = {} } = {}) {
  const sent = [];
  let onMessage = null;
  const winListeners = { keydown: [] };
  const html = makeEl('html'); html.isRoot = true;
  const body = makeEl('body'); html.append(body);
  const document = {
    documentElement: html, body, activeElement: body, title: 'T',
    createElement: (t) => makeEl(t),
    addEventListener() {},
    querySelector: () => null, querySelectorAll: () => [],
    createTreeWalker() { return { nextNode() { return null; } }; },
  };
  const chrome = {
    storage: { local: { get: async (k) => (typeof k === 'string' ? { [k]: storage[k] } : {}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener() {} } },
    runtime: {
      onMessage: { addListener(f) { onMessage = f; } },
      sendMessage(m, cb) { sent.push(m); if (cb) cb({ ok: true, text: '' }); },
      lastError: null,
    },
  };
  const win = {
    document, chrome, console, setTimeout, clearTimeout, Promise, URL,
    location: { href: 'https://example.com/a' },
    CSS: { escape: (s) => s },
    NodeFilter: { SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1 },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' },
    DOMParser: class { parseFromString() { return { body: { childNodes: [] } }; } },
    getSelection: () => ({ isCollapsed: true, rangeCount: 0 }),
    innerWidth: 1000, innerHeight: 800,
    focused: 0,
    focus() { win.focused += 1; },
    addEventListener(t, f) { (winListeners[t] = winListeners[t] || []).push(f); },
  };
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(read('content/color-key.js') + '\n' + read('content/highlighter.js'), ctx);
  const message = (msg) => new Promise(res => onMessage(msg, {}, res));
  const key = (key, extra = {}) => {
    const ev = { type: 'keydown', key, code: '', isTrusted: true, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      target: document.activeElement, preventDefault() {}, stopImmediatePropagation() {}, composedPath: () => [], ...extra };
    for (const f of winListeners.keydown) f(ev);
  };
  return { ctx, document, body, html, sent, message, key, hl: ctx.__orgClipperHL };
}

test('leader opened while an iframe holds focus: the iframe is blurred, the top window focused, and r reaches the leader', async () => {
  const p = loadPage();
  const iframe = makeEl('iframe');
  let blurred = 0; iframe.blur = () => { blurred += 1; };
  p.body.append(iframe);
  p.document.activeElement = iframe;
  await p.message({ type: 'ocl:leader' });
  assert.equal(blurred, 1, 'the iframe lost focus');
  assert.equal(p.ctx.focused, 1, 'the top window has focus');
  p.document.activeElement = p.body;   // what the browser reports after the blur
  p.key('r');
  await tick();
  assert.ok(p.sent.some(m => m.type === 'leader' && m.action === 'reader_toggle'), 'r dispatched the reader toggle');
});

test('leader opened with a shadow-hosted iframe or embed focused reclaims focus and restores it on Esc', async () => {
  const p = loadPage();
  const host = makeEl('shreddit-embed');
  const inner = makeEl('iframe');
  let blurred = 0, refocused = 0;
  inner.blur = () => { blurred += 1; };
  inner.focus = () => { refocused += 1; };
  host.shadowRoot = { activeElement: inner };
  p.body.append(host);
  inner.parentNode = host;
  p.document.activeElement = host;
  await p.message({ type: 'ocl:leader' });
  assert.equal(blurred, 1, 'shadow-hosted iframe blurred');
  assert.equal(p.ctx.focused, 1, 'top window focused');
  p.key('Escape');
  assert.equal(refocused, 1, 'cancelling with Esc restores focus to the frame');
});

test('leader opened with focus already in the top document: focus is not moved (a text selection survives)', async () => {
  const p = loadPage();
  const input = makeEl('input');
  let blurred = 0; input.blur = () => { blurred += 1; };
  p.body.append(input);
  p.document.activeElement = input;
  await p.message({ type: 'ocl:leader' });
  assert.equal(blurred, 0);
  assert.equal(p.ctx.focused, 0, 'window.focus() not called');
});

test('a UI host detached by a SPA re-render is put back before the leader menu or a toast shows', async () => {
  const p = loadPage();
  p.hl.toast('first');
  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  assert.ok(host && host.isConnected, 'the host is mounted under <html>');
  host.remove();                                             // a page script removed the custom element
  assert.equal(host.isConnected, false);
  p.hl.toast('second');
  assert.equal(host.isConnected, true, 'toast re-attached the same host');
  assert.deepEqual(p.hl._toast() && p.hl._toast().text, 'second');
  host.remove();
  await p.message({ type: 'ocl:leader' });
  assert.equal(host.isConnected, true, 'opening the leader re-attached it');
});

test('r with the reader module loaded: a rejected toggle() is caught and shown in an error toast', async () => {
  const p = loadPage();
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    p.ctx.__orgClipperReader = { toggle: async () => { throw new Error('boom: reader failed'); }, keyHelp: () => '' };
    await p.message({ type: 'ocl:leader' });
    p.key('r');
    await tick(); await tick();
    const t = p.hl._toast();
    assert.ok(t, 'a toast is showing');
    assert.match(t.text, /boom: reader failed/);
    assert.match(t.kind, /err/);
    assert.equal(p.sent.filter(m => m.action === 'reader_toggle').length, 0, 'the loaded reader handles it, not the background');
  } finally {
    await tick();
    process.off('unhandledRejection', onUnhandled);
  }
  assert.deepEqual(unhandled, []);
});

test('leader focuses a temporary readonly key-catcher input under <html> so Vimium/site shortcuts yield, preserves selection, and closes on blur', async () => {
  const p = loadPage();
  const fakeRange = { startContainer: p.body, cloneRange() { return { startContainer: p.body }; } };
  let ranges = [fakeRange];
  p.ctx.getSelection = () => ({
    get isCollapsed() { return ranges.length === 0; },
    get rangeCount() { return ranges.length; },
    getRangeAt: (i) => ranges[i],
    removeAllRanges() { ranges = []; },
    addRange(r) { ranges.push(r); },
  });
  const origCreate = p.document.createElement;
  p.document.createElement = (t) => {
    const el = origCreate(t);
    el.focus = () => { p.document.activeElement = el; ranges = []; };
    el.blur = () => { if (p.document.activeElement === el) p.document.activeElement = p.body; };
    return el;
  };

  await p.message({ type: 'ocl:leader' });
  const catcher = p.html.kids.find(k => k.tagName === 'INPUT' && k.dataset.oclKeyCatcher === '1');
  assert.ok(catcher && catcher.readOnly, 'a readonly key-catcher <input> is mounted directly under <html>');
  assert.equal(p.document.activeElement, catcher, 'the key-catcher holds focus so Vimium/site handlers pass keys through');
  assert.equal(ranges.length, 0, 'focusing the input simulated clearing the browser selection');

  // Pressing r closes the menu, removes the catcher, restores selection, and dispatches reader_toggle
  p.key('r');
  await tick();
  assert.equal(catcher.isConnected, false, 'key-catcher is removed after action');
  assert.equal(ranges.length, 1, 'saved page selection is restored');
  assert.ok(p.sent.some(m => m.type === 'leader' && m.action === 'reader_toggle'));

  // Reopen and simulate Vimium swallowing Escape by blurring the key-catcher
  await p.message({ type: 'ocl:leader' });
  const catcher2 = p.html.kids.find(k => k.tagName === 'INPUT' && k.dataset.oclKeyCatcher === '1');
  assert.ok(catcher2);
  catcher2.fire('blur');
  assert.equal(catcher2.isConnected, false, 'blur removes the key-catcher');
  assert.equal(p.hl.keys().wkMode, null, 'blur closes the leader menu when Vimium eats Escape');
});
