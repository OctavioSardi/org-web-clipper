// Org Web Clipper: persistent highlighter with per-highlight annotations.
// Highlights are stored per normalized URL in chrome.storage.local and
// re-anchored on load with a text quote (text + prefix + suffix).
(() => {
  if (window.__orgClipperHL) return;

  const COLORS = ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'ORG-CLIPPER-UI', 'ORG-CLIPPER-READER']);
  const CTX = 40;
  const MARK_CLASS = 'org-clipper-hl';

  let highlights = []; // {id,text,display,prefix,suffix,color,note,created,html}
  let mode = false;
  let color = 'yellow';
  let index = null; // cached text index; null when stale
  let ui = null;
  // where highlights live: the page, or the reader view's article (setRoot).
  // Highlights are stored per page either way, so ones made in reader view
  // show up on the page when it closes, and the other way round.
  let root = null;
  const pageKey = keyFor(location.href);
  const scope = () => root || document.body || document.documentElement;
  const markSel = (id) => `mark.${MARK_CLASS}[data-ocl-id="${CSS.escape(id)}"]`;
  const findMark = (id) => scope().querySelector(markSel(id));

  function keyFor(href) {
    try {
      const u = new URL(href);
      u.hash = '';
      for (const k of [...u.searchParams.keys()]) {
        if (/^(utm_|fbclid$|gclid$|mc_|ref_src$|igshid$)/.test(k)) u.searchParams.delete(k);
      }
      return 'hl:' + u.toString();
    } catch (_) { return 'hl:' + href; }
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // ---------------------------------------------------------------- text index
  function acceptNode(n) {
    for (let p = n.parentNode; p && p !== document && p !== root; p = p.parentNode) {
      if (p.nodeType === 1 && SKIP.has(p.nodeName.toUpperCase())) return NodeFilter.FILTER_REJECT;
    }
    return NodeFilter.FILTER_ACCEPT;
  }

  const BLOCKS = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TD', 'TH', 'TR',
    'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'FIGURE',
    'FIGCAPTION', 'DT', 'DD', 'DL', 'TABLE', 'CAPTION', 'BR', 'HR', 'BODY', 'DETAILS', 'SUMMARY']);

  function blockOf(n) {
    for (let p = n.parentNode; p; p = p.parentNode) if (p.nodeType === 1 && BLOCKS.has(p.nodeName.toUpperCase())) return p;
    return null;
  }

  function buildIndex() {
    const nodes = [];
    const ni = [];  // per normalized char: node index
    const off = []; // per normalized char: offset in node
    let text = '';
    let lastSpace = true;
    const w = document.createTreeWalker(scope(), NodeFilter.SHOW_TEXT, { acceptNode });
    const chunks = [];
    let lastBlock = null;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const idx = nodes.length;
      nodes.push(n);
      const d = n.data;
      let buf = '';
      // a block boundary reads as a space (offset -1 = virtual char before this node)
      const blk = blockOf(n);
      if (blk !== lastBlock && !lastSpace) { buf += ' '; lastSpace = true; ni.push(idx); off.push(-1); }
      lastBlock = blk;
      for (let i = 0; i < d.length; i++) {
        const c = d[i];
        if (c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f' || c === '\u00a0') {
          if (lastSpace) continue;
          buf += ' ';
          lastSpace = true;
        } else {
          buf += c;
          lastSpace = false;
        }
        ni.push(idx);
        off.push(i);
      }
      chunks.push(buf);
    }
    text = chunks.join('');
    const pos = new Map(nodes.map((n, i) => [n, i]));
    return { nodes, ni, off, text, pos };
  }

  function getIndex() {
    if (!index) index = buildIndex();
    return index;
  }

  // first normalized position whose (node, offset) >= (nodeIdx, offset)
  function lowerBound(ix, nodeIdx, offset) {
    let lo = 0, hi = ix.ni.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const a = ix.ni[mid];
      if (a < nodeIdx || (a === nodeIdx && ix.off[mid] < offset)) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  function boundaryKey(ix, container, offset) {
    if (container.nodeType === 3) {
      const i = ix.pos.get(container);
      if (i !== undefined) return [i, offset];
    }
    // element boundary (or an untracked text node): first tracked text node after it
    const r = document.createRange();
    r.setStart(container, offset);
    r.collapse(true);
    let lo = 0, hi = ix.nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      let c;
      try { c = r.comparePoint(ix.nodes[mid], 0); } catch (_) { c = 1; }
      if (c < 0) lo = mid + 1; else hi = mid;
    }
    return [lo, 0];
  }

  function rangeToOffsets(range) {
    const ix = getIndex();
    const [sn, so] = boundaryKey(ix, range.startContainer, range.startOffset);
    const [en, eo] = boundaryKey(ix, range.endContainer, range.endOffset);
    let s = lowerBound(ix, sn, so);
    let e = lowerBound(ix, en, eo);
    while (s < e && ix.text[s] === ' ') s++;
    while (e > s && ix.text[e - 1] === ' ') e--;
    return [s, e];
  }

  function locate(h) {
    const ix = getIndex();
    const t = ix.text;
    if (!h.text) return null;
    let best = null, bestScore = -1, from = 0, count = 0;
    while (count < 200) {
      const i = t.indexOf(h.text, from);
      if (i < 0) break;
      count++;
      from = i + 1;
      let score = 0;
      const pre = t.slice(Math.max(0, i - CTX), i);
      const suf = t.slice(i + h.text.length, i + h.text.length + CTX);
      const hp = h.prefix || '', hs = h.suffix || '';
      while (score < hp.length && pre[pre.length - 1 - score] === hp[hp.length - 1 - score]) score++;
      let s2 = 0;
      while (s2 < hs.length && suf[s2] === hs[s2]) s2++;
      score += s2;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best === null ? null : [best, best + h.text.length];
  }

  function wrap(h, s, e) {
    const ix = getIndex();
    if (e <= s) return false;
    const first = ix.ni[s], last = ix.ni[e - 1];
    const segs = [];
    for (let n = first; n <= last; n++) {
      const node = ix.nodes[n];
      const a = (n === first) ? Math.max(0, ix.off[s]) : 0;
      const b = (n === last) ? ix.off[e - 1] + 1 : node.data.length;
      if (b <= a) continue;
      if (!node.data.slice(a, b).trim()) continue;
      segs.push([node, a, b]);
    }
    // back to front: splitting keeps the original node for the earlier part
    for (let k = segs.length - 1; k >= 0; k--) {
      const [node, a, b] = segs[k];
      if (b < node.data.length) node.splitText(b);
      const mid = a > 0 ? node.splitText(a) : node;
      markTheme();
      const m = document.createElement('mark');
      m.className = MARK_CLASS;
      m.dataset.oclId = h.id;
      m.dataset.oclColor = h.color;
      if (h.note) m.title = h.note;
      mid.parentNode.insertBefore(m, mid);
      m.appendChild(mid);
    }
    return segs.length > 0;
  }

  function unwrap(id) {
    document.querySelectorAll(`mark.${MARK_CLASS}[data-ocl-id="${CSS.escape(id)}"]`).forEach(m => {
      const p = m.parentNode;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
      p.normalize();
    });
    index = null;
  }

  function paint(h) {
    document.querySelectorAll(`mark.${MARK_CLASS}[data-ocl-id="${CSS.escape(h.id)}"]`).forEach(m => {
      m.dataset.oclColor = h.color;
      m.title = h.note || '';
    });
  }

  // ---------------------------------------------------------------- storage
  async function load() {
    const got = await chrome.storage.local.get(pageKey);
    highlights = (got[pageKey] && got[pageKey].highlights) || [];
    restore();
  }

  async function save() {
    if (highlights.length) {
      await chrome.storage.local.set({ [pageKey]: { url: pageKey.slice(3), title: document.title, highlights, updated: new Date().toISOString() } });
    } else {
      await chrome.storage.local.remove(pageKey);
    }
  }

  function restore() {
    const pending = highlights.filter(h => !findMark(h.id));
    if (!pending.length) return 0;
    index = null;
    const located = [];
    for (const h of pending) {
      const r = locate(h);
      if (r) located.push([h, r[0], r[1]]);
    }
    located.sort((x, y) => y[1] - x[1]);
    for (const [h, s, e] of located) wrap(h, s, e);
    index = null;
    return pending.length - located.length;
  }

  // el: the reader view's article, or null for the page
  function setRoot(el) {
    root = el || null;
    index = null;
    restore();
  }

  // ---------------------------------------------------------------- create / edit
  function selectionHtml(range) {
    const div = document.createElement('div');
    div.appendChild(range.cloneContents());
    div.querySelectorAll('script,style').forEach(n => n.remove());
    return div.innerHTML.slice(0, 50000);
  }

  function highlightRange(range, opts = {}) {
    if (!range || range.collapsed) return null;
    const [s, e] = rangeToOffsets(range);
    const ix = getIndex();
    if (e <= s) return null;
    const h = {
      id: uid(),
      text: ix.text.slice(s, e),
      display: range.toString().trim().slice(0, 20000),
      prefix: ix.text.slice(Math.max(0, s - CTX), s),
      suffix: ix.text.slice(e, e + CTX),
      color: opts.color || color,
      note: opts.note || '',
      created: new Date().toISOString(),
      html: selectionHtml(range),
    };
    wrap(h, s, e);
    index = null;
    highlights.push(h);
    sortHighlights();
    save();
    return h;
  }

  function sortHighlights() {
    const order = new Map();
    scope().querySelectorAll(`mark.${MARK_CLASS}`).forEach((m, i) => {
      if (!order.has(m.dataset.oclId)) order.set(m.dataset.oclId, i);
    });
    highlights.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
  }

  function highlightSelection(opts = {}) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) { toast('Select some text first'); return null; }
    if (ui && ui.host.contains(sel.anchorNode)) return null;
    const h = highlightRange(sel.getRangeAt(0), opts);
    sel.removeAllRanges();
    if (h && opts.askNote) openEditor(h.id);
    return h;
  }

  function update(id, patch) {
    const h = highlights.find(x => x.id === id);
    if (!h) return null;
    Object.assign(h, patch);
    paint(h);
    save();
    return h;
  }

  function remove(id) {
    highlights = highlights.filter(x => x.id !== id);
    unwrap(id);
    save();
  }

  function clearAll() {
    for (const h of [...highlights]) unwrap(h.id);
    highlights = [];
    save();
  }

  // ---------------------------------------------------------------- export
  function encFrag(s) {
    return encodeURIComponent(s).replace(/-/g, '%2D');
  }

  function fragmentLink(h) {
    const base = location.href.split('#')[0];
    const text = (h.text || '').trim();
    if (!text) return base;
    const words = text.split(' ');
    let core;
    if (text.length <= 80 || words.length < 8) core = encFrag(text);
    else core = encFrag(words.slice(0, 4).join(' ')) + ',' + encFrag(words.slice(-4).join(' '));
    // context words must be whole words: drop the one cut off by the CTX window
    const preWords = (h.prefix || '').trim().split(' ').filter(Boolean);
    const sufWords = (h.suffix || '').trim().split(' ').filter(Boolean);
    if ((h.prefix || '').length >= CTX) preWords.shift();
    if ((h.suffix || '').length >= CTX) sufWords.pop();
    const pre = preWords.slice(-3).join(' ');
    const suf = sufWords.slice(0, 3).join(' ');
    return `${base}#:~:text=${pre ? encFrag(pre) + '-,' : ''}${core}${suf ? ',-' + encFrag(suf) : ''}`;
  }

  function exportHighlights() {
    sortHighlights();
    return highlights.map(h => ({
      id: h.id, text: h.display || h.text, html: h.html || '', color: h.color, note: h.note || '',
      created: h.created, link: fragmentLink(h),
      found: !!findMark(h.id),
    }));
  }

  // ---------------------------------------------------------------- UI (shadow DOM)
  // Gruvbox fallbacks only: OclTheme (theme.js) sets the real custom properties on the host element
  // from the chosen theme (Options -> Appearance); the custom CSS snippet is appended after this sheet.
  const CSS_UI = `
    :host { all: initial; --bg: #282828; --bg0: #1d2021; --bg1: #3c3836; --bg2: #504945; --fg: #ebdbb2;
      --dim: #a89984; --accent: #fabd2f; --on-accent: #282828; --red: #fb4934; --green: #b8bb26; --blue: #83a598; }
    * { box-sizing: border-box; font: 13px/1.35 var(--ocl-font-ui, system-ui, sans-serif); }
    .bar, .pop, .toast, .wk { pointer-events: auto; }
    .bar, .pop, .toast { position: fixed; z-index: 2147483647; background: var(--bg); color: var(--fg);
      border: 1px solid var(--bg2); border-radius: var(--ocl-radius, 8px); box-shadow: 0 6px 24px rgba(0,0,0,.35); }
    .bar { right: 16px; bottom: 16px; display: flex; gap: 6px; align-items: center; padding: calc(6px * var(--ocl-space, 1)) calc(8px * var(--ocl-space, 1)); }
    .bar .label { color: var(--accent); font-weight: 600; margin-right: 4px; }
    .sw { width: 20px; height: 20px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; padding: 0; }
    .sw.on { border-color: var(--fg); }
    .sw[data-c=yellow] { background: var(--ocl-hl-yellow, #fabd2f); } .sw[data-c=orange] { background: var(--ocl-hl-orange, #fe8019); }
    .sw[data-c=green] { background: var(--ocl-hl-green, #b8bb26); } .sw[data-c=aqua] { background: var(--ocl-hl-aqua, #8ec07c); }
    .sw[data-c=blue] { background: var(--ocl-hl-blue, #83a598); } .sw[data-c=purple] { background: var(--ocl-hl-purple, #d3869b); }
    .sw[data-c=red] { background: var(--ocl-hl-red, #fb4934); }
    button.t { background: var(--bg1); color: var(--fg); border: 0; border-radius: var(--ocl-radius-sm, 5px); padding: 4px 9px; cursor: pointer; }
    button.t:hover { background: var(--accent); color: var(--on-accent); }
    button.danger:hover { background: var(--red); color: var(--on-accent); }
    .pop { width: 300px; padding: calc(10px * var(--ocl-space, 1)); }
    .pop .q { max-height: 72px; overflow: hidden; color: var(--dim); font-style: italic; margin-bottom: 8px; }
    .pop textarea { width: 100%; min-height: 70px; resize: vertical; background: var(--bg0); color: var(--fg);
      border: 1px solid var(--bg2); border-radius: var(--ocl-radius-sm, 5px); padding: 6px; outline: none; }
    .pop textarea:focus { border-color: var(--blue); }
    .row { display: flex; gap: 6px; align-items: center; margin-top: 8px; }
    .grow { flex: 1; }
    .toast { left: 50%; transform: translateX(-50%); top: 16px; padding: calc(8px * var(--ocl-space, 1)) calc(14px * var(--ocl-space, 1)); }
    .toast.err { border-color: var(--red); } .toast.ok { border-color: var(--green); } .toast.warn { border-color: var(--accent); }
    .hidden { display: none !important; }
    .wk { left: 50%; bottom: 18px; transform: translateX(-50%); width: min(720px, calc(100vw - 32px)); padding: calc(10px * var(--ocl-space, 1)) calc(14px * var(--ocl-space, 1)) calc(8px * var(--ocl-space, 1));
      position: fixed; z-index: 2147483647; background: var(--bg); color: var(--fg); border: 1px solid var(--accent);
      border-radius: var(--ocl-radius, 8px); box-shadow: 0 6px 24px rgba(0,0,0,.45); }
    .wk .hd { display: flex; gap: 8px; align-items: baseline; margin-bottom: 6px; }
    .wk .hd b { color: var(--accent); } .wk .hd .tp { color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wk .hd .st { margin-left: auto; color: var(--dim); white-space: nowrap; } .wk .hd .st.busy { color: var(--red); }
    .wk .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 2px 14px; }
    .wk .k { display: flex; gap: 8px; } .wk kbd { color: var(--accent); font-family: var(--ocl-font-mono, ui-monospace, monospace); min-width: 1.4em; font-weight: 700; }
    .wk .grp { color: var(--dim); grid-column: 1 / -1; margin-top: 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    .wk .ft { color: var(--dim); font-size: 11px; margin-top: 6px; }
    .wk input { width: 100%; background: var(--bg0); color: var(--fg); border: 1px solid var(--blue); border-radius: var(--ocl-radius-sm, 5px); padding: 6px 8px; outline: none;
      font-family: var(--ocl-font-mono, ui-monospace, monospace); }
    .wk ul { list-style: none; margin: 6px 0 0; padding: 0; max-height: 260px; overflow: auto; }
    .wk li { padding: 3px 8px; border-radius: var(--ocl-radius-sm, 5px); display: flex; gap: 8px; } .wk li .key { color: var(--accent); font-family: var(--ocl-font-mono, ui-monospace, monospace); }
    .wk li .tg { color: var(--dim); margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 50%; }
    .wk li.on { background: var(--bg1); outline: 1px solid var(--accent); }
    .wk pre { margin: 0; max-height: 55vh; overflow: auto; white-space: pre-wrap; font: 12px/1.4 var(--ocl-font-mono, ui-monospace, monospace); background: var(--bg0);
      padding: 8px; border-radius: var(--ocl-radius-sm, 5px); }
    .wk .sw { display: inline-block; width: 12px; height: 12px; vertical-align: -1px; }
    .wk li.q { align-items: center; flex-wrap: wrap; } .wk li.q .ti { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wk li.q .why { color: var(--dim); font-size: 11px; flex-basis: 100%; } .wk li.q .why.bad { color: var(--red); }
    .wk li.q button { background: var(--bg1); color: var(--fg); border: 0; border-radius: var(--ocl-radius-sm, 5px); padding: 3px 9px; cursor: pointer; }
    .wk li.q button:hover { background: var(--accent); color: var(--on-accent); } .wk li.q button.x:hover { background: var(--red); color: var(--on-accent); }
    .wk .hd button { background: var(--bg1); color: var(--fg); border: 0; border-radius: var(--ocl-radius-sm, 5px); padding: 3px 9px; cursor: pointer; }
    .wk .chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0 4px; }
    .wk .chip { background: var(--bg1); border-radius: 999px; padding: 2px 8px; display: inline-flex; gap: 6px; align-items: center; }
    .wk .chip button { border: 0; background: none; color: var(--dim); cursor: pointer; padding: 0 2px; font: inherit; }
    .wk .chip button:hover { color: var(--red); }
    .wk .hint { color: var(--dim); font-size: 11px; margin-top: 4px; }
    .wk .fl { display: grid; gap: 4px; margin-top: 4px; } .wk .fl label { color: var(--dim); font-size: 11px; margin-top: 4px; }
    .wk select { width: 100%; background: var(--bg0); color: var(--fg); border: 1px solid var(--blue); border-radius: var(--ocl-radius-sm, 5px); padding: 6px 8px; font: inherit; }
    .wk .btns { display: flex; gap: 8px; margin-top: 8px; }
    .wk .btns button { background: var(--bg1); color: var(--fg); border: 0; border-radius: var(--ocl-radius-sm, 5px); padding: 6px 14px; cursor: pointer; font: inherit; }
    .wk .btns button.go { background: var(--accent); color: var(--on-accent); font-weight: 700; }
    @media (pointer: coarse) {
      .wk .btns button, .wk select { min-height: 44px; font-size: 16px; } .wk .btns { flex-wrap: wrap; } .wk .btns button { flex: 1 1 30%; }
      .wk li.q button, .wk .hd button { min-height: 44px; min-width: 44px; } .wk li.q { padding: 6px 8px; }
      .wk .hd { flex-wrap: wrap; } .wk .hd .st { display: none; } .wk .hd button { margin-left: auto; }
      .wk ul { max-height: min(300px, 50vh); }
      .wk li.q .ti { flex: 1 1 40%; order: 1; } .wk li.q button { order: 2; }
      .wk li.q .tg { order: 3; flex-basis: 100%; max-width: 100%; margin-left: 0; } .wk li.q .why { order: 4; }
      .wk input { min-height: 44px; font-size: 16px; }
      .wk .chip { min-height: 44px; padding: 8px 12px; font-size: 16px; }
      .wk .chip button { min-width: 44px; min-height: 44px; }
    }`;

  // ---------------------------------------------------------------- theme (theme.js: OclTheme)
  // The page surface's theme paints (a) the UI host (custom properties + the theme's CSS snippet), and (b) the marks
  // on the page: --ocl-hl-* on <html> through CSSOM (CSP-safe), only once a mark exists so untouched pages stay untouched.
  let themeRaw = {}, uiHost = null, uiCustom = null, marksOn = false;
  const lightPref = () => matchMedia('(prefers-color-scheme: light)').matches;
  function paintTheme() {
    if (typeof OclTheme === 'undefined') return;
    const res = OclTheme.resolve(themeRaw, 'page', lightPref());
    if (uiHost) {
      OclTheme.apply(uiHost, res);
      if (uiCustom) uiCustom.textContent = OclTheme.sanitizeCss(res.css, 'shadow').css;
    }
    if (marksOn) OclTheme.applyMarks(document.documentElement, res.theme, res.mode);
  }
  function markTheme() { if (!marksOn) { marksOn = true; paintTheme(); } }
  try {
    chrome.storage.local.get('settings').then(g => { themeRaw = (g && g.settings) || {}; paintTheme(); }).catch(() => {});
    chrome.storage.onChanged.addListener((ch) => { if (ch.settings) { themeRaw = ch.settings.newValue || {}; paintTheme(); } });
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', paintTheme);
  } catch (_) { /* extension reloaded */ }

  const UI_HOST_STYLE = [['display', 'block'], ['visibility', 'visible'], ['opacity', '1'], ['position', 'fixed'],
    ['left', '0'], ['top', '0'], ['width', '0'], ['height', '0'], ['overflow', 'visible'], ['transform', 'none'],
    ['filter', 'none'], ['clip-path', 'none'], ['contain', 'none'], ['z-index', '2147483647'], ['pointer-events', 'none'],
    ['margin', '0'], ['padding', '0']];
  function mountUIHost(host) {
    const parent = document.documentElement || document.body;
    if (parent && host.parentNode !== parent) parent.appendChild(host);
    if (host.style && host.style.setProperty) {
      for (const [k, v] of UI_HOST_STYLE) host.style.setProperty(k, v, 'important');
    }
  }

  function ensureUI() {
    if (ui) {
      // a page script or SPA re-render removed it: put the same host back
      if (!ui.host.isConnected) mountUIHost(ui.host);
      return ui;
    }
    const host = document.createElement('org-clipper-ui');
    const root = host.attachShadow({ mode: 'open' });
    uiHost = host;
    const style = document.createElement('style');
    style.textContent = CSS_UI;
    uiCustom = document.createElement('style');
    root.append(style, uiCustom);
    paintTheme();
    const markup = `
      <div class="bar hidden" part="bar"><span class="label">Highlighter</span>
        ${COLORS.map(c => `<button class="sw" data-c="${c}" title="${c}"></button>`).join('')}
        <button class="t" data-a="note" title="Highlight selection and add a note">+ Note</button>
        <button class="t" data-a="exit" title="Alt+Shift+H">Done</button></div>
      <div class="pop hidden"><div class="q"></div>
        <div class="row" style="margin-top:0">${COLORS.map(c => `<button class="sw" data-c="${c}" title="${c}"></button>`).join('')}</div>
        <textarea placeholder="Annotation (saved with the highlight)"></textarea>
        <div class="row"><button class="t danger" data-a="del">Delete</button><span class="grow"></span>
          <button class="t" data-a="cancel">Close</button><button class="t" data-a="save">Save</button></div></div>
      <div class="toast hidden" role="status" aria-live="polite"></div>
      <div class="wk hidden" role="dialog" aria-label="Org Clipper keys"></div>`;
    // parsed in an inert document (static markup), then adopted into the shadow root
    root.append(...new DOMParser().parseFromString(markup, 'text/html').body.childNodes);
    mountUIHost(host);
    const bar = root.querySelector('.bar'), pop = root.querySelector('.pop'), tst = root.querySelector('.toast');
    bar.addEventListener('mousedown', e => e.preventDefault()); // keep the page selection
    bar.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.c) { color = b.dataset.c; renderBar(); }
      else if (b.dataset.a === 'exit') setMode(false);
      else if (b.dataset.a === 'note') highlightSelection({ askNote: true });
    });
    pop.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const id = pop.dataset.id;
      if (b.dataset.c) { update(id, { color: b.dataset.c }); renderPop(id); }
      else if (b.dataset.a === 'save') { update(id, { note: pop.querySelector('textarea').value.trim() }); closeEditor(); toast('Annotation saved', 'ok'); }
      else if (b.dataset.a === 'del') { remove(id); closeEditor(); }
      else if (b.dataset.a === 'cancel') closeEditor();
    });
    pop.querySelector('textarea').addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) pop.querySelector('[data-a=save]').click();
      if (e.key === 'Escape') closeEditor();
    });
    const wk = root.querySelector('.wk');
    wk.addEventListener('mousedown', e => { if (!/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName || '')) e.preventDefault(); });
    ui = { host, root, bar, pop, tst, wk };
    return ui;
  }

  function renderBar() {
    const u = ensureUI();
    u.bar.classList.toggle('hidden', !mode);
    u.bar.querySelectorAll('.sw').forEach(s => s.classList.toggle('on', s.dataset.c === color));
  }

  function renderPop(id) {
    const h = highlights.find(x => x.id === id); if (!h) return;
    const u = ensureUI();
    u.pop.querySelectorAll('.sw').forEach(s => s.classList.toggle('on', s.dataset.c === h.color));
  }

  function openEditor(id, anchorEl) {
    const h = highlights.find(x => x.id === id); if (!h) return;
    const u = ensureUI();
    u.pop.dataset.id = id;
    u.pop.querySelector('.q').textContent = '“' + (h.display || h.text).slice(0, 240) + '”';
    u.pop.querySelector('textarea').value = h.note || '';
    const el = anchorEl || findMark(id);
    const r = el ? el.getBoundingClientRect() : { left: 20, bottom: 80 };
    u.pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 316)) + 'px';
    u.pop.style.top = Math.max(8, Math.min(r.bottom + 6, window.innerHeight - 220)) + 'px';
    renderPop(id);
    u.pop.classList.remove('hidden');
    setTimeout(() => u.pop.querySelector('textarea').focus(), 0);
  }

  function closeEditor() { if (ui) ui.pop.classList.add('hidden'); }

  let toastTimer = null;
  function toast(text, kind = '') {
    const u = ensureUI();
    u.tst.textContent = text;
    u.tst.className = 'toast ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => u.tst.classList.add('hidden'), 3500);
  }

  function setMode(on) {
    mode = on;
    document.documentElement.classList.toggle('org-clipper-hl-mode', mode);
    renderBar();
  }

  // ---------------------------------------------------------------- keyboard
  // Nothing here reacts to plain keys unless the leader overlay is open or the
  // highlighter is on, and never while focus is in something you type into.
  let keySettings = { leader: 'Alt+Shift+Space', keymap: {} };
  let leaderCombo = null, keymap = {}, keyByChar = {};
  let wkMode = null; // null | 'menu' | 'pick' | 'preview' | 'queue' | 'tags' | 'fields'
  let wkActiveInput = null;
  function replaceWk(wk, ...nodes) { wkActiveInput = null; wk.replaceChildren(...nodes); }
  let wkState = { templates: [], active: '', text: '', state: '', hint: '' };
  let pickSel = 0, pickList = [];

  const KM_DEFAULTS = { toggle_highlighter: 'h', highlight_selection: 'y', annotate: 'a', delete_highlight: 'd',
    clip_full: 'f', clip_selection: 's', clip_link: 'l', clip_highlights: 'H', next_template: 't', prev_template: 'T',
    pick_template: '/', pin_template: 'P', clip: 'c', preview: 'p', options: 'o', open_popup: 'O', toggle_reader: 'r',
    queue: 'q', queue_retry: 'Q', edit_tags: 'g', clear_tags: 'G', edit_fields: 'e' };
  const KM_LABELS = { toggle_highlighter: 'highlighter on/off', highlight_selection: 'highlight selection',
    annotate: 'annotate last highlight', delete_highlight: 'delete hovered / last', clip_full: 'full page',
    clip_selection: 'selection', clip_link: 'link only', clip_highlights: 'highlights only', next_template: 'next template',
    prev_template: 'previous template', pick_template: 'pick template…', pin_template: 'pin to this site',
    clip: 'clip (template settings)', preview: 'preview Org', options: 'options', open_popup: 'popup',
    toggle_reader: 'reader view on/off', queue: 'offline queue…', queue_retry: 'retry queued clips now',
    edit_tags: 'tags for this tab…', clear_tags: 'clear tab tags', edit_fields: 'template fields…' };
  const HL_ACTIONS = ['toggle_highlighter', 'highlight_selection', 'annotate', 'delete_highlight'];
  const GROUPS = [['Highlight', ['toggle_highlighter', 'highlight_selection', 'annotate', 'delete_highlight']],
    ['Clip as', ['clip_full', 'clip_selection', 'clip_link', 'clip_highlights', 'clip']],
    ['Template', ['next_template', 'prev_template', 'pick_template', 'pin_template']],
    ['Tags & fields', ['edit_tags', 'clear_tags', 'edit_fields']],
    ['Reader', ['toggle_reader']],
    ['Queue', ['queue', 'queue_retry']],
    ['Other', ['preview', 'options', 'open_popup']]];

  function parseCombo(str) {
    const c = { ctrl: false, alt: false, shift: false, meta: false, key: '' };
    for (const p of String(str || '').split('+').map(x => x.trim()).filter(Boolean)) {
      const l = p.toLowerCase();
      if (l === 'ctrl' || l === 'control') c.ctrl = true; else if (l === 'alt' || l === 'option') c.alt = true;
      else if (l === 'shift') c.shift = true; else if (l === 'meta' || l === 'cmd' || l === 'super') c.meta = true;
      else c.key = p.length === 1 ? p.toUpperCase() : (l === 'space' ? 'Space' : p);
    }
    return c.key && (c.ctrl || c.alt || c.meta) ? c : null;
  }
  function keyName(e) {
    const c = e.code || '';
    if (/^Key[A-Z]$/.test(c)) return c.slice(3);
    if (/^Digit\d$/.test(c)) return c.slice(5);
    if (c === 'Space' || e.key === ' ') return 'Space';
    return e.key && e.key.length === 1 ? e.key.toUpperCase() : e.key;
  }
  function comboMatches(e, c) {
    return !!c && e.ctrlKey === c.ctrl && e.altKey === c.alt && e.shiftKey === c.shift && e.metaKey === c.meta && keyName(e) === c.key;
  }
  function isTyping(el) {
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    for (let n = el; n; n = n.parentNode || n.host) {
      if (n.nodeType !== 1) continue;
      if (n.isContentEditable) return true;
      const t = n.tagName.toLowerCase();
      if (t === 'textarea' || t === 'select') return true;
      if (t === 'input' && !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(n.type || '')) return true;
      if (n.getAttribute('role') === 'textbox') return true;
    }
    return false;
  }
  function applyKeySettings(st) {
    keySettings = { leader: (st && st.leader) || 'Alt+Shift+Space', keymap: (st && st.keymap) || {} };
    leaderCombo = parseCombo(keySettings.leader);
    keymap = { ...KM_DEFAULTS };
    for (const [a, k] of Object.entries(keySettings.keymap)) if (a in keymap && typeof k === 'string' && k.length === 1) keymap[a] = k;
    keyByChar = {};
    const mine = Object.keys(keySettings.keymap).filter(a => a in keymap);
    for (const a of mine) keyByChar[keymap[a]] = a;
    for (const [a, k] of Object.entries(keymap)) if (!(k in keyByChar)) keyByChar[k] = a;   // defaults never steal a chosen key
  }
  applyKeySettings();
  try {
    chrome.storage.local.get('settings').then(g => applyKeySettings(g && g.settings)).catch(() => {});
    chrome.storage.onChanged.addListener(ch => { if (ch.settings) applyKeySettings(ch.settings.newValue); });
  } catch (_) { /* extension reloaded */ }

  function bg(action, arg) {
    return new Promise(res => {
      try { chrome.runtime.sendMessage({ type: 'leader', action, arg }, r => res(r || { ok: false, error: (chrome.runtime.lastError || {}).message || 'no answer' })); }
      catch (e) { res({ ok: false, error: 'Extension was reloaded: refresh the page' }); }
    });
  }

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  function stateLine() {
    const st = wkState.state;
    const q = wkState.queue;
    if (q && q.total && st !== 'busy' && st !== 'offline' && st !== 'error') return [q.failed ? 'busy' : '', `⏳ ${q.total} queued (${keymap.queue})`];
    const qn = q && q.total ? ` · ⏳ ${q.total} queued (${keymap.queue})` : '';
    if (st === 'busy') return ['busy', 'Emacs busy (a prompt is open?) · cached list' + qn];
    if (st === 'offline') return ['busy', 'server offline · cached list' + qn];
    if (st === 'error') return ['busy', 'server error · cached list' + qn];
    return ['', ''];
  }

  function renderMenu() {
    const u = ensureUI(); const wk = u.wk;
    replaceWk(wk);
    const hd = el('div', 'hd'); hd.append(el('b', '', 'Org Clipper'));
    hd.append(el('span', 'tp', wkState.text || 'Loading templates…'));
    const [cls, txt] = stateLine(); hd.append(el('span', 'st ' + cls, txt || (mode ? 'highlighter on' : '')));
    wk.append(hd);
    const grid = el('div', 'grid');
    for (const [g, acts] of GROUPS) {
      grid.append(el('div', 'grp', g));
      for (const a of acts) {
        const r = el('div', 'k'); r.append(el('kbd', '', keymap[a]), el('span', '', KM_LABELS[a])); grid.append(r);
      }
      if (g === 'Reader' && window.__orgClipperReader) {
        const r = el('div', 'k'); r.append(el('kbd', '', '…'), el('span', '', window.__orgClipperReader.keyHelp())); grid.append(r);
      }
      if (g === 'Highlight') {
        const r = el('div', 'k'); r.append(el('kbd', '', '1-6'));
        const sp = el('span', '', 'colour ');
        COLORS.forEach((c, i) => { const w = el('span', 'sw'); w.dataset.c = c; w.style.border = c === color ? '2px solid currentColor' : ''; w.title = (i + 1) + ' ' + c; sp.append(w); });
        r.append(sp); grid.append(r);
      }
    }
    wk.append(grid);
    wk.append(el('div', 'ft', `Esc close · t/T keep the menu open · leader ${keySettings.leader} (or the browser shortcut Alt+Shift+L)`));
  }

  function renderPick(query) {
    const u = ensureUI(); const wk = u.wk;
    let input = wk.querySelector('input');
    if (!input) {
      replaceWk(wk);
      const hd = el('div', 'hd'); hd.append(el('b', '', 'Pick a template'), el('span', 'tp', (wkState.text || '').replace(/^Template: /, 'now: ')));
      wk.append(hd);
      input = el('input'); input.placeholder = 'type to filter · ↑↓ / C-n C-p · Enter pick · Esc back';
      input.spellcheck = false;
      input.addEventListener('input', () => { pickSel = 0; renderPick(input.value); });
      input.addEventListener('keydown', onPickKey);
      input.addEventListener('blur', (e) => {
        if (wkMode !== 'pick' || wkActiveInput !== input || !input.isConnected) return;
        if (e.relatedTarget && wk.contains(e.relatedTarget)) return;
        closeLeader();
      });
      wk.append(input, el('ul'));
      wkActiveInput = input;
      setTimeout(() => input.focus(), 0);
    }
    pickList = fuzzy(query || '', wkState.templates);
    const ul = wk.querySelector('ul'); ul.replaceChildren();
    pickList.forEach((t, i) => {
      const li = el('li', i === pickSel ? 'on' : '');
      li.append(el('span', 'key', t.key), el('span', '', t.label + (t.key === wkState.active ? '  ●' : '')), el('span', 'tg', t.target || ''));
      li.addEventListener('click', () => pick(t.key));
      ul.append(li);
    });
    if (!pickList.length) ul.append(el('li', '', wkState.templates.length ? 'no match' : wkState.hint || (wkState.state === 'ok' && wkState.text) || 'no templates (is Emacs answering?)'));
    const on = ul.querySelector('li.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  }

  function fuzzyScore(q, t) {
    q = q.toLowerCase(); t = t.toLowerCase();
    let score = 0, ti = 0, run = 0;
    for (const ch of q) {
      if (ch === ' ') continue;
      const at = t.indexOf(ch, ti); if (at < 0) return -1;
      run = at === ti ? run + 1 : 1;
      score += 1 + run * 2 + (at === 0 || /[\s\[(\-_/.]/.test(t[at - 1]) ? 6 : 0) - Math.min(at - ti, 10) * 0.2;
      ti = at + 1;
    }
    return score - t.length * 0.01;
  }
  function fuzzy(q, list) {
    if (!q) return list.slice();
    return list.map(t => { const k = fuzzyScore(q, t.key); return { t, s: Math.max(fuzzyScore(q, `${t.label} [${t.key}]`), k < 0 ? -1 : k + 5) }; })
      .filter(x => x.s >= 0).sort((a, b) => b.s - a.s).map(x => x.t);
  }

  function onPickKey(e) {
    e.stopPropagation();
    const down = e.key === 'ArrowDown' || (e.ctrlKey && (e.key === 'n' || e.key === 'j'));
    const up = e.key === 'ArrowUp' || (e.ctrlKey && (e.key === 'p' || e.key === 'k'));
    if (down || up) { e.preventDefault(); pickSel = Math.max(0, Math.min(pickList.length - 1, pickSel + (down ? 1 : -1))); renderPick(e.target.value); }
    else if (e.key === 'Enter') { e.preventDefault(); if (pickList[pickSel]) pick(pickList[pickSel].key); }
    else if (e.key === 'Escape' || (e.ctrlKey && e.key === 'g')) { e.preventDefault(); openLeader(); }
  }

  async function pick(key) {
    const r = await bg('set_template', key);
    closeLeader();
    toast(r.ok ? r.text : r.error, r.ok ? '' : 'err');
  }

  // ---- tags overlay (leader g): type, completions, Tab/Enter add, Backspace drops the last, Esc keeps
  let tagSet = [], tagSuggestions = [], tagSel = 0;
  const cleanTag = (s) => String(s || '').trim().replace(/^[#:]+/, '').replace(/:+$/g, '').replace(/[^\w@#%-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  function filterTags(q, have) {
    const got = new Set((have || []).map(cleanTag));
    const needle = String(q || '').toLowerCase();
    return (tagSuggestions || []).filter(t => t && !got.has(t) && (!needle || t.toLowerCase().includes(needle)));
  }
  function renderTags() {
    const u = ensureUI(); const wk = u.wk;
    let input = wk.querySelector('input');
    if (!input) {
      replaceWk(wk);
      const hd = el('div', 'hd'); hd.append(el('b', '', 'Tags for this tab'), el('span', 'tp', tagSet.length ? tagSet.join(' ') : 'template defaults'));
      hd.append(el('span', 'st', 'Tab/Enter add · Backspace drop last · Esc keep'));
      const closeB = el('button', '', '✕'); closeB.title = 'Keep these tags'; closeB.addEventListener('click', () => keepTags());
      hd.append(closeB);
      wk.append(hd);
      const chips = el('div', 'chips'); wk.append(chips);
      input = el('input'); input.placeholder = 'add a tag · type to filter';
      input.spellcheck = false;
      input.addEventListener('input', () => { tagSel = 0; renderTagsList(input.value); });
      input.addEventListener('keydown', onTagBoxKey);
      input.addEventListener('blur', (e) => {
        if (wkMode !== 'tags' || wkActiveInput !== input || !input.isConnected) return;
        if (e.relatedTarget && wk.contains(e.relatedTarget)) return;
        keepTags();
      });
      wk.append(input, el('ul'), el('div', 'hint', 'These tags go with the next clip from this tab (c / f / s / l / H or the phone Clip button).'));
      wkActiveInput = input;
      setTimeout(() => input.focus(), 0);
    }
    const chips = wk.querySelector('.chips'); chips.replaceChildren();
    tagSet.forEach((t, i) => {
      const c = el('span', 'chip', t);
      const x = el('button', '', '✕'); x.title = 'Remove ' + t;
      x.addEventListener('click', (e) => { e.preventDefault(); tagSet = tagSet.filter((_, j) => j !== i); renderTags(); });
      c.append(x); chips.append(c);
    });
    if (!tagSet.length) chips.append(el('span', 'hint', 'No tags yet (template defaults will still apply).'));
    const hdTp = wk.querySelector('.hd .tp'); if (hdTp) hdTp.textContent = tagSet.length ? tagSet.join(' ') : 'none set';
    renderTagsList(input.value);
  }
  function renderTagsList(q) {
    const wk = ensureUI().wk; const ul = wk.querySelector('ul'); if (!ul) return;
    const list = filterTags(q, tagSet);
    ul.replaceChildren();
    list.forEach((t, i) => {
      const li = el('li', i === tagSel ? 'on' : ''); li.append(el('span', '', t));
      li.addEventListener('click', () => addTag(t));
      ul.append(li);
    });
    if (!list.length && q) ul.append(el('li', '', cleanTag(q) ? `Enter to add “${cleanTag(q)}”` : 'not a valid Org tag'));
    const on = ul.querySelector('li.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  }
  function addTag(t) {
    t = cleanTag(t);
    if (!t) return;
    if (!tagSet.includes(t)) tagSet = tagSet.concat([t]);
    const input = ensureUI().wk.querySelector('input');
    if (input) input.value = '';
    tagSel = 0;
    renderTags();
  }
  async function keepTags() {
    const r = await bg('tags_set', tagSet);
    closeLeader();
    toast(r.text || 'Tags saved', 'ok');
  }
  function onTagBoxKey(e) {
    e.stopPropagation();
    const list = filterTags(e.target.value, tagSet);
    const down = e.key === 'ArrowDown' || (e.ctrlKey && (e.key === 'n' || e.key === 'j'));
    const up = e.key === 'ArrowUp' || (e.ctrlKey && (e.key === 'p' || e.key === 'k'));
    if (down || up) { e.preventDefault(); tagSel = Math.max(0, Math.min(list.length - 1, tagSel + (down ? 1 : -1))); renderTagsList(e.target.value); }
    else if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ' || e.key === ',') {
      e.preventDefault();
      if (list[tagSel]) addTag(list[tagSel]);
      else addTag(e.target.value);
    }
    else if (e.key === 'Backspace' && !e.target.value && tagSet.length) { e.preventDefault(); tagSet = tagSet.slice(0, -1); renderTags(); }
    else if (e.key === 'Escape' || (e.ctrlKey && e.key === 'g')) { e.preventDefault(); keepTags(); }
  }
  async function openTags() {
    const u = ensureUI();
    wkMode = 'tags'; tagSel = 0;
    u.wk.classList.remove('hidden');
    replaceWk(u.wk);
    renderTags();
    const r = await bg('tags_state');
    if (wkMode !== 'tags') return;
    const fetched = ((r && r.tags) || []).slice();
    tagSet = [...new Set([...fetched, ...tagSet])];
    tagSuggestions = ((r && r.suggestions) || []).slice();
    renderTags();
  }

  // ---- template fields overlay: leader e, or whenever a leader / phone clip needs answers.
  // Keyboard: one field at a time (type, or ↑↓ / j k / C-n C-p on a choice list), Enter next, Tab the default,
  // Alt+Enter defaults for the rest, Backspace on an empty box goes back, Esc / C-g cancels.
  // Touch: one full-width form with native selects.
  let fSpec = null, fVals = {}, fIdx = 0, fPending = null, fForm = false, fSel = 0, fRange = null;
  const coarsePointer = () => (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const fClean = (f, v) => { v = String(v == null ? '' : v); v = f.multiline ? v.trim() : v.replace(/\s*[\r\n]+\s*/g, ' ').trim(); return v.slice(0, 4000); };
  const fDefault = (f) => (f.choices.length && f.default && !f.choices.includes(f.default)) ? '' : (f.default || '');
  function fChoiceList(f, q) {
    const needle = String(q || '').toLowerCase();
    const items = [];
    if (!f.required && !needle) items.push({ v: '', label: '(none)' });
    for (const c of f.choices) if (!needle || c.toLowerCase().includes(needle)) items.push({ v: c, label: c });
    return items;
  }
  async function openFields(r, pending, opts) {
    // focusing an input clears the page selection, and a "clip selection" still needs it: keep it, put it back before clipping
    try { const sel = getSelection(); fRange = sel && sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null; } catch (_) { fRange = null; }
    const u = ensureUI();
    wkMode = 'fields';
    u.wk.classList.remove('hidden');
    if (!r || !r.fields) {
      replaceWk(u.wk, el('div', 'hd', 'Fields…'));
      r = await bg('fields_state');
      if (wkMode !== 'fields') return;
      if (!r || !r.ok) { closeLeader(); toast((r && r.error) || 'No fields', 'err'); return; }
    }
    fSpec = { ...r, fields: (r.fields || []).map(f => ({ ...f, choices: f.choices || [] })) };
    fVals = { ...(r.values || {}) };
    fIdx = 0; fPending = pending || null;
    fForm = !!(opts && opts.form) || coarsePointer();
    if (!fSpec.fields.length) { closeLeader(); return; }
    if (fForm) renderFieldsForm(); else renderFieldStep();
  }
  function fieldsHeader(sub, hint) {
    const hd = el('div', 'hd');
    hd.append(el('b', '', 'Fields · ' + fSpec.label), el('span', 'tp', sub), el('span', 'st', hint));
    const x = el('button', '', '✕'); x.title = 'Cancel (nothing is clipped)'; x.addEventListener('click', () => cancelFields());
    hd.append(x);
    return hd;
  }
  function renderFieldStep() {
    const wk = ensureUI().wk;
    const f = fSpec.fields[fIdx], n = fSpec.fields.length;
    replaceWk(wk);
    wk.append(fieldsHeader(`${f.label}${f.required ? ' *' : ''}  (${fIdx + 1}/${n})`,
      f.choices.length ? '↑↓ j/k move · Enter pick · Tab default · Esc cancel' : 'Enter next · Tab default · Esc cancel'));
    const input = el('input');
    input.spellcheck = false; input.autocomplete = 'off';
    input.placeholder = f.choices.length ? 'type to filter' : (f.default ? 'default: ' + f.default : f.label);
    input.value = f.choices.length ? '' : (fVals[f.id] || '');
    input.addEventListener('keydown', onFieldKey);
    input.addEventListener('input', () => fieldHint(''));
    input.addEventListener('blur', (e) => {
      if (wkMode !== 'fields' || fForm || wkActiveInput !== input || !input.isConnected) return;
      if (e.relatedTarget && wk.contains(e.relatedTarget)) return;
      cancelFields();
    });
    if (f.choices.length) {
      input.addEventListener('input', () => { fSel = 0; renderFieldChoices(input.value); });
      const cur = fVals[f.id] || '';
      const i0 = fChoiceList(f, '').findIndex(x => x.v === cur);
      fSel = Math.max(0, i0);
    }
    wk.append(input);
    wkActiveInput = input;
    if (f.choices.length) wk.append(el('ul'));
    const hint = el('div', 'hint');
    hint.textContent = (f.required ? 'Required. ' : 'Optional. ') + (fDefault(f) ? `Default: ${fDefault(f)}. ` : '') + 'Alt+Enter: defaults for the rest.';
    hint.dataset.base = hint.textContent;
    wk.append(hint);
    if (f.choices.length) renderFieldChoices('');
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  function renderFieldChoices(q) {
    const f = fSpec.fields[fIdx];
    const ul = ensureUI().wk.querySelector('ul'); if (!ul) return;
    const list = fChoiceList(f, q);
    fSel = Math.max(0, Math.min(fSel, list.length - 1));
    ul.replaceChildren();
    list.forEach((it, i) => {
      const li = el('li', i === fSel ? 'on' : '');
      li.append(el('span', '', it.label));
      if (it.v && it.v === fDefault(f)) li.append(el('span', 'tg', 'default'));
      li.addEventListener('click', () => acceptField(it.v));
      ul.append(li);
    });
    if (!list.length) ul.append(el('li', '', 'no match (Backspace to clear)'));
    const on = ul.querySelector('li.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  }
  function fieldHint(text, bad) {
    const h = ensureUI().wk.querySelector('.hint'); if (!h) return;
    h.textContent = text || h.dataset.base || ''; h.style.color = bad ? 'var(--red)' : '';
  }
  function onFieldKey(e) {
    e.stopPropagation();
    const f = fSpec.fields[fIdx];
    const input = e.target, k = e.key;
    const list = f.choices.length ? fChoiceList(f, input.value) : null;
    const letter = k.length === 1 ? k.toLowerCase() : '';
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    const bare = list && !input.value && plain && !f.choices.some(c => c.toLowerCase().startsWith(letter));   // j/k only when no choice starts with it
    const down = k === 'ArrowDown' || (e.ctrlKey && (k === 'n' || k === 'j')) || (bare && k === 'j');
    const up = k === 'ArrowUp' || (e.ctrlKey && (k === 'p' || k === 'k')) || (bare && k === 'k');
    if (down || up) {
      e.preventDefault();
      if (list) { fSel = Math.max(0, Math.min(list.length - 1, fSel + (down ? 1 : -1))); renderFieldChoices(input.value); }
    } else if (k === 'Enter' && (e.altKey || e.ctrlKey || e.metaKey)) {
      e.preventDefault(); fieldsRestDefaults();
    } else if (k === 'Enter') {
      e.preventDefault();
      if (list) { if (list[fSel]) acceptField(list[fSel].v); } else acceptField(input.value);
    } else if (k === 'Tab' && !e.shiftKey) {
      e.preventDefault(); acceptField(fDefault(f));
    } else if ((k === 'Tab' && e.shiftKey) || (k === 'Backspace' && !input.value && fIdx > 0)) {
      e.preventDefault(); if (fIdx > 0) { fIdx--; renderFieldStep(); }
    } else if (k === 'Escape' || (e.ctrlKey && k === 'g')) {
      e.preventDefault(); cancelFields();
    }
  }
  function acceptField(v) {
    const f = fSpec.fields[fIdx];
    v = fClean(f, v);
    if (f.required && !v) { fieldHint(`${f.label} is required: ${f.choices.length ? 'pick one' : 'type a value'} (Esc cancels)`, true); return; }
    fVals[f.id] = v;
    if (fIdx < fSpec.fields.length - 1) { fIdx++; renderFieldStep(); } else finishFields();
  }
  function fieldsRestDefaults() {
    for (let i = fIdx; i < fSpec.fields.length; i++) {
      const f = fSpec.fields[i];
      const v = fClean(f, fDefault(f));
      if (f.required && !v) { fIdx = i; renderFieldStep(); fieldHint(`${f.label} is required and has no default`, true); return; }
      fVals[f.id] = v;
    }
    finishFields();
  }
  function renderFieldsForm() {
    const wk = ensureUI().wk;
    replaceWk(wk);
    wk.append(fieldsHeader(fPending ? 'needed for this clip' : 'for the next clip from this tab', ''));
    const body = el('div', 'fl');
    const ctrls = {};
    for (const f of fSpec.fields) {
      const lab = el('label', '', f.label + (f.required ? ' *' : ''));
      let c;
      if (f.choices.length) {
        c = el('select');
        c.append(Object.assign(el('option', '', f.required ? 'Choose…' : '(none)'), { value: '' }));
        for (const ch of f.choices) c.append(Object.assign(el('option', '', ch), { value: ch }));
        c.value = f.choices.includes(fVals[f.id]) ? fVals[f.id] : '';
      } else {
        c = el('input'); c.value = fVals[f.id] || ''; c.placeholder = f.default ? 'default: ' + f.default : '';
        c.spellcheck = false; c.autocomplete = 'off';
      }
      c.dataset.id = f.id; ctrls[f.id] = c;
      c.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.ctrlKey && e.key === 'g')) { e.preventDefault(); cancelFields(); }
        else if (e.key === 'Enter' && c.tagName === 'INPUT') { e.preventDefault(); submit(false); }
      });
      body.append(lab, c);
    }
    const msgEl = el('div', 'hint', '');
    const btns = el('div', 'btns');
    const go = el('button', 'go', fPending ? 'Clip' : 'Save'); go.addEventListener('click', () => submit(false));
    const dfl = el('button', '', 'Use defaults'); dfl.addEventListener('click', () => submit(true));
    const cancel = el('button', '', 'Cancel'); cancel.addEventListener('click', () => cancelFields());
    btns.append(go, dfl, cancel);
    wk.append(body, msgEl, btns);
    function submit(useDefaults) {
      for (const f of fSpec.fields) {
        const v = fClean(f, useDefaults ? fDefault(f) : ctrls[f.id].value);
        if (f.required && !v) {
          msgEl.textContent = useDefaults ? `${f.label} is required and has no default` : `${f.label} is required`;
          msgEl.style.color = 'var(--red)'; ctrls[f.id].focus(); return;
        }
        fVals[f.id] = v;
      }
      finishFields();
    }
    const first = fSpec.fields.find(f => f.required && !fVals[f.id]) || fSpec.fields[0];
    setTimeout(() => ctrls[first.id].focus(), 0);
  }
  function cancelFields() { closeLeader(); toast('Fields cancelled: nothing clipped', ''); }
  async function finishFields() {
    const values = { ...fVals }, pending = fPending;
    closeLeader();
    if (pending) {
      if (fRange) { try { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(fRange); } catch (_) { /* gone */ } }
      await bg(pending, { fields: values });   // the background toasts the result
      return;
    }
    const r = await bg('fields_set', { values });
    toast(r.text || 'Fields set', r.ok ? 'ok' : 'err');
  }

  // ---- offline queue overlay (leader q): j/k move, Enter retry, R retry all, x x discard, Esc close
  let qItems = [], qSel = 0, qArmed = '';
  function ago(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    return s < 90 ? s + 's' : s < 5400 ? Math.round(s / 60) + 'min' : Math.round(s / 3600) + 'h';
  }
  function renderQueue() {
    const wk = ensureUI().wk; replaceWk(wk);
    const pend = qItems.filter(x => x.state !== 'failed').length;
    const hd = el('div', 'hd'); hd.append(el('b', '', 'Offline queue'), el('span', 'tp', qItems.length ? `${pend} waiting${qItems.length > pend ? ', ' + (qItems.length - pend) + ' refused' : ''}` : 'nothing waiting'));
    hd.append(el('span', 'st', 'j/k move · Enter retry · R retry all · x x discard · Esc close'));
    const closeB = el('button', '', '✕'); closeB.title = 'Close'; closeB.addEventListener('click', () => closeLeader()); hd.append(closeB);
    wk.append(hd);
    const ul = el('ul');
    qItems.forEach((it, i) => {
      const li = el('li', 'q' + (i === qSel ? ' on' : ''));
      li.dataset.id = it.id;
      li.append(el('span', 'key', it.state === 'failed' ? '✗' : '⏳'), el('span', 'ti', it.title || it.url),
        el('span', 'tg', `${it.kind} · ${it.domain || ''} · ${ago(it.createdAt)} ago`));
      const rb = el('button', '', 'Retry'); rb.addEventListener('click', (e) => { e.stopPropagation(); queueRetry(it.id); });
      const xb = el('button', 'x', qArmed === it.id ? 'Discard?' : 'Discard'); xb.addEventListener('click', (e) => { e.stopPropagation(); queueDiscard(it.id); });
      li.append(rb, xb);
      const why = it.lastError ? `${it.attempts} attempt${it.attempts === 1 ? '' : 's'}: ${it.lastError}` : '';
      if (why || it.slimmed) li.append(el('span', 'why' + (it.state === 'failed' ? ' bad' : ''), (why || '') + (it.slimmed ? `${why ? ' · ' : ''}${it.slimmed} dropped (too big)` : '')));
      li.addEventListener('click', () => { qSel = i; qArmed = ''; renderQueue(); });
      ul.append(li);
    });
    if (!qItems.length) ul.append(el('li', '', 'Nothing waiting: every clip was filed.'));
    wk.append(ul);
  }
  async function refreshQueue() {
    const r = await bg('queue_state');
    if (wkMode !== 'queue') return;
    qItems = (r && r.items) || [];
    qSel = Math.max(0, Math.min(qSel, qItems.length - 1));
    renderQueue();
  }
  async function openQueue() {
    const u = ensureUI();
    wkMode = 'queue'; qSel = 0; qArmed = '';
    u.wk.classList.remove('hidden');
    qItems = []; renderQueue();
    bg('queue', { action: 'kick' });   // retry what is due, same as opening the popup
    await refreshQueue();
  }
  async function queueRetry(id) {
    toast('Retrying…');
    const r = id ? await bg('queue_retry_item', id) : await bg('queue_retry');
    toast(r.text || r.error || 'Done', r.ok && !r.pending ? 'ok' : r.ok ? 'warn' : 'err');
    qArmed = ''; if (wkMode === 'queue') await refreshQueue();
  }
  async function queueDiscard(id) {
    if (qArmed !== id) { qArmed = id; qSel = Math.max(0, qItems.findIndex(x => x.id === id)); renderQueue(); return; }
    qArmed = '';
    await bg('queue_discard', id);
    toast('Discarded from the queue');
    if (wkMode === 'queue') await refreshQueue();
  }
  function onQueueKey(e) {
    const k = e.key;
    const cur = qItems[qSel];
    if (k === 'j' || k === 'ArrowDown') { qSel = Math.min(qItems.length - 1, qSel + 1); qArmed = ''; renderQueue(); }
    else if (k === 'k' || k === 'ArrowUp') { qSel = Math.max(0, qSel - 1); qArmed = ''; renderQueue(); }
    else if ((k === 'Enter' || k === 'r') && cur) queueRetry(cur.id);
    else if (k === 'R') queueRetry(null);
    else if (k === 'x' && cur) queueDiscard(cur.id);
    else if (k === keymap.queue) closeLeader();
    else qArmed = '';
  }

  // Opened by the browser shortcut while an embedded frame (iframe, shadow-hosted iframe, fencedframe,
  // embed, object) has focus: the keys that follow would go to it, not to this frame's listener. Pull
  // focus back to the top window, and restore it if the user cancels the menu with Esc / Ctrl+G.
  let wkPrevFocus = null;
  function reclaimFocus() {
    wkPrevFocus = null;
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    if (!a || !/^(i?frame|fencedframe|embed|object)$/i.test(a.tagName || '')) return;
    wkPrevFocus = a;
    try { a.blur(); } catch (_) { /* cross-origin quirks */ }
    try { window.focus(); } catch (_) { /* ignore */ }
  }

  // Key-catcher input: while the leader menu / preview / queue is open, keyboard-navigation extensions
  // (Vimium, Tridactyl, Surfingkeys) and sites with capture-phase shortcuts (Reddit, GitHub, Gmail)
  // register earlier than document_idle and intercept single keys like `r` unless an editable element
  // holds focus. Focusing a visually-hidden readonly <input> directly under <html> (outside body so
  // reader view's `body > :not(...)` rule never hides it) puts those handlers into insert/typing mode
  // so keys pass straight to onLeaderKey(). Any page selection is snapshotted first and restored on close.
  let wkCatcher = null, wkSavedSel = null;
  function saveSelection() {
    wkSavedSel = null;
    try {
      const s = window.getSelection();
      if (!s || s.isCollapsed || !s.rangeCount) return;
      wkSavedSel = [];
      for (let i = 0; i < s.rangeCount; i++) wkSavedSel.push(s.getRangeAt(i).cloneRange());
    } catch (_) { wkSavedSel = null; }
  }
  function restoreSelection() {
    const saved = wkSavedSel; wkSavedSel = null;
    if (!saved || !saved.length) return;
    try {
      const s = window.getSelection();
      if (!s) return;
      s.removeAllRanges();
      for (const r of saved) if (r.startContainer && r.startContainer.isConnected) s.addRange(r);
    } catch (_) { /* ignore */ }
  }
  function removeKeyCatcher() {
    const c = wkCatcher; wkCatcher = null;
    if (!c) return;
    try { c.blur(); } catch (_) { /* ignore */ }
    try { c.remove(); } catch (_) { /* ignore */ }
  }
  function mountKeyCatcher() {
    removeKeyCatcher();
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    if (a && isTyping(a)) return;
    saveSelection();
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.readOnly = true;
    inp.setAttribute('inputmode', 'none');
    inp.setAttribute('aria-label', 'Org Clipper keys');
    inp.dataset.oclKeyCatcher = '1';
    inp.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0;margin:0;clip:rect(0,0,0,0)';
    inp.addEventListener('blur', () => {
      if (wkCatcher !== inp) return;
      if (wkMode === 'menu' || wkMode === 'preview' || wkMode === 'queue') closeLeader(true);
    });
    (document.documentElement || document.body).appendChild(inp);
    wkCatcher = inp;
    try { inp.focus({ preventScroll: true }); } catch (_) { try { inp.focus(); } catch (__) { /* ignore */ } }
  }

  async function openLeader() {
    reclaimFocus();
    const u = ensureUI();
    wkMode = 'menu';
    u.wk.classList.remove('hidden');
    renderMenu();
    mountKeyCatcher();
    const r = await bg('state');
    if (wkMode !== 'menu') return;
    if (r && r.ok) wkState = { templates: r.templates || [], active: r.active, text: r.text, state: r.state, hint: r.hint || '', queue: r.queue };
    else wkState = { ...wkState, text: (r && r.error) || 'no answer', state: 'offline' };
    renderMenu();
  }

  function closeLeader(restoreFocus = false) {
    wkMode = null;
    wkActiveInput = null;
    removeKeyCatcher();
    if (ui) { ui.wk.classList.add('hidden'); replaceWk(ui.wk); }
    restoreSelection();
    const prev = wkPrevFocus;
    wkPrevFocus = null;
    if (restoreFocus && prev && prev.isConnected) { try { prev.focus(); } catch (_) { /* ignore */ } }
  }

  function hoveredOrLast() {
    const hov = scope().querySelectorAll(`mark.${MARK_CLASS}:hover`);
    const m = hov[hov.length - 1];
    if (m) return m.dataset.oclId;
    const last = highlights.slice().sort((a, b) => String(a.created || '').localeCompare(String(b.created || ''))).pop();
    return last && last.id;
  }

  async function runAction(a) {
    switch (a) {
      case 'toggle_highlighter': setMode(!mode); toast(mode ? 'Highlighter on: select text · y highlight · 1-6 colour · Esc off' : 'Highlighter off'); return;
      case 'highlight_selection': { const h = highlightSelection(); if (h) toast(`Highlighted (${color})`, 'ok'); return; }
      case 'annotate': { const id = hoveredOrLast(); if (id) openEditor(id); else toast('No highlights yet', 'err'); return; }
      case 'delete_highlight': {
        const id = hoveredOrLast(); if (!id) { toast('No highlights to delete', 'err'); return; }
        const h = highlights.find(x => x.id === id); remove(id);
        toast(`Deleted highlight “${((h && h.text) || '').slice(0, 50)}”`); return;
      }
      case 'toggle_reader': {
        if (window.__orgClipperReader) {
          try { await window.__orgClipperReader.toggle(); }
          catch (e) { toast('Reader view: ' + ((e && e.message) || e), 'err'); }
          return;
        }
        const r = await bg('reader_toggle');
        if (!r.ok) toast(r.error || 'Reader view is not available here', 'err');
        return;
      }
      case 'next_template': case 'prev_template': {
        const r = await bg(a);
        if (r.ok) { wkState.active = r.active; wkState.text = r.text; }
        toast(r.ok ? r.text : r.error, r.ok ? '' : 'err');
        return;
      }
      case 'pick_template': wkMode = 'pick'; pickSel = 0; replaceWk(ensureUI().wk); renderPick('');
        if (!wkState.templates.length) { const r = await bg('state'); if (wkMode !== 'pick') return; if (r.ok) { wkState = { templates: r.templates, active: r.active, text: r.text, state: r.state, hint: r.hint || '' }; renderPick(''); } }
        return;
      case 'edit_tags': return openTags();
      case 'edit_fields': return openFields(null, null);
      case 'clear_tags': {
        const r = await bg('tags_clear');
        toast(r.text || 'Tags cleared', r.ok ? 'ok' : 'err');
        return;
      }
      case 'queue': return openQueue();
      case 'preview': {
        wkMode = 'preview';
        const wk = ensureUI().wk; wk.classList.remove('hidden'); replaceWk(wk, el('div', 'hd', 'Preview… (Esc closes)'));
        const r = await bg('preview');
        if (wkMode !== 'preview') return;
        const hd = el('div', 'hd'); hd.append(el('b', '', 'Preview'), el('span', 'tp', wkState.text || ''), el('span', 'st', 'Esc close · c clip'));
        const pre = el('pre', '', r.ok ? r.text : 'Error: ' + r.error);
        replaceWk(wk, hd, pre);
        return;
      }
      default: {
        const r = await bg(a);
        if (r.needs_fields) return openFields(r, a);   // the template asks something first
        if (!r.ok && r.error && !/^clip/.test(a)) toast(r.error, 'err');
        else if (r.ok && r.text) toast(r.text, 'ok');
      }
    }
  }

  // color-key.js normally loads first (manifest order, ensureHighlighter); if a tab got this script without it,
  // a missing helper means "not a colour key" rather than a ReferenceError that aborts the key dispatch
  const colorIndex = (e) => (typeof oclColorIndexFromEvent === 'function' ? oclColorIndexFromEvent(e) : 0);

  const STAY_OPEN = new Set(['next_template', 'prev_template']);

  function onLeaderKey(e) {
    const k = e.key;
    if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (k === 'Escape' || (e.ctrlKey && k === 'g')) { closeLeader(true); return; }
    if (wkMode === 'preview') { if (k === keymap.clip) { closeLeader(); runAction('clip'); } else closeLeader(); return; }
    if (wkMode === 'queue') { onQueueKey(e); return; }
    const ni = colorIndex(e);
    if (ni) { color = COLORS[ni - 1]; renderBar(); renderMenu(); toast('Colour: ' + color); return; }
    const a = !e.ctrlKey && !e.altKey && !e.metaKey && keyByChar[k];
    if (!a) { toast(`${k === ' ' ? 'Space' : k} is not bound (Esc closes)`, 'err'); return; }
    if (STAY_OPEN.has(a)) { runAction(a).then(() => { if (wkMode === 'menu') renderMenu(); }); return; }
    if (a !== 'pick_template' && a !== 'preview' && a !== 'queue' && a !== 'edit_tags' && a !== 'edit_fields') closeLeader();
    else if (a === 'pick_template' || a === 'edit_tags' || a === 'edit_fields') { removeKeyCatcher(); restoreSelection(); }
    runAction(a);
  }

  window.addEventListener('keydown', e => {
    if (!e.isTrusted) return;
    if (comboMatches(e, leaderCombo)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (wkMode) closeLeader(); else openLeader();
      return;
    }
    if (wkMode === 'pick' || wkMode === 'tags' || wkMode === 'fields') {
      if (e.key === 'Escape' || (e.ctrlKey && e.key === 'g')) {
        const ae = ui && document.activeElement === ui.host && ui.root && ui.root.activeElement;
        const focusedControlInWk = ae && ui.wk.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName || '');
        if (!focusedControlInWk) {
          e.preventDefault(); e.stopImmediatePropagation();
          if (wkMode === 'pick') closeLeader();
          else if (wkMode === 'tags') keepTags();
          else cancelFields();
        }
      }
      return; // the overlay input handles its own keys
    }
    if (wkMode) { onLeaderKey(e); return; }
    // While the annotation pop is open, leave bare keys alone (isTyping also
    // walks open shadow roots, and focus on a bar swatch must still get 1-6).
    const inEditor = ui && !ui.pop.classList.contains('hidden');
    if (inEditor || isTyping(e.target) || isTyping(document.activeElement)) return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    // highlighter mode: the highlight keys work without the leader
    if (!mode) return;
    if (e.key === 'Escape') { if (ui && !ui.pop.classList.contains('hidden')) return; e.preventDefault(); setMode(false); toast('Highlighter off'); return; }
    const ni = colorIndex(e);
    if (ni) { e.preventDefault(); e.stopImmediatePropagation(); color = COLORS[ni - 1]; renderBar(); toast('Colour: ' + color); return; }
    const a = keyByChar[e.key];
    if (a && HL_ACTIONS.includes(a)) { e.preventDefault(); e.stopImmediatePropagation(); runAction(a); }
  }, true);

  // ---------------------------------------------------------------- events
  document.addEventListener('mouseup', e => {
    if (!mode || e.button !== 0) return;
    if (ui && e.composedPath().includes(ui.host)) return;
    setTimeout(() => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) highlightSelection();
    }, 0);
  }, true);

  document.addEventListener('click', e => {
    const m = e.target.closest && e.target.closest(`mark.${MARK_CLASS}`);
    if (!m) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    if (!mode && e.target.closest('a[href]')) return;
    e.preventDefault();
    e.stopPropagation();
    openEditor(m.dataset.oclId, m);
  }, true);

  document.addEventListener('keydown', e => {
    if ((e.key === 'Escape' || (e.ctrlKey && e.key === 'g')) && ui && !ui.pop.classList.contains('hidden')) {
      e.preventDefault();
      closeEditor();
    }
  });

  try {
    chrome.storage.onChanged.addListener(ch => { if ((ch['queue:index'] || ch['queue:status']) && wkMode === 'queue') refreshQueue(); });
  } catch (_) { /* extension reloaded */ }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    switch (msg && msg.type) {
      case 'ocl:toggle': setMode(msg.on === undefined ? !mode : !!msg.on); reply({ mode }); break;
      case 'ocl:state': reply({ mode, color, count: highlights.length, colors: COLORS }); break;
      case 'ocl:setColor': if (COLORS.includes(msg.color)) color = msg.color; renderBar(); reply({ color }); break;
      case 'ocl:highlightSelection': { const h = highlightSelection({ askNote: !!msg.askNote, color: msg.color }); reply({ ok: !!h, id: h && h.id }); break; }
      case 'ocl:list': reply({ highlights: exportHighlights() }); break;
      case 'ocl:update': reply({ ok: !!update(msg.id, msg.patch || {}) }); break;
      case 'ocl:remove': remove(msg.id); reply({ ok: true }); break;
      case 'ocl:clear': clearAll(); reply({ ok: true }); break;
      case 'ocl:edit': openEditor(msg.id); reply({ ok: true }); break;
      case 'ocl:toast': toast(msg.text, msg.kind || ''); reply({ ok: true }); break;
      case 'ocl:leader': if (wkMode) closeLeader(); else openLeader(); reply({ ok: true }); break;
      case 'ocl:keystate': reply({ wkMode, mode, color, leader: keySettings.leader, queueItems: wkMode === 'queue' ? qItems.length : 0,
        tags: tagSet.slice(), fields: wkMode === 'fields' ? { idx: fIdx, form: fForm, values: { ...fVals } } : null, toast: (ui && !ui.tst.classList.contains('hidden')) ? ui.tst.textContent : '' }); break;
      default: return false;
    }
    return false;
  });

  window.__orgClipperHL = { exportHighlights, highlightSelection, setMode, toast, count: () => highlights.length, pageKey,
    setRoot, isOn: () => mode, colors: COLORS, color: () => color, setColor: (c) => { if (COLORS.includes(c)) { color = c; renderBar(); } },
    openEditor, editorOpen: () => !!ui && !ui.pop.classList.contains('hidden'), openQueue, openTags, openFields,
    keys: () => ({ wkMode, mode, color, active: wkState.active, text: wkState.text }),
    // test hook: inspect the key-menu panel inside the shadow root
    _panel: () => (ui && !ui.wk.classList.contains('hidden')) ? { text: ui.wk.textContent,
      buttons: [...ui.wk.querySelectorAll('button')].map(b => ({ text: b.textContent, rect: b.getBoundingClientRect().toJSON() })),
      items: [...ui.wk.querySelectorAll('li.q')].map(l => l.querySelector('.ti').textContent),
      inputs: [...ui.wk.querySelectorAll('input, select')].map(i => i.value) } : null,
    _toast: () => (ui && !ui.tst.classList.contains('hidden')) ? { text: ui.tst.textContent, kind: ui.tst.className } : null,
    // test hook: what the page surface's theme painted inside the shadow root
    _theme: () => {
      const cs = (e) => getComputedStyle(e);
      const mk = document.querySelector('mark.org-clipper-hl');
      return { ui: ui ? { id: ui.host.dataset.oclThemeId, mode: ui.host.dataset.theme, bar: cs(ui.bar).backgroundColor, barBorder: cs(ui.bar).borderTopLeftRadius,
          wk: cs(ui.wk).backgroundColor, tst: cs(ui.tst).backgroundColor, fg: cs(ui.bar).color, swYellow: cs(ui.bar.querySelector('.sw[data-c=yellow]')).backgroundColor,
          custom: ui.root.querySelectorAll('style')[1].textContent } : null,
        root: { yellow: document.documentElement.style.getPropertyValue('--ocl-hl-yellow'), line: document.documentElement.style.getPropertyValue('--ocl-hl-line') },
        mark: mk ? { bg: cs(mk).backgroundColor, line: cs(mk).textDecorationLine, color: mk.dataset.oclColor } : null };
    } };

  load().then(() => {
    // late-rendering pages: try again for highlights that were not found yet
    setTimeout(restore, 1200);
    setTimeout(restore, 4000);
  });
})();
