// Org Web Clipper: reader view.
// Readability runs on a clone of the page; the cleaned article is shown in a
// light-DOM <org-clipper-reader> element (so the page's selection, the
// highlighter and the clipper work on it) while the page's own styles are
// switched off and its elements hidden. Closing restores everything.
// Also: the floating reader button and the touch toolbar for phones.
(() => {
  if (window.__orgClipperReader) return;

  // copies of OCL_READER_DEFAULTS / OCL_READER_KEYMAP_DEFAULTS (common.js)
  const DEFAULTS = { font: 'serif', size: 20, width: 68, lineHeight: 1.65, focus: false, theme: 'auto', fab: 'auto', toolbar: 'auto' };
  const KEYS_DEFAULTS = { close: 'q', bigger: '+', smaller: '-', wider: ']', narrower: '[', focus: 'z',
    next_block: 'j', prev_block: 'k', font: 'F', theme: 'b', highlighter: 'h', clip: 'c' };
  const FONTS = {
    serif: 'Charter, "Bitstream Charter", "Iowan Old Style", "Source Serif 4", "Source Serif Pro", Georgia, Cambria, "Noto Serif", serif',
    sans: 'Inter, "Source Sans 3", "Segoe UI", Roboto, "Noto Sans", system-ui, -apple-system, sans-serif',
    mono: '"JetBrains Mono", "Iosevka", "Fira Code", ui-monospace, Menlo, Consolas, monospace',
  };
  const COLORS = ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple'];
  const BLOCK_SEL = 'p, li, blockquote, pre, h1, h2, h3, h4, h5, h6, figure, table, dt, dd';
  const DROP = 'script, style, link, meta, base, iframe, frame, frameset, object, embed, applet, form, input, button, select, ' +
    'textarea, noscript, template, dialog, portal, foreignObject, org-clipper-ui, org-clipper-reader';

  let settings = { ...DEFAULTS }, keys = { ...KEYS_DEFAULTS }, raw = {};
  let pendingPatch = null, inFlightPatch = null, saveChain = Promise.resolve();
  let on = false, host = null, bodyEl = null, styleEl = null, saved = null, info = null;
  let blocks = [], cur = -1, scrollRaf = 0, sheetObserver = null;
  const touch = () => (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const HL = () => window.__orgClipperHL;

  // ------------------------------------------------------------- settings
  function applySettings(st) {
    st = st || {};
    const r = { ...DEFAULTS, ...(st.reader || {}), ...(inFlightPatch || {}), ...(pendingPatch || {}) };
    r.size = Math.max(12, Math.min(40, +r.size || DEFAULTS.size));
    r.width = Math.max(30, Math.min(120, +r.width || DEFAULTS.width));
    r.lineHeight = Math.max(1.1, Math.min(2.4, +r.lineHeight || DEFAULTS.lineHeight));
    if (!FONTS[r.font]) r.font = 'serif';
    settings = r;
    keys = { ...KEYS_DEFAULTS };
    for (const [a, k] of Object.entries(st.readerKeymap || {})) if (a in keys && typeof k === 'string' && k.length === 1) keys[a] = k;
    raw = st;
    if (on) paintSettings(); else paintTouch();
    updateFab();
  }
  function flushSave() {
    if (!pendingPatch) return Promise.resolve();
    const batch = pendingPatch;
    pendingPatch = null;
    inFlightPatch = batch;
    try {
      return chrome.storage.local.get('settings').then(g => {
        const s = (g && g.settings) || {};
        return chrome.storage.local.set({ settings: { ...s, reader: { ...(s.reader || {}), ...batch } } });
      }).catch(() => {}).finally(() => {
        if (inFlightPatch === batch) inFlightPatch = null;
      });
    } catch (_) {
      if (inFlightPatch === batch) inFlightPatch = null;
      return Promise.resolve();
    }
  }
  function save(patch) {
    settings = { ...settings, ...patch };
    pendingPatch = { ...(pendingPatch || {}), ...patch };
    paintSettings();
    try {
      saveChain = saveChain.then(flushSave, flushSave);
    } catch (_) { /* extension reloaded */ }
  }
  try {
    chrome.storage.local.get('settings').then(g => applySettings(g && g.settings)).catch(() => {});
    chrome.storage.onChanged.addListener(ch => { if (ch.settings) applySettings(ch.settings.newValue); });
  } catch (_) { /* extension reloaded */ }

  // the reader surface's theme and variant (theme.js): Options -> Appearance; the reader's own dark/light
  // setting (key b) wins over the extension's mode
  const prefersLight = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches;
  const resolved = () => OclTheme.resolve({ ...raw, reader: { ...(raw.reader || {}), theme: settings.theme } }, 'reader', prefersLight());
  const themeName = () => resolved().mode;
  const SHADOW_CSS = (res) => OclTheme.sanitizeCss(res.css, 'shadow').css;

  // ------------------------------------------------------------- styles
  const R = 'org-clipper-reader';
  const CSS = `
html.ocl-reader-on, html.ocl-reader-on body { overflow: auto !important; height: auto !important; min-height: 0 !important;
  margin: 0 !important; padding: 0 !important; transform: none !important; filter: none !important; position: static !important; }
html.ocl-reader-on { background: var(--ocl-r-bg) !important; color-scheme: var(--ocl-r-scheme); }
html.ocl-reader-on body { background: var(--ocl-r-bg) !important; display: block !important; }
html.ocl-reader-on body > :not(${R}):not(org-clipper-ui) { display: none !important; }
html.ocl-reader-on { --ocl-r-bg: #282828; --ocl-r-scheme: dark; }
${R}, ${R} * { all: revert; box-sizing: border-box; }
${R} { display: block !important; position: relative; z-index: 2147483000; min-height: 100vh; margin: 0; padding: 0 0 30vh;
  --bg: #282828; --bg0: #1d2021; --bg1: #3c3836; --bg2: #504945; --fg: #ebdbb2; --fg2: #d5c4a1; --dim: #a89984;
  --yellow: #fabd2f; --orange: #fe8019; --blue: #83a598; --aqua: #8ec07c; --green: #b8bb26; --red: #fb4934; --purple: #d3869b;
  --accent: #fabd2f; --on-accent: #282828;
  background: var(--bg); color: var(--fg); font-family: var(--ocl-font); font-size: var(--ocl-size); line-height: var(--ocl-lh);
  -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
${R} .ocl-r-top { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 6px 10px;
  background: var(--bg); border-bottom: 1px solid var(--bg1); font: 14px/1.2 var(--ocl-font-ui, system-ui, sans-serif);
  transition: transform .2s; }
${R} .ocl-r-top.ocl-hide { transform: translateY(-110%); }
${R} .ocl-r-top .ocl-r-site { color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
${R} button.ocl-b { all: unset; box-sizing: border-box; cursor: pointer; color: var(--fg); background: transparent; border-radius: var(--ocl-radius-sm, 6px);
  min-width: 34px; height: 34px; padding: 0 8px; display: inline-flex; align-items: center; justify-content: center;
  font: 14px/1 var(--ocl-font-ui, system-ui, sans-serif); white-space: nowrap; }
${R} button.ocl-b:hover, ${R} button.ocl-b:focus-visible { background: var(--bg1); }
${R} button.ocl-b.ocl-on { color: var(--accent); }
${R} button.ocl-b.ocl-accent { background: var(--accent); color: var(--on-accent); font-weight: 600; }
${R} .ocl-r-panel { position: absolute; right: 10px; top: 48px; z-index: 3; width: min(320px, calc(100vw - 20px)); padding: 12px;
  background: var(--bg0); color: var(--fg); border: 1px solid var(--bg2); border-radius: var(--ocl-radius-lg, 10px); box-shadow: 0 8px 28px rgba(0,0,0,.35);
  font: 14px/1.3 var(--ocl-font-ui, system-ui, sans-serif); }
${R} .ocl-r-panel[hidden] { display: none; }
${R} .ocl-r-panel .ocl-row { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
${R} .ocl-r-panel .ocl-row > span:first-child { width: 86px; color: var(--dim); }
${R} .ocl-r-panel .ocl-val { min-width: 44px; text-align: center; }
${R} .ocl-r-panel button.ocl-b { background: var(--bg1); }
${R} .ocl-r-panel button.ocl-b.ocl-on { background: var(--accent); color: var(--on-accent); }
${R} .ocl-r-panel .ocl-keys { color: var(--dim); font-size: 12px; margin-top: 8px; line-height: 1.5; }
${R} .ocl-r-panel kbd { color: var(--accent); font: 600 12px var(--ocl-font-mono, ui-monospace, monospace); }
${R} .ocl-r-scrim { position: fixed; left: 0; right: 0; top: 0; bottom: 0; z-index: 3; background: rgba(0,0,0,.45); }
${R} .ocl-r-scrim[hidden] { display: none; }
${R} .ocl-r-sheet { position: absolute; right: 10px; top: 48px; z-index: 4; width: min(360px, calc(100vw - 20px)); padding: 12px;
  background: var(--bg0); color: var(--fg); border: 1px solid var(--bg2); border-radius: var(--ocl-radius-lg, 10px); box-shadow: 0 8px 28px rgba(0,0,0,.35);
  font: 14px/1.3 var(--ocl-font-ui, system-ui, sans-serif); }
${R} .ocl-r-sheet[hidden], ${R} .ocl-r-sheet [hidden] { display: none !important; }
${R} .ocl-r-sheet .ocl-lbl { display: block; margin: 8px 0 4px; color: var(--dim); font-size: 12px; text-transform: uppercase; letter-spacing: .05em; }
${R} .ocl-r-sheet select.ocl-sel, ${R} .ocl-r-sheet .ocl-chip { display: block; width: 100%; min-height: 40px; padding: 0 10px; color: var(--fg); background: var(--bg1);
  border: 1px solid var(--bg2); border-radius: var(--ocl-radius-sm, 6px); font: 15px/1.2 var(--ocl-font-ui, system-ui, sans-serif); }
${R} .ocl-r-sheet .ocl-chip { display: flex; align-items: center; }
${R} .ocl-r-sheet .ocl-hint { margin: 6px 0 0; color: var(--dim); font-size: 12.5px; line-height: 1.4; }
${R} .ocl-r-sheet .ocl-dl { margin-top: 6px; }
${R} .ocl-r-sheet .ocl-dl button.ocl-b { height: 40px; font-size: 14px; }
${R} .ocl-r-sheet .ocl-hint.ocl-warn { color: var(--orange); }
${R} .ocl-r-sheet .ocl-acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
${R} .ocl-r-sheet .ocl-acts button.ocl-b { flex: 1 1 120px; background: var(--bg1); border: 1px solid var(--bg2); height: 44px; }
${R} .ocl-r-sheet .ocl-acts button.ocl-b.ocl-accent { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
${R} .ocl-r-sheet .ocl-acts button.ocl-b.ocl-on { color: var(--accent); border-color: var(--accent); }
${R} .ocl-r-sheet .ocl-acts button[hidden] { display: none; }
${R} article.ocl-r-article { display: block; margin: 0 auto; padding: 28px 20px 0; max-width: calc(var(--ocl-width) * 1ch + 40px); }
${R} .ocl-r-head { margin: 0 0 1.6em; padding-bottom: 1em; border-bottom: 1px solid var(--bg1); }
${R} .ocl-r-head .ocl-r-kicker { color: var(--dim); font: 13px/1.4 var(--ocl-font-ui, system-ui, sans-serif); text-transform: uppercase; letter-spacing: .05em; }
${R} .ocl-r-head h1 { font-size: 1.9em; line-height: 1.2; margin: .3em 0 .25em; color: var(--yellow); font-weight: 700; }
${R} .ocl-r-head .ocl-r-byline { color: var(--dim); font-size: .85em; }
${R} .ocl-r-body { display: block; overflow-wrap: break-word; hyphens: auto; }
${R} .ocl-r-body * { max-width: 100%; }
${R} .ocl-r-body p, ${R} .ocl-r-body ul, ${R} .ocl-r-body ol, ${R} .ocl-r-body dl, ${R} .ocl-r-body pre,
${R} .ocl-r-body blockquote, ${R} .ocl-r-body figure, ${R} .ocl-r-body table { margin: 0 0 1em; }
${R} .ocl-r-body h1, ${R} .ocl-r-body h2, ${R} .ocl-r-body h3, ${R} .ocl-r-body h4, ${R} .ocl-r-body h5, ${R} .ocl-r-body h6 {
  line-height: 1.25; margin: 1.5em 0 .5em; font-weight: 700; color: var(--orange); }
${R} .ocl-r-body h1 { font-size: 1.5em; } ${R} .ocl-r-body h2 { font-size: 1.32em; } ${R} .ocl-r-body h3 { font-size: 1.15em; color: var(--yellow); }
${R} .ocl-r-body h4, ${R} .ocl-r-body h5, ${R} .ocl-r-body h6 { font-size: 1em; color: var(--aqua); }
${R} .ocl-r-body a { color: var(--blue); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; }
${R} .ocl-r-body a:visited { color: var(--purple); }
${R} .ocl-r-body img, ${R} .ocl-r-body video, ${R} .ocl-r-body svg { height: auto; display: block; margin: .4em auto; border-radius: var(--ocl-radius-sm, 4px); }
${R} .ocl-r-body figcaption { color: var(--dim); font-size: .85em; text-align: center; }
${R} .ocl-r-body blockquote { border-left: 3px solid var(--bg2); padding: .1em 0 .1em 1em; color: var(--fg2); font-style: italic; margin-left: 0; }
${R} .ocl-r-body pre, ${R} .ocl-r-body code, ${R} .ocl-r-body kbd, ${R} .ocl-r-body samp { font-family: var(--ocl-font-mono, ${FONTS.mono}); font-size: .86em; }
${R} .ocl-r-body pre { background: var(--bg0); padding: .8em 1em; border-radius: var(--ocl-radius-sm, 6px); overflow-x: auto; white-space: pre; line-height: 1.45; }
${R} .ocl-r-body :not(pre) > code { background: var(--bg1); padding: .08em .3em; border-radius: var(--ocl-radius-sm, 4px); }
${R} .ocl-r-body table { border-collapse: collapse; display: block; overflow-x: auto; font-size: .9em; }
${R} .ocl-r-body th, ${R} .ocl-r-body td { border: 1px solid var(--bg2); padding: .3em .6em; }
${R} .ocl-r-body hr { border: 0; border-top: 1px solid var(--bg2); margin: 2em 0; }
${R} .ocl-r-body ul, ${R} .ocl-r-body ol { padding-left: 1.4em; }
${R} .ocl-r-body li { margin: .25em 0; }
${R} .ocl-r-body sup, ${R} .ocl-r-body sub { line-height: 0; }
${R} .ocl-r-body [data-ocl-blk] { transition: opacity .25s; }
${R} .ocl-r-body.ocl-focus [data-ocl-blk]:not(.ocl-cur) { opacity: .4; }
${R} .ocl-r-body.ocl-focus .ocl-cur { opacity: 1; }
${R} .ocl-r-foot { margin: 3em 0 0; padding-top: 1em; border-top: 1px solid var(--bg1); color: var(--dim);
  font: 13px/1.5 var(--ocl-font-ui, system-ui, sans-serif); }
${R} .ocl-r-foot a { color: var(--blue); }
${R} mark.org-clipper-hl { --c: var(--ocl-hl-yellow, #fabd2f); --f: var(--ocl-hl-yellow-bg, rgba(250,189,47,.42));
  color: inherit; background: var(--f); border-radius: 2px; padding: 0 1px; cursor: pointer; font: inherit;
  text-decoration-line: var(--ocl-hl-line, none); text-decoration-color: var(--c); text-decoration-thickness: var(--ocl-hl-line-w, 2px);
  text-underline-offset: 3px; text-decoration-skip-ink: none; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
${R} mark.org-clipper-hl[data-ocl-color=yellow] { --c: var(--ocl-hl-yellow, #fabd2f); --f: var(--ocl-hl-yellow-bg, rgba(250,189,47,.42)); }
${R} mark.org-clipper-hl[data-ocl-color=orange] { --c: var(--ocl-hl-orange, #fe8019); --f: var(--ocl-hl-orange-bg, rgba(254,128,25,.42)); }
${R} mark.org-clipper-hl[data-ocl-color=green] { --c: var(--ocl-hl-green, #b8bb26); --f: var(--ocl-hl-green-bg, rgba(184,187,38,.42)); }
${R} mark.org-clipper-hl[data-ocl-color=aqua] { --c: var(--ocl-hl-aqua, #8ec07c); --f: var(--ocl-hl-aqua-bg, rgba(142,192,124,.42)); }
${R} mark.org-clipper-hl[data-ocl-color=blue] { --c: var(--ocl-hl-blue, #83a598); --f: var(--ocl-hl-blue-bg, rgba(131,165,152,.42)); }
${R} mark.org-clipper-hl[data-ocl-color=purple], ${R} mark.org-clipper-hl[data-ocl-color=pink] { --c: var(--ocl-hl-purple, #d3869b); --f: var(--ocl-hl-purple-bg, rgba(211,134,155,.42)); }
${R} mark.org-clipper-hl[data-ocl-color=red] { --c: var(--ocl-hl-red, #fb4934); --f: var(--ocl-hl-red-bg, rgba(251,73,52,.42)); }
${R} mark.org-clipper-hl[title]:not([title=""]) { border-bottom: 2px dotted var(--dim); }
${R} ::selection { background: var(--ocl-selection, rgba(131,165,152,.45)); }
@media (max-width: 600px) {
  ${R} article.ocl-r-article { padding: 18px 16px 0; }
  ${R} .ocl-r-top .ocl-wide { display: none; }
}
/* phones and tablets: big targets, and the panels become bottom sheets within thumb reach */
@media (pointer: coarse), (max-width: 600px) {
  ${R} .ocl-r-top { padding: 6px 8px; gap: 2px; }
  ${R} button.ocl-b { min-width: 44px; height: 44px; font-size: 16px; }
  ${R} .ocl-r-panel, ${R} .ocl-r-sheet { position: fixed; left: 0; right: 0; top: auto; bottom: 0; width: auto; max-height: 78vh; overflow-y: auto;
    border-radius: 16px 16px 0 0; border-width: 1px 0 0; padding: 14px 14px calc(18px + env(safe-area-inset-bottom, 0px)); }
  ${R} .ocl-r-panel .ocl-row > span:first-child { width: 72px; }
  ${R} .ocl-r-panel button.ocl-b { min-width: 48px; height: 48px; }
  ${R} .ocl-r-sheet select.ocl-sel, ${R} .ocl-r-sheet .ocl-chip { min-height: 48px; font-size: 16px; }
  ${R} .ocl-r-sheet .ocl-acts button.ocl-b { height: 52px; font-size: 16px; }
}`;

  // ------------------------------------------------------------- extraction
  // '' when Readability is loaded, else why not: the background's scripting/permission error, or a
  // reload hint when messaging throws (this content script belongs to a reloaded extension).
  async function ensureReadability() {
    if (typeof Readability === 'function') return '';
    let r;
    try { r = await chrome.runtime.sendMessage({ type: 'reader:lib' }); }
    catch (e) {
      const m = (e && e.message) || '';
      if (!chrome.runtime || !chrome.runtime.id || /context invalidated/i.test(m)) return 'Extension was reloaded: refresh the page';
      return m || 'could not load Readability';
    }
    if (r && r.ok === false) return r.error || 'could not load Readability';
    return typeof Readability === 'function' ? '' : 'could not load Readability';
  }

  function cleanClone() {
    const doc = document.cloneNode(true);
    doc.querySelectorAll('org-clipper-ui, org-clipper-reader').forEach(n => n.remove());
    doc.querySelectorAll('mark.org-clipper-hl').forEach(m => m.replaceWith(...m.childNodes));
    return doc;
  }

  const abs = (u) => { try { return new URL(u, document.baseURI).href; } catch (_) { return ''; } };
  const safeUrl = (u) => /^(https?:|mailto:|#|\/|\.)/i.test(u) || !/^[a-z][a-z0-9+.-]*:/i.test(u);

  // nothing from the page runs or styles itself in the reader view
  function sanitize(html) {
    const inert = new DOMParser().parseFromString(html || '', 'text/html');
    inert.querySelectorAll(DROP).forEach(n => n.remove());
    for (const el of inert.body.querySelectorAll('*')) {
      for (const a of [...el.attributes]) {
        const n = a.name.toLowerCase();
        if (n.startsWith('on') || n === 'style' || n === 'class' || n === 'srcdoc' || n === 'formaction' || n === 'xmlns:xlink' ||
            n === 'width' && el.tagName !== 'IMG' || n === 'height' && el.tagName !== 'IMG' || n === 'align' || n === 'bgcolor') {
          el.removeAttribute(a.name);
        } else if ((n === 'href' || n === 'src' || n === 'xlink:href' || n === 'poster' || n === 'action') && !safeUrl(a.value.trim())) {
          el.removeAttribute(a.name);
        }
      }
      if (el.tagName === 'IMG') {
        const src = el.getAttribute('src') || '';
        for (const alt of ['data-src', 'data-original', 'data-lazy-src', 'data-url']) {
          const v = el.getAttribute(alt);
          if (v && (!src || src.startsWith('data:'))) { el.setAttribute('src', v); break; }
        }
        if (el.getAttribute('src')) el.setAttribute('src', abs(el.getAttribute('src')));
        el.setAttribute('loading', 'lazy'); el.setAttribute('decoding', 'async');
        el.removeAttribute('width'); el.removeAttribute('height');
      }
      if (el.tagName === 'A' && el.getAttribute('href')) {
        const h = el.getAttribute('href');
        if (!h.startsWith('#')) { el.setAttribute('href', abs(h)); el.setAttribute('rel', 'noopener noreferrer'); }
      }
    }
    return inert.body;
  }

  function parseArticle() {
    let article = null;
    try { article = new Readability(cleanClone(), { charThreshold: 300, keepClasses: false }).parse(); } catch (_) { article = null; }
    if (!article || !article.content || (article.textContent || '').trim().length < 140) {
      const clone = cleanClone();
      const main = clone.querySelector('article, main, [role=main]') || clone.body;
      article = { ...(article || {}), content: main ? main.innerHTML : '', fallback: true };
    }
    return article;
  }

  // ------------------------------------------------------------- build
  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  function btn(label, title, fn, cls = '') {
    const b = mk('button', 'ocl-b ' + cls, label); b.type = 'button'; b.title = title; b.setAttribute('aria-label', title);
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fn(b); });
    return b;
  }

  function build(article) {
    const el = document.createElement(R);
    el.setAttribute('role', 'main');
    el.setAttribute('lang', document.documentElement.lang || '');
    const top = mk('div', 'ocl-r-top');
    let site = article.siteName || location.hostname.replace(/^www\./, '');
    top.append(mk('span', 'ocl-r-site', site));
    top.append(btn('A−', 'Smaller text', () => step('size', -1), 'ocl-wide'), btn('A+', 'Larger text', () => step('size', 1), 'ocl-wide'));
    const focusB = btn('◎', 'Focus dimming', () => toggleFocus()); focusB.dataset.k = 'focus';
    const hlB = btn('✎', 'Highlighter', () => toggleHl()); hlB.dataset.k = 'hl';
    top.append(focusB, hlB);
    top.append(btn('Aa', 'Reader settings', () => { const open = panel.hidden; closeOverlays(); panel.hidden = !open; setScrim(); }));
    const capB = btn('📋', 'Capture options: template and destination', () => toggleSheet()); capB.dataset.k = 'cap';
    top.append(capB);
    const clipB = btn('Clip', 'Clip to Org (active template)', () => clip(false), 'ocl-accent'); clipB.dataset.k = 'clip';
    top.append(clipB);
    top.append(btn('✕', 'Close reader view (Esc)', () => exit()));
    const panel = mk('div', 'ocl-r-panel'); panel.hidden = true;
    const row = (label, ...kids) => { const r = mk('div', 'ocl-row'); r.append(mk('span', '', label), ...kids); return r; };
    const val = (k) => { const v = mk('span', 'ocl-val'); v.dataset.v = k; return v; };
    const choice = (k, opts) => opts.map(([v, l]) => { const b = btn(l, l, () => save({ [k]: v })); b.dataset.choice = k; b.dataset.value = v; return b; });
    panel.append(
      row('Font', ...choice('font', [['serif', 'Serif'], ['sans', 'Sans'], ['mono', 'Mono']])),
      row('Size', btn('−', 'Smaller text', () => step('size', -1)), val('size'), btn('+', 'Larger text', () => step('size', 1))),
      row('Width', btn('−', 'Narrower', () => step('width', -1)), val('width'), btn('+', 'Wider', () => step('width', 1))),
      row('Spacing', btn('−', 'Tighter lines', () => step('lineHeight', -1)), val('lineHeight'), btn('+', 'Looser lines', () => step('lineHeight', 1))),
      row('Theme', ...choice('theme', [['auto', 'Auto'], ['dark', 'Dark'], ['light', 'Light']])),
      row('Focus', ...choice('focus', [[false, 'Off'], [true, 'Dim others']])));
    const kh = mk('div', 'ocl-keys'); kh.dataset.keys = '1';
    panel.append(kh);
    const scrim = mk('div', 'ocl-r-scrim'); scrim.hidden = true;
    scrim.addEventListener('click', (e) => { e.preventDefault(); closeOverlays(); });
    const sh = buildSheet();
    const art = mk('article', 'ocl-r-article');
    const head = mk('header', 'ocl-r-head');
    head.append(mk('div', 'ocl-r-kicker', site));
    head.append(mk('h1', '', article.title || document.title || ''));
    const by = [article.byline, article.publishedTime && String(article.publishedTime).slice(0, 10),
      article.length ? Math.max(1, Math.round((article.textContent || '').split(/\s+/).length / 230)) + ' min read' : ''].filter(Boolean).join(' · ');
    if (by) head.append(mk('div', 'ocl-r-byline', by));
    const body = mk('div', 'ocl-r-body');
    body.append(...[...sanitize(article.content).childNodes].map(n => document.importNode(n, true)));
    const foot = mk('div', 'ocl-r-foot');
    const a = mk('a', '', location.href); a.href = location.href;
    foot.append('Source: ', a, article.fallback ? ' · (no article found: showing the main content)' : '');
    art.append(head, body, foot);
    el.append(top, scrim, panel, sh, art);
    return { el, body, top, panel, sheet: sh, scrim };
  }

  // ------------------------------------------------------------- capture sheet (0.10)
  // template, destination and the clip buttons. A bottom sheet on phones, a dropdown on desktop.
  // The choices are remembered: the template in settings.readerTemplate, the destination in settings.localWriter.
  let sheetEl = null, scrimEl = null, cap = null, selAtOpen = false;
  function buildSheet() {
    const s = mk('div', 'ocl-r-sheet'); s.hidden = true; s.setAttribute('role', 'dialog'); s.setAttribute('aria-label', 'Capture');
    const tpl = mk('select', 'ocl-sel'); tpl.dataset.k = 'tpl'; tpl.setAttribute('aria-label', 'Capture template');
    tpl.addEventListener('change', async () => {
      const r = await bg('capture_template', tpl.value);
      if (r && r.ok) { if (cap) cap.active = tpl.value; toastMsg(r.text || 'Template set'); paintSheet(); } else toastMsg((r && r.error) || 'Could not set the template', 'err');
    });
    const dest = mk('select', 'ocl-sel'); dest.dataset.k = 'dest'; dest.setAttribute('aria-label', 'Where clips are saved');
    dest.addEventListener('change', async () => {
      const r = await bg('capture_writer', dest.value);
      if (!(r && r.ok)) toastMsg((r && r.error) || 'Could not change the destination', 'err');
      await refreshCapture();
    });
    const chip = mk('div', 'ocl-chip'); chip.dataset.k = 'destchip';
    const hint = mk('div', 'ocl-hint'); hint.dataset.k = 'hint';
    // Downloads writer: the subfolder is the one thing to steer clips with (Firefox has no folder picker)
    const dl = mk('div', 'ocl-acts ocl-dl'); dl.dataset.k = 'dlrow';
    const chgB = btn('Change folder…', 'Change the Downloads subfolder in Options', () => { try { chrome.runtime.sendMessage({ type: 'options', hash: 'localDownloadsDir' }, () => void chrome.runtime.lastError); } catch (_) { /* reloaded */ } }); chgB.dataset.k = 'dlchange';
    const cpB = btn('Copy path', 'Copy the path to paste into Syncthing', async () => { const p = (cap && cap.dest && cap.dest.path) || ''; if (p) toastMsg((await copyText(p)) ? 'Copied ' + p : 'Could not copy: ' + p, ''); }); cpB.dataset.k = 'dlcopy';
    dl.append(chgB, cpB);
    const acts = mk('div', 'ocl-acts');
    const hlB = btn('✎ Highlighter', 'Highlighter on/off', () => toggleHl()); hlB.dataset.k = 'hl';
    const selB = btn('Clip selection', 'Clip only the selected text', () => { closeOverlays(); clip(true); }); selB.dataset.k = 'clipsel'; selB.hidden = true;
    const shareB = btn('Share to app', 'Send the clip as Org text to another app (Bloom, Orgro, Syncthing-based notes apps…)', () => shareClip()); shareB.dataset.k = 'share'; shareB.hidden = !touch();
    const pageB = btn('Clip page', 'Clip the page with this template', () => { closeOverlays(); clip(false); }, 'ocl-accent'); pageB.dataset.k = 'clippage';
    const closeB = btn('Close reader', 'Close reader view', () => { closeOverlays(); exit(); });
    acts.append(hlB, selB, shareB, pageB, closeB);
    const l1 = mk('label', 'ocl-lbl', 'Template'), l2 = mk('label', 'ocl-lbl', 'Save to');
    s.append(l1, tpl, l2, dest, chip, hint, dl, acts);
    sheetEl = s;
    return s;
  }
  function setScrim() {
    if (!host) return;
    const sc = host.querySelector('.ocl-r-scrim');
    const open = !host.querySelector('.ocl-r-panel').hidden || !sheetEl.hidden;
    if (sc) sc.hidden = !open;
    updateFab();
  }
  function closeOverlays() {
    if (!host) return;
    host.querySelector('.ocl-r-panel').hidden = true;
    if (sheetEl) sheetEl.hidden = true;
    setScrim();
  }
  function overlaysOpen() { return !!(host && (!host.querySelector('.ocl-r-panel').hidden || (sheetEl && !sheetEl.hidden))); }
  function toggleSheet() {
    if (!sheetEl) return;
    const open = sheetEl.hidden;
    closeOverlays();
    if (!open) return;
    const sel = window.getSelection();
    selAtOpen = !!(sel && !sel.isCollapsed && sel.toString().trim());
    sheetEl.hidden = false;
    paintSheet();
    setScrim();
    refreshCapture();
  }
  async function refreshCapture() {
    const r = await bg('capture_state');
    cap = r && r.ok ? r : { ok: false, error: (r && r.error) || 'no answer', templates: [] };
    paintSheet();
  }
  // Share to app: the clip as Org text (page URL first, so Bloom's %shared_url gets it) through the Android share sheet.
  // The background builds the text; navigator.share needs the tap's user activation, so it follows right away.
  // No share sheet (or it fails): the text goes to the clipboard instead.
  async function shareClip() {
    const r = await bg('share_text');
    if (!r || !r.ok) { toastMsg((r && r.error) || 'Could not build the clip', 'err'); return; }
    closeOverlays();
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title: r.title, text: r.text }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; /* closed the sheet: nothing more to do */ }
    }
    toastMsg((await copyText(r.text)) ? 'Sharing is not available here: the clip was copied to the clipboard' : 'Could not share or copy the clip', '');
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (_) { /* not a secure page: the old way */ }
    try {
      const ta = mk('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0';
      (host || document.body).appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); return !!ok;
    } catch (_) { return false; }
  }
  function destHint(d) {
    if (!d) return { text: '', warn: false };
    if (d.kind === 'server') return { text: d.hint, warn: false };
    if (d.kind === 'folder') {
      if (d.issue === 'missing') return { text: `The folder “${d.folder}” is gone or not reachable: choose it again in Options. Clips wait in the queue meanwhile.`, warn: true };
      if (d.issue === 'lost' || d.permission !== 'granted') return { text: `The browser needs a tap to allow “${d.folder}” (Options → Local). Clips wait in the queue until then.`, warn: true };
      return { text: `Clips are written into “${d.folder}”.`, warn: false };
    }
    return { text: d.hint, warn: false };
  }
  function paintSheet() {
    if (!sheetEl) return;
    const q = (k) => sheetEl.querySelector(`[data-k=${k}]`);
    const tpl = q('tpl'), dest = q('dest'), chip = q('destchip'), hint = q('hint');
    const c = cap || { templates: [] };
    tpl.replaceChildren(...(c.templates || []).map(t => { const o = mk('option', '', t.label); o.value = t.key; return o; }));
    if (c.active) tpl.value = c.active;
    tpl.disabled = !(c.templates && c.templates.length);
    if (!c.ok && c.error) { hint.textContent = c.error; hint.classList.add('ocl-warn'); }
    const d = c.dest;
    const opts = [];
    if (d && d.kind !== 'server') {
      opts.push(['downloads', `Downloads/${d.downloadsDir || 'org-clips'}`]);   // the subfolder from Options (Downloads subfolder)
      if (d.canFolder) opts.push(['auto', `Folder “${d.folder || '…'}”`]);
    }
    dest.replaceChildren(...opts.map(([v, l]) => { const o = mk('option', '', l); o.value = v; return o; }));
    if (d) dest.value = d.kind === 'folder' ? 'auto' : 'downloads';
    const choice = opts.length > 1;
    dest.hidden = !choice;
    chip.hidden = choice;
    chip.textContent = d ? (d.kind === 'server' ? 'Emacs (server)' : '⬇ Downloads/' + (d.downloadsDir || 'org-clips')) : '…';
    if (c.ok !== false) { const h = destHint(d); hint.textContent = h.text; hint.classList.toggle('ocl-warn', h.warn); }
    q('dlrow').hidden = !(d && d.kind === 'downloads');
    q('clipsel').hidden = !selAtOpen;
    const hb = q('hl'); if (hb) hb.classList.toggle('ocl-on', !!(HL() && HL().isOn()));
    const act = (c.templates || []).find(t => t.key === c.active);
    const cb = host && host.querySelector('.ocl-r-top [data-k=clip]');
    if (cb && act) cb.title = `Clip to Org with ${act.label}`;
  }

  function step(k, dir) {
    const d = { size: 1, width: 4, lineHeight: 0.05 }[k];
    let v = +(settings[k] + dir * d).toFixed(2);
    v = { size: Math.max(12, Math.min(40, v)), width: Math.max(30, Math.min(120, v)), lineHeight: Math.max(1.1, Math.min(2.4, v)) }[k];
    save({ [k]: v });
  }

  function paintSettings() {
    if (!host) return;
    host.style.setProperty('--ocl-font', FONTS[settings.font]);
    host.style.setProperty('--ocl-size', settings.size + 'px');
    host.style.setProperty('--ocl-width', String(settings.width));
    host.style.setProperty('--ocl-lh', String(settings.lineHeight));
    const res = resolved();
    OclTheme.apply(host, res);     // custom properties of the reader's theme (colours, marks, shape)
    const de = document.documentElement;
    de.style.setProperty('--ocl-r-bg', res.vars['--bg']); de.style.setProperty('--ocl-r-scheme', res.mode);
    if (styleEl) styleEl.textContent = CSS + OclTheme.sanitizeCss(res.css, 'reader').css;
    paintTouch();
    host.querySelectorAll('[data-v]').forEach(v => { v.textContent = v.dataset.v === 'lineHeight' ? settings.lineHeight.toFixed(2) : String(settings[v.dataset.v]); });
    host.querySelectorAll('[data-choice]').forEach(b => b.classList.toggle('ocl-on', String(settings[b.dataset.choice]) === b.dataset.value));
    const fb = host.querySelector('[data-k=focus]'); if (fb) fb.classList.toggle('ocl-on', settings.focus);
    host.querySelectorAll('[data-k=hl]').forEach(hb => hb.classList.toggle('ocl-on', !!(HL() && HL().isOn())));
    const kh = host.querySelector('[data-keys]');
    if (kh) {
      kh.replaceChildren();
      const pairs = [['Esc', 'close'], ...Object.entries(keys).map(([a, k]) => [k, a.replace('_', ' ')])];
      pairs.forEach(([k, l], i) => { if (i) kh.append(' · '); kh.append(mk('kbd', '', k), ' ' + l); });
    }
    bodyEl.classList.toggle('ocl-focus', settings.focus);
    if (settings.focus) updateCurrent();
  }

  // ------------------------------------------------------------- focus / blocks
  function indexBlocks() {
    blocks = [...bodyEl.querySelectorAll(BLOCK_SEL)].filter(b => !b.querySelector(BLOCK_SEL) && b.textContent.trim());
    // keep images/figures readable too
    bodyEl.querySelectorAll('[data-ocl-blk]').forEach(b => b.removeAttribute('data-ocl-blk'));
    blocks.forEach((b, i) => { b.dataset.oclBlk = String(i); });
  }

  function currentAt(y) {
    let lo = 0, hi = blocks.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (blocks[mid].getBoundingClientRect().top <= y) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function setCurrent(i) {
    if (i === cur && blocks[i] && blocks[i].classList.contains('ocl-cur')) return;
    if (blocks[cur]) blocks[cur].classList.remove('ocl-cur');
    cur = i;
    if (blocks[cur]) blocks[cur].classList.add('ocl-cur');
  }

  function updateCurrent() {
    if (!blocks.length) return;
    setCurrent(currentAt(window.innerHeight * 0.38));
  }

  function moveBlock(dir) {
    if (!blocks.length) return;
    if (cur < 0) updateCurrent();
    const i = Math.max(0, Math.min(blocks.length - 1, cur + dir));
    setCurrent(i);
    const r = blocks[i].getBoundingClientRect();
    window.scrollBy({ top: r.top - window.innerHeight * 0.3, behavior: 'smooth' });
    jumping = Date.now();
  }
  let jumping = 0, lastY = 0;

  function onScroll() {
    if (!on || scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (Date.now() - jumping > 700) updateCurrent();
      // phones: hide the top bar while scrolling down
      const y = window.scrollY;
      if (host) host.querySelector('.ocl-r-top').classList.toggle('ocl-hide', touch() && y > lastY + 4 && y > 120);
      lastY = y;
    });
  }

  function toggleFocus() { save({ focus: !settings.focus }); toastMsg(settings.focus ? 'Focus dimming on' : 'Focus dimming off'); }
  function toggleHl() {
    const hl = HL(); if (!hl) return;
    hl.setMode(!hl.isOn());
    toastMsg(hl.isOn() ? (touch() ? 'Highlighter on: select text, then tap a colour' : 'Highlighter on: select text to highlight · 1-6 colour · Esc off') : 'Highlighter off');
    paintSettings();
  }
  function toastMsg(t, kind) { if (HL()) HL().toast(t, kind || ''); }

  function bg(action, arg) {
    return new Promise(res => {
      try { chrome.runtime.sendMessage({ type: 'leader', action, arg }, r => res(r || { ok: false, error: 'no answer' })); }
      catch (_) { res({ ok: false, error: 'Extension was reloaded: refresh the page' }); }
    });
  }
  async function clip(selection) {
    const act = selection ? 'clip_selection' : 'clip';
    const r = await bg(act);
    // the template asks something first: a full-width form on a phone (only when a required field has no default)
    if (r && r.needs_fields && HL() && HL().openFields) { HL().openFields(r, act, { form: touch() }); return; }
    if (r && !r.ok && !r.queued && r.error && !/Clip failed/.test(r.error)) toastMsg(r.error, 'err');   // queued: already toasted
  }

  // ------------------------------------------------------------- page styles
  function disableSheets() {
    const list = [];
    for (const sh of [...document.styleSheets]) {
      if (sh.ownerNode === styleEl) continue;
      list.push([sh, sh.disabled]);
      try { sh.disabled = true; } catch (_) { /* cross-origin: still disableable */ }
    }
    let adopted = null;
    try { adopted = document.adoptedStyleSheets; document.adoptedStyleSheets = []; } catch (_) { adopted = null; }
    return { list, adopted };
  }

  function watchSheets() {
    // stylesheets the page adds while reader view is open
    sheetObserver = new MutationObserver(muts => {
      for (const m of muts) for (const n of m.addedNodes) {
        if (n === styleEl || !(n.nodeName === 'STYLE' || (n.nodeName === 'LINK' && /stylesheet/i.test(n.rel || '')))) continue;
        const off = () => { if (n.sheet && on) { saved.sheets.list.push([n.sheet, false]); n.sheet.disabled = true; } };
        off(); n.addEventListener('load', off, { once: true });
      }
    });
    sheetObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  // ------------------------------------------------------------- open / close
  async function enter() {
    if (on) return true;
    const libErr = await ensureReadability();
    if (libErr) { toastMsg('Reader view: ' + libErr, 'err'); return false; }
    const article = parseArticle();
    if (!article.content) { toastMsg('No readable content on this page', 'err'); return false; }
    info = { title: article.title || '', byline: article.byline || '', excerpt: article.excerpt || '', siteName: article.siteName || '',
      publishedTime: article.publishedTime || '', fallback: !!article.fallback };
    const hl = HL();
    if (hl && hl.editorOpen && hl.editorOpen()) { /* leave it, it is in the UI layer */ }
    styleEl = document.createElement('style');
    styleEl.dataset.oclReader = '1';
    styleEl.textContent = CSS;
    saved = { x: window.scrollX, y: window.scrollY, title: document.title };
    (document.head || document.documentElement).appendChild(styleEl);
    saved.sheets = disableSheets();
    const b = build(article);
    host = b.el; bodyEl = b.body;
    (document.body || document.documentElement).appendChild(host);
    document.documentElement.classList.add('ocl-reader-on');
    on = true;
    paintSettings();
    watchSheets();
    window.scrollTo(0, 0);
    indexBlocks();
    cur = -1; updateCurrent();
    if (hl) hl.setRoot(bodyEl);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    updateFab();
    refreshCapture();      // makes the remembered template this tab's active one
    return true;
  }

  function exit() {
    if (!on) return;
    on = false;
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    if (sheetObserver) { sheetObserver.disconnect(); sheetObserver = null; }
    if (host) host.remove();
    host = null; bodyEl = null; blocks = []; cur = -1; sheetEl = null; cap = null;
    // highlights made in reader view: anchor them on the page
    if (HL()) HL().setRoot(null);
    for (const [sh, was] of saved.sheets.list) { try { sh.disabled = was; } catch (_) { /* gone */ } }
    if (saved.sheets.adopted) { try { document.adoptedStyleSheets = saved.sheets.adopted; } catch (_) { /* ignore */ } }
    if (styleEl) styleEl.remove();
    styleEl = null;
    document.documentElement.classList.remove('ocl-reader-on');
    document.documentElement.style.removeProperty('--ocl-r-bg'); document.documentElement.style.removeProperty('--ocl-r-scheme');
    paintTouch();
    window.scrollTo(saved.x, saved.y);
    hideToolbar();
    updateFab();
  }

  async function toggle() { if (on) { exit(); return false; } return enter(); }

  // ------------------------------------------------------------- keys
  const typing = (el) => {
    for (let n = el; n; n = n.parentNode || n.host) {
      if (n.nodeType !== 1) continue;
      if (n.isContentEditable) return true;
      const t = n.tagName.toLowerCase();
      if (t === 'textarea' || t === 'select' || (t === 'input' && !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(n.type || ''))) return true;
    }
    return false;
  };

  window.addEventListener('keydown', (e) => {
    if (!on || !e.isTrusted || e.defaultPrevented) return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (typing(e.target) || typing(document.activeElement)) return;
    const hl = HL();
    if (hl && hl.editorOpen && hl.editorOpen()) return;
    let act = null;
    if (e.key === 'Escape') act = overlaysOpen() ? 'panel' : 'close';
    else act = Object.keys(keys).find(a => keys[a] === e.key) || (e.key === '=' && keys.bigger === '+' ? 'bigger' : null);
    if (!act) return;
    if (act === 'highlighter' && hl && hl.isOn()) return; // the highlighter's own key handles it
    e.preventDefault(); e.stopImmediatePropagation();
    switch (act) {
      case 'panel': closeOverlays(); break;
      case 'close': exit(); break;
      case 'bigger': step('size', 1); break;
      case 'smaller': step('size', -1); break;
      case 'wider': step('width', 1); break;
      case 'narrower': step('width', -1); break;
      case 'focus': toggleFocus(); break;
      case 'next_block': moveBlock(1); break;
      case 'prev_block': moveBlock(-1); break;
      case 'font': save({ font: { serif: 'sans', sans: 'mono', mono: 'serif' }[settings.font] }); toastMsg('Font: ' + settings.font); break;
      case 'theme': save({ theme: themeName() === 'dark' ? 'light' : 'dark' }); break;
      case 'highlighter': toggleHl(); break;
      case 'clip': clip(!!(window.getSelection() && !window.getSelection().isCollapsed)); break;
    }
  }, true);

  // ------------------------------------------------------------- touch UI
  // floating reader button + a bottom toolbar while text is selected
  let fabHost = null, fab = null, tb = null, qchip = null;
  let queueInfo = { total: 0, failed: 0 };

  // custom properties come from OclTheme (paintTouch); the fallbacks are Gruvbox
  const TOUCH_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font: 15px/1.2 var(--ocl-font-ui, system-ui, sans-serif); -webkit-tap-highlight-color: transparent; }
    .fab { position: fixed; right: var(--fab-r, 16px); bottom: calc(var(--fab-b, 18px) + env(safe-area-inset-bottom, 0px)); z-index: 2147483646; width: 56px; height: 56px;
      border-radius: 50%; border: 0; background: var(--accent, #fabd2f); color: var(--on-accent, #282828); font-size: 24px; box-shadow: 0 6px 18px rgba(0,0,0,.4);
      display: flex; align-items: center; justify-content: center; cursor: pointer; touch-action: none; user-select: none; -webkit-user-select: none; }
    .fab.big { width: 64px; height: 64px; font-size: 28px; }
    .fab, .tb, .qchip { pointer-events: auto; }
    .fab[hidden], .tb[hidden], .qchip[hidden] { display: none; }
    .qchip { position: fixed; right: var(--fab-r, 16px); bottom: calc(var(--fab-b, 18px) + 64px + 10px + env(safe-area-inset-bottom, 0px)); z-index: 2147483646;
      min-width: 44px; min-height: 44px; padding: 0 14px; border-radius: 22px; border: 1px solid var(--accent, #fabd2f); background: var(--bg, #282828); color: var(--accent, #fabd2f);
      font-weight: 600; box-shadow: 0 4px 14px rgba(0,0,0,.4); cursor: pointer; touch-action: manipulation; }
    .qchip.bad { border-color: var(--red, #fb4934); color: var(--red, #fb4934); }
    .fab.on { background: var(--bg1, #3c3836); color: var(--accent, #fabd2f); }
    .tb { position: fixed; left: 8px; right: 8px; bottom: calc(8px + env(safe-area-inset-bottom, 0px)); z-index: 2147483647;
      display: flex; flex-wrap: wrap; gap: calc(6px * var(--ocl-space, 1)); align-items: center; justify-content: center; padding: calc(8px * var(--ocl-space, 1));
      background: var(--bg, #282828); color: var(--fg, #ebdbb2); border: 1px solid var(--accent, #fabd2f); border-radius: var(--ocl-radius-lg, 14px); box-shadow: 0 8px 26px rgba(0,0,0,.45); }
    .tb button { min-width: 44px; min-height: 44px; border-radius: var(--ocl-radius, 10px); border: 0; background: var(--bg1, #3c3836); color: var(--fg, #ebdbb2); padding: 0 12px;
      cursor: pointer; touch-action: manipulation; }
    .tb button.sw { width: 44px; padding: 0; border-radius: 50%; border: 3px solid transparent; }
    .tb button.sw.on { border-color: var(--fg, #ebdbb2); }
    .tb button.sw[data-c=yellow] { background: var(--ocl-hl-yellow, #fabd2f); } .tb button.sw[data-c=orange] { background: var(--ocl-hl-orange, #fe8019); }
    .tb button.sw[data-c=green] { background: var(--ocl-hl-green, #b8bb26); } .tb button.sw[data-c=aqua] { background: var(--ocl-hl-aqua, #8ec07c); }
    .tb button.sw[data-c=blue] { background: var(--ocl-hl-blue, #83a598); } .tb button.sw[data-c=purple] { background: var(--ocl-hl-purple, #d3869b); }
    .tb button.go { background: var(--accent, #fabd2f); color: var(--on-accent, #282828); font-weight: 600; }`;

  // the touch UI follows the reader's theme while reading, the page theme otherwise
  let touchCustom = null;
  function paintTouch() {
    if (!fabHost || typeof OclTheme === 'undefined') return;
    const res = OclTheme.resolve(on ? { ...raw, reader: { ...(raw.reader || {}), theme: settings.theme } } : raw, on ? 'reader' : 'page', prefersLight());
    OclTheme.apply(fabHost, res);
    if (touchCustom) touchCustom.textContent = OclTheme.sanitizeCss(res.css, 'shadow').css;
  }
  try { matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { paintTouch(); if (on) paintSettings(); }); } catch (_) { /* old browser */ }

  function ensureTouchUI() {
    if (fabHost) return;
    fabHost = document.createElement('org-clipper-ui');
    fabHost.dataset.part = 'touch';
    const root = fabHost.attachShadow({ mode: 'closed' });
    const st = document.createElement('style'); st.textContent = TOUCH_CSS; touchCustom = document.createElement('style'); root.append(st, touchCustom);
    paintTouch();
    fab = document.createElement('button'); fab.className = 'fab'; fab.hidden = true; fab.textContent = '📖';
    fab.title = 'Reader view'; fab.setAttribute('aria-label', 'Reader view');
    fab.classList.toggle('big', touch());
    fab.addEventListener('click', (e) => {
      e.preventDefault();
      if (Date.now() - dragEnd < 400) return;      // the end of a drag is not a tap
      if (on && touch()) toggleSheet(); else toggle();   // in reader view on a phone the button opens the capture sheet
    });
    setupFabDrag();
    loadFabPos();
    qchip = document.createElement('button'); qchip.className = 'qchip'; qchip.hidden = true;
    qchip.setAttribute('aria-label', 'Clips waiting to be filed');
    qchip.addEventListener('click', (e) => { e.preventDefault(); if (HL() && HL().openQueue) HL().openQueue(); });
    tb = document.createElement('div'); tb.className = 'tb'; tb.hidden = true; tb.setAttribute('role', 'toolbar');
    tb.setAttribute('aria-label', 'Highlight selection');
    for (const c of COLORS) {
      const b = document.createElement('button'); b.className = 'sw'; b.dataset.c = c;
      b.title = 'Highlight ' + c; b.setAttribute('aria-label', 'Highlight ' + c); tb.append(b);
    }
    const mkb = (a, label, cls) => { const b = document.createElement('button'); b.dataset.a = a; b.textContent = label; if (cls) b.className = cls; tb.append(b); return b; };
    mkb('note', '✎ Note'); mkb('tags', 'Tags'); mkb('clip', 'Clip', 'go'); mkb('close', '✕');
    // pointerdown would collapse the selection: act on it before that happens
    tb.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const b = e.target.closest('button'); if (!b) return;
      const hl = HL();
      if (b.dataset.c && hl) { hl.setColor(b.dataset.c); hl.highlightSelection({ color: b.dataset.c }); hideToolbar(); }
      else if (b.dataset.a === 'note' && hl) { hl.highlightSelection({ askNote: true }); hideToolbar(); }
      else if (b.dataset.a === 'tags') { hideToolbar(); if (hl && hl.openTags) hl.openTags(); else if (HL() && HL().openTags) HL().openTags(); }
      else if (b.dataset.a === 'clip') { clip(true); hideToolbar(); }   // 0.5.1 lost this branch
      else if (b.dataset.a === 'close') { const s = window.getSelection(); if (s) s.removeAllRanges(); hideToolbar(); }
    });
    tb.addEventListener('click', e => e.preventDefault());
    root.append(fab, qchip, tb);
    mountFabHost();
  }
  // The button can be dragged anywhere (thumb reach, left-handed use); the spot is remembered per device.
  let fabPos = null, dragEnd = 0;
  function applyFabPos() {
    for (const el of [fab, qchip]) {
      if (!el) continue;
      if (fabPos) { el.style.setProperty('--fab-r', fabPos.r + 'px'); el.style.setProperty('--fab-b', fabPos.b + 'px'); }
      else { el.style.removeProperty('--fab-r'); el.style.removeProperty('--fab-b'); }
    }
  }
  function clampFabPos(r, b) {
    const de = document.documentElement, size = 64;
    return { r: Math.round(Math.max(4, Math.min((de.clientWidth || 360) - size - 4, r))), b: Math.round(Math.max(4, Math.min((de.clientHeight || 640) - size - 4, b))) };
  }
  function loadFabPos() {
    try {
      chrome.storage.local.get('fabPos').then(g => {
        const v = g && g.fabPos;
        if (v && Number.isFinite(v.r) && Number.isFinite(v.b)) { fabPos = clampFabPos(v.r, v.b); applyFabPos(); }
      }).catch(() => {});
    } catch (_) { /* reloaded */ }
  }
  function setupFabDrag() {
    let d = null;
    fab.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      const cs = fab.getBoundingClientRect(), de = document.documentElement;
      d = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, r: de.clientWidth - cs.right, b: de.clientHeight - cs.bottom };
    });
    fab.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 12) return;
      if (!d.moved) { d.moved = true; try { fab.setPointerCapture(d.id); } catch (_) { /* ignore */ } }
      fabPos = clampFabPos(d.r - dx, d.b - dy);
      applyFabPos();
    });
    const end = (e) => {
      if (!d || e.pointerId !== d.id) return;
      const moved = d.moved; d = null;
      if (!moved) return;
      dragEnd = Date.now();
      if (fabPos) { try { chrome.storage.local.set({ fabPos }).catch(() => {}); } catch (_) { /* reloaded */ } }
    };
    fab.addEventListener('pointerup', end);
    fab.addEventListener('pointercancel', end);
  }
  // The host lives directly under <html> (not <body>): page scripts that swap or empty the body, body
  // transforms/filters (which break position:fixed) and `body > *` style rules cannot reach it. A few inline
  // !important declarations beat page stylesheets that try to hide custom elements.
  const HOST_STYLE = [['display', 'block'], ['visibility', 'visible'], ['opacity', '1'], ['position', 'fixed'], ['right', '0'],
    ['bottom', '0'], ['width', '0'], ['height', '0'], ['overflow', 'visible'], ['transform', 'none'], ['filter', 'none'],
    ['clip-path', 'none'], ['contain', 'none'], ['z-index', '2147483647'], ['pointer-events', 'none'], ['margin', '0'], ['padding', '0']];
  function mountFabHost() {
    if (!fabHost) return false;
    const parent = document.documentElement || document.body;
    if (!parent) return false;
    if (fabHost.parentNode !== parent) parent.appendChild(fabHost);
    for (const [k, v] of HOST_STYLE) if (fabHost.style.getPropertyValue(k) !== v || fabHost.style.getPropertyPriority(k) !== 'important') fabHost.style.setProperty(k, v, 'important');
    try { watchHost(); } catch (_) { /* keeper not started yet */ }
    return fabHost.isConnected;
  }
  // Pinch-zoomed Android pages: position:fixed follows the layout viewport, so the button would drift off screen.
  // Pin it to the visible (visual) viewport instead.
  function placeFab() {
    const vv = typeof visualViewport === 'object' && visualViewport;
    for (const el of [fab, qchip]) {
      if (!el) continue;
      if (!vv || !(vv.scale > 1.02)) { if (el.style.transform) el.style.transform = ''; continue; }
      const de = document.documentElement;
      const dx = vv.offsetLeft + vv.width - de.clientWidth, dy = vv.offsetTop + vv.height - de.clientHeight;
      el.style.transformOrigin = 'right bottom';
      el.style.transform = `translate(${dx}px, ${dy}px) scale(${1 / vv.scale})`;
    }
  }

  // fab === 'on': every page, desktop included. fab === 'auto' (the default): every page on touch screens, whether or
  // not it looks like an article (0.10: on a phone the button is the way in). fab === 'off': never.
  function fabWanted() {
    if (settings.fab === 'off') return false;
    if (settings.fab === 'on') return true;
    return touch();
  }

  function updateFab() {
    if (!document.documentElement) return;
    const want = fabWanted();
    if (!want && !fabHost) return;
    ensureTouchUI();
    mountFabHost();
    const sheetOpen = !!(on && host && overlaysOpen());
    fab.hidden = !want || !tb.hidden || sheetOpen;
    fab.classList.toggle('on', on);
    fab.classList.toggle('big', touch());
    const capture = on && touch();
    fab.textContent = capture ? '📋' : on ? '✕' : '📖';
    fab.title = capture ? 'Capture: template, destination, clip' : on ? 'Close reader view' : 'Reader view';
    fab.setAttribute('aria-label', fab.title);
    placeFab();
  }

  // offline queue (0.5): a "⏳ N" chip above the floating button while clips wait; it opens the
  // queue list (retry / discard) in the key-menu panel. Touch screens only (or when the buttons are forced on).
  function updateQueueChip() {
    const touchish = touch() || settings.fab === 'on' || settings.toolbar === 'on';
    if (!document.documentElement || !(touchish && queueInfo.total > 0) && !qchip) return;
    ensureTouchUI();
    const show = touchish && queueInfo.total > 0 && (!tb || tb.hidden);
    qchip.hidden = !show;
    qchip.classList.toggle('bad', queueInfo.failed > 0);
    qchip.textContent = `⏳ ${queueInfo.total}`;
    qchip.title = `${queueInfo.total} clip${queueInfo.total === 1 ? '' : 's'} waiting to be filed: tap to retry or discard`;
  }
  async function readQueue() {
    try {
      const g = await chrome.storage.local.get('queue:index');
      const idx = Array.isArray(g['queue:index']) ? g['queue:index'] : [];
      queueInfo = { total: idx.length, failed: idx.filter(x => x.state === 'failed').length };
      updateQueueChip();
    } catch (_) { /* extension reloaded */ }
  }
  try { chrome.storage.onChanged.addListener(ch => { if (ch['queue:index']) readQueue(); }); } catch (_) { /* reloaded */ }
  let lastKick = 0;
  document.addEventListener('visibilitychange', () => {
    // phones: the background page may have been unloaded; coming back to a tab retries what is due
    if (document.visibilityState !== 'visible' || !touch() || Date.now() - lastKick < 30000) return;
    lastKick = Date.now();
    try { chrome.runtime.sendMessage({ type: 'queue', action: 'kick' }, () => void chrome.runtime.lastError); } catch (_) { /* reloaded */ }
    readQueue();
  });

  function toolbarWanted() {
    if (settings.toolbar === 'off') return false;
    return settings.toolbar === 'on' || touch();
  }

  function showToolbar() {
    ensureTouchUI();
    const hl = HL();
    tb.querySelectorAll('.sw').forEach(b => b.classList.toggle('on', hl && b.dataset.c === hl.color()));
    tb.hidden = false; fab.hidden = true; if (qchip) qchip.hidden = true;
  }
  function hideToolbar() { if (tb) { tb.hidden = true; updateFab(); updateQueueChip(); } }

  let selTimer = 0;
  document.addEventListener('selectionchange', () => {
    if (!toolbarWanted()) return;
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      const s = window.getSelection();
      const text = s && !s.isCollapsed ? s.toString().trim() : '';
      const inside = text && s.rangeCount && (!on || (bodyEl && bodyEl.contains(s.getRangeAt(0).commonAncestorContainer)));
      if (inside) showToolbar(); else hideToolbar();
    }, 220);
  });

  // ------------------------------------------------------------- API
  window.__orgClipperReader = {
    toggle, enter, exit, isOn: () => on,
    article: () => (on ? { ...info } : null),
    body: () => (on ? bodyEl : null),
    keyHelp: () => `in reader view: ${keys.bigger}/${keys.smaller} size · ${keys.wider}/${keys.narrower} width · ${keys.focus} focus · ` +
      `${keys.next_block}/${keys.prev_block} paragraph · ${keys.font} font · ${keys.theme} theme · ${keys.clip} clip · ${keys.close}/Esc close`,
    state: () => ({ on, settings: { ...settings }, keys: { ...keys }, blocks: blocks.length, current: cur,
      fab: !!(fab && !fab.hidden), toolbar: !!(tb && !tb.hidden), queueChip: !!(qchip && !qchip.hidden) }),
    _sanitize: (html) => sanitize(html).innerHTML,
    // test hook: where the touch controls are (they live in a closed shadow root)
    _theme: () => {
      const cs = (e) => getComputedStyle(e);
      const mk = host && host.querySelector('mark.org-clipper-hl');
      return { reader: host ? { id: host.dataset.oclThemeId, mode: host.dataset.theme, bg: cs(host).backgroundColor, fg: cs(host).color, page: cs(document.documentElement).backgroundColor,
          h: (host.querySelector('h1') ? cs(host.querySelector('h1')).color : ''), css: styleEl ? styleEl.textContent.length : 0 } : null,
        mark: mk ? { bg: cs(mk).backgroundColor, line: cs(mk).textDecorationLine } : null,
        touch: fabHost ? { id: fabHost.dataset.oclThemeId, mode: fabHost.dataset.theme, fab: fab ? cs(fab).backgroundColor : '', tb: tb ? cs(tb).backgroundColor : '', radius: tb ? cs(tb).borderTopLeftRadius : '' } : null };
    },
    _fabWanted: () => fabWanted(),
    _share: () => shareClip(),
    _keepFab: () => { keepFab(); return !!(fabHost && fabHost.isConnected); },
    _sheet: () => (sheetEl ? { open: !sheetEl.hidden, templates: [...sheetEl.querySelectorAll('[data-k=tpl] option')].map(o => o.value), template: sheetEl.querySelector('[data-k=tpl]').value,
      dest: sheetEl.querySelector('[data-k=dest]').hidden ? '' : sheetEl.querySelector('[data-k=dest]').value, destText: sheetEl.querySelector('[data-k=destchip]').textContent,
      hint: sheetEl.querySelector('[data-k=hint]').textContent } : null),
    _touchRects: () => ({
      fab: fab && !fab.hidden ? fab.getBoundingClientRect().toJSON() : null,
      queueChip: qchip && !qchip.hidden ? { ...qchip.getBoundingClientRect().toJSON(), text: qchip.textContent } : null,
      toolbar: tb && !tb.hidden ? [...tb.querySelectorAll('button')].map(b => ({ id: b.dataset.c || b.dataset.a, rect: b.getBoundingClientRect().toJSON() })) : [],
    }),
  };

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('ocl:reader')) return false;
    if (msg.type === 'ocl:reader') {
      const want = msg.on === undefined ? !on : !!msg.on;
      (want ? enter() : Promise.resolve(exit())).then(() => reply({ ok: true, on }), e => reply({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === 'ocl:reader-state') { reply({ ok: true, on }); return false; }
    return false;
  });

  // Keep the button there: SPA re-renders, document.write, a page script removing unknown elements, a restore from the
  // back/forward cache, or the tab coming back to the foreground all re-run this. Cheap when nothing is wrong.
  function keepFab() {
    if (settings.fab === 'off' || on) return;
    const want = fabWanted();
    if (want && (!fabHost || !fabHost.isConnected || fabHost.parentNode !== document.documentElement)) updateFab();
    else if (want) { mountFabHost(); if (fab && fab.hidden && tb && tb.hidden) updateFab(); }
  }
  let keepTimer = 0, keepMo = null, watchedHost = null;
  function watchHost() {
    if (!keepMo || !fabHost || watchedHost === fabHost) return;
    watchedHost = fabHost;
    try { keepMo.observe(fabHost, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] }); } catch (_) { /* ignore */ }
  }
  function scheduleKeep() { clearTimeout(keepTimer); keepTimer = setTimeout(keepFab, 150); }
  function startFabKeeper() {
    if (keepMo || typeof MutationObserver !== 'function') return;
    keepMo = new MutationObserver(() => { if (fabHost && !fabHost.isConnected) scheduleKeep(); else if (fabHost) { const st = fabHost.getAttribute('style') || ''; if (!/display:\s*block\s*!important/.test(st)) scheduleKeep(); } });
    try { keepMo.observe(document.documentElement, { childList: true }); } catch (_) { keepMo = null; }
    watchHost();
    setInterval(keepFab, 2500);
    for (const ev of ['pageshow', 'visibilitychange', 'focus', 'popstate', 'hashchange', 'resize', 'orientationchange'])
      window.addEventListener(ev, () => { if (ev === 'visibilitychange' && document.visibilityState !== 'visible') return; scheduleKeep(); placeFab(); }, { passive: true });
    try { visualViewport.addEventListener('resize', placeFab); visualViewport.addEventListener('scroll', placeFab); } catch (_) { /* no visualViewport */ }
  }

  function bootFab() {
    updateFab();
    readQueue();
    startFabKeeper();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(bootFab, 300));
  else setTimeout(bootFab, 300);
})();
