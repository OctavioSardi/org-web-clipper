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
  let on = false, host = null, bodyEl = null, styleEl = null, saved = null, info = null;
  let blocks = [], cur = -1, scrollRaf = 0, sheetObserver = null;
  const touch = () => (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const HL = () => window.__orgClipperHL;

  // ------------------------------------------------------------- settings
  function applySettings(st) {
    st = st || {};
    const r = { ...DEFAULTS, ...(st.reader || {}) };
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
  function save(patch) {
    settings = { ...settings, ...patch };
    paintSettings();
    try {
      chrome.storage.local.get('settings').then(g => {
        const s = (g && g.settings) || {};
        return chrome.storage.local.set({ settings: { ...s, reader: { ...(s.reader || {}), ...patch } } });
      }).catch(() => {});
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
${R} .ocl-r-top { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 4px; padding: 6px 10px;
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
}`;

  // ------------------------------------------------------------- extraction
  async function ensureReadability() {
    if (typeof Readability === 'function') return true;
    try { await chrome.runtime.sendMessage({ type: 'reader:lib' }); } catch (_) { return false; }
    return typeof Readability === 'function';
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
    top.append(btn('Aa', 'Reader settings', () => { panel.hidden = !panel.hidden; }));
    top.append(btn('Clip', 'Clip to Org (active template)', () => clip(false), 'ocl-accent'));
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
    el.append(top, panel, art);
    return { el, body, top, panel };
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
    const hb = host.querySelector('[data-k=hl]'); if (hb) hb.classList.toggle('ocl-on', !!(HL() && HL().isOn()));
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
    if (!(await ensureReadability())) { toastMsg('Reader view: could not load Readability', 'err'); return false; }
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
    return true;
  }

  function exit() {
    if (!on) return;
    on = false;
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    if (sheetObserver) { sheetObserver.disconnect(); sheetObserver = null; }
    if (host) host.remove();
    host = null; bodyEl = null; blocks = []; cur = -1;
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
    if (e.key === 'Escape') act = host && !host.querySelector('.ocl-r-panel').hidden ? 'panel' : 'close';
    else act = Object.keys(keys).find(a => keys[a] === e.key) || (e.key === '=' && keys.bigger === '+' ? 'bigger' : null);
    if (!act) return;
    if (act === 'highlighter' && hl && hl.isOn()) return; // the highlighter's own key handles it
    e.preventDefault(); e.stopImmediatePropagation();
    switch (act) {
      case 'panel': host.querySelector('.ocl-r-panel').hidden = true; break;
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
  let fabHost = null, fab = null, tb = null, qchip = null, readerable = null;
  let queueInfo = { total: 0, failed: 0 };

  // custom properties come from OclTheme (paintTouch); the fallbacks are Gruvbox
  const TOUCH_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font: 15px/1.2 var(--ocl-font-ui, system-ui, sans-serif); -webkit-tap-highlight-color: transparent; }
    .fab { position: fixed; right: 16px; bottom: calc(18px + env(safe-area-inset-bottom, 0px)); z-index: 2147483646; width: 56px; height: 56px;
      border-radius: 50%; border: 0; background: var(--accent, #fabd2f); color: var(--on-accent, #282828); font-size: 24px; box-shadow: 0 6px 18px rgba(0,0,0,.4);
      display: flex; align-items: center; justify-content: center; cursor: pointer; touch-action: manipulation; }
    .fab, .tb, .qchip { pointer-events: auto; }
    .fab[hidden], .tb[hidden], .qchip[hidden] { display: none; }
    .qchip { position: fixed; right: 16px; bottom: calc(18px + 56px + 10px + env(safe-area-inset-bottom, 0px)); z-index: 2147483646;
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
    fab.addEventListener('click', (e) => { e.preventDefault(); toggle(); });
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

  // fab === 'on': every page, desktop included, even when Readability says it is not an article.
  // fab === 'auto': touch screens, and only if the page looks readerable (re-checked as it loads).
  function measureReaderable() {
    try { return typeof isProbablyReaderable === 'function' ? !!isProbablyReaderable(document) : true; } catch (_) { return false; }
  }
  function fabWanted() {
    if (settings.fab === 'off') return false;
    if (settings.fab === 'on') return true;
    if (!touch()) return false;
    if (on) return true;
    if (readerable === null) readerable = measureReaderable();
    return !!readerable;
  }
  // Auto mode cached the first (often empty) snapshot and never looked again, so late-loading
  // articles never got the button. Recheck on load, mutations and a couple of delayed passes.
  let moTimer = 0, mo = null, moUntil = 0;
  function recheckReaderable() {
    if (settings.fab !== 'auto' || !touch()) return;
    const was = readerable;
    readerable = measureReaderable();
    if (was !== readerable) updateFab();
  }
  function startReaderableWatch() {
    if (mo || typeof MutationObserver !== 'function') return;
    moUntil = Date.now() + 15000;
    mo = new MutationObserver(() => {
      if (Date.now() > moUntil || readerable) { try { mo.disconnect(); } catch (_) {} mo = null; return; }
      clearTimeout(moTimer);
      moTimer = setTimeout(recheckReaderable, 400);
    });
    try { mo.observe(document.documentElement || document, { childList: true, subtree: true }); } catch (_) { mo = null; }
  }

  function updateFab() {
    if (!document.documentElement) return;
    const want = fabWanted();
    if (!want && !fabHost) return;
    ensureTouchUI();
    mountFabHost();
    fab.hidden = !want || !tb.hidden;
    fab.classList.toggle('on', on);
    fab.textContent = on ? '✕' : '📖';
    fab.title = on ? 'Close reader view' : 'Reader view';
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
    _keepFab: () => { keepFab(); return !!(fabHost && fabHost.isConnected); },
    _readerable: () => readerable,
    _recheckReaderable: () => { readerable = null; recheckReaderable(); return readerable; },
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
    recheckReaderable();
    startReaderableWatch();
    startFabKeeper();
    setTimeout(recheckReaderable, 1000);
    setTimeout(recheckReaderable, 5000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(bootFab, 300));
  else setTimeout(bootFab, 300);
  window.addEventListener('load', () => setTimeout(recheckReaderable, 200));
  window.addEventListener('pageshow', () => setTimeout(recheckReaderable, 200));
})();
