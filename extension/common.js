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
};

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
