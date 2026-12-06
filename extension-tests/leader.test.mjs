// v0.11.1: the leader (which-key) menu on real-world pages: focus stuck in an iframe,
// a UI host removed by a SPA re-render, and reader-toggle failures that must reach a toast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const tick = () => new Promise(r => setTimeout(r, 0));

// A small fake DOM: enough of the element API for the highlighter's UI layer.
function makeEl(tag = 'div', doc = null) {
  const cls = new Set();
  const kids = [];
  const listeners = {};
  const byQuery = {};
  const matches = (n, q) => {
    if (!n || n.nodeType !== 1) return false;
    if (/^[a-z]+$/i.test(q)) return n.tagName.toLowerCase() === q.toLowerCase();
    if (/^\.[a-z0-9_-]+$/i.test(q)) return n.classList.contains(q.slice(1));
    if (/^[a-z]+\.[a-z0-9_-]+$/i.test(q)) {
      const [t, c] = q.split('.');
      return n.tagName.toLowerCase() === t.toLowerCase() && n.classList.contains(c);
    }
    return false;
  };
  const findIn = (nodes, q) => {
    for (const c of nodes) {
      if (matches(c, q)) return c;
      if (c.kids && c.kids.length) { const hit = findIn(c.kids, q); if (hit) return hit; }
    }
    return null;
  };
  const findRoot = (n) => { while (n && n.parentNode) n = n.parentNode; return n; };
  const e = {
    tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), nodeType: 1, dataset: {}, style: {}, parentNode: null,
    shadowRoot: null, host: null, activeElement: null,
    get isConnected() { let n = e; while (n.parentNode) n = n.parentNode; return !!(n.isRoot || (n.host && n.host.isConnected)); },
    get className() { return [...cls].join(' '); },
    set className(v) { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
    classList: { add: (...c) => c.forEach(x => cls.add(x)), remove: (...c) => c.forEach(x => cls.delete(x)),
      contains: (c) => cls.has(c), toggle: (c, on) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); } },
    textContent: '', value: '', kids,
    append(...cs) { for (const c of cs) if (c && typeof c === 'object') { c.parentNode = e; kids.push(c); } },
    appendChild(c) { e.append(c); return c; },
    remove() { if (e.parentNode) { const k = e.parentNode.kids; k.splice(k.indexOf(e), 1); e.parentNode = null; } },
    replaceChildren(...cs) {
      if (doc) {
        let focused = doc.activeElement;
        while (focused && focused.shadowRoot && focused.shadowRoot.activeElement) {
          focused = focused.shadowRoot.activeElement;
        }
        if (focused && focused !== e && e.contains(focused)) {
          focused.blur();
          focused.fire('blur', { relatedTarget: null });
        }
      }
      for (const k of kids) k.parentNode = null;
      kids.length = 0;
      e.append(...cs);
    },
    contains(n) { for (; n; n = n.parentNode) if (n === e) return true; return false; },
    querySelector(q) {
      const hit = findIn(kids, q);
      if (hit) return hit;
      if (e.tagName === 'SHADOW' || cls.has('pop') || cls.has('bar')) {
        if (!byQuery[q]) {
          const child = makeEl(/^[a-z]+$/.test(q) ? q : 'div', doc);
          if (q.startsWith('.')) child.classList.add(q.slice(1));
          if (e.tagName === 'SHADOW' && /^\.(bar|pop|toast|wk)$/.test(q)) child.classList.add('hidden');
          child.parentNode = e;
          byQuery[q] = child;
        }
        return byQuery[q];
      }
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
    setAttribute() {}, getAttribute: () => null, select() {},
    focus() {
      if (!doc) return;
      const root = findRoot(e);
      if (root && root.host) {
        root.activeElement = e;
        doc.activeElement = root.host;
      } else {
        doc.activeElement = e;
      }
    },
    blur() {
      if (!doc) return;
      const root = findRoot(e);
      if (root && root.host && root.activeElement === e) {
        root.activeElement = null;
        if (doc.activeElement === root.host) doc.activeElement = doc.body;
      } else if (doc.activeElement === e) {
        doc.activeElement = doc.body;
      }
    },
    fire(t, extra = {}) {
      const ev = { target: e, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, defaultPrevented: false, ...extra };
      for (const f of (listeners[t] || [])) f(ev);
      return ev;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, right: 0, toJSON() { return {}; } }),
    attachShadow(init) {
      const root = makeEl('shadow', doc);
      root.host = e;
      root.mode = init && init.mode;
      if (init && init.mode === 'open') e.shadowRoot = root;
      return root;
    },
  };
  return e;
}

// Loads the content scripts in manifest order (minus theme.js, which only paints) into a fake page.
function loadPage({ storage = {}, onBg = null } = {}) {
  const sent = [];
  let onMessage = null;
  const winListeners = { keydown: [] };
  const docListeners = { keydown: [] };
  const document = {
    documentElement: null, body: null, activeElement: null, title: 'T',
    createElement: (t) => makeEl(t, document),
    addEventListener(t, f) { (docListeners[t] = docListeners[t] || []).push(f); },
    querySelector: () => null, querySelectorAll: () => [],
    createTreeWalker() { return { nextNode() { return null; } }; },
  };
  const html = makeEl('html', document); html.isRoot = true;
  const body = makeEl('body', document); html.append(body);
  document.documentElement = html;
  document.body = body;
  document.activeElement = body;
  const chrome = {
    storage: { local: { get: async (k) => (typeof k === 'string' ? { [k]: storage[k] } : {}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener() {} } },
    runtime: {
      onMessage: { addListener(f) { onMessage = f; } },
      sendMessage(m, cb) {
        sent.push(m);
        const resp = (onBg && m && m.type === 'leader') ? onBg(m.action, m.arg) : null;
        if (cb) cb(resp || { ok: true, text: '' });
      },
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
    let stopped = false;
    const ev = { type: 'keydown', key, code: '', isTrusted: true, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      target: document.activeElement, defaultPrevented: false,
      preventDefault() { ev.defaultPrevented = true; },
      stopImmediatePropagation() { stopped = true; },
      stopPropagation() { stopped = true; },
      composedPath: () => [], ...extra };
    for (const f of winListeners.keydown) { f(ev); if (stopped) return ev; }
    for (const f of (docListeners.keydown || [])) { f(ev); if (stopped) return ev; }
    return ev;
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

// Simulates Vimium's InsertMode.getActiveElement(): walks document.activeElement through open shadowRoots.
function vimiumActiveElement(doc) {
  let el = doc.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

test('v0.11.2: UI host attaches an open shadow root so Vimium sees the focused control in /, g, e (step & form), and a', async () => {
  const p = loadPage({
    onBg(action) {
      if (action === 'state') return { ok: true, templates: [{ key: 'n', label: 'Note', target: 'notes.org' }], active: 'n', text: 'Template: Note', state: 'ok' };
      if (action === 'tags_state') return { ok: true, tags: ['work'], suggestions: ['work', 'reading'] };
      if (action === 'fields_state') return {
        ok: true, label: 'Note',
        fields: [
          { id: 'topic', label: 'Topic', required: true, choices: [], default: '' },
          { id: 'prio', label: 'Priority', required: false, choices: ['A', 'B'], default: 'A' },
        ],
        values: {},
      };
      return { ok: true, text: '' };
    },
  });

  // 1. Fuzzy template picker (/)
  await p.message({ type: 'ocl:leader' });
  p.key('/');
  await tick(); await tick();
  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  assert.ok(host && host.shadowRoot, 'UI host exposes an open shadowRoot');
  assert.equal(vimiumActiveElement(p.document).tagName, 'INPUT', 'Vimium sees focused <input> in picker (/)');

  // 2. Tab tags editor (g)
  await p.hl.openTags();
  await tick(); await tick();
  assert.equal(vimiumActiveElement(p.document).tagName, 'INPUT', 'Vimium sees focused <input> in tags editor (g)');

  // 3a. Template fields step-by-step (e)
  await p.hl.openFields(null, null, { form: false });
  await tick(); await tick();
  assert.equal(vimiumActiveElement(p.document).tagName, 'INPUT', 'Vimium sees focused <input> in fields step (e)');

  // 3b. Template fields form layout
  await p.hl.openFields({
    ok: true, label: 'Note',
    fields: [{ id: 'prio', label: 'Priority', required: true, choices: ['A', 'B'], default: '' }],
    values: {},
  }, null, { form: true });
  await tick(); await tick();
  assert.equal(vimiumActiveElement(p.document).tagName, 'SELECT', 'Vimium sees focused <select> in fields form');

  // 4. Highlight annotation editor (a)
  const storageKey = p.hl.pageKey;
  const p2 = loadPage({ storage: { [storageKey]: { highlights: [{ id: 'h1', text: 'hello', color: 'yellow', note: '', created: '2026-01-01' }] } } });
  await tick(); await tick();
  p2.hl.openEditor('h1');
  await tick(); await tick();
  assert.equal(vimiumActiveElement(p2.document).tagName, 'TEXTAREA', 'Vimium sees focused <textarea> in annotation editor (a)');
});

test('v0.11.2: highlighter-mode bare keys do not fire while typing inside an open shadow root input', () => {
  const p = loadPage();
  p.hl.setMode(true);
  assert.equal(p.hl.isOn(), true);
  assert.equal(p.hl.color(), 'yellow');

  const customHost = makeEl('my-widget', p.document);
  const shadow = customHost.attachShadow({ mode: 'open' });
  const input = makeEl('input', p.document);
  shadow.append(input);
  p.body.append(customHost);
  input.focus(); // document.activeElement === customHost, customHost.shadowRoot.activeElement === input

  // Pressing 'h' (toggle highlighter) or '2' (change colour) must be ignored while typing in open shadow input
  p.key('h');
  p.key('2', { code: 'Digit2' });
  assert.equal(p.hl.isOn(), true, 'h did not turn off highlighter mode');
  assert.equal(p.hl.color(), 'yellow', '2 did not change highlight colour');
});

test('v0.11.2: overlay mousedown does not preventDefault on input, select, or textarea, but still prevents premature blur on list items and buttons', async () => {
  const p = loadPage();
  await p.message({ type: 'ocl:leader' });
  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  const wk = host.shadowRoot.querySelector('.wk');

  for (const tag of ['input', 'select', 'textarea']) {
    const ev = wk.fire('mousedown', { target: makeEl(tag, p.document) });
    assert.equal(ev.defaultPrevented, false, `mousedown on <${tag}> is not prevented`);
  }
  for (const tag of ['li', 'button', 'span']) {
    const ev = wk.fire('mousedown', { target: makeEl(tag, p.document) });
    assert.equal(ev.defaultPrevented, true, `mousedown on <${tag}> prevents premature blur`);
  }
});

test('v0.11.2: Vimium-style Escape-blur (relatedTarget: null) cleanly exits pick, tags, and single-step fields without re-stealing focus', async () => {
  const p = loadPage({
    onBg(action) {
      if (action === 'state') return { ok: true, templates: [{ key: 'n', label: 'Note', target: 'notes.org' }], active: 'n', text: 'Template: Note', state: 'ok' };
      if (action === 'tags_state') return { ok: true, tags: ['work'], suggestions: ['work', 'reading'] };
      if (action === 'tags_set') return { ok: true, text: 'Tags saved' };
      if (action === 'fields_state') return {
        ok: true, label: 'Note',
        fields: [{ id: 'topic', label: 'Topic', required: true, choices: [], default: '' }],
        values: {},
      };
      return { ok: true, text: '' };
    },
  });

  // 1. Picker (/): blur with relatedTarget: null closes the overlay without re-opening leader or mounting key-catcher
  await p.message({ type: 'ocl:leader' });
  p.key('/');
  await tick(); await tick();
  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  const wk = host.shadowRoot.querySelector('.wk');
  const pickInput = wk.querySelector('input');
  assert.ok(pickInput, 'picker input exists');
  pickInput.blur();
  pickInput.fire('blur', { relatedTarget: null });
  await tick();
  assert.equal(p.hl.keys().wkMode, null, 'picker closed on Vimium Escape-blur');
  assert.equal(p.html.kids.some(k => k.dataset && k.dataset.oclKeyCatcher === '1'), false, 'did not re-mount key-catcher');

  // 2. Tags (g): blur with relatedTarget: null saves/keeps tags and closes
  await p.hl.openTags();
  await tick(); await tick();
  const tagInput = wk.querySelector('input');
  assert.ok(tagInput, 'tags input exists');
  tagInput.blur();
  tagInput.fire('blur', { relatedTarget: null });
  await tick();
  assert.ok(p.sent.some(m => m.type === 'leader' && m.action === 'tags_set'), 'tags_set was sent on blur');
  assert.equal(p.hl.keys().wkMode, null, 'tags closed on Vimium Escape-blur');

  // 3. Single-step fields (e): blur with relatedTarget: null cancels fields
  await p.hl.openFields(null, null, { form: false });
  await tick(); await tick();
  const fieldInput = wk.querySelector('input');
  assert.ok(fieldInput, 'field step input exists');
  fieldInput.blur();
  fieldInput.fire('blur', { relatedTarget: null });
  await tick();
  assert.equal(p.hl.keys().wkMode, null, 'single-step fields cancelled on Vimium Escape-blur');
  assert.match(p.hl._toast().text, /cancelled/i);
});

test('v0.11.2: internal focus/clicks in fields form and annotation popup do not prematurely close them', async () => {
  const p = loadPage();
  await p.hl.openFields({
    ok: true, label: 'Note',
    fields: [
      { id: 'topic', label: 'Topic', required: true, choices: [], default: '' },
      { id: 'prio', label: 'Priority', required: false, choices: ['A', 'B'], default: 'A' },
    ],
    values: {},
  }, null, { form: true });
  await tick(); await tick();
  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  const wk = host.shadowRoot.querySelector('.wk');
  const formInput = wk.querySelector('input');
  const formSelect = wk.querySelector('select');
  assert.ok(formInput && formSelect, 'form has input and select');
  formInput.fire('blur', { relatedTarget: formSelect });
  formSelect.focus();
  await tick();
  assert.equal(p.hl.keys().wkMode, 'fields', 'moving focus between form controls keeps fields form open');

  // Annotation popup: blurring textarea (e.g. clicking a swatch or Save button) keeps popup open
  const storageKey = p.hl.pageKey;
  const p2 = loadPage({ storage: { [storageKey]: { highlights: [{ id: 'h1', text: 'hello', color: 'yellow', note: '', created: '2026-01-01' }] } } });
  await tick(); await tick();
  p2.hl.openEditor('h1');
  await tick(); await tick();
  const host2 = p2.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  const pop = host2.shadowRoot.querySelector('.pop');
  const ta = pop.querySelector('textarea');
  ta.blur();
  ta.fire('blur', { relatedTarget: null });
  await tick();
  assert.equal(p2.hl.editorOpen(), true, 'annotation popup stays open on textarea blur so Save/Delete/swatches work');
});

test('v0.11.2: window/document Escape and Ctrl+G exit pick, tags, fields (form), and annotation popup when input is blurred', async () => {
  const p = loadPage({
    onBg(action) {
      if (action === 'state') return { ok: true, templates: [{ key: 'n', label: 'Note', target: 'notes.org' }], active: 'n', text: 'Template: Note', state: 'ok' };
      if (action === 'tags_state') return { ok: true, tags: ['work'], suggestions: ['work'] };
      if (action === 'tags_set') return { ok: true, text: 'Tags saved' };
      return { ok: true, text: '' };
    },
  });

  // 1. pick with blurred input -> Escape closes
  await p.message({ type: 'ocl:leader' });
  p.key('/');
  await tick(); await tick();
  p.document.activeElement = p.body;
  p.key('Escape');
  await tick();
  assert.equal(p.hl.keys().wkMode, null, 'window Escape closes pick when input is blurred');

  // 2. tags with blurred input -> Ctrl+G keeps tags and closes
  await p.hl.openTags();
  await tick(); await tick();
  p.document.activeElement = p.body;
  p.key('g', { ctrlKey: true });
  await tick();
  assert.equal(p.hl.keys().wkMode, null, 'window Ctrl+G exits tags when input is blurred');
  assert.ok(p.sent.some(m => m.type === 'leader' && m.action === 'tags_set'), 'tags_set sent on Ctrl+G');

  // 3. fields form with blurred input -> Escape cancels
  await p.hl.openFields({
    ok: true, label: 'Note',
    fields: [{ id: 'topic', label: 'Topic', required: true, choices: [], default: '' }],
    values: {},
  }, null, { form: true });
  await tick(); await tick();
  p.document.activeElement = p.body;
  p.key('Escape');
  await tick();
  assert.equal(p.hl.keys().wkMode, null, 'window Escape cancels fields form when input is blurred');

  // 4. annotation popup with blurred textarea -> Escape and Ctrl+G close it
  const storageKey = p.hl.pageKey;
  const p2 = loadPage({ storage: { [storageKey]: { highlights: [{ id: 'h1', text: 'hello', color: 'yellow', note: '', created: '2026-01-01' }] } } });
  await tick(); await tick();
  p2.hl.openEditor('h1');
  await tick(); await tick();
  p2.document.activeElement = p2.body;
  p2.key('Escape');
  assert.equal(p2.hl.editorOpen(), false, 'document Escape closes annotation popup when textarea is blurred');

  p2.hl.openEditor('h1');
  await tick(); await tick();
  p2.document.activeElement = p2.body;
  p2.key('g', { ctrlKey: true });
  assert.equal(p2.hl.editorOpen(), false, 'document Ctrl+G closes annotation popup when textarea is blurred');
});

test('leader e: multi-field Enter advances and saves answers when replaceChildren fires synchronous blur', async () => {
  const saved = [];
  const p = loadPage({
    onBg(action, arg) {
      if (action === 'fields_state') return {
        ok: true, label: 'Research',
        fields: [
          { id: 'topic', label: 'Topic', required: true, choices: [], default: '' },
          { id: 'source', label: 'Source', required: false, choices: [], default: 'web' },
        ],
        values: {},
      };
      if (action === 'fields_set') {
        saved.push(arg);
        return { ok: true, text: 'Fields set' };
      }
      return { ok: true, text: '' };
    },
  });

  await p.hl.openFields(null, null, { form: false });
  await tick(); await tick();

  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  const wk = host.shadowRoot.querySelector('.wk');
  const input1 = wk.querySelector('input');
  assert.ok(input1, 'first field input rendered');
  assert.equal(host.shadowRoot.activeElement, input1, 'first field input is focused');

  input1.value = 'Org-mode';
  input1.fire('keydown', { key: 'Enter' });
  await tick(); await tick();

  assert.equal(p.hl.keys().wkMode, 'fields', 'still in fields mode after pressing Enter on first field');
  const input2 = wk.querySelector('input');
  assert.ok(input2 && input2 !== input1, 'second field input rendered');
  assert.equal(host.shadowRoot.activeElement, input2, 'second field input is focused');

  input2.value = 'blog';
  input2.fire('keydown', { key: 'Enter' });
  await tick(); await tick();

  assert.equal(p.hl.keys().wkMode, null, 'fields overlay closed after last field');
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), [{ values: { topic: 'Org-mode', source: 'blog' } }]);
  assert.doesNotMatch(p.hl._toast().text, /cancelled/i);
});

test('leader e: Tab, Shift+Tab, Backspace, choice click, and Alt+Enter step through without blur cancellation', async () => {
  const saved = [];
  const p = loadPage({
    onBg(action, arg) {
      if (action === 'fields_state') return {
        ok: true, label: 'Note',
        fields: [
          { id: 'kind', label: 'Kind', required: true, choices: ['article', 'book'], default: 'article' },
          { id: 'topic', label: 'Topic', required: true, choices: [], default: '' },
          { id: 'status', label: 'Status', required: false, choices: [], default: 'unread' },
        ],
        values: {},
      };
      if (action === 'fields_set') {
        saved.push(arg);
        return { ok: true, text: 'Fields set' };
      }
      return { ok: true, text: '' };
    },
  });

  await p.hl.openFields(null, null, { form: false });
  await tick(); await tick();

  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  const wk = host.shadowRoot.querySelector('.wk');

  // Field 0 (choices): Tab accepts default ('article') and advances to Field 1
  let inp = wk.querySelector('input');
  inp.fire('keydown', { key: 'Tab' });
  await tick(); await tick();
  assert.equal(p.hl.keys().wkMode, 'fields');
  assert.match(wk.querySelector('.tp').textContent, /Topic/);

  // Field 1: Shift+Tab moves back to Field 0
  inp = wk.querySelector('input');
  inp.fire('keydown', { key: 'Tab', shiftKey: true });
  await tick(); await tick();
  assert.equal(p.hl.keys().wkMode, 'fields');
  assert.match(wk.querySelector('.tp').textContent, /Kind/);

  // Field 0: clicking choice 'book' accepts it and advances to Field 1
  const ul = wk.querySelector('ul');
  const bookLi = ul.kids.find(li => li.kids.some(sp => sp.textContent === 'book'));
  assert.ok(bookLi, 'choice item rendered');
  bookLi.fire('click');
  await tick(); await tick();
  assert.equal(p.hl.keys().wkMode, 'fields');
  assert.match(wk.querySelector('.tp').textContent, /Topic/);

  // Field 1: Backspace on empty input moves back to Field 0
  inp = wk.querySelector('input');
  inp.value = '';
  inp.fire('keydown', { key: 'Backspace' });
  await tick(); await tick();
  assert.equal(p.hl.keys().wkMode, 'fields');
  assert.match(wk.querySelector('.tp').textContent, /Kind/);

  // Field 0: Alt+Enter fills default ('article') or keeps? Wait: fieldsRestDefaults uses fDefault(f) from fIdx!
  // Field 0 has default 'article', Field 1 is required with no default -> Alt+Enter stops at Field 1!
  inp = wk.querySelector('input');
  inp.fire('keydown', { key: 'Enter', altKey: true });
  await tick(); await tick();
  assert.equal(p.hl.keys().wkMode, 'fields');
  assert.match(wk.querySelector('.tp').textContent, /Topic/);
  assert.match(wk.querySelector('.hint').textContent, /required and has no default/i);

  // Fill Field 1 and press Alt+Enter -> fills Field 2 default ('unread') and finishes
  inp = wk.querySelector('input');
  inp.value = 'Emacs';
  inp.fire('keydown', { key: 'Enter' });
  await tick(); await tick();
  inp = wk.querySelector('input');
  assert.match(wk.querySelector('.tp').textContent, /Status/);
  inp.fire('keydown', { key: 'Enter', altKey: true });
  await tick(); await tick();

  assert.equal(p.hl.keys().wkMode, null, 'fields overlay closed after Alt+Enter on last field');
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), [{ values: { kind: 'article', topic: 'Emacs', status: 'unread' } }]);
});

test('pick and tags overlays survive internal re-renders and still exit on genuine external blur', async () => {
  const p = loadPage({
    onBg(action, arg) {
      if (action === 'state') return {
        ok: true,
        templates: [
          { key: 'n', label: 'Note', target: 'notes.org' },
          { key: 'a', label: 'Article', target: 'reading.org' },
        ],
        active: 'n', text: 'Template: Note', state: 'ok',
      };
      if (action === 'tags_state') return { ok: true, tags: ['work'], suggestions: ['work', 'reading'] };
      if (action === 'tags_set') return { ok: true, text: 'Tags saved' };
      return { ok: true, text: '' };
    },
  });

  // Tags: adding a tag and dropping via Backspace re-renders chips/list without triggering blur-close,
  // while genuine external blur still saves and closes.
  await p.hl.openTags();
  await tick(); await tick();
  const host = p.html.kids.find(k => k.tagName === 'ORG-CLIPPER-UI');
  const wk = host.shadowRoot.querySelector('.wk');
  const tagInput = wk.querySelector('input');
  assert.equal(host.shadowRoot.activeElement, tagInput);

  tagInput.value = 'reading';
  tagInput.fire('keydown', { key: 'Enter' });
  await tick();
  assert.equal(p.hl.keys().wkMode, 'tags', 'tags overlay stays open after adding a tag');

  tagInput.value = '';
  tagInput.fire('keydown', { key: 'Backspace' });
  await tick();
  assert.equal(p.hl.keys().wkMode, 'tags', 'tags overlay stays open after Backspace drop');

  tagInput.blur();
  tagInput.fire('blur', { relatedTarget: null });
  await tick();
  assert.equal(p.hl.keys().wkMode, null, 'tags overlay closes on genuine external blur');
  assert.ok(p.sent.some(m => m.type === 'leader' && m.action === 'tags_set'));
});
