// Org Web Clipper: persistent highlighter with per-highlight annotations.
// Highlights are stored per normalized URL in chrome.storage.local and
// re-anchored on load with a text quote (text + prefix + suffix).
(() => {
  if (window.__orgClipperHL) return;

  const COLORS = ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'ORG-CLIPPER-UI']);
  const CTX = 40;
  const MARK_CLASS = 'org-clipper-hl';

  let highlights = []; // {id,text,display,prefix,suffix,color,note,created,html}
  let mode = false;
  let color = 'yellow';
  let index = null; // cached text index; null when stale
  let ui = null;
  const pageKey = keyFor(location.href);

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
    for (let p = n.parentNode; p && p !== document; p = p.parentNode) {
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
    const w = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, { acceptNode });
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
    const pending = highlights.filter(h => !document.querySelector(`mark.${MARK_CLASS}[data-ocl-id="${CSS.escape(h.id)}"]`));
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
    document.querySelectorAll(`mark.${MARK_CLASS}`).forEach((m, i) => {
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
      found: !!document.querySelector(`mark.${MARK_CLASS}[data-ocl-id="${CSS.escape(h.id)}"]`),
    }));
  }

  // ---------------------------------------------------------------- UI (shadow DOM)
  // gruvbox; :host([data-theme=light]) is set from the extension's theme setting
  const CSS_UI = `
    :host { all: initial; --bg: #282828; --bg0: #1d2021; --bg1: #3c3836; --bg2: #504945; --fg: #ebdbb2;
      --dim: #a89984; --accent: #fabd2f; --on-accent: #282828; --red: #fb4934; --green: #b8bb26; --blue: #83a598; }
    :host([data-theme=light]) { --bg: #fbf1c7; --bg0: #f9f5d7; --bg1: #ebdbb2; --bg2: #d5c4a1; --fg: #3c3836;
      --dim: #7c6f64; --accent: #b57614; --on-accent: #fbf1c7; --red: #9d0006; --green: #79740e; --blue: #076678; }
    * { box-sizing: border-box; font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .bar, .pop, .toast { position: fixed; z-index: 2147483647; background: var(--bg); color: var(--fg);
      border: 1px solid var(--bg2); border-radius: 8px; box-shadow: 0 6px 24px rgba(0,0,0,.35); }
    .bar { right: 16px; bottom: 16px; display: flex; gap: 6px; align-items: center; padding: 6px 8px; }
    .bar .label { color: var(--accent); font-weight: 600; margin-right: 4px; }
    .sw { width: 20px; height: 20px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; padding: 0; }
    .sw.on { border-color: var(--fg); }
    .sw[data-c=yellow] { background: #fabd2f; } .sw[data-c=orange] { background: #fe8019; }
    .sw[data-c=green] { background: #b8bb26; } .sw[data-c=aqua] { background: #8ec07c; }
    .sw[data-c=blue] { background: #83a598; } .sw[data-c=purple] { background: #d3869b; }
    button.t { background: var(--bg1); color: var(--fg); border: 0; border-radius: 5px; padding: 4px 9px; cursor: pointer; }
    button.t:hover { background: var(--accent); color: var(--on-accent); }
    button.danger:hover { background: var(--red); color: var(--bg); }
    .pop { width: 300px; padding: 10px; }
    .pop .q { max-height: 72px; overflow: hidden; color: var(--dim); font-style: italic; margin-bottom: 8px; }
    .pop textarea { width: 100%; min-height: 70px; resize: vertical; background: var(--bg0); color: var(--fg);
      border: 1px solid var(--bg2); border-radius: 5px; padding: 6px; outline: none; }
    .pop textarea:focus { border-color: var(--blue); }
    .row { display: flex; gap: 6px; align-items: center; margin-top: 8px; }
    .grow { flex: 1; }
    .toast { left: 50%; transform: translateX(-50%); top: 16px; padding: 8px 14px; }
    .toast.err { border-color: var(--red); } .toast.ok { border-color: var(--green); }
    .hidden { display: none !important; }`;

  function applyTheme(host) {
    const set = (t) => {
      const light = t === 'light' || (t !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches);
      host.dataset.theme = light ? 'light' : 'dark';
    };
    set('auto');
    try {
      chrome.storage.local.get('settings').then(g => set(((g && g.settings) || {}).theme || 'auto')).catch(() => {});
      chrome.storage.onChanged.addListener((ch) => { if (ch.settings) set(((ch.settings.newValue) || {}).theme || 'auto'); });
    } catch (_) { /* extension reloaded */ }
  }

  function ensureUI() {
    if (ui) return ui;
    const host = document.createElement('org-clipper-ui');
    const root = host.attachShadow({ mode: 'closed' });
    applyTheme(host);
    const style = document.createElement('style');
    style.textContent = CSS_UI;
    root.appendChild(style);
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
      <div class="toast hidden"></div>`;
    // parsed in an inert document (static markup), then adopted into the shadow root
    root.append(...new DOMParser().parseFromString(markup, 'text/html').body.childNodes);
    (document.body || document.documentElement).appendChild(host);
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
    ui = { host, root, bar, pop, tst };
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
    const el = anchorEl || document.querySelector(`mark.${MARK_CLASS}[data-ocl-id="${CSS.escape(id)}"]`);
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
    if (e.key === 'Escape' && ui && !ui.pop.classList.contains('hidden')) closeEditor();
  });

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
      default: return false;
    }
    return false;
  });

  window.__orgClipperHL = { exportHighlights, highlightSelection, setMode, toast, count: () => highlights.length, pageKey };

  load().then(() => {
    // late-rendering pages: try again for highlights that were not found yet
    setTimeout(restore, 1200);
    setTimeout(restore, 4000);
  });
})();
