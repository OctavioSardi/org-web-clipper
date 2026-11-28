// Shared settings helpers (popup, options, background).
const OCL_DEFAULTS = {
  serverUrl: 'http://127.0.0.1:14580',
  token: '',
  quickTemplate: '',
  includeHighlights: true,
  inlineHighlights: false,
  lastTemplate: '',
  theme: 'auto',          // auto | dark | light (gruvbox)
  siteRules: [],          // [{pattern, template}] checked before the templates' :sites
  leader: 'Alt+Shift+Space', // in-page leader key (the manifest command Alt+Shift+L opens it too)
  keymap: {},             // overrides of OCL_KEYMAP_DEFAULTS
};

// --- keyboard ---------------------------------------------------------------
// Single keys used inside the leader overlay (and, for the highlight ones, in
// highlighter mode). 1-6 always pick a colour. Case matters: H != h.
const OCL_KEYMAP_DEFAULTS = {
  toggle_highlighter: 'h', highlight_selection: 'y', annotate: 'a', delete_highlight: 'd',
  clip_full: 'f', clip_selection: 's', clip_link: 'l', clip_highlights: 'H',
  next_template: 't', prev_template: 'T', pick_template: '/', pin_template: 'P',
  clip: 'c', preview: 'p', options: 'o', open_popup: 'O',
};
const OCL_ACTION_LABELS = {
  toggle_highlighter: 'highlighter on/off', highlight_selection: 'highlight selection',
  annotate: 'annotate last highlight', delete_highlight: 'delete highlight (hovered / last)',
  clip_full: 'clip full page', clip_selection: 'clip selection', clip_link: 'clip link only',
  clip_highlights: 'clip highlights only', next_template: 'next template', prev_template: 'previous template',
  pick_template: 'pick template…', pin_template: 'pin template to this site', clip: 'clip (template settings)',
  preview: 'preview Org', options: 'options', open_popup: 'open the popup',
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
  color_as_tags: false, highlight_style: 'quote', tags: [],
};

function oclTemplateOptions(tpl) {
  const o = { ...OCL_OPTION_DEFAULTS, ...((tpl && tpl.options) || {}) };
  if (!tpl || !tpl.options) {
    o.include_content = { article: 'full', selection: 'selection' }[(tpl && tpl.mode) || 'article'] || 'none';
  }
  return o;
}

// legacy `mode` from the content option, for templates that still use it
function oclModeFor(opts) {
  if (opts.include_content === 'full') return 'article';
  if (opts.include_content === 'selection') return 'selection';
  return opts.include_highlights ? 'highlights' : 'bookmark';
}

// --- theme -----------------------------------------------------------------
function oclResolveTheme(theme) {
  if (theme === 'dark' || theme === 'light') return theme;
  return (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
}

async function oclApplyTheme(theme) {
  if (theme === undefined) theme = (await oclSettings()).theme;
  document.documentElement.dataset.theme = oclResolveTheme(theme);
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

async function oclFetch(path, { method = 'GET', body, timeoutMs = 60000 } = {}) {
  const s = await oclSettings();
  if (!s.serverUrl) throw new Error('Set the server URL in the options page');
  const url = s.serverUrl.replace(/\/+$/, '') + path;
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
    return { ok: false, error: e.name === 'AbortError' ? 'Server timed out' : `Cannot reach ${url}: ${e.message}` };
  } finally {
    clearTimeout(timer);
  }
}
