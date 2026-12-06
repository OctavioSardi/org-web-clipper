// HTML -> Org in plain JavaScript (Local mode, 0.9): a port of the receiver's
// cleaner + `pandoc -f html -t org --wrap=auto --columns=80` + tidy_org + the
// hl-marks.lua filter. No DOM needed (runs in the service worker, pages and node).
//
//   OclOrg.htmlToOrg(html, { baseUrl, markAs: 'unwrap'|'strong'|'em'|'org', wrap: 'auto'|'none', columns: 80 })
//   OclOrg.htmlListToOrg([html...], { baseUrl })   // highlights: one line per paragraph
//
// Golden tests (extension-tests/golden) compare this with the real pandoc output.
(function (root) {
  'use strict';

  // ---- the receiver's cleaner (server/org_clipper_server.py _Cleaner) -----------------
  const DROP = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'canvas', 'form',
    'button', 'input', 'select', 'textarea', 'dialog', 'math', 'head', 'title', 'meta', 'link', 'source', 'track', 'audio',
    'video', 'map', 'area', 'nav', 'aside']);
  const UNWRAP = new Set(['span', 'div', 'section', 'article', 'main', 'header', 'footer', 'font', 'center', 'picture', 'body',
    'html', 'label', 'small', 'big', 'abbr', 'time', 'data', 'cite', 'address', 'details', 'summary', 'hgroup', 'ins', 'bdi',
    'bdo', 'wbr', 'u']);
  const VOID = new Set(['br', 'hr', 'img', 'wbr', 'meta', 'link', 'source', 'track', 'input', 'area', 'base', 'col', 'embed', 'param']);
  const LANG_RE = /(?:^|\s)(?:language|lang|highlight-source|brush:)[-:]?\s*([A-Za-z0-9_+#-]+)/;
  const COLORS = new Set(['yellow', 'orange', 'green', 'aqua', 'blue', 'purple', 'red', 'pink']);

  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', shy: '\u00ad', copy: '©', reg: '®',
    trade: '™', mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
    laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', bull: '•', middot: '·', deg: '°', plusmn: '±', times: '×', divide: '÷',
    para: '¶', sect: '§', euro: '€', pound: '£', yen: '¥', cent: '¢', iexcl: '¡', iquest: '¿', ensp: '\u2002', emsp: '\u2003',
    thinsp: '\u2009', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f', dagger: '†', Dagger: '‡', permil: '‰',
    prime: '′', Prime: '″', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', rArr: '⇒', lArr: '⇐', hArr: '⇔',
    minus: '−', le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', hearts: '♥', check: '✓', frac12: '½', frac14: '¼',
    frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ', not: '¬', macr: '¯', acute: '´', cedil: '¸', ordf: 'ª',
    ordm: 'º', curren: '¤', brvbar: '¦', uml: '¨', szlig: 'ß', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó',
    uacute: 'ú', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', ntilde: 'ñ', Ntilde: 'Ñ', agrave: 'à',
    egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù', auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü', Auml: 'Ä',
    Ouml: 'Ö', Uuml: 'Ü', acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û', ccedil: 'ç', Ccedil: 'Ç', atilde: 'ã',
    otilde: 'õ', aring: 'å', Aring: 'Å', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø', yuml: 'ÿ', yacute: 'ý',
    eth: 'ð', thorn: 'þ', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', lambda: 'λ', mu: 'μ', pi: 'π',
    sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', tab: '\t', newline: '\n' };
  const C1 = { 128: 8364, 130: 8218, 131: 402, 132: 8222, 133: 8230, 134: 8224, 135: 8225, 136: 710, 137: 8240, 138: 352,
    139: 8249, 140: 338, 142: 381, 145: 8216, 146: 8217, 147: 8220, 148: 8221, 149: 8226, 150: 8211, 151: 8212, 152: 732,
    153: 8482, 154: 353, 155: 8250, 156: 339, 158: 382, 159: 376 };

  function charRef(num) {
    let n = num;
    if (C1[n]) n = C1[n];
    if (!n || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '\ufffd';
    return String.fromCodePoint(n);
  }
  function decodeEntities(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([A-Za-z][A-Za-z0-9]*);?)/g, (m, hex, dec, name) => {
      if (hex) return charRef(parseInt(hex, 16));
      if (dec) return charRef(parseInt(dec, 10));
      if (Object.prototype.hasOwnProperty.call(ENT, name) && (m.endsWith(';') || /^(amp|lt|gt|quot|nbsp|copy|reg)$/.test(name))) return ENT[name];
      return m;
    });
  }

  // HTML tokens, like Python's HTMLParser: {t:'start', tag, attrs, self}, {t:'end', tag}, {t:'text', s}
  const RAWTEXT = new Set(['script', 'style']);
  function tokenize(html) {
    const out = [];
    const n = html.length;
    let i = 0;
    let text = '';
    const flush = () => { if (text) { out.push({ t: 'text', s: decodeEntities(text) }); text = ''; } };
    while (i < n) {
      const lt = html.indexOf('<', i);
      if (lt < 0) { text += html.slice(i); break; }
      text += html.slice(i, lt);
      i = lt;
      const c = html[i + 1];
      if (html.startsWith('<!--', i)) {
        const e = html.indexOf('-->', i + 4);
        i = e < 0 ? n : e + 3;
        continue;
      }
      if (c === '!' || c === '?') {
        const e = html.indexOf('>', i);
        i = e < 0 ? n : e + 1;
        continue;
      }
      if (c === '/') {
        const m = /^<\/([A-Za-z][^\t\n\r\f />]*)[^>]*>/.exec(html.slice(i, i + 300));
        if (m) { flush(); out.push({ t: 'end', tag: m[1].toLowerCase() }); i += m[0].length; continue; }
        const e = html.indexOf('>', i);
        if (/^<\/[\s>]/.test(html.slice(i, i + 3)) || e < 0) { text += '<'; i += 1; continue; }
        i = e + 1;   // </ junk> : ignored like a bogus comment
        continue;
      }
      if (!/[A-Za-z]/.test(c || '')) { text += '<'; i += 1; continue; }
      // start tag
      let j = i + 1;
      while (j < n && !/[\t\n\r\f />]/.test(html[j])) j++;
      const tag = html.slice(i + 1, j).toLowerCase();
      const attrs = {};
      let self = false;
      for (;;) {
        while (j < n && /[\t\n\r\f ]/.test(html[j])) j++;
        if (j >= n) break;
        if (html[j] === '>') { j++; break; }
        if (html[j] === '/' && html[j + 1] === '>') { self = true; j += 2; break; }
        if (html[j] === '/') { j++; continue; }
        let k = j;
        while (k < n && !/[\t\n\r\f />=]/.test(html[k])) k++;
        if (k === j) k++;
        const name = html.slice(j, k).toLowerCase();
        j = k;
        while (j < n && /[\t\n\r\f ]/.test(html[j])) j++;
        let val = null;
        if (html[j] === '=') {
          j++;
          while (j < n && /[\t\n\r\f ]/.test(html[j])) j++;
          const q = html[j];
          if (q === '"' || q === "'") {
            const e = html.indexOf(q, j + 1);
            val = html.slice(j + 1, e < 0 ? n : e);
            j = e < 0 ? n : e + 1;
          } else {
            let e = j;
            while (e < n && !/[\t\n\r\f >]/.test(html[e])) e++;
            val = html.slice(j, e);
            j = e;
          }
          val = decodeEntities(val);
        }
        if (!(name in attrs)) attrs[name] = val == null ? '' : val;
      }
      flush();
      out.push({ t: 'start', tag, attrs, self });
      i = j;
      if (RAWTEXT.has(tag) && !self) {
        const re = new RegExp('</' + tag + '\\s*>', 'i');
        const m = re.exec(html.slice(i));
        const e = m ? i + m.index : n;
        // raw text is dropped by the cleaner anyway (script/style are DROP)
        i = e;
      }
    }
    flush();
    return out;
  }

  function pickSrcset(srcset) {
    let best = null, bestW = -1;
    for (const part of srcset.split(',')) {
      const bits = part.trim().split(/\s+/).filter(Boolean);
      if (!bits.length) continue;
      let w = 1;
      if (bits.length > 1) { const v = parseFloat(bits[1].replace(/[wx]+$/, '')); w = isNaN(v) || !/^[0-9.eE+-]+$/.test(bits[1].replace(/[wx]+$/, '')) ? 1 : v; }
      if (w > bestW) { best = bits[0]; bestW = w; }
    }
    return best;
  }

  // Python's urllib.parse.urljoin (no normalization, unlike new URL())
  function splitUrl(u) {
    const m = /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(u) || [];
    return { scheme: m[1], netloc: m[2], path: m[3] || '', query: m[4], frag: m[5] };
  }
  function removeDots(path) {
    const segs = path.split('/');
    const out = [];
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k];
      if (s === '..') { if (out.length > 1) out.pop(); if (k === segs.length - 1) out.push(''); }
      else if (s === '.') { if (k === segs.length - 1) out.push(''); }
      else out.push(s);
    }
    return out.join('/') || '/';
  }
  function absUrl(url, base) {
    url = url.trim();
    if (!url || !base) return url;
    const b = splitUrl(base);
    const u = splitUrl(url);
    const join = (scheme, netloc, path, query, frag) =>
      (scheme ? scheme + ':' : '') + (netloc != null ? '//' + netloc : '') + path + (query != null ? '?' + query : '') + (frag != null ? '#' + frag : '');
    if (u.scheme && u.scheme.toLowerCase() !== (b.scheme || '').toLowerCase()) return url;
    if (u.scheme && !/^(https?|file|ftp)$/i.test(u.scheme)) return url;
    const scheme = (u.scheme || b.scheme || '').toLowerCase() || undefined;
    if (u.netloc != null) return join(scheme, u.netloc, u.path, u.query, u.frag);
    if (!u.path && u.query == null) return join(scheme, b.netloc, b.path, b.query, u.frag != null ? u.frag : b.frag);
    if (!u.path) return join(scheme, b.netloc, b.path, u.query, u.frag);
    let path;
    if (u.path[0] === '/') path = removeDots(u.path);
    else {
      const dir = b.path.slice(0, b.path.lastIndexOf('/') + 1) || (b.netloc != null ? '/' : '');
      path = removeDots(dir + u.path);
    }
    return join(scheme, b.netloc, path, u.query, u.frag);
  }

  // clean -> a tree of {tag, attrs, children} / {text}
  function cleanTree(html, baseUrl, markAs) {
    const rootEl = { tag: '#root', attrs: {}, children: [] };
    const stack = [];        // {name: tag|null, el}
    let cur = rootEl;
    let dropDepth = 0;
    const dropTag = [];
    const open = (tag, attrs) => {
      const el = { tag, attrs, children: [] };
      cur.children.push(el);
      return el;
    };
    const curEl = () => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].el) return stack[i].el; return rootEl; };
    for (const tk of tokenize(html || '')) {
      if (tk.t === 'text') { if (!dropDepth) cur.children.push({ text: tk.s }); continue; }
      if (tk.t === 'start') {
        const tag = tk.tag;
        const self = tk.self;
        if (dropDepth) { if (tag === dropTag[dropTag.length - 1] && !VOID.has(tag) && !self) dropDepth++; continue; }
        if (DROP.has(tag)) { if (!VOID.has(tag) && !self) { dropDepth = 1; dropTag.push(tag); } continue; }
        const a = tk.attrs;
        if (markAs === 'org' && (tag === 'mark' || tag === 'span') && a['data-hl']) {
          const color = a['data-hl'].toLowerCase().replace(/[^a-z]/g, '').slice(0, 20) || 'yellow';
          const attrs = { hl: color };
          const hid = (a['data-hl-id'] || '').replace(/[^\w-]/g, '').slice(0, 100);
          if (hid) attrs['hl-id'] = hid;
          const note = (a['data-note'] || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
          if (note) attrs.note = note;
          const el = open('span', attrs);
          if (!self) { stack.push({ name: 'span', el }); cur = el; }
          continue;
        }
        let t = tag;
        if (t === 'mark') {
          t = { strong: 'strong', em: 'em' }[markAs] || '';
          if (!t) { stack.push({ name: null, el: null }); continue; }
        }
        if (UNWRAP.has(t)) { if (!VOID.has(t) && !self) stack.push({ name: null, el: null }); continue; }
        const attrs = {};
        if (t === 'img') {
          let src = a.src || '';
          for (const alt of ['data-src', 'data-original', 'data-lazy-src', 'data-url']) {
            if (a[alt] && (!src || src.startsWith('data:'))) src = a[alt];
          }
          if ((!src || src.startsWith('data:')) && (a.srcset || a['data-srcset'])) src = pickSrcset(a.srcset || a['data-srcset']) || src;
          if (!src || src.startsWith('data:')) continue;
          attrs.src = absUrl(src, baseUrl);
          if (a.alt) attrs.alt = a.alt;
          if (a.title) attrs.title = a.title;
        } else if (t === 'a') {
          const href = (a.href || '').trim();
          if (!href || href.startsWith('#') || /^(javascript|data):/i.test(href)) { stack.push({ name: null, el: null }); continue; }
          attrs.href = absUrl(href, baseUrl);
          if (a.title) attrs.title = a.title;
        } else if (t === 'pre' || t === 'code') {
          const m = LANG_RE.exec(a.class || '');
          if (m) attrs.lang = m[1].toLowerCase();
        } else if (t === 'td' || t === 'th') {
          if (a.colspan) attrs.colspan = a.colspan;
          if (a.rowspan) attrs.rowspan = a.rowspan;
        } else if (t === 'ol') {
          if (a.start) attrs.start = a.start;
        }
        const el = open(t, attrs);
        if (!VOID.has(t) && !self) { stack.push({ name: t, el }); cur = el; }
        continue;
      }
      // end tag
      const tag = tk.tag;
      if (dropDepth) {
        if (tag === dropTag[dropTag.length - 1]) { dropDepth--; if (!dropDepth) dropTag.pop(); }
        continue;
      }
      if (VOID.has(tag) || !stack.length) continue;
      const want = tag === 'mark' ? new Set(['strong', 'em', 'span', null]) : null;
      for (let i = stack.length - 1; i >= 0; i--) {
        const name = stack[i].name;
        if (name === tag || (want && want.has(name)) || (name === null && (UNWRAP.has(tag) || tag === 'a' || tag === 'mark'))) {
          stack.length = i;
          cur = curEl();
          break;
        }
      }
    }
    return rootEl;
  }

  // ---- reader: tree -> pandoc-like AST ------------------------------------------------
  const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'pre', 'blockquote',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'hr', 'figure', 'figcaption', 'menu', 'dir',
    'fieldset', 'legend', 'address', 'center', 'noframes', 'frameset', 'frame', 'optgroup', 'option', 'custom-block']);
  const EMPH = { em: 'Emph', i: 'Emph', strong: 'Strong', b: 'Strong', del: 'Strikeout', s: 'Strikeout', strike: 'Strikeout',
    sup: 'Superscript', sub: 'Subscript' };
  const CODE_TAGS = new Set(['code', 'tt', 'samp', 'var']);
  const WS = /[ \t\n\r\f]+/;

  function hasBlock(el) {
    for (const c of el.children || []) {
      if (c.tag && (BLOCK_TAGS.has(c.tag) || hasBlock(c))) return true;
    }
    return false;
  }
  function isBlockEl(c) { return c.tag && BLOCK_TAGS.has(c.tag); }

  function textOf(el) {
    if (el.text != null) return el.text;
    if (el.tag === 'br') return '\n';
    return (el.children || []).map(textOf).join('');
  }

  // inline list normalization (pandoc-types Builder): merge Str, collapse Space, LineBreak eats spaces
  const MELD = new Set(['Emph', 'Strong', 'Underline', 'Superscript', 'Subscript', 'Strikeout', 'SmallCaps']);
  function norm(list) {
    const out = [];
    for (const x of list) {
      const last = out[out.length - 1];
      if (x.t === 'Str') {
        if (!x.s) continue;
        if (last && last.t === 'Str') { last.s += x.s; continue; }
        out.push({ t: 'Str', s: x.s });
      } else if (x.t === 'Space') {
        if (last && (last.t === 'Space' || last.t === 'LineBreak')) continue;
        out.push(x);
      } else if (x.t === 'LineBreak') {
        if (last && last.t === 'Space') out.pop();
        out.push(x);
      } else if (last && last.t === x.t && MELD.has(x.t)) {
        out[out.length - 1] = { t: x.t, c: norm([...last.c, ...x.c]) };
      } else out.push(x);
    }
    return out;
  }
  function trimInl(list) {
    let a = 0, b = list.length;
    while (a < b && list[a].t === 'Space') a++;
    while (b > a && list[b - 1].t === 'Space') b--;
    return list.slice(a, b);
  }
  // extractSpaces: leading / trailing spaces move outside the element
  function wrapInl(make, content) {
    const c = norm(content);
    const lead = c.length && c[0].t === 'Space';
    const trail = c.length > 1 && c[c.length - 1].t === 'Space';
    const inner = c.slice(lead ? 1 : 0, trail ? c.length - 1 : c.length);
    const out = [];
    if (lead) out.push({ t: 'Space' });
    out.push(make(inner));
    if (trail) out.push({ t: 'Space' });
    return out;
  }
  function textInl(s) {
    const out = [];
    const parts = s.split(WS);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) out.push({ t: 'Space' });
      if (parts[i]) out.push({ t: 'Str', s: parts[i] });
    }
    return out;
  }

  const URI_ESC = /[\s<>|"{}[\]^`]/g;
  function escapeURI(u) {
    return u.replace(URI_ESC, ch => encodeURIComponent(ch).replace(/%20/g, '%20') === ch ? ch :
      Array.from(new TextEncoder().encode(ch)).map(b => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join(''));
  }

  // inline content of an element's children; blocks inside inline elements are cut off
  // (pandoc ends the inline element at the first block, the block follows on its own)
  function inlinesOf(children, ctx) {
    let out = [];
    for (const c of children) {
      if (c.text != null) { out = out.concat(textInl(c.text)); continue; }
      if (isBlockEl(c)) { out = out.concat(inlinesOf(c.children, ctx)); continue; }
      out = out.concat(inlineEl(c, ctx));
    }
    return out;
  }
  function inlineEl(el, ctx) {
    const tag = el.tag;
    if (tag === 'br') return [{ t: 'LineBreak' }];
    if (tag === 'img') return [{ t: 'Image', url: escapeURI(el.attrs.src || '') }];
    if (EMPH[tag]) return wrapInl(c => ({ t: EMPH[tag], c }), inlinesOf(el.children, ctx));
    if (CODE_TAGS.has(tag)) {
      if ((el.children || []).some(c => c.tag && c.tag !== 'br')) {
        // pandoc keeps markup inside code as separate pieces
        let out = [];
        for (const c of el.children) {
          if (c.text != null) { const w = c.text.replace(/[ \t\n\r\f]+/g, ' '); if (w) out.push({ t: 'Code', s: w }); }
          else out = out.concat(inlineEl({ ...c, children: [{ tag: 'code', attrs: {}, children: c.children }] }, ctx));
        }
        return out;
      }
      return [{ t: 'Code', s: textOf(el).replace(/[ \t\n\r\f]+/g, ' ') }];
    }
    if (tag === 'kbd') return inlinesOf(el.children, ctx);
    if (tag === 'q') return [{ t: 'Quoted', q: ctx.qdepth % 2 ? "'" : '"', c: norm(inlinesOf(el.children, { ...ctx, qdepth: ctx.qdepth + 1 })) }];
    if (tag === 'a') {
      const url = escapeURI(el.attrs.href || '');
      const c = norm(inlinesOf(el.children, ctx));
      return wrapInl(inner => ({ t: 'Link', url, c: inner }), c);
    }
    if (tag === 'span' && el.attrs.hl) return [{ t: 'Span', attrs: el.attrs, c: norm(inlinesOf(el.children, ctx)) }];
    return inlinesOf(el.children, ctx);
  }

  function para(inl) { const c = trimInl(norm(inl)); return c.length ? { t: 'Para', c } : null; }
  function plain(inl) { const c = trimInl(norm(inl)); return c.length ? { t: 'Plain', c } : null; }

  // block content of a container; inline runs become Plain (fixPlains turns them into Para)
  function blocksOf(children, ctx, inList, noFix) {
    const out = [];
    let run = [];
    const flushRun = () => { const p = plain(run); if (p) out.push(p); run = []; };
    for (const c of children) {
      if (c.text != null) { run.push(...textInl(c.text)); continue; }
      if (isBlockEl(c)) { flushRun(); out.push(...blockEl(c, ctx)); continue; }
      if (hasBlock(c)) {
        // inline element holding blocks: inline part up to the first block, then the rest as blocks
        const kids = c.children;
        let k = 0;
        const head = [];
        while (k < kids.length && !(isBlockEl(kids[k]) || (kids[k].tag && hasBlock(kids[k])))) head.push(kids[k++]);
        run.push(...inlineEl({ ...c, children: head }, ctx));
        flushRun();
        out.push(...blocksOf(kids.slice(k), ctx, inList));
        continue;
      }
      run.push(...inlineEl(c, ctx));
    }
    flushRun();
    return noFix ? out : fixPlains(out, inList);
  }
  function fixPlains(bs, inList) {
    const paraish = b => ['Para', 'CodeBlock', 'Header', 'BlockQuote'].includes(b.t) ||
      (!inList && ['BulletList', 'OrderedList', 'DefinitionList'].includes(b.t));
    if (!bs.some(paraish)) return bs;
    return bs.map(b => b.t === 'Plain' ? { t: 'Para', c: b.c } : b);
  }

  function blockEl(el, ctx) {
    const tag = el.tag;
    const m = /^h([1-6])$/.exec(tag);
    if (m) {
      const c = trimInl(norm(inlinesOf(el.children, ctx)));
      return [{ t: 'Header', level: +m[1], c }];
    }
    switch (tag) {
      case 'p': {
        if (hasBlock(el)) return blocksOf(el.children, ctx, false).map(b => b.t === 'Plain' ? { t: 'Para', c: b.c } : b);
        const p = para(inlinesOf(el.children, ctx));
        return p ? [p] : [];
      }
      case 'hr': return [{ t: 'HorizontalRule' }];
      case 'pre': {
        let lang = el.attrs.lang || '';
        if (!lang) {
          const codes = (el.children || []).filter(c => c.tag);
          const code = codes.length === 1 && codes[0].tag === 'code' ? codes[0] : null;
          if (code && code.attrs.lang) lang = code.attrs.lang;
        }
        let s = textOf(el);
        if (s.startsWith('\n')) s = s.slice(1);
        s = s.replace(/\n$/, '');
        return [{ t: 'CodeBlock', lang, s }];
      }
      case 'blockquote': return [{ t: 'BlockQuote', c: blocksOf(el.children, ctx, false) }];
      case 'ul': case 'ol': case 'menu': case 'dir': {
        const items = [];
        for (const c of el.children) {
          if (c.tag === 'li') items.push(blocksOf(c.children, ctx, true));
          else if (c.tag && (c.tag === 'ul' || c.tag === 'ol') && items.length) items[items.length - 1].push(...blockEl(c, ctx));
          else if (c.tag) items.push(blocksOf([c], ctx, true));
          else if (c.text && c.text.trim()) items.push(blocksOf([c], ctx, true));
        }
        if (tag === 'ol') {
          const st = parseInt(el.attrs.start, 10);
          return [{ t: 'OrderedList', start: isNaN(st) ? 1 : st, items }];
        }
        return [{ t: 'BulletList', items }];
      }
      case 'li': return [{ t: 'BulletList', items: [blocksOf(el.children, ctx, true)] }];
      case 'dl': {
        const items = [];
        let terms = [];
        let defs = [];
        const push = () => { if (terms.length || defs.length) items.push({ term: terms, defs }); terms = []; defs = []; };
        for (const c of el.children) {
          if (c.tag === 'dt') {
            if (defs.length) push();
            const inl = trimInl(norm(inlinesOf(c.children, ctx)));
            terms = terms.length ? norm([...terms, { t: 'LineBreak' }, ...inl]) : inl;
          } else if (c.tag === 'dd') {
            defs.push(blocksOf(c.children, ctx, true));
          }
        }
        push();
        return [{ t: 'DefinitionList', items }];
      }
      case 'dt': case 'dd': { const p = plain(inlinesOf(el.children, ctx)); return p ? [p] : []; }
      case 'table': return [table(el, ctx)];
      case 'figure': {
        let cap = null;
        const body = [];
        for (const c of el.children) {
          if (c.tag === 'figcaption') cap = trimInl(norm(inlinesOf(c.children, ctx)));
          else body.push(c);
        }
        const blocks = blocksOf(body, ctx, false);
        return [{ t: 'Figure', cap: cap && cap.length ? cap : null, c: blocks }];
      }
      case 'figcaption': case 'caption': case 'legend': { const p = plain(inlinesOf(el.children, ctx)); return p ? [p] : []; }
      default: return blocksOf(el.children, ctx, false);
    }
  }

  function table(el, ctx) {
    const rows = [];   // {header:bool, cells:[{blocks, colspan, rowspan}]}
    let caption = null;
    const walk = (node, inHead) => {
      for (const c of node.children || []) {
        if (!c.tag) continue;
        if (c.tag === 'caption') caption = trimInl(norm(inlinesOf(c.children, ctx)));
        else if (c.tag === 'thead') walk(c, 'thead');
        else if (c.tag === 'tbody' || c.tag === 'tfoot') walk(c, 'body');
        else if (c.tag === 'tr') {
          const cells = [];
          for (const d of c.children) {
            if (d.tag === 'td' || d.tag === 'th') {
              cells.push({ th: d.tag === 'th', blocks: blocksOf(d.children, ctx, false, true),
                colspan: Math.max(1, parseInt(d.attrs.colspan, 10) || 1), rowspan: Math.max(1, parseInt(d.attrs.rowspan, 10) || 1) });
            }
          }
          rows.push({ head: inHead, cells });
        }
      }
    };
    walk(el, 'bare');
    // pandoc: the first row is the header when it is in thead or made of th only
    let head = null;
    let body = rows;
    // pandoc: the first thead row is the header; without thead, a first row of th only that is not inside tbody
    const hi = rows.findIndex(r => r.head === 'thead');
    if (hi > 0) rows.unshift(rows.splice(hi, 1)[0]);
    if (rows.length && (rows[0].head === 'thead' || (rows[0].head === 'bare' && rows[0].cells.length && rows[0].cells.every(c => c.th)))) {
      head = rows[0];
      body = rows.slice(1);
    }
    // grid with spans: covered positions become empty cells
    const grid = [];
    const all = head ? [head, ...body] : body;
    const pending = {};   // col -> remaining rows covered
    let ncols = 0;
    for (const r of all) {
      const line = [];
      let col = 0;
      const cells = r.cells.slice();
      while (cells.length || Object.keys(pending).some(k => +k >= col && pending[k] > 0)) {
        if (pending[col] > 0) { line.push([]); pending[col]--; col++; continue; }
        if (!cells.length) { col++; if (col > 1000) break; continue; }
        const c = cells.shift();
        line.push(c.blocks);
        if (c.rowspan > 1) pending[col] = c.rowspan - 1;
        for (let k = 1; k < c.colspan; k++) {
          line.push([]);
          if (c.rowspan > 1) pending[col + k] = c.rowspan - 1;
        }
        col += c.colspan;
      }
      // trim trailing empty pushes from pending holes beyond the row
      grid.push(line);
      ncols = Math.max(ncols, line.length);
    }
    for (const line of grid) while (line.length < ncols) line.push([]);
    return { t: 'Table', caption: caption && caption.length ? caption : null, head: head ? grid[0] : null, rows: head ? grid.slice(1) : grid };
  }

  function readHtml(cleanRoot) {
    return blocksOf(cleanRoot.children, { qdepth: 0 }, false);
  }

  // ---- hl-marks.lua port -----------------------------------------------------------------
  const WRAPPERS = new Set(['Emph', 'Strong', 'Underline', 'Strikeout', 'Superscript', 'Subscript', 'SmallCaps']);
  const isHl = el => el && el.t === 'Span' && el.attrs && el.attrs.hl;
  function mapInlines(blocks, fn) {
    // apply fn to every inline list, bottom-up
    const doInl = list => fn(list.map(x => (x.c && Array.isArray(x.c) && x.t !== 'Table') ? { ...x, c: doInl(x.c) } : x));
    const doBlocks = bs => bs.map(b => {
      switch (b.t) {
        case 'Plain': case 'Para': case 'Header': return { ...b, c: doInl(b.c) };
        case 'BlockQuote': return { ...b, c: doBlocks(b.c) };
        case 'BulletList': case 'OrderedList': return { ...b, items: b.items.map(doBlocks) };
        case 'DefinitionList': return { ...b, items: b.items.map(it => ({ term: doInl(it.term), defs: it.defs.map(doBlocks) })) };
        case 'Figure': return { ...b, cap: b.cap && doInl(b.cap), c: doBlocks(b.c) };
        case 'Table': return { ...b, caption: b.caption && doInl(b.caption), head: b.head && b.head.map(doBlocks), rows: b.rows.map(r => r.map(doBlocks)) };
        default: return b;
      }
    });
    return doBlocks(blocks);
  }
  function stripHlInLinks(list) {
    const strip = l => l.flatMap(x => isHl(x) ? strip(x.c) : (x.c && Array.isArray(x.c) ? [{ ...x, c: strip(x.c) }] : [x]));
    return list.map(x => x.t === 'Link' ? { ...x, c: strip(x.c) } : x);
  }
  function liftMerge(inlines) {
    const lifted = inlines.map(el => {
      if (WRAPPERS.has(el.t) && el.c.length === 1 && isHl(el.c[0])) {
        const span = el.c[0];
        return { ...span, attrs: { ...span.attrs }, c: [{ ...el, c: span.c }] };
      }
      return el;
    });
    const out = [];
    let i = 0;
    while (i < lifted.length) {
      const el = lifted[i];
      if (isHl(el)) {
        const s = { ...el, attrs: { ...el.attrs }, c: el.c.slice() };
        let j = i + 1;
        while (j < lifted.length) {
          let k = j;
          const gap = [];
          while (k < lifted.length && lifted[k].t === 'Space') { gap.push(lifted[k]); k++; }
          if (k < lifted.length && isHl(lifted[k]) && lifted[k].attrs['hl-id'] === s.attrs['hl-id']) {
            s.c.push(...gap, ...lifted[k].c);
            const n = lifted[k].attrs.note;
            if (n && !s.attrs.note) s.attrs.note = n;
            j = k + 1;
          } else break;
        }
        out.push(s);
        i = j;
      } else { out.push(el); i++; }
    }
    return out;
  }
  function hasLink(el) {
    if (el.t === 'Link') return true;
    return !!(el.c && Array.isArray(el.c) && el.c.some(hasLink));
  }
  function renderHl(list, markedIds) {
    const out = [];
    for (const span of list) {
      if (!isHl(span)) { out.push(span); continue; }
      let color = (span.attrs.hl || '').toLowerCase();
      if (!COLORS.has(color)) color = 'yellow';
      let note = (span.attrs.note || '').replace(/[[\]]/g, c => c === '[' ? '(' : ')').replace(/\s+/g, ' ').trim() || null;
      const content = span.c.slice();
      const lead = [], trail = [];
      while (content.length && content[0].t === 'Space') lead.push(content.shift());
      while (content.length && content[content.length - 1].t === 'Space') trail.unshift(content.pop());
      if (content.some(el => el.t !== 'Link' && hasLink(el))) { out.push(...lead, ...content, ...trail); continue; }
      const pieces = [];
      let run = [];
      for (const el of content) {
        if (el.t === 'Link') { if (run.length) { pieces.push(['hl', run]); run = []; } pieces.push(['raw', [el]]); }
        else run.push(el);
      }
      if (run.length) pieces.push(['hl', run]);
      let lastHl = -1;
      pieces.forEach((p, idx) => { if (p[0] === 'hl') lastHl = idx; });
      out.push(...lead);
      pieces.forEach((p, idx) => {
        if (p[0] !== 'hl') { out.push(...p[1]); return; }
        const r = p[1].slice();
        const pre = [], post = [];
        while (r.length && r[0].t === 'Space') pre.push(r.shift());
        while (r.length && r[r.length - 1].t === 'Space') post.unshift(r.pop());
        out.push(...pre);
        let raw = null;
        if (r.length) {
          const text = inlinesToOrgFlat(r);
          if (text && !text.includes('[[') && !text.includes(']]') && !text.endsWith(']')) {
            raw = { t: 'Raw', s: '[[hl:' + color + '][' + text + ']]' + (idx === lastHl && note ? '[fn:: ' + note + ']' : '') };
          }
        }
        if (raw) {
          if (markedIds && span.attrs['hl-id']) markedIds.add(span.attrs['hl-id']);
          out.push(raw);
        } else out.push(...r);
        out.push(...post);
      });
      out.push(...trail);
    }
    return out;
  }
  function applyHlFilter(blocks, markedIds) {
    let b = mapInlines(blocks, stripHlInLinks);
    b = mapInlines(b, liftMerge);
    b = mapInlines(b, list => renderHl(list, markedIds));
    return b;
  }

  // ---- the Org writer on a small doclayout ----------------------------------------------
  // ops: {x:'t', s} text | {x:'sp'} breaking space | {x:'cr'} | {x:'nl'} hard newline | {x:'bl'} blank line
  //      {x:'push', n} / {x:'pop'} indentation for following lines
  const T = s => ({ x: 't', s });
  const SP = { x: 'sp' }, CR = { x: 'cr' }, NL = { x: 'nl' }, BL = { x: 'bl' };
  const NBSP_MARK = '\u0000';   // a space that must not break (fixMarkers); turned back into ' ' on output

  function charWidth(cp) {
    if (cp === 0) return 1;
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfeff) return 0;
    if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) ||
        (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
    return 1;
  }
  function strWidth(s) { let w = 0; for (const ch of s) w += charWidth(ch.codePointAt(0)); return w; }

  function render(ops, width) {
    const lines = [];
    let line = '';
    let col = 0;
    let newlines = 99;     // suppress blank lines at the start
    const prefixes = [];
    let prefix = '';
    const newline = () => { lines.push(line); line = ''; col = 0; newlines++; };
    const outp = s => {
      if (col === 0 && prefix) { line += prefix; col += prefix.length; }
      line += s; col += strWidth(s); newlines = 0;
    };
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      switch (op.x) {
        case 't': if (op.s) outp(op.s); break;
        case 'sp': {
          while (i + 1 < ops.length && ops[i + 1].x === 'sp') i++;
          let off = 0;
          for (let k = i + 1; k < ops.length; k++) {
            const o = ops[k];
            if (o.x === 't') off += strWidth(o.s);
            else if (o.x === 'push' || o.x === 'pop') continue;
            else break;
          }
          if (width && col + 1 + off > width) newline();
          else if (col > 0) outp(' ');
          break;
        }
        case 'cr': if (newlines === 0) newline(); break;
        case 'nl': newline(); break;
        case 'bl': {
          if (newlines > 1) break;
          while (newlines < 2) newline();
          break;
        }
        case 'push': prefixes.push(prefix); prefix += ' '.repeat(op.n); break;
        case 'pop': prefix = prefixes.pop() || ''; break;
        default: break;
      }
    }
    if (line) lines.push(line);
    return lines.join('\n').split(NBSP_MARK).join(' ');
  }

  function escapeString(s) {
    if (!/[\u2013\u2014\u2019\u2026]/.test(s)) return s;
    return s.replace(/\u2013/g, '--').replace(/\u2014/g, '---').replace(/\u2019/g, "'").replace(/\u2026/g, '...');
  }
  function orgPath(src) {
    if (!src) return '';
    if (src[0] === '#') return src.slice(1);
    const ci = src.indexOf(':');
    if (ci > 0 && /^[A-Za-z0-9.+-]+$/.test(src.slice(0, ci))) return src;
    if (/^(\/|\.\/|\.\.\/|file:)/.test(src)) return src;
    return 'file:' + src;
  }
  function shouldFix(x) {
    if (x.t !== 'Str') return false;
    if (x.s === '-') return true;
    return /^\d*[.)]$/.test(x.s);
  }

  function inl(list, ops) {
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      const nx = list[i + 1];
      switch (x.t) {
        case 'Str': ops.push(T(escapeString(x.s))); break;
        case 'Space': if (nx && shouldFix(nx)) ops.push(T(NBSP_MARK)); else ops.push(SP); break;
        case 'LineBreak': ops.push(T('\\\\'), CR); break;
        case 'Emph': ops.push(T('/')); inl(x.c, ops); ops.push(T('/')); break;
        case 'Strong': ops.push(T('*')); inl(x.c, ops); ops.push(T('*')); break;
        case 'Strikeout': ops.push(T('+')); inl(x.c, ops); ops.push(T('+')); break;
        case 'Underline': ops.push(T('_')); inl(x.c, ops); ops.push(T('_')); break;
        case 'Superscript': ops.push(T('^{')); inl(x.c, ops); ops.push(T('}')); break;
        case 'Subscript': ops.push(T('_{')); inl(x.c, ops); ops.push(T('}')); break;
        case 'Code': ops.push(T('=' + x.s + '=')); break;
        case 'Quoted': ops.push(T(x.q)); inl(x.c, ops); ops.push(T(x.q)); break;
        case 'Image': ops.push(T('[[' + orgPath(x.url) + ']]')); break;
        case 'Link': {
          if (x.c.length === 1 && x.c[0].t === 'Str' && escapeURI(x.c[0].s) === x.url) { ops.push(T('[[' + orgPath(x.c[0].s) + ']]')); break; }
          ops.push(T('[[' + orgPath(x.url) + '][')); inl(x.c, ops); ops.push(T(']]'));
          break;
        }
        case 'Span': inl(x.c, ops); break;
        case 'Raw': ops.push(T(x.s)); break;
        default: break;
      }
    }
    return ops;
  }
  function inlinesToOrgFlat(list) {
    return render(inl(list, []), 0).replace(/\s+$/, '').replace(/^\s+/, '').replace(/\n/g, ' ');
  }

  const isTight = items => items.every(it => !it.length || it[0].t === 'Plain');
  const startsPara = it => it.length && (it[0].t === 'Para' || it[0].t === 'Plain');
  const endsPlain = it => {
    const last = it[it.length - 1];
    if (!last) return false;
    if (last.t === 'Plain') return true;
    if ((last.t === 'BulletList' || last.t === 'OrderedList') && last.items.length) return endsPlain(last.items[last.items.length - 1]);
    return false;
  };
  // drop trailing line breaks / blank lines (doclayout chomp)
  function chomp(ops) {
    let k = ops.length;
    const tail = [];
    while (k > 0 && (ops[k - 1] === CR || ops[k - 1] === BL || ops[k - 1].x === 'push' || ops[k - 1].x === 'pop')) {
      k--;
      if (ops[k].x === 'push' || ops[k].x === 'pop') tail.unshift(ops[k]);
    }
    return ops.slice(0, k).concat(tail);
  }
  const LANG_MAP = { c: 'C', commonlisp: 'lisp', r: 'R', bash: 'sh' };

  function blocks(bs, ops) {
    for (const b of bs) block(b, ops);
    return ops;
  }
  function vsepItems(itemOps, tight, ops) {
    itemOps.forEach((o, k) => {
      if (k > 0) ops.push(tight ? CR : BL);
      ops.push(...o);
    });
  }
  function block(b, ops) {
    switch (b.t) {
      case 'Plain': ops.push(CR); inl(b.c, ops); break;
      case 'Para': ops.push(CR); inl(b.c, ops); ops.push(BL); break;
      case 'Header': {
        ops.push(CR, T('*'.repeat(b.level) + ' '));
        // headings are not wrapped
        const sub = inl(b.c, []).map(o => o.x === 'sp' ? T(' ') : o);
        ops.push(...sub, CR);
        break;
      }
      case 'HorizontalRule': ops.push(BL, T('--------------'), BL); break;
      case 'CodeBlock': {
        const lang = b.lang ? (LANG_MAP[b.lang] || b.lang) : '';
        ops.push(CR, T(lang ? '#+begin_src ' + lang : '#+begin_example'), CR);
        const ls = b.s.split('\n');
        ls.forEach((l, k) => { if (k) ops.push(NL); ops.push(T(l)); });
        ops.push(CR, T(lang ? '#+end_src' : '#+end_example'), BL);
        break;
      }
      case 'BlockQuote': ops.push(BL, T('#+begin_quote'), CR); blocks(b.c, ops); ops.push(CR, T('#+end_quote'), BL); break;
      case 'BulletList': case 'OrderedList': {
        const tight = isTight(b.items);
        const itemOps = b.items.map((it, k) => {
          let marker = '- ';
          let cookie = '';
          if (b.t === 'OrderedList') {
            marker = (b.start + k) + '. ';
            if (k === 0 && b.start !== 1) cookie = '[@' + b.start + '] ';
          }
          const o = [CR, T(marker + cookie), { x: 'push', n: marker.length }];
          if (it.length && !startsPara(it)) o.push(NL);
          const inner = chomp(blocks(it, []));
          // the first block continues the marker line
          if (inner[0] === CR) inner.shift();
          o.push(...inner, { x: 'pop' });
          o.push(!it.length || endsPlain(it) ? CR : BL);
          return o;
        });
        vsepItems(itemOps, tight, ops);
        ops.push(BL);
        break;
      }
      case 'DefinitionList': {
        for (const it of b.items) {
          ops.push(CR, T('- '), { x: 'push', n: 2 });
          inl(it.term, ops);
          ops.push(T(' :: '));
          it.defs.forEach((d, k) => {
            const inner = blocks(d, []);
            if (k === 0 && inner[0] === CR) inner.shift();
            ops.push(...inner);
          });
          ops.push({ x: 'pop' });
          ops.push(isTight(it.defs) ? CR : BL);
        }
        ops.push(BL);
        break;
      }
      case 'Figure': {
        if (b.cap) { ops.push(CR, T('#+caption: ')); inl(b.cap, ops); }
        const imgs = b.c.length === 1 && (b.c[0].t === 'Plain' || b.c[0].t === 'Para') && b.c[0].c.every(x => x.t === 'Image');
        if (imgs) { ops.push(CR); inl(b.c[0].c, ops); ops.push(BL); } else { blocks(b.c, ops); ops.push(BL); }
        break;
      }
      case 'Table': {
        const cell = bs => render(blocks(bs, []), 0).replace(/\n+$/, '').split('\n').map(l => l.replace(/\s+$/, ''));
        const head = b.head ? b.head.map(cell) : null;
        const rows = b.rows.map(r => r.map(cell));
        const all = head ? [head, ...rows] : rows;
        const ncol = Math.max(0, ...all.map(r => r.length));
        const widths = [];
        for (let c = 0; c < ncol; c++) widths[c] = Math.max(0, ...all.map(r => Math.max(0, ...(r[c] || ['']).map(strWidth))));
        const rowLines = r => {
          const h = Math.max(1, ...r.map(c => c.length));
          const out = [];
          for (let k = 0; k < h; k++) {
            out.push('| ' + widths.map((w, c) => { const s = (r[c] || [])[k] || ''; return s + ' '.repeat(w - strWidth(s)); }).join(' | ') + ' |');
          }
          return out;
        };
        const tl = [];
        const headEmpty = !head || head.every(c => !c.join(''));
        if (!headEmpty) {
          tl.push(...rowLines(head));
          tl.push('|' + widths.map(w => '-'.repeat(w + 2)).join('+') + '|');
        }
        for (const r of rows) tl.push(...rowLines(r));
        ops.push(CR);
        tl.forEach((l, k) => { if (k) ops.push(CR); ops.push(T(l)); });
        if (b.caption) { ops.push(CR, T('#+caption: ')); inl(b.caption, ops); }
        ops.push(BL);
        break;
      }
      default: break;
    }
  }

  // ---- tidy_org port -------------------------------------------------------------------------
  const BLOCK_BEGIN = /^[ \t]*#\+begin_(src|example|export)\b/i;
  const BLOCK_END = /^[ \t]*#\+end_(src|example|export)\b/i;
  function escapeBlocks(org) {
    let inside = false;
    return org.split('\n').map(line => {
      if (!inside && BLOCK_BEGIN.test(line)) inside = true;
      else if (inside && BLOCK_END.test(line)) inside = false;
      else if (inside) line = line.replace(/^([ \t]*)(,*(?:\*|#\+))/, '$1,$2');
      return line;
    }).join('\n');
  }
  function tidyOrg(org, normalizeHeadings = true) {
    org = org.replace(/\r\n/g, '\n');
    org = escapeBlocks(org);
    org = org.replace(/^[ \t]*:PROPERTIES:\n(?:[ \t]*:(?:CUSTOM_ID|ID):.*\n)+[ \t]*:END:\n?/gm, '');
    org = org.replace(/<<[^<>\n]*>>/g, '');
    org = org.replace(/\[\[([^\]\n]+)\]\[\s*\]\]/g, '[[$1]]');
    org = org.replace(/\u00a0/g, ' ');
    org = org.replace(/[\u200b\u200c\u200d\u2060\ufeff]/g, '');
    org = org.replace(/[ \t]*[\u00b6\u00a7](?=[ \t]*$)/gm, '');
    org = org.replace(/ ?\u00b6 ?/g, ' ');
    org = org.split('[[[').join('[ [[').split(']]]').join(']] ]');
    org = org.replace(/^\*+[ \t]*$\n?/gm, '');
    if (normalizeHeadings) {
      const levels = [];
      org.replace(/^(\*+)(\s)/gm, (m, s) => { levels.push(s.length); return m; });
      if (levels.length) {
        const shift = Math.min(...levels) - 1;
        if (shift) org = org.replace(/^(\*+)(\s)/gm, (m, s, w) => s.slice(shift) + w);
      }
    }
    org = org.replace(/[ \t]+$/gm, '');
    org = org.replace(/\n{3,}/g, '\n\n');
    return org.replace(/^\n+|\n+$/g, '');
  }

  // ---- API ---------------------------------------------------------------------------------------
  function toAst(html, baseUrl, markAs, markedIds) {
    let ast = readHtml(cleanTree(html, baseUrl, markAs));
    if (markAs === 'org') ast = applyHlFilter(ast, markedIds);
    return ast;
  }
  function astToOrg(ast, wrap, columns) {
    return render(blocks(ast, []), wrap === 'none' ? 0 : (columns || 80));
  }
  function htmlToOrg(html, opts = {}) {
    if (!html || !String(html).trim()) return '';
    const markAs = opts.markAs || 'unwrap';
    return tidyOrg(astToOrg(toAst(String(html), opts.baseUrl || '', markAs, opts.markedIds || null), opts.wrap || 'auto', opts.columns || 80));
  }
  function htmlListToOrg(list, opts = {}) {
    return (list || []).map(h => tidyOrg(astToOrg(toAst(String(h || ''), opts.baseUrl || '', 'unwrap'), opts.wrap || 'none', opts.columns || 80), false));
  }
  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
  }

  const api = { htmlToOrg, htmlListToOrg, tidyOrg, escapeHtml, decodeEntities, _tokenize: tokenize, _absUrl: absUrl, _cleanTree: cleanTree, _toAst: toAst };
  root.OclOrg = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
