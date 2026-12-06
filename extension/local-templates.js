// Local mode templates (0.9): a port of org-clipper.el's field engine, so a template
// written for Emacs (%(org-clipper :title) ...) gives the same Org without Emacs.
//
// Template text is parsed as DATA: %(org-clipper :keyword "string" 2 ...) with keywords,
// strings, numbers and bare words only. Nothing is evaluated; any other %( ... ) is an
// error the editor reports (and that prints nothing at clip time). Also %U %u %T %t
// (timestamps) and %? (removed), like org-capture.
//
// Pure functions, no browser APIs: used by local.js (service worker / Firefox background),
// the Options editor, and the node tests.
(function (root) {
  'use strict';
  const O = root.OclOrg || (typeof require === 'function' ? require('./org-convert.js') : null);

  const COLORS = ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple', 'red', 'pink'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const STANDALONE_FORMAT = '%Y%m%d-<slug>.org';
  const CONTENT_LEVEL = 2;
  const TAGS_COLUMN = 77;   // org-tags-column -77
  const BUILTIN = { include_content: 'auto', include_highlights: true, include_colors: true, color_as_tags: false,
    highlight_style: 'quote', tags: [], reader_tag: 'auto' };
  const FIELDS = ['title', 'url', 'author', 'published', 'site', 'description', 'image', 'lang', 'domain', 'note', 'mode',
    'template', 'selection-text', 'favicon', 'words', 'clip-id', 'content', 'selection', 'body', 'link', 'tags', 'tags-list',
    'date', 'date-active', 'time', 'properties', 'highlights', 'color-tags', 'highlight-list', 'annotations',
    'highlight-count', 'section', 'if', 'var', 'field'];
  const RESERVED_IDS = ['title', 'tags', 'note', 'url', 'author', 'site', 'domain', 'published', 'description', 'image', 'lang',
    'mode', 'content', 'selection', 'highlights', 'template', 'options', 'destination', 'words', 'clip-id', 'clip_id', 'fields',
    'date', 'time', 'link', 'body', 'properties'];
  const DEFAULT_FROM = ['title', 'url', 'site', 'domain', 'author', 'description', 'published'];

  // ---- time ------------------------------------------------------------------------
  const p2 = n => String(n).padStart(2, '0');
  function strftime(fmt, d) {
    return fmt.replace(/%([YmdaAbBHMSyejp%])/g, (m, c) => {
      switch (c) {
        case 'Y': return String(d.getFullYear());
        case 'y': return p2(d.getFullYear() % 100);
        case 'm': return p2(d.getMonth() + 1);
        case 'd': return p2(d.getDate());
        case 'e': return String(d.getDate()).padStart(2, ' ');
        case 'a': return DAYS[d.getDay()];
        case 'A': return DAYS_FULL[d.getDay()];
        case 'b': return MONTHS[d.getMonth()];
        case 'B': return MONTHS_FULL[d.getMonth()];
        case 'H': return p2(d.getHours());
        case 'M': return p2(d.getMinutes());
        case 'S': return p2(d.getSeconds());
        case 'j': { const s = new Date(d.getFullYear(), 0, 1); return String(Math.floor((d - s) / 864e5) + 1).padStart(3, '0'); }
        case 'p': return d.getHours() < 12 ? 'AM' : 'PM';
        default: return '%';
      }
    });
  }
  const isoLocal = d => {
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    return strftime('%Y-%m-%dT%H:%M:%S', d) + sign + p2(Math.floor(Math.abs(off) / 60)) + p2(Math.abs(off) % 60);
  };

  // ---- the payload (server/org_clipper_server.py build_payload) -------------------------
  const s = (v, limit = 20000) => (v == null ? '' : typeof v === 'string' ? v : (typeof v === 'number' || typeof v === 'boolean') ? String(v) : '').slice(0, limit);
  function buildPayload(body, now = new Date()) {
    body = body || {};
    let url = s(body.url, 4000);
    if (url && !/^(https?|file):/i.test(url)) url = '';
    const out = {};
    for (const k of ['url', 'title', 'author', 'published', 'site', 'description', 'image', 'lang', 'note', 'mode', 'favicon', 'domain']) out[k] = s(body[k], 4000).trim();
    out.url = url;
    out.note = s(body.note, 200000).trim();
    if (!out.domain && url) { try { out.domain = new URL(url).hostname; } catch (_) { /* no host */ } }
    let tags = body.tags || [];
    if (typeof tags === 'string') tags = tags.split(/[\s,:]+/);
    out.tags = (Array.isArray(tags) ? tags : []).filter(t => typeof t === 'string' && t.trim())
      .map(t => t.trim().replace(/^#+/, '').replace(/[^\w@#%-]/g, '_')).slice(0, 50);
    out.template = s(body.template, 100);
    out.clip_id = /^[A-Za-z0-9_-]{8,64}$/.test(s(body.clip_id)) ? body.clip_id : '';
    if (body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields)) {
      const f = {};
      for (const [k, v] of Object.entries(body.fields).slice(0, 50)) {
        if (/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(k) && (typeof v === 'string' || typeof v === 'number')) f[k] = s(v, 4000).replace(/\0/g, '');
      }
      if (Object.keys(f).length) out.fields = f;
    }
    const ih = body.inline_highlights;
    const markAs = ih === 'org' ? 'org' : (ih === true || ih === 'bold' || ih === 'strong') ? 'strong' : 'unwrap';
    out.inline_highlights = markAs;
    const opts = body.options && typeof body.options === 'object' ? body.options : null;
    if (opts) out.options = { ...opts };
    if (body.destination && typeof body.destination === 'object') out.destination = { ...body.destination };
    let contentHtml = s(body.content_html, 25 * 1048576);
    let selHtml = s(body.selection_html, 25 * 1048576);
    const ic = opts && opts.include_content;
    if (ic === 'none') contentHtml = selHtml = '';
    else if (ic === 'selection' && selHtml.trim()) contentHtml = '';
    const contentHlIds = new Set(), selHlIds = new Set();
    out.content = O.htmlToOrg(contentHtml, { baseUrl: url, markAs, markedIds: markAs === 'org' ? contentHlIds : null });
    out.selection = O.htmlToOrg(selHtml, { baseUrl: url, markAs, markedIds: markAs === 'org' ? selHlIds : null });
    out.selection_text = s(body.selection_text, 200000);
    const text = (contentHtml || selHtml).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    out.words = text.split(' ').filter(Boolean).length;
    let raw = Array.isArray(body.highlights) ? body.highlights.filter(h => h && typeof h === 'object').slice(0, 1000) : [];
    if (opts && opts.include_highlights === false) raw = [];
    const orgs = O.htmlListToOrg(raw.map(h => s(h.html) || O.escapeHtml(s(h.text))), { baseUrl: url });
    out.highlights = raw.map((h, i) => {
      const id = s(h.id, 100);
      const color = s(h.color, 20).toLowerCase();
      return { id, text: s(h.text).trim(), org: orgs[i] || s(h.text).trim(), color: COLORS.includes(color) ? color : 'yellow',
        note: s(h.note, 100000).trim(), created: s(h.created, 40), link: s(h.link, 6000),
        in_content: !!(id && contentHlIds.has(id)), in_selection: !!(id && selHlIds.has(id)) };
    });
    out.clipped_at = isoLocal(now);
    return out;
  }

  // ---- template config --------------------------------------------------------------------
  function option(ctx, name) {
    const sent = ctx.payload.options;
    const props = (ctx.tpl && ctx.tpl.options) || {};
    let v;
    if (sent && Object.prototype.hasOwnProperty.call(sent, name)) v = sent[name];
    else if (Object.prototype.hasOwnProperty.call(props, name)) v = props[name];
    else v = BUILTIN[name];
    switch (name) {
      case 'include_content': {
        const c = String(v == null ? 'auto' : v);
        return c === 'auto' ? autoContent(ctx.payload.mode || (ctx.tpl && ctx.tpl.mode)) : c;
      }
      case 'highlight_style': return String(v || 'quote');
      case 'tags': return Array.isArray(v) ? v.map(String) : [];
      case 'reader_tag': case 'save_images':
        if (v === false || v == null) return false;
        if (String(v) === 'auto') return option(ctx, 'include_content') === 'full';
        return true;
      default: return !!v;
    }
  }
  function autoContent(mode) { return ({ article: 'full', selection: 'selection' })[String(mode || 'article')] || 'none'; }

  // what GET /templates says about a template's options (org-clipper--template-options)
  function templateOptions(tpl) {
    const ctx = { payload: { options: null, mode: '' }, tpl };
    return { include_content: option(ctx, 'include_content'), include_highlights: option(ctx, 'include_highlights'),
      include_colors: option(ctx, 'include_colors'), color_as_tags: option(ctx, 'color_as_tags'),
      highlight_style: option(ctx, 'highlight_style'), reader_tag: option(ctx, 'reader_tag'), save_images: false,
      tags: option(ctx, 'tags') };
  }

  // ---- fields -----------------------------------------------------------------------------------
  const str = v => (v == null ? '' : typeof v === 'string' ? v : String(v));
  const trim = v => str(v).replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '');
  function shiftHeadings(org, level) {
    if (!org) return org;
    let min = null;
    org.replace(/^(\*+)[ \t]/gm, (m, st) => { min = Math.min(min == null ? 1000 : min, st.length); return m; });
    if (min == null || min === level) return org;
    const delta = level - min;
    return org.replace(/^(\*+)([ \t])/gm, (m, st, w) => '*'.repeat(Math.max(1, delta + st.length)) + w);
  }
  const colorLabel = (ctx, c) => ((ctx.labels && ctx.labels[c]) || (c === 'pink' ? 'purple' : c));
  function colorLabelFull(ctx, c) { const l = colorLabel(ctx, c); return (l === c || c === 'pink') ? l : `${l} (${c})`; }
  const colorTag = (ctx, c) => colorLabel(ctx, c).replace(/[^\p{L}\p{N}_@#%]+/gu, '_');
  function oneLine(v, n) {
    const t = trim(v).replace(/[ \t\n]+/g, ' ');
    const chars = Array.from(t);
    return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : t;
  }
  const linkMake = (url, desc) => {
    const esc = u => u.replace(/([\\[\]])/g, '\\$1');
    return desc ? `[[${esc(url)}][${desc}]]` : `[[${esc(url)}]]`;
  };
  function hlColor(c) {
    const s = trim(c).toLowerCase();
    return COLORS.includes(s) ? s : 'yellow';
  }
  function hlCleanNote(note) {
    const s = trim(note).replace(/\[/g, '(').replace(/\]/g, ')').replace(/[ \t\n\r]+/g, ' ').trim();
    return s || null;
  }
  function hlSanitizeText(text) {
    let s = trim(text);
    while (s.includes('[[')) s = s.split('[[').join('[');
    while (s.includes(']]')) s = s.split(']]').join(']');
    s = s.replace(/\]+$/, '').trim();
    return s || null;
  }
  function hlPreparePara(col, para) {
    const segs = para.split(/(\[\[[^\n]*?\]\])/);
    const pieces = [];
    let count = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!s) continue;
      if (i % 2 === 1) { pieces.push({ hl: false, s }); continue; }
      const lead = (s.match(/^[ \t]*/) || [''])[0];
      const trail = (s.match(/[ \t]*$/) || [''])[0];
      const san = hlSanitizeText(s);
      if (san) {
        if (lead) pieces.push({ hl: false, s: lead });
        pieces.push({ hl: true, s: `[[hl:${col}][${san}]]` });
        count++;
        if (trail) pieces.push({ hl: false, s: trail });
      } else {
        pieces.push({ hl: false, s });
      }
    }
    return { count, pieces };
  }
  function hlWrapParas(color, text, noteSuffix) {
    const col = hlColor(color);
    const paras = trim(text).split(/\n[ \t]*\n+/);
    const prepared = paras.map(p => hlPreparePara(col, p));
    const total = prepared.reduce((a, b) => a + b.count, 0);
    if (!total) return null;
    let lastParaIdx = -1;
    prepared.forEach((p, idx) => { if (p.count > 0) lastParaIdx = idx; });
    const outParas = prepared.map((prep, idx) => {
      let lastHlIdx = -1;
      if (idx === lastParaIdx) prep.pieces.forEach((pc, j) => { if (pc.hl) lastHlIdx = j; });
      return prep.pieces.map((pc, j) => pc.s + (idx === lastParaIdx && j === lastHlIdx && noteSuffix ? noteSuffix : '')).join('');
    });
    return { text: outParas.join('\n\n'), count: total };
  }
  function hlWrapText(color, orgText, plainText, note) {
    const cleanNote = hlCleanNote(note);
    const suffix = cleanNote ? `[fn:: ${cleanNote}]` : '';
    const res = hlWrapParas(color, orgText, suffix) || hlWrapParas(color, plainText, suffix);
    if (res) return { text: res.text, noteInlined: !!cleanNote };
    return { text: trim(orgText), noteInlined: false };
  }
  function isHighlightInBody(ctx, h) {
    if (ctx.payload.inline_highlights !== 'org') return false;
    const ic = option(ctx, 'include_content');
    if (ic === 'none') return false;
    const selP = !!trim(ctx.payload.selection);
    const cntP = !!trim(ctx.payload.content);
    const bodySel = ic === 'selection' && selP;
    const rendersSel = selP && (ctx.hasSelection || (ctx.hasBody && bodySel));
    const rendersCnt = cntP && (ctx.hasContent || (ctx.hasBody && !bodySel));
    return !!((rendersCnt && h.in_content) || (rendersSel && h.in_selection));
  }
  function renderHighlightText(ctx, h, maxLen) {
    let rawOrg = trim(h.org || h.text);
    let rawPlain = trim(h.text);
    if (maxLen) {
      rawOrg = oneLine(rawOrg, maxLen);
      rawPlain = oneLine(rawPlain, maxLen);
    }
    if (ctx.payload.inline_highlights === 'org' && !isHighlightInBody(ctx, h)) {
      return hlWrapText(h.color, rawOrg, rawPlain, h.note);
    }
    return { text: rawOrg, noteInlined: false };
  }
  function quote(h, text) { return '#+begin_quote\n' + (text != null ? text : trim(h.org || h.text)) + '\n#+end_quote'; }
  function hlMeta(ctx, h, omitNote) {
    const out = [];
    const note = trim(h.note);
    if (note && !omitNote) out.push('- Note :: ' + note.replace(/\n/g, '\n  '));
    if (option(ctx, 'include_colors') && h.color) out.push('- Color :: ' + colorLabelFull(ctx, h.color));
    if (h.link) out.push('- Source :: ' + linkMake(h.link, 'jump to highlight'));
    return out;
  }
  function formatHighlight(ctx, h) {
    const r = renderHighlightText(ctx, h);
    const m = hlMeta(ctx, h, r.noteInlined);
    return quote(h, r.text) + (m.length ? '\n' + m.join('\n') : '');
  }
  function formatSubheading(ctx, h, level) {
    const title = oneLine(h.text, 70);
    const tag = option(ctx, 'color_as_tags') && h.color ? ' :' + colorTag(ctx, h.color) + ':' : '';
    const r = renderHighlightText(ctx, h);
    const m = hlMeta(ctx, h, r.noteInlined);
    return '*'.repeat(level) + ' ' + title.replace(/[[\]]/g, ' ') + tag + '\n' + quote(h, r.text) + (m.length ? '\n' + m.join('\n') : '');
  }
  function formatListItem(ctx, h) {
    const r = renderHighlightText(ctx, h, 400);
    const note = trim(h.note);
    return '- ' + r.text + (option(ctx, 'include_colors') && h.color ? ` (${colorLabel(ctx, h.color)})` : '') +
      (note && !r.noteInlined ? '\n  - ' + note.replace(/\n/g, '\n    ') : '');
  }
  const highlights = (ctx, onlyAnnotated) => (ctx.payload.highlights || []).filter(h => !onlyAnnotated || trim(h.note));
  function renderHighlights(ctx, level) {
    if (!option(ctx, 'include_highlights')) return '';
    const hs = highlights(ctx);
    switch (option(ctx, 'highlight_style')) {
      case 'subheading': return hs.map(h => formatSubheading(ctx, h, level || CONTENT_LEVEL)).join('\n');
      case 'list': return hs.map(h => formatListItem(ctx, h)).join('\n');
      default: return hs.map(h => formatHighlight(ctx, h)).join('\n\n');
    }
  }
  function colorTags(ctx) {
    if (!(option(ctx, 'color_as_tags') && option(ctx, 'include_highlights'))) return [];
    return [...new Set(highlights(ctx).filter(h => h.color).map(h => colorTag(ctx, h.color)))];
  }
  function tagList(ctx, extra) {
    const sentOptions = !!ctx.payload.options;
    const all = [...(extra || []).map(String), ...(sentOptions ? [] : option(ctx, 'tags')), ...(ctx.payload.tags || []), ...colorTags(ctx),
      ...(option(ctx, 'reader_tag') ? [ctx.readerTag || 'reader'] : [])];
    return [...new Set(all.filter(Boolean))];
  }
  function tagsString(ctx, extra) { const t = tagList(ctx, extra); return t.length ? ':' + t.join(':') + ':' : ''; }
  function properties(ctx) {
    const rows = [];
    for (const [name, key] of [['URL', 'url'], ['SITE', 'site'], ['AUTHOR', 'author'], ['PUBLISHED', 'published'], ['DESCRIPTION', 'description'], ['IMAGE', 'image']]) {
      const v = trim(ctx.payload[key]);
      if (v) rows.push(`:${name}: ${v.replace(/\n/g, ' ')}`);
    }
    return [':PROPERTIES:', ...rows, ':CLIPPED: ' + strftime('[%Y-%m-%d %a %H:%M]', ctx.now), ':END:'].join('\n');
  }
  function fieldVar(ctx, id) {
    id = str(id).replace(/^:/, '');
    if (!id) return '';
    const res = ctx.fieldsResolved;
    if (res) return Object.prototype.hasOwnProperty.call(res, id) ? res[id] : '';
    return str((ctx.payload.fields || {})[id]);
  }
  const kw = a => (typeof a === 'string' && a.startsWith(':')) ? a.slice(1) : null;

  function field(ctx, name, args) {
    const p = ctx.payload;
    switch (name) {
      case 'title': case 'url': case 'author': case 'published': case 'site': case 'description': case 'image': case 'lang':
      case 'domain': case 'note': case 'mode': case 'template': case 'favicon':
        return trim(p[name]);
      case 'selection-text': return trim(p.selection_text);
      case 'words': return str(p.words);
      case 'clip-id': return str(p.clip_id);
      case 'content': return option(ctx, 'include_content') === 'none' ? '' : shiftHeadings(str(p.content), num(args[0]) || CONTENT_LEVEL);
      case 'selection': return option(ctx, 'include_content') === 'none' ? '' : shiftHeadings(str(p.selection), num(args[0]) || CONTENT_LEVEL);
      case 'body': return (option(ctx, 'include_content') === 'selection' && str(p.selection)) ? field(ctx, 'selection', args) : field(ctx, 'content', args);
      case 'link': {
        const url = field(ctx, 'url', []), title = field(ctx, 'title', []);
        return url ? linkMake(url, title ? title.replace(/[[\]]/g, ' ') : '') : title;
      }
      case 'tags': return tagsString(ctx, args.map(a => kw(a) || str(a)));
      case 'tags-list': return (p.tags || []).join(', ');
      case 'date': return strftime('[%Y-%m-%d %a %H:%M]', ctx.now);
      case 'date-active': return strftime('<%Y-%m-%d %a %H:%M>', ctx.now);
      case 'time': return strftime('%H:%M', ctx.now);
      case 'properties': return properties(ctx);
      case 'highlights': return renderHighlights(ctx, num(args[0]));
      case 'color-tags': { const t = colorTags(ctx); return t.length ? ':' + t.join(':') + ':' : ''; }
      case 'highlight-list':
        return highlights(ctx).map(h => {
          const r = renderHighlightText(ctx, h, 400);
          const note = trim(h.note);
          return '- ' + r.text + (note && !r.noteInlined ? '\n  - ' + note.replace(/\n/g, '\n    ') : '');
        }).join('\n');
      case 'annotations':
        return highlights(ctx, true).map(h => `- /${oneLine(h.text, 160)}/ :: ${trim(h.note).replace(/\n/g, '\n  ')}`).join('\n');
      case 'highlight-count': return String((p.highlights || []).length);
      case 'section': {
        const title = str(args[0]);
        const sub = kw(args[1]);
        const level = num(args[2]) || 2;
        if (!sub) return '';
        const val = ['content', 'selection', 'body', 'highlights'].includes(sub) ? field(ctx, sub, [level + 1]) : field(ctx, sub, []);
        return trim(val) ? '*'.repeat(level) + ' ' + title + '\n' + val : '';
      }
      case 'if': {
        const sub = kw(args[0]);
        if (!sub) return '';
        const val = field(ctx, sub, []);
        return trim(val) ? str(args[1]) + val + str(args[2] == null ? '' : args[2]) : '';
      }
      case 'var': case 'field': return fieldVar(ctx, args[0]);
      default: throw new Error(`unknown field :${name}`);
    }
  }
  function num(v) { return typeof v === 'number' && v > 0 ? Math.floor(v) : 0; }

  // ---- the safe template parser ---------------------------------------------------------------------
  // -> [{text}|{call:{fn, args}}|{esc:'U'|'u'|'T'|'t'|'?'}|{error, src}]
  function parse(text) {
    const out = [];
    let buf = '';
    let i = 0;
    const n = text.length;
    const flush = () => { if (buf) { out.push({ text: buf }); buf = ''; } };
    while (i < n) {
      const c = text[i];
      if (c === '%' && text[i + 1] === '(') {
        const start = i;
        const r = parseCall(text, i + 2);
        flush();
        if (r.error) out.push({ error: r.error, src: text.slice(start, r.end) });
        else out.push({ call: r.call, src: text.slice(start, r.end) });
        i = r.end;
        continue;
      }
      if (c === '%' && /[UuTt?]/.test(text[i + 1] || '')) { flush(); out.push({ esc: text[i + 1] }); i += 2; continue; }
      buf += c;
      i++;
    }
    flush();
    return out;
  }
  function parseCall(text, i) {
    const n = text.length;
    const toks = [];
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (i >= n) return { error: 'unclosed %(', end: n };
      const c = text[i];
      if (c === ')') { i++; break; }
      if (c === '(') {
        let depth = 0, j = i;
        for (; j < n; j++) { if (text[j] === '(') depth++; else if (text[j] === ')' && --depth === 0) break; }
        const close = text.indexOf(')', j + 1);
        return { error: 'nested expressions are not supported (no Lisp is evaluated)', end: close < 0 ? n : close + 1 };
      }
      if (c === '"') {
        let j = i + 1, v = '';
        while (j < n && text[j] !== '"') {
          if (text[j] === '\\' && j + 1 < n) { const e = text[j + 1]; v += e === 'n' ? '\n' : e === 't' ? '\t' : e; j += 2; continue; }
          v += text[j++];
        }
        if (j >= n) return { error: 'unterminated string', end: n };
        toks.push(v);
        i = j + 1;
        continue;
      }
      let j = i;
      while (j < n && !/[\s()"]/.test(text[j])) j++;
      const atom = text.slice(i, j);
      if (/^'/.test(atom) || /^`/.test(atom) || /^,/.test(atom)) {
        const close = text.indexOf(')', j);
        return { error: `quoted forms (${atom}) are not supported`, end: close < 0 ? n : close + 1 };
      }
      if (/^-?\d+$/.test(atom)) toks.push(parseInt(atom, 10));
      else toks.push(atom.startsWith(':') ? atom.toLowerCase() : atom);
      i = j;
    }
    const end = i;
    const fn = toks[0];
    if (fn !== 'org-clipper' && fn !== 'org-clipper-field') return { error: `only (org-clipper :field ...) is allowed, not (${fn || ''} ...)`, end };
    const name = kw(toks[1]);
    if (!name) return { error: 'expected a field keyword after org-clipper, e.g. :title', end };
    if (!FIELDS.includes(name)) return { error: `unknown field :${name}`, end };
    const args = toks.slice(2);
    if (name === 'section' && (typeof args[0] !== 'string' || args[0].startsWith(':') || !kw(args[1]))) return { error: ':section needs a title string and a field, e.g. :section "Notes" :note', end };
    if (name === 'if' && !kw(args[0])) return { error: ':if needs a field, e.g. :if :author "By "', end };
    for (const a of [name === 'section' ? args[1] : null, name === 'if' ? args[0] : null]) {
      if (a && !FIELDS.includes(kw(a))) return { error: `unknown field ${a}`, end };
    }
    if ((name === 'var' || name === 'field') && !args.length) return { error: ':var needs a field id, e.g. :var "status"', end };
    return { call: { fn, name, args }, end };
  }
  function templateErrors(text) {
    const errs = [];
    if (typeof text !== 'string' || !text.trim()) return ['the template text is empty'];
    for (const p of parse(text)) if (p.error) errs.push(`${p.src.slice(0, 60)}: ${p.error}`);
    if (!/^\*+ /.test(text.replace(/^\s+/, ''))) errs.push('the template must start with a heading ("* ...")');
    return errs;
  }

  function expand(text, ctx) {
    if (ctx.hasContent === undefined) ctx.hasContent = /\(org-clipper[^)]*:content(?![\w-])/.test(text);
    if (ctx.hasSelection === undefined) ctx.hasSelection = /\(org-clipper[^)]*:selection(?![\w-])/.test(text);
    if (ctx.hasBody === undefined) ctx.hasBody = /\(org-clipper[^)]*:body(?![\w-])/.test(text);
    return parse(text).map(p => {
      if (p.text != null) return p.text;
      if (p.esc) {
        switch (p.esc) {
          case 'U': return strftime('[%Y-%m-%d %a %H:%M]', ctx.now);
          case 'u': return strftime('[%Y-%m-%d %a]', ctx.now);
          case 'T': return strftime('<%Y-%m-%d %a %H:%M>', ctx.now);
          case 't': return strftime('<%Y-%m-%d %a>', ctx.now);
          default: return '';
        }
      }
      if (p.error) return '';
      return field(ctx, p.call.name, p.call.args);
    }).join('');
  }

  // org-clipper--complete-template
  function completeTemplate(text, payload) {
    const has = re => new RegExp('\\(org-clipper[^)]*:' + re + '(?![\\w-])').test(text);
    let extra = '';
    if ((trim(payload.content) || trim(payload.selection)) && !has('(content|body|selection)')) extra += '\n%(org-clipper :section "Content" :body)';
    if ((payload.highlights || []).length && !has('highlights')) extra += '\n%(org-clipper :section "Highlights" :highlights)';
    return extra ? text.replace(/\s+$/, '') + extra : text;
  }

  // org-clipper--tidy-capture-buffer, then org-align-tags
  function tidyEntry(s0) {
    let t = s0.replace(/\n([ \t]*\n){2,}/g, '\n\n');
    t = t.replace(/^(\*+ .*|[ \t]*:END:)\n([ \t]*\n)+/gm, '$1\n');
    return alignTags(t);
  }
  function width(s0) { let w = 0; for (const ch of s0) { const cp = ch.codePointAt(0); w += (cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x1f300 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd))) ? 2 : 1; } return w; }
  function alignTags(t) {
    return t.replace(/^(\*+ .*?)[ \t]+(:[\p{L}\p{N}_@#%:]+:)[ \t]*$/gmu, (m, head, tags) => {
      const pad = Math.max(1, TAGS_COLUMN - width(head) - width(tags));
      return head + ' '.repeat(pad) + tags;
    });
  }

  // field values (org-clipper--field-values): what the clip sent, else the default; checked
  function fieldsOf(tpl) {
    const out = [];
    const seen = new Set();
    for (const f of (tpl && Array.isArray(tpl.fields)) ? tpl.fields : []) {
      if (!f || typeof f.id !== 'string' || fieldProblem(f) || seen.has(f.id.toLowerCase())) continue;
      seen.add(f.id.toLowerCase());
      out.push({ id: f.id, label: String(f.label || f.id), choices: Array.isArray(f.choices) ? f.choices.map(String) : [],
        default: typeof f.default === 'string' ? f.default : '', default_from: DEFAULT_FROM.includes(f.default_from) ? f.default_from : '',
        required: f.required === true, multiline: f.multiline === true });
    }
    return out;
  }
  function fieldProblem(f) {
    if (!f || typeof f.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(f.id)) return `field id ${JSON.stringify(f && f.id)} must start with a letter and use letters, digits, - and _ only`;
    if (RESERVED_IDS.includes(f.id.toLowerCase())) return `field id "${f.id}" is reserved (it names built-in clip data)`;
    if (f.label != null && typeof f.label !== 'string') return `field "${f.id}" needs a label string`;
    if (f.choices != null && !(Array.isArray(f.choices) && f.choices.every(c => typeof c === 'string'))) return `field "${f.id}": choices must be a list of strings`;
    if (f.default_from && !DEFAULT_FROM.includes(f.default_from)) return `field "${f.id}": default_from must be one of ${DEFAULT_FROM.join(', ')}`;
    if (Array.isArray(f.choices) && f.choices.length && f.default && !f.choices.includes(f.default)) return `field "${f.id}": default "${f.default}" is not one of its choices`;
    return '';
  }
  function fieldValues(tpl, payload) {
    const sent = payload.fields || {};
    const res = {};
    for (const f of fieldsOf(tpl)) {
      let v = Object.prototype.hasOwnProperty.call(sent, f.id) ? str(sent[f.id]) : (f.default_from ? str(payload[f.default_from]) : f.default);
      v = v.replace(/\0/g, '');
      v = trim(f.multiline ? v : v.replace(/[ \t]*[\r\n]+[ \t]*/g, ' '));
      if (f.choices.length && v && !f.choices.includes(v)) throw new Error(`Template ${tpl.label || tpl.key}: "${v}" is not one of the choices for ${f.label} (${f.choices.join(', ')})`);
      if (f.required && !v) throw new Error(`Template ${tpl.label || tpl.key} needs a value for ${f.label} (field ${f.id}): fill it in the popup or the leader menu; quick clips only use defaults`);
      res[f.id] = v;
    }
    return res;
  }

  // ---- the entry ------------------------------------------------------------------------------------------
  // -> { entry (level-1 Org entry, ends with \n), title, tags }
  function renderEntry(tpl, payload, opts = {}) {
    const now = opts.now || new Date();
    const ctx = { payload: { ...payload, template: tpl.key }, tpl, now, labels: opts.colorLabels || null, readerTag: opts.readerTag || 'reader' };
    ctx.fieldsResolved = fieldValues(tpl, ctx.payload);
    let text = completeTemplate(String(tpl.template || ''), ctx.payload);
    if (!/^\s*\*+ /.test(text)) text = '* %(org-clipper :title) %(org-clipper :tags)\n' + text;
    let entry = expand(text.replace(/^\s+/, ''), ctx);
    entry = tidyEntry(entry).replace(/\s+$/, '') + '\n';
    return { entry, ctx, title: field(ctx, 'title', []) || field(ctx, 'url', []), tags: tagsString(ctx, []),
      emptyLines: [0, 1, 2].includes(tpl.empty_lines) ? tpl.empty_lines : 1 };
  }

  function slug(v) {
    let t = str(v).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
    if (!t) return 'clip';
    return Array.from(t).slice(0, 60).join('');
  }
  // standalone file name candidates: name.org, name-2.org, ...
  function standaloneName(fmt, title, now, n = 1) {
    let name = strftime(fmt || STANDALONE_FORMAT, now).split('<slug>').join(slug(title)).replace(/\//g, '-');
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot + 1) : 'org';
    if (dot <= 0) name = base + '.org';
    return n > 1 ? `${base}-${n}.${ext}` : name;
  }
  function standaloneHeader(ctx) {
    const url = field(ctx, 'url', []);
    const tags = field(ctx, 'tags', []);
    const title = field(ctx, 'title', []);
    return (url ? `:PROPERTIES:\n:ROAM_REFS: ${url}\n:END:\n` : '') + '#+title: ' + (title || url) + '\n' +
      (tags ? '#+filetags: ' + tags + '\n' : '') + '#+date: ' + field(ctx, 'date', []) + '\n' + (url ? '#+source: ' + url + '\n' : '');
  }

  // ---- inserting into an Org file (file, file+headline, file+olp, datetree) -------------------------------
  const HEAD_RE = /^(\*+)[ \t]+(.*)$/;
  function headingTitle(rest) {
    return rest.replace(/[ \t]+:[\p{L}\p{N}_@#%:]+:[ \t]*$/u, '').replace(/^(TODO|DONE|NEXT|WAIT|HOLD|CANCELLED|KILL|STRT)\s+/, '')
      .replace(/^\[#.\]\s+/, '').trim();
  }
  function scan(lines) {
    // heading positions, skipping src/example blocks
    const hs = [];
    let inBlock = false;
    lines.forEach((l, i) => {
      if (/^[ \t]*#\+begin_/i.test(l)) inBlock = true;
      else if (/^[ \t]*#\+end_/i.test(l)) inBlock = false;
      else if (!inBlock) { const m = HEAD_RE.exec(l); if (m) hs.push({ i, level: m[1].length, title: headingTitle(m[2]) }); }
    });
    return hs;
  }
  function subtreeEnd(lines, hs, h) {
    if (!h) return lines.length;
    const next = hs.find(x => x.i > h.i && x.level <= h.level);
    return next ? next.i : lines.length;
  }
  function childrenOf(hs, lines, parent) {
    const start = parent ? parent.i : -1;
    const end = parent ? subtreeEnd(lines, hs, parent) : lines.length;
    const lvl = parent ? parent.level + 1 : 1;
    return hs.filter(x => x.i > start && x.i < end && x.level === lvl);
  }
  function demote(entry, by) {
    if (!by) return entry;
    let inBlock = false;
    return entry.split('\n').map(l => {
      if (/^[ \t]*#\+begin_/i.test(l)) inBlock = true;
      else if (/^[ \t]*#\+end_/i.test(l)) inBlock = false;
      else if (!inBlock && /^\*+[ \t]/.test(l)) return '*'.repeat(by) + l;
      return l;
    }).join('\n');
  }
  // insert lines at index. `blank` null: a heading a date tree or an outline path needs (no
  // blank lines touched). A number: the entry, with exactly that many blank lines before and
  // after it (existing blank lines there are replaced), like org-capture's :empty-lines.
  function insertAt(lines, idx, newLines, blank) {
    const before = lines.slice(0, idx);
    const after = lines.slice(idx);
    const block = [...newLines];
    while (block.length && block[block.length - 1] === '') block.pop();
    if (blank != null) {
      while (before.length && before[before.length - 1].trim() === '') before.pop();
      while (after.length && after[0].trim() === '') after.shift();
    }
    const out = [...before];
    if (blank && out.length) for (let k = 0; k < blank; k++) out.push('');
    out.push(...block);
    if (blank) for (let k = 0; k < blank; k++) out.push('');
    return out.concat(after);
  }
  // returns { text, heading (path for display), level }
  function insertEntry(fileText, entry, dest, now, emptyLines = 1) {
    let text = str(fileText).replace(/\r\n/g, '\n');
    let lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
    const path = [];
    let parent = null;
    const ensure = (title, matchFn, sortKey) => {
      let hs = scan(lines);
      const kids = childrenOf(hs, lines, parent);
      let found = kids.find(k => matchFn(k.title));
      if (!found) {
        const lvl = parent ? parent.level + 1 : 1;
        let at = parent ? subtreeEnd(lines, hs, parent) : lines.length;
        if (sortKey) {
          const later = kids.find(k => { const kk = sortKey(k.title); return kk != null && kk > sortKey(title); });
          if (later) at = later.i;
        }
        lines = insertAt(lines, at, ['*'.repeat(lvl) + ' ' + title]);
        hs = scan(lines);
        found = childrenOf(hs, lines, parent).find(k => matchFn(k.title));
      }
      parent = found;
      path.push(found.title);
    };
    const hl = dest && dest.headline ? String(dest.headline).trim() : '';
    const olp = dest && Array.isArray(dest.olp) ? dest.olp.map(x => String(x).trim()).filter(Boolean) : [];
    if (hl && !(dest && dest.olp && dest.olp.length)) {
      // file+headline: any level, exact title; created at the end as a top-level heading
      const hs = scan(lines);
      const h = hs.find(x => x.title === hl);
      if (h) { parent = h; path.push(h.title); } else ensure(hl, t => t === hl);
    } else {
      for (const p of olp) ensure(p, t => t === p);
    }
    if (dest && dest.datetree) {
      const y = strftime('%Y', now), ym = strftime('%Y-%m %B', now), ymd = strftime('%Y-%m-%d %A', now);
      const key = re => t => { const m = re.exec(t); return m ? m[1] : null; };
      if (!lines.length) lines.push('');   // org-datetree starts an empty file with a blank line; so do we
      ensure(y, t => t === y, key(/^(\d{4})\b/));
      ensure(ym, t => t.startsWith(strftime('%Y-%m', now)), key(/^(\d{4}-\d{2})\b/));
      ensure(ymd, t => t.startsWith(strftime('%Y-%m-%d', now)), key(/^(\d{4}-\d{2}-\d{2})\b/));
    }
    const level = parent ? parent.level : 0;
    const hs = scan(lines);
    const at = parent ? subtreeEnd(lines, hs, hs.find(x => x.i === parent.i)) : lines.length;
    const e = alignTags(demote(entry.replace(/\n+$/, ''), level)).split('\n');
    lines = insertAt(lines, at, e, Math.max(0, Math.min(2, Number(emptyLines) || 0)));
    return { text: lines.join('\n') + '\n', heading: path.join(' / '), level: level + 1 };
  }

  // ---- built-in templates (the Emacs examples, adapted to a folder) ---------------------------------------
  const DEFAULT_TEMPLATES = [
    { key: 'wn', label: 'Article (own .org file)', mode: 'article', description: 'Each clip becomes its own file in clips/ (#+title, #+filetags, ROAM_REFS)',
      options: { include_content: 'full', reader_tag: true, tags: ['article'] },
      destination: { type: 'directory', path: 'clips', filename_format: STANDALONE_FORMAT },
      template: '* %(org-clipper :title)\n%(org-clipper :properties)\n%(org-clipper :note)\n%(org-clipper :section "Highlights" :highlights)\n%(org-clipper :section "Content" :body)' },
    { key: 'wa', label: 'Article (date tree)', mode: 'article', description: 'Main content, highlights and your note, in a date tree in clips.org',
      options: { tags: ['clip'] }, destination: { type: 'file', path: 'clips.org', datetree: true },
      template: '* %(org-clipper :title) %(org-clipper :tags)\n%(org-clipper :properties)\n%(org-clipper :note)\n%(org-clipper :section "Highlights" :highlights)\n%(org-clipper :section "Content" :body)' },
    { key: 'wb', label: 'Bookmark', mode: 'bookmark', description: 'Link, metadata and note only, under "Bookmarks" in clips.org',
      options: { include_highlights: false, tags: ['bookmark'] }, destination: { type: 'file', path: 'clips.org', headline: 'Bookmarks' }, empty_lines: 0,
      template: '* %(org-clipper :link) %(org-clipper :tags)\n%(org-clipper :properties)\n%(org-clipper :description)\n%(org-clipper :note)' },
    { key: 'wk', label: 'Bookmark + page archive', mode: 'article', description: 'Bookmark that also stores the full page (and highlights as a list)',
      options: { include_content: 'full', highlight_style: 'list', include_colors: false, tags: ['bookmark', 'archive'], reader_tag: false },
      destination: { type: 'file', path: 'clips.org', headline: 'Bookmarks' },
      template: '* %(org-clipper :link) %(org-clipper :tags)\n%(org-clipper :properties)\n%(org-clipper :description)\n%(org-clipper :note)\n%(org-clipper :section "Highlights" :highlights)\n%(org-clipper :section "Archived page" :content)' },
    { key: 'wr', label: 'Reading notes (highlights)', mode: 'highlights', description: 'Only your highlights (one subheading each, colour tags), in reading.org',
      options: { highlight_style: 'subheading', color_as_tags: true, tags: ['reading'] }, sites: ['wikipedia.org', 'substack.com', 'medium.com'],
      destination: { type: 'file', path: 'reading.org', headline: 'Reading notes' },
      template: '* %(org-clipper :title) %(org-clipper :tags)\n%(org-clipper :properties)\n%(org-clipper :note)\n%(org-clipper :section "Highlights" :highlights)\n%(org-clipper :section "Annotations" :annotations)' },
  ];

  // ---- validation / normalization of a user's template list ---------------------------------------------------
  const MODES = ['article', 'selection', 'bookmark', 'highlights'];
  function cleanRelPath(p, kind) {
    let v = str(p).replace(/\\/g, '/').trim().replace(/^\/+/, '').replace(/\/+$/, '');
    if (v.split('/').some(seg => seg === '..' || seg === '.')) throw new Error(`destination path "${p}" must stay inside the chosen folder (no . or ..)`);
    if (/[\0\n:*?"<>|]/.test(v)) throw new Error(`destination path "${p}" has characters a file name cannot use`);
    if (kind === 'file' && !/\.org$/i.test(v)) throw new Error(`destination file "${p}" must end in .org`);
    return v;
  }
  function normalizeDestination(d) {
    if (!d || typeof d !== 'object' || !d.type || d.type === 'template') return { type: 'directory', path: '', filename_format: STANDALONE_FORMAT };
    if (d.type === 'directory') {
      const fmt = str(d.filename_format || STANDALONE_FORMAT).trim() || STANDALONE_FORMAT;
      return { type: 'directory', path: cleanRelPath(d.path || '', 'directory'), filename_format: fmt };
    }
    if (d.type === 'file') {
      const out = { type: 'file', path: cleanRelPath(d.path || '', 'file') };
      const h = str(d.headline).replace(/\n/g, ' ').trim();
      if (h) out.headline = h;
      const olp = Array.isArray(d.olp) ? d.olp.map(x => str(x).replace(/\n/g, ' ').trim()).filter(Boolean) : (typeof d.olp === 'string' ? d.olp.split('/').map(x => x.trim()).filter(Boolean) : []);
      if (olp.length && !h) out.olp = olp;
      if (d.datetree) out.datetree = true;
      return out;
    }
    throw new Error(`unknown destination type "${d.type}" (directory or file)`);
  }
  function validateTemplate(t) {
    const errs = [];
    if (!t || typeof t !== 'object') return ['not an object'];
    if (typeof t.key !== 'string' || !/^[A-Za-z0-9_-]{1,20}$/.test(t.key)) errs.push(`key ${JSON.stringify(t.key)}: 1-20 letters, digits, - or _`);
    if (t.mode && !MODES.includes(t.mode)) errs.push(`mode "${t.mode}": one of ${MODES.join(', ')}`);
    const o = t.options || {};
    if (o.include_content && !['auto', 'full', 'selection', 'none'].includes(o.include_content)) errs.push(`include_content "${o.include_content}": auto, full, selection or none`);
    if (o.highlight_style && !['quote', 'subheading', 'list'].includes(o.highlight_style)) errs.push(`highlight_style "${o.highlight_style}": quote, subheading or list`);
    if (o.reader_tag != null && ![true, false, 'auto'].includes(o.reader_tag)) errs.push('reader_tag: true, false or "auto"');
    if (t.empty_lines != null && ![0, 1, 2].includes(t.empty_lines)) errs.push('empty_lines: 0, 1 or 2');
    if (o.tags != null && !(Array.isArray(o.tags) && o.tags.every(x => typeof x === 'string'))) errs.push('tags: a list of strings');
    for (const f of Array.isArray(t.fields) ? t.fields : []) { const p = fieldProblem(f); if (p) errs.push(p); }
    if (t.fields != null && !Array.isArray(t.fields)) errs.push('fields: a list');
    try { normalizeDestination(t.destination); } catch (e) { errs.push(e.message); }
    errs.push(...templateErrors(t.template));
    return errs;
  }
  function normalizeTemplate(t) {
    const errs = validateTemplate(t);
    if (errs.length) throw new Error(`template ${t && t.key ? '"' + t.key + '"' : ''}: ${errs.join('; ')}`);
    const o = t.options || {};
    const opts = {};
    for (const k of ['include_content', 'highlight_style']) if (o[k]) opts[k] = o[k];
    for (const k of ['include_highlights', 'include_colors', 'color_as_tags']) if (typeof o[k] === 'boolean') opts[k] = o[k];
    if (o.reader_tag != null) opts.reader_tag = o.reader_tag;
    if (Array.isArray(o.tags)) opts.tags = o.tags.map(x => x.trim().replace(/^[#:]+/, '').replace(/[^\w@#%-]/g, '_')).filter(Boolean);
    return { key: t.key, label: str(t.label || t.key).slice(0, 80), mode: t.mode || 'article', description: str(t.description).slice(0, 300),
      sites: Array.isArray(t.sites) ? t.sites.map(x => str(x).trim()).filter(Boolean).slice(0, 50) : [],
      options: opts, fields: fieldsOf(t), destination: normalizeDestination(t.destination), template: String(t.template),
      empty_lines: [0, 1, 2].includes(t.empty_lines) ? t.empty_lines : 1 };
  }
  function normalizeTemplates(list) {
    if (!Array.isArray(list)) throw new Error('expected a JSON array of templates');
    const seen = new Set();
    return list.map(t => {
      const n = normalizeTemplate(t);
      if (seen.has(n.key)) throw new Error(`duplicate template key "${n.key}"`);
      seen.add(n.key);
      return n;
    });
  }
  function destinationDesc(d) {
    if (d.type === 'directory') return (d.path ? d.path + '/' : '') + (d.filename_format || STANDALONE_FORMAT);
    return d.path + (d.olp ? ' / ' + d.olp.join(' / ') : d.headline ? ' / ' + d.headline : '') + (d.datetree ? ' (date tree)' : '');
  }
  // GET /templates entry, the shape org-clipper.el sends
  function templateJson(t) {
    const d = t.destination;
    return { key: t.key, label: t.label, mode: t.mode, interactive: false, description: t.description, target: destinationDesc(d),
      sites: t.sites, options: templateOptions(t), fields: fieldsOf(t), local: true,
      destination: { type: d.type, path: d.path, headline: d.headline || (d.olp ? d.olp.join('/') : ''), datetree: !!d.datetree,
        filename_format: d.type === 'directory' ? d.filename_format : '' } };
  }

  // a server template (GET /templates from a receiver) as a local one; the Elisp template text
  // is not sent by the receiver, so a matching text is generated from the options
  function fromServerTemplate(st) {
    const o = st.options || {};
    const d = st.destination || {};
    let destination;
    if (d.type === 'directory') destination = { type: 'directory', path: baseName(d.path, true), filename_format: d.filename_format || STANDALONE_FORMAT };
    else if (d.type === 'file') destination = { type: 'file', path: baseName(d.path), ...(d.headline ? { headline: d.headline } : {}), ...(d.datetree ? { datetree: true } : {}) };
    else {
      const target = baseName(d.path || st.target || '');
      destination = /\.org$/i.test(target) ? { type: 'file', path: target, headline: 'Clips' } : { type: 'directory', path: 'clips', filename_format: STANDALONE_FORMAT };
    }
    const title = o.include_content === 'none' && !o.include_highlights ? '%(org-clipper :link)' : '%(org-clipper :title)';
    const lines = [`* ${title} %(org-clipper :tags)`, '%(org-clipper :properties)', '%(org-clipper :note)'];
    if (o.include_highlights) lines.push('%(org-clipper :section "Highlights" :highlights)');
    if (o.include_content && o.include_content !== 'none') lines.push('%(org-clipper :section "Content" :body)');
    const fieldLines = oclFieldsOfSafe(st).map(f => `- ${f.label.replace(/[\n"]/g, ' ')} :: %(org-clipper :var "${f.id}")`);
    const tplLines = lines.slice();
    tplLines.splice(3, 0, ...fieldLines);
    return normalizeTemplate({ key: st.key, label: st.label || st.key, mode: st.mode || 'article', description: st.description || '',
      sites: st.sites || [], fields: st.fields || [],
      options: { include_content: o.include_content || 'auto', include_highlights: o.include_highlights !== false, include_colors: o.include_colors !== false,
        color_as_tags: !!o.color_as_tags, highlight_style: o.highlight_style || 'quote', reader_tag: typeof o.reader_tag === 'boolean' ? o.reader_tag : 'auto',
        tags: Array.isArray(o.tags) ? o.tags : [] },
      destination, template: tplLines.join('\n') });
  }
  function oclFieldsOfSafe(t) { return fieldsOf(t); }
  function baseName(p, dir) {
    const v = str(p).replace(/\\/g, '/').replace(/\/+$/, '');
    const b = v.slice(v.lastIndexOf('/') + 1).replace(/^~$/, '');
    if (dir) return b.replace(/[^\w .-]/g, '_');
    return b && /\.org$/i.test(b) ? b.replace(/[^\w .-]/g, '_') : (b ? b.replace(/[^\w .-]/g, '_') + '.org' : 'clips.org');
  }

  const api = { buildPayload, renderEntry, insertEntry, standaloneName, standaloneHeader, strftime, slug, alignTags, tidyEntry,
    parse, templateErrors, validateTemplate, normalizeTemplate, normalizeTemplates, normalizeDestination, templateJson,
    templateOptions, fromServerTemplate, destinationDesc, fieldValues, fieldsOf, shiftHeadings, completeTemplate, expand, field,
    DEFAULT_TEMPLATES, STANDALONE_FORMAT, FIELDS };
  root.OclLocalTpl = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
