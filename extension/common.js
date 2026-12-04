// Shared settings helpers (popup, options, background).
const OCL_DEFAULTS = {
  mode: '',               // 0.9: local | server ('' = not chosen yet: local; existing installs are set to server on update)
  localWriter: 'auto',    // local mode: auto (the picked folder, else downloads) | downloads
  localDownloadsDir: 'org-clips', // local mode without a folder: Downloads/<this>/
  localDefaultTemplate: '', // local mode: template used when nothing else picks one ('' = the first)
  localWhenLocked: 'queue', // 0.9.1: when the folder needs a permission tap: queue (wait) | downloads (never blocked)
  serverUrl: 'http://127.0.0.1:14580',
  token: '',
  disableBuiltinTemplates: false, // 0.11 (Server mode): hide Emacs' out-of-the-box templates (builtin: true)
  quickTemplate: '',
  includeHighlights: true,
  inlineHighlights: false, // legacy (0.3): true = bold marks; see highlightMarks
  highlightMarks: '',     // org | bold | off; '' = from inlineHighlights (org unless it was on)
  lastTemplate: '',
  readerTemplate: '',     // 0.10: the template last picked in the reader view's capture sheet
  theme: 'auto',          // auto | dark | light: the mode of the theme (0.8: any theme, see theme.js)
  themeId: 'gruvbox',     // a built-in theme id or a key of customThemes
  surfaces: {},           // per-surface overrides: { popup|options|page|reader: { themeId, mode } }
  customThemes: {},       // id -> theme (Options -> Appearance)
  siteRules: [],          // [{pattern, template}] checked before the templates' :sites
  leader: 'Alt+Shift+Space', // in-page leader key (the manifest command Alt+Shift+L opens it too)
  keymap: {},             // overrides of OCL_KEYMAP_DEFAULTS
  reader: {},             // overrides of OCL_READER_DEFAULTS
  readerKeymap: {},       // overrides of OCL_READER_KEYMAP_DEFAULTS
  popupReaderKey: 'v',    // popup key that opens the reader view
  queue: true,            // 0.5: keep clips that cannot be filed now and retry them
  queueMaxItems: 50,      // most clips waiting at once
  queueMaxMB: 6,          // most megabytes of queued clips (storage.local holds 10 MB in all)
  queueOverflow: 'refuse', // refuse | drop-oldest, when a new clip does not fit
};

// --- reader view (content/reader.js keeps a copy of both) ---------------------
const OCL_READER_DEFAULTS = {
  font: 'serif',          // serif | sans | mono
  size: 20,               // px
  width: 68,              // characters per line
  lineHeight: 1.65,
  focus: false,           // dim every block except the one being read
  theme: 'auto',          // auto (extension theme) | dark | light
  fab: 'auto',            // floating reader button: auto (touch screens, always) | on (everywhere) | off
  toolbar: 'auto',        // touch toolbar on text selection: auto | on | off
};
const OCL_READER_KEYMAP_DEFAULTS = {
  close: 'q', bigger: '+', smaller: '-', wider: ']', narrower: '[', focus: 'z',
  next_block: 'j', prev_block: 'k', font: 'F', theme: 'b', highlighter: 'h', clip: 'c',
};
const OCL_READER_KEY_LABELS = {
  close: 'close reader view (Esc too)', bigger: 'larger text', smaller: 'smaller text', wider: 'wider column',
  narrower: 'narrower column', focus: 'focus dimming on/off', next_block: 'next paragraph', prev_block: 'previous paragraph',
  font: 'serif / sans / mono', theme: 'dark / light', highlighter: 'highlighter on/off', clip: 'clip (active template)',
};
// popup keys that cannot open the reader view
const OCL_POPUP_RESERVED = 'fslHtT/PrjkignhmcpoO?qQe';

function oclReaderSettings(settings) {
  const r = { ...OCL_READER_DEFAULTS, ...((settings && settings.reader) || {}) };
  r.size = Math.max(12, Math.min(40, +r.size || OCL_READER_DEFAULTS.size));
  r.width = Math.max(30, Math.min(120, +r.width || OCL_READER_DEFAULTS.width));
  r.lineHeight = Math.max(1.1, Math.min(2.4, +r.lineHeight || OCL_READER_DEFAULTS.lineHeight));
  if (!['serif', 'sans', 'mono'].includes(r.font)) r.font = 'serif';
  if (!['auto', 'dark', 'light'].includes(r.theme)) r.theme = 'auto';
  if (!['auto', 'on', 'off'].includes(r.fab)) r.fab = 'auto';
  if (!['auto', 'on', 'off'].includes(r.toolbar)) r.toolbar = 'auto';
  r.focus = !!r.focus;
  return r;
}

function oclReaderKeymap(settings) {
  const km = { ...OCL_READER_KEYMAP_DEFAULTS };
  for (const [a, k] of Object.entries((settings && settings.readerKeymap) || {})) {
    if (a in km && typeof k === 'string' && k.length === 1) km[a] = k;
  }
  return km;
}

// reader keys: one character each, no duplicates, not 1-6 (colours) and not the
// highlighter keys (they keep working in reader view)
function oclReaderKeymapErrors(km, hlKeymap) {
  const errs = oclKeymapErrors(km);
  const hl = hlKeymap || OCL_KEYMAP_DEFAULTS;
  for (const [a, k] of Object.entries(km)) {
    for (const h of OCL_HL_ACTIONS) {
      if (hl[h] === k && !(a === 'highlighter' && h === 'toggle_highlighter')) errs.push(`"${k}" (${a}) is the highlighter key for ${h}`);
    }
  }
  return errs;
}

function oclPopupReaderKeyError(k) {
  if (typeof k !== 'string' || k.length !== 1) return 'one character';
  if (OCL_POPUP_RESERVED.includes(k) || /[1-6\s]/.test(k)) return `"${k}" is already a popup key`;
  return '';
}

// how highlights are marked inside the clipped content
function oclHighlightMarks(settings) {
  const m = settings && settings.highlightMarks;
  if (m === 'org' || m === 'bold' || m === 'off') return m;
  return settings && settings.inlineHighlights ? 'bold' : 'org';
}

// --- keyboard ---------------------------------------------------------------
// Single keys used inside the leader overlay (and, for the highlight ones, in
// highlighter mode). 1-6 always pick a colour. Case matters: H != h.
const OCL_KEYMAP_DEFAULTS = {
  toggle_highlighter: 'h', highlight_selection: 'y', annotate: 'a', delete_highlight: 'd',
  clip_full: 'f', clip_selection: 's', clip_link: 'l', clip_highlights: 'H',
  next_template: 't', prev_template: 'T', pick_template: '/', pin_template: 'P',
  clip: 'c', preview: 'p', options: 'o', open_popup: 'O', toggle_reader: 'r',
  queue: 'q', queue_retry: 'Q',
  edit_tags: 'g', clear_tags: 'G', edit_fields: 'e',
};
const OCL_ACTION_LABELS = {
  toggle_highlighter: 'highlighter on/off', highlight_selection: 'highlight selection',
  annotate: 'annotate last highlight', delete_highlight: 'delete highlight (hovered / last)',
  clip_full: 'clip full page', clip_selection: 'clip selection', clip_link: 'clip link only',
  clip_highlights: 'clip highlights only', next_template: 'next template', prev_template: 'previous template',
  pick_template: 'pick template…', pin_template: 'pin template to this site', clip: 'clip (template settings)',
  preview: 'preview Org', options: 'options', open_popup: 'open the popup', toggle_reader: 'reader view on/off',
  queue: 'offline queue…', queue_retry: 'retry queued clips now',
  edit_tags: 'tags for this tab…', clear_tags: 'clear tab tags', edit_fields: 'template fields…',
};
// in highlighter mode these work without the leader
const OCL_HL_ACTIONS = ['toggle_highlighter', 'highlight_selection', 'annotate', 'delete_highlight'];

function oclKeymap(settings) {
  const km = { ...OCL_KEYMAP_DEFAULTS };
  for (const [a, k] of Object.entries((settings && settings.keymap) || {})) {
    if (a in km && typeof k === 'string' && k.length === 1) km[a] = k;
  }
  return km;
}

// problems with a keymap: duplicates, digits (reserved for colours), Escape
function oclKeymapErrors(km) {
  const seen = {}, errs = [];
  for (const [a, k] of Object.entries(km)) {
    if (!k || k.length !== 1) errs.push(`${a}: one character`);
    else if (/[1-6]/.test(k)) errs.push(`${a}: 1-6 are the colours`);
    else if (seen[k]) errs.push(`"${k}" is used by ${seen[k]} and ${a}`);
    seen[k] = a;
  }
  return errs;
}

// "Alt+Shift+Space" <-> keydown events. Letters/digits/space go by e.code so that
// Alt/Option and keyboard layouts that change e.key still match.
function oclKeyName(e) {
  const c = e.code || '';
  if (/^Key[A-Z]$/.test(c)) return c.slice(3);
  if (/^Digit\d$/.test(c)) return c.slice(5);
  if (c === 'Space' || e.key === ' ') return 'Space';
  const k = e.key || '';
  return k.length === 1 ? k.toUpperCase() : k;
}

function oclParseCombo(str) {
  const parts = String(str || '').split('+').map(x => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  const c = { ctrl: false, alt: false, shift: false, meta: false, key: '' };
  for (const p of parts) {
    const l = p.toLowerCase();
    if (l === 'ctrl' || l === 'control') c.ctrl = true;
    else if (l === 'alt' || l === 'option') c.alt = true;
    else if (l === 'shift') c.shift = true;
    else if (l === 'meta' || l === 'cmd' || l === 'command' || l === 'super') c.meta = true;
    else c.key = p.length === 1 ? p.toUpperCase() : (l === 'space' ? 'Space' : p);
  }
  if (!c.key || !(c.ctrl || c.alt || c.meta)) return null; // a leader needs a real modifier
  return c;
}

function oclComboString(c) {
  return [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', c.meta && 'Meta', c.key].filter(Boolean).join('+');
}

function oclComboFromEvent(e) {
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(e.key)) return null;
  return oclParseCombo(oclComboString({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, key: oclKeyName(e) }));
}

function oclComboMatches(e, combo) {
  return !!combo && e.ctrlKey === combo.ctrl && e.altKey === combo.alt && e.shiftKey === combo.shift &&
    e.metaKey === combo.meta && oclKeyName(e) === combo.key;
}

// the single character a plain key press means ("H" for Shift+h), or '' for chords
function oclPlainKey(e) {
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return '';
  return e.key && e.key.length === 1 ? e.key : (e.key === 'Escape' ? 'Escape' : '');
}

// focus is somewhere the user types
function oclIsTyping(el) {
  for (let n = el; n; n = n.parentNode || n.host) {
    if (n.nodeType !== 1) continue;
    if (n.isContentEditable) return true;
    const t = (n.tagName || '').toLowerCase();
    if (t === 'textarea' || t === 'select') return true;
    if (t === 'input' && !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(n.type || '')) return true;
    if (n.getAttribute && n.getAttribute('role') === 'textbox') return true;
  }
  return false;
}

// --- templates ----------------------------------------------------------------
// fuzzy score of query against text (higher is better, -1: no match). Subsequence
// match with bonuses for word starts and runs, like most Emacs completion styles.
function oclFuzzyScore(query, text) {
  const q = String(query || '').toLowerCase(), t = String(text || '').toLowerCase();
  if (!q) return 0;
  let score = 0, ti = 0, run = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const at = t.indexOf(ch, ti);
    if (at < 0) return -1;
    run = at === ti ? run + 1 : 1;
    score += 1 + run * 2 + (at === 0 || /[\s\[(\-_/.]/.test(t[at - 1]) ? 6 : 0) - Math.min(at - ti, 10) * 0.2;
    ti = at + 1;
  }
  return score - t.length * 0.01;
}

function oclFuzzyFilter(query, templates) {
  return (templates || [])
    .map(t => {
      const k = oclFuzzyScore(query, t.key);
      return { t, s: Math.max(oclFuzzyScore(query, `${t.label} [${t.key}]`), k < 0 ? -1 : k + 5) };
    })
    .filter(x => x.s >= 0).sort((a, b) => b.s - a.s).map(x => x.t);
}

// next/previous template key, wrapping around
function oclRotate(templates, key, dir) {
  const list = templates || [];
  if (!list.length) return '';
  const i = list.findIndex(t => t.key === key);
  return list[((i < 0 ? (dir > 0 ? -1 : 0) : i) + dir + list.length) % list.length].key;
}

function oclTemplateTarget(t) {
  if (!t) return '';
  const d = t.destination || {};
  if (d.type === 'directory') return d.path || '';
  return [d.path || t.target || '', d.headline && '› ' + d.headline].filter(Boolean).join(' ');
}

function oclTemplateToast(t) {
  if (!t) return 'No template';
  const where = oclTemplateTarget(t);
  return `Template: ${t.label} (${t.key})${where ? ' → ' + where : ''}`;
}

const OCL_COLORS = ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple'];

// --- site rules ------------------------------------------------------------
// pattern forms: "wikipedia.org" (domain + subdomains), "github.com/org/" (host+path
// prefix), "https://*.example.com/blog/*" (glob on the URL), "/regex/i" (regex on the URL).
function oclRuleMatches(pattern, url) {
  pattern = String(pattern || '').trim();
  if (!pattern || !url) return false;
  let u;
  try { u = new URL(url); } catch (_) { return false; }
  const re = pattern.match(/^\/(.+)\/([a-z]*)$/);
  if (re) {
    try { return new RegExp(re[1], re[2].replace(/[^imsu]/g, '')).test(url); } catch (_) { return false; }
  }
  if (pattern.includes('*') || pattern.includes('://')) {
    const rx = '^' + pattern.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$';
    return new RegExp(rx, 'i').test(url);
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const p = pattern.toLowerCase().replace(/^www\./, '');
  if (p.includes('/')) {
    const [ph] = p.split('/');
    const rest = p.slice(ph.length);
    return (host === ph || host.endsWith('.' + ph)) && u.pathname.toLowerCase().startsWith(rest);
  }
  return host === p || host.endsWith('.' + p);
}

// First matching rule: the user's rules (options page) win over Elisp :sites.
function oclMatchTemplate(url, rules, templates) {
  const keys = new Set((templates || []).map(t => t.key));
  for (const r of rules || []) {
    if (r && keys.has(r.template) && oclRuleMatches(r.pattern, url)) {
      return { key: r.template, pattern: r.pattern, source: 'rule' };
    }
  }
  for (const t of templates || []) {
    for (const p of t.sites || []) {
      if (oclRuleMatches(p, url)) return { key: t.key, pattern: p, source: 'emacs' };
    }
  }
  return null;
}

function oclValidRules(rules) {
  if (!Array.isArray(rules)) throw new Error('expected a JSON array of {pattern, template}');
  return rules.filter(r => r && typeof r.pattern === 'string' && typeof r.template === 'string' && r.pattern.trim())
    .map(r => ({ pattern: r.pattern.trim(), template: r.template.trim() }));
}

// --- clip options ----------------------------------------------------------
const OCL_OPTION_DEFAULTS = {
  include_content: 'full', include_highlights: true, include_colors: true,
  color_as_tags: false, highlight_style: 'quote', tags: [], save_images: false,
};

function oclTemplateOptions(tpl) {
  const o = { ...OCL_OPTION_DEFAULTS, ...((tpl && tpl.options) || {}) };
  if (!tpl || !tpl.options) {
    o.include_content = { article: 'full', selection: 'selection' }[(tpl && tpl.mode) || 'article'] || 'none';
  }
  // Emacs before 0.4 does not send it: the same `auto' rule as org-clipper.el
  if (typeof o.reader_tag !== 'boolean') o.reader_tag = o.include_content === 'full';
  if (typeof o.save_images !== 'boolean') o.save_images = o.save_images === 'auto' ? o.include_content === 'full' : !!o.save_images;
  return o;
}

// --- local images (0.7) ----------------------------------------------------
// The receiver downloads a clip's images itself (no cookies).  Images that
// need the browser's login (HTTP 401/403) come back as a 409 {need_images};
// only then does the extension fetch those few with the user's cookies and
// send the same clip again with their bytes.  Works for queued clips too.
const OCL_IMG = { MAX_URLS: 10, MAX_BYTES: 5 * 1024 * 1024, MAX_TOTAL: 8 * 1024 * 1024, TIMEOUT_MS: 15000 };

function oclBytesToBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

function oclLooksLikeImage(u8) {
  const b = (i) => u8[i];
  const asc = (i, n) => String.fromCharCode(...u8.subarray(i, i + n));
  return (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) || asc(0, 8) === '\x89PNG\r\n\x1a\n' ||
    asc(0, 6) === 'GIF87a' || asc(0, 6) === 'GIF89a' || (asc(0, 4) === 'RIFF' && asc(8, 4) === 'WEBP') ||
    (asc(4, 4) === 'ftyp' && ['avif', 'avis'].includes(asc(8, 4)));
}

async function oclFetchImagesForReceiver(urls, fetchFn = fetch) {
  const out = {};
  let total = 0;
  for (const u of (urls || []).slice(0, OCL_IMG.MAX_URLS)) {
    if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) continue;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), OCL_IMG.TIMEOUT_MS);
    try {
      const r = await fetchFn(u, { credentials: 'include', signal: ctl.signal, headers: { Accept: 'image/*' } });
      if (!r.ok) continue;
      const len = Number(r.headers.get('content-length') || 0);
      if (len > OCL_IMG.MAX_BYTES) continue;
      const u8 = new Uint8Array(await r.arrayBuffer());
      if (u8.length > OCL_IMG.MAX_BYTES || total + u8.length > OCL_IMG.MAX_TOTAL || !oclLooksLikeImage(u8)) continue;
      total += u8.length;
      out[u] = oclBytesToBase64(u8);
    } catch (_) { /* keeps its remote link */ } finally { clearTimeout(t); }
  }
  return out;
}

// POST /clip through `send` (oclFetch-like), answering a 409 need_images once
async function oclPostClip(send, body, timeoutMs, fetchFn) {
  let res = await send('/clip', { method: 'POST', body, timeoutMs });
  if (res && res.status === 409 && Array.isArray(res.need_images) && body.image_fallback) {
    const image_data = await oclFetchImagesForReceiver(res.need_images, fetchFn);
    res = await send('/clip', { method: 'POST', body: { ...body, image_fallback: false, image_data }, timeoutMs });
  }
  return res;
}

// "4 images saved" / "Saved 3 images (1 skipped: too large)" / ''
function oclImagesText(im) {
  if (!im || typeof im !== 'object') return '';
  const n = (im.saved || 0) + (im.reused || 0);
  const sk = im.skipped || 0;
  if (!n && !sk) return '';
  const why = Object.keys(im.reasons || {}).slice(0, 2).join(', ');
  const head = n ? `${n} image${n > 1 ? 's' : ''} saved locally` : 'Images kept as remote links';
  return head + (sk ? ` (${sk} skipped${why ? ': ' + why : ''})` : '');
}

// legacy `mode` from the content option, for templates that still use it
function oclModeFor(opts) {
  if (opts.include_content === 'full') return 'article';
  if (opts.include_content === 'selection') return 'selection';
  return opts.include_highlights ? 'highlights' : 'bookmark';
}

// one line about the result of a queue retry (popup, leader)
function oclQueueText(r) {
  if (!r || !r.ok) return (r && r.error) || 'Queue unavailable';
  const bits = [];
  if (r.delivered) bits.push(`${r.delivered} filed`);
  if (r.refused) bits.push(`${r.refused} refused by the server`);
  if (r.pending) bits.push(`${r.pending} still waiting${r.error ? ' (' + r.error + ')' : ''}`);
  return bits.join(' · ') || 'Queue is empty';
}

// --- tags (popup, leader, phone) --------------------------------------------
// Org tag chars are letters, digits, _ @ # %. Anything else is rewritten to _.
function oclCleanTag(s) {
  return String(s || '').trim().replace(/^[#:]+/, '').replace(/:+$/g, '').replace(/[^\w@#%-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}
function oclTagsOf(s) {
  const out = [], seen = new Set();
  for (const part of String(s || '').split(/[\s,]+/)) {
    const t = oclCleanTag(part);
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}
function oclMergeTags(...lists) {
  const out = [], seen = new Set();
  for (const list of lists) {
    if (!list || typeof list === 'string' || typeof list[Symbol.iterator] !== 'function') continue;
    for (const x of list) {
      const t = oclCleanTag(x);
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
  }
  return out;
}
function oclFilterTagSuggestions(q, suggestions, already) {
  const have = new Set((already || []).map(oclCleanTag));
  const needle = String(q || '').toLowerCase();
  return (suggestions || []).filter(t => {
    const s = oclCleanTag(t);
    return s && !have.has(s) && (!needle || s.toLowerCase().includes(needle));
  });
}
function oclTagsLine(tags) {
  return (tags && tags.length) ? 'Tags: ' + tags.join(' ') : 'Tags: (template defaults)';
}

// --- template fields (0.6): questions a template asks at clip time ------------------
// Emacs sends each template's :fields as [{id,label,choices,default,default_from,required,multiline}].
// Values are plain strings keyed by id.  Quick clips and the context menu use the defaults.
const OCL_FIELD_ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const OCL_FIELD_DEFAULT_FROM = ['title', 'url', 'site', 'domain', 'author', 'description', 'published'];

function oclFieldsOf(tpl) {
  const out = [], seen = new Set();
  for (const f of (tpl && Array.isArray(tpl.fields)) ? tpl.fields : []) {
    if (!f || typeof f.id !== 'string' || !OCL_FIELD_ID.test(f.id) || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({
      id: f.id, label: String(f.label || f.id),
      choices: Array.isArray(f.choices) ? f.choices.map(String) : [],
      default: typeof f.default === 'string' ? f.default : '',
      default_from: OCL_FIELD_DEFAULT_FROM.includes(f.default_from) ? f.default_from : '',
      required: f.required === true, multiline: f.multiline === true,
    });
  }
  return out;
}

function oclFieldDefault(f, page) {
  if (f.default_from) return String((page && page[f.default_from]) || '').trim();
  return f.default || '';
}

function oclFieldClean(f, v) {
  v = String(v == null ? '' : v);
  v = f.multiline ? v.trim() : v.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return v.slice(0, 4000);
}

// -> { values: {id: text}, missing: [field], defaults: [field ids that got their default] }
// `given` holds what the user typed or picked; absent ids get the default, and a choice that is not
// on the template's list is treated as absent.
function oclFieldValues(tpl, given, page) {
  const values = {}, missing = [], defaults = [];
  for (const f of oclFieldsOf(tpl)) {
    const has = given && Object.prototype.hasOwnProperty.call(given, f.id) && given[f.id] != null;
    let v = has ? oclFieldClean(f, given[f.id]) : null;
    if (v !== null && f.choices.length && v && !f.choices.includes(v)) v = null;
    if (v === null) {
      v = oclFieldClean(f, oclFieldDefault(f, page));
      if (f.choices.length && v && !f.choices.includes(v)) v = '';
      if (v) defaults.push(f.id);
    }
    values[f.id] = v;
    if (f.required && !v) missing.push(f);
  }
  return { values, missing, defaults };
}

// values to keep when the template changes: ids that still exist (and still allow the value)
function oclCarryFields(values, tpl) {
  const out = {};
  for (const f of oclFieldsOf(tpl)) {
    const v = values && values[f.id];
    if (typeof v === 'string' && (!f.choices.length || !v || f.choices.includes(v))) out[f.id] = v;
  }
  return out;
}

function oclFieldsError(tpl, missing) {
  const names = missing.map(f => f.label).join(', ');
  return `Template “${(tpl && tpl.label) || (tpl && tpl.key) || '?'}” needs ${names} — open the popup (Alt+Shift+O) or the leader menu to fill ${missing.length > 1 ? 'them' : 'it'} in`;
}

// "Status: to-read · Why: because" for toasts and the preview
function oclFieldsLine(tpl, values) {
  return oclFieldsOf(tpl).filter(f => values && values[f.id]).map(f => `${f.label}: ${values[f.id]}`).join(' · ');
}

// --- theme -----------------------------------------------------------------
// Paints this extension page (popup or options) with its surface's theme: custom properties on <html> plus the
// theme's CSS snippet (sanitized, document scope). `settings` is the whole settings object (or nothing: read them).
function oclResolveTheme(settings, surface) {
  const light = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches;
  return OclTheme.resolve(settings, surface || 'popup', light);
}

async function oclApplyTheme(settings, surface) {
  if (!settings || typeof settings !== 'object') settings = await oclSettings();
  surface = surface || 'popup';
  const res = oclResolveTheme(settings, surface);
  OclTheme.apply(document.documentElement, res);
  let st = document.getElementById('ocl-theme-css');
  if (!st) { st = document.createElement('style'); st.id = 'ocl-theme-css'; document.head.appendChild(st); }
  st.textContent = OclTheme.sanitizeCss(res.css, 'doc').css;
  // keep following storage and the system scheme while the page is open
  if (!oclApplyTheme.bound) {
    oclApplyTheme.bound = true;
    try {
      chrome.storage.onChanged.addListener(ch => { if (ch.settings) oclApplyTheme({ ...OCL_DEFAULTS, ...(ch.settings.newValue || {}) }, surface); });
      matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => oclApplyTheme(undefined, surface));
    } catch (_) { /* no storage or no matchMedia */ }
  }
  return res;
}

async function oclSettings() {
  const got = await chrome.storage.local.get('settings');
  return { ...OCL_DEFAULTS, ...(got.settings || {}) };
}

async function oclSaveSettings(patch) {
  const cur = await oclSettings();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

// 0.9: local (the extension files clips itself, local.js) or server (the receiver + Emacs)
function oclMode(settings) {
  if (!settings) return 'local';
  if (settings.mode === 'server' || settings.mode === 'local') return settings.mode;
  return settings.token ? 'server' : 'local';   // set up before 0.9 (a receiver token): keep the server
}
function oclIsLocal(settings) { return oclMode(settings) === 'local'; }
// A cached answer (template list, tag suggestions) belongs to the mode that produced it: after a mode
// switch the other mode's list must not be used, not even for a second. Caches from before 0.9 are Server ones.
async function oclCacheGet(key) {
  const got = (await chrome.storage.local.get([key, 'settings']));
  const c = got[key];
  const mode = oclMode({ ...OCL_DEFAULTS, ...(got.settings || {}) });
  return c && (c.mode || 'server') === mode ? c : null;
}
async function oclCacheSet(key, data) {   // data.local: answered by local.js (Local mode)
  await chrome.storage.local.set({ [key]: { at: Date.now(), mode: data && data.local ? 'local' : 'server', data } });
}
// 0.11: the template list a surface may offer. In Server mode with "Disable out-of-the-box
// templates" on, Emacs' starter templates (builtin: true) are left out; a template without the
// flag (older Emacs / receiver) is the user's. The default moves to the first visible template.
function oclFilterTemplates(data, settings) {
  if (!data || !Array.isArray(data.templates) || oclIsLocal(settings) || !(settings && settings.disableBuiltinTemplates)) return data;
  const templates = data.templates.filter(t => t.builtin !== true);
  const hiddenKeys = data.templates.filter(t => t.builtin === true).map(t => t.key);
  const hidden = hiddenKeys.length;
  const def = templates.some(t => t.key === data.default) ? data.default : (templates[0] ? templates[0].key : null);
  const out = { ...data, templates, default: def, builtin_hidden: hidden, builtin_hidden_keys: hiddenKeys };
  if (!templates.length && hidden && !out.hint) out.hint = OCL_BUILTIN_HIDDEN_HINT;
  return out;
}
const OCL_BUILTIN_HIDDEN_HINT = 'Out-of-the-box templates are disabled (Options → Server mode) and Emacs has no templates of your own. '
  + 'Define one with (org-clipper-add-template ...) in your Emacs config, or turn the option off.';
// where clips go, for messages: "the folder" / "Emacs"
function oclTargetName(settings) { return oclIsLocal(settings) ? 'the folder' : 'Emacs'; }

// Every receiver call goes through here; in Local mode local.js answers the same paths.
async function oclFetch(path, opts = {}) {
  const s = await oclSettings();
  if (oclIsLocal(s)) {
    if (typeof oclLocalFetch !== 'function') return { ok: false, error: 'Local mode is not available here' };
    return oclLocalFetch(path, opts);
  }
  return oclServerFetch(path, opts, s);
}

// the receiver itself (Server mode, and "import templates from the receiver" in Options)
// 0.10.1: a remote receiver (https://your-vps/org-clipper). Normalised URL + what is wrong with it, if anything.
function oclServerUrlInfo(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return { ok: false, url: '', error: 'Enter the server URL, for example https://your-vps/org-clipper' };
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : 'https://' + t); } catch (_) { return { ok: false, url: t, error: 'That is not a URL. Example: https://your-vps/org-clipper' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, url: t, error: 'The server URL must start with https:// (or http:// on your own network)' };
  if (u.username || u.password) return { ok: false, url: t, error: 'Put the token in the Token field, not in the URL' };
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '::1';
  const url = (u.origin + u.pathname).replace(/\/+$/, '');
  const info = { ok: true, url, origin: u.origin, host, https: u.protocol === 'https:', loopback, implied: !/^[a-z][a-z0-9+.-]*:\/\//i.test(t) };
  if (!info.https && !loopback) info.warning = 'This is plain http: the token and every clip cross the network unencrypted. Use https:// (a reverse proxy with TLS in front of the receiver) unless this is a private network or VPN.';
  return info;
}
// Host access for the receiver's origin. Chrome grants <all_urls> at install; Firefox (MV3, and on Android) lets the user
// switch host access off, so ask for exactly the receiver's origin. request:true must come from a user gesture (a click).
async function oclServerAccess(rawUrl, { request = false } = {}) {
  const info = oclServerUrlInfo(rawUrl);
  if (!info.ok) return { ok: false, error: info.error, info };
  if (!(typeof chrome !== 'undefined' && chrome.permissions && chrome.permissions.contains)) return { ok: true, granted: true, info, note: 'no permissions API' };
  const origins = [info.origin + '/*'];
  try {
    if (await chrome.permissions.contains({ origins })) return { ok: true, granted: true, info };
    if (!request) return { ok: true, granted: false, info };
    const granted = await chrome.permissions.request({ origins });
    return { ok: true, granted: !!granted, info, error: granted ? '' : `Access to ${info.origin} was not allowed. Without it the browser cannot send clips there.` };
  } catch (e) {
    return { ok: true, granted: false, info, error: 'Could not ask for access to ' + info.origin + ': ' + ((e && e.message) || e) };
  }
}

async function oclServerFetch(path, { method = 'GET', body, timeoutMs = 60000 } = {}, settings) {
  const s = settings || await oclSettings();
  if (!s.serverUrl) throw new Error('Set the server URL in the options page');
  const uinfo = oclServerUrlInfo(s.serverUrl);
  const url = (uinfo.ok ? uinfo.url : s.serverUrl.replace(/\/+$/, '')) + path;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(s.token ? { Authorization: 'Bearer ' + s.token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      credentials: 'omit',
      cache: 'no-store',
    });
    let data = {};
    try { data = await res.json(); } catch (_) { data = { ok: false, error: `HTTP ${res.status}` }; }
    if (!res.ok && data.ok === undefined) data.ok = false;
    if (!res.ok && !data.error) data.error = `HTTP ${res.status}`;
    data.status = res.status;
    return data;
  } catch (e) {
    if (e.name === 'AbortError') return { ok: false, error: 'Server timed out' };
    let why = '';
    if (uinfo.ok) {
      const acc = await oclServerAccess(uinfo.url).catch(() => null);
      if (acc && acc.ok && !acc.granted) why = ` The browser has not been given access to ${uinfo.origin}: open Options → Server mode and press Save (it asks once).`;
    }
    return { ok: false, error: `Cannot reach ${url}: ${e.message}.${why}` };
  } finally {
    clearTimeout(timer);
  }
}


// 0.10.1: "Share to app" (Android share sheet: Bloom and other org apps). The text for navigator.share: the page URL on the
// first line (Bloom's %shared_url is the first URL in the text, %shared_text the rest), then the clip as Org.
function oclShareText({ url, title, org } = {}) {
  const u = String(url == null ? '' : url).trim();
  const t = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  let body = String(org == null ? '' : org).replace(/\r\n?/g, '\n').trim();
  if (!body) body = '* ' + (t || u || 'Clip');
  const text = ((u ? u + '\n' : '') + body).slice(0, 200000);
  return { title: t || u, text };
}

// 0.10: phones first. Touch = a coarse pointer or a mobile user agent (Firefox / Vivaldi on Android).
function oclIsAndroid() { return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || ''); }
function oclIsTouch() {
  try { if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) return true; } catch (_) { /* no matchMedia (service worker) */ }
  return typeof navigator !== 'undefined' && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
}
