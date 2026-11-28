// Org Web Clipper: the theme system (0.8). No browser APIs: loaded by the popup, the options page and
// the content scripts (highlighter / reader), and by the node tests.
//
// A theme is plain data:
//   { id, name, builtin?, basedOn?, dark: {TOKEN: '#rrggbb'}, light: {...}      one variant may be missing
//     shape: { radius, space, fontUi, fontMono },
//     highlight: { opacity, style: 'background'|'underline'|'both', lineWidth },
//     css: 'raw CSS snippet (sanitised, scoped)' }
// Every surface (popup, options page, on-page UI, reader view, page highlights) paints itself from CSS custom
// properties produced by vars(); nothing is hard-coded except the Gruvbox fallbacks inside var(..., fallback).
// Highlight colour *names* (yellow, orange, green, aqua, blue, purple, red) stay semantic: the Org output
// is [[hl:green][...]] whatever the theme paints green with.
(() => {
  if (typeof globalThis.OclTheme !== 'undefined') return;

  const TOKEN_ORDER = ['bg0', 'bg', 'bg1', 'bg2', 'bg3', 'line', 'fg', 'fg2', 'dim', 'gray', 'accent', 'on-accent', 'focus',
    'red', 'green', 'yellow', 'blue', 'purple', 'aqua', 'orange',
    'hl-yellow', 'hl-orange', 'hl-green', 'hl-aqua', 'hl-blue', 'hl-purple', 'hl-red'];
  const HL_COLORS = ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple', 'red'];
  const TOKEN_INFO = {
    bg0: ['Deepest surface', 'header, footer, panels, code blocks'], bg: ['Background', 'popup, page overlays, reader page'],
    bg1: ['Raised surface', 'inputs, buttons, chips'], bg2: ['Border / hover', 'borders of overlays, quotes'],
    bg3: ['Strong border', 'rarely used'], line: ['Divider line', 'separators in the popup and options'],
    fg: ['Text', 'main text'], fg2: ['Text (soft)', 'quotes, secondary text'], dim: ['Text (dim)', 'labels, hints, bylines'],
    gray: ['Muted', 'status dot when idle'], accent: ['Accent', 'logo, primary button, active states'],
    'on-accent': ['Text on accent', 'text on the accent colour'], focus: ['Focus ring', 'focused input border'],
    red: ['Red', 'errors'], green: ['Green', 'success'], yellow: ['Yellow', 'headings, warnings'],
    blue: ['Blue', 'links, focus'], purple: ['Purple', 'visited links'], aqua: ['Aqua', 'hints, h4-h6, code'], orange: ['Orange', 'reader headings'],
    'hl-yellow': ['Highlight: yellow', 'marks, swatches'], 'hl-orange': ['Highlight: orange', 'marks, swatches'],
    'hl-green': ['Highlight: green', 'marks, swatches'], 'hl-aqua': ['Highlight: aqua', 'marks, swatches'],
    'hl-blue': ['Highlight: blue', 'marks, swatches'], 'hl-purple': ['Highlight: purple', 'marks, swatches (also "pink")'],
    'hl-red': ['Highlight: red', 'marks of older clips'],
  };
  const GROUPS = [['Surfaces', ['bg0', 'bg', 'bg1', 'bg2', 'bg3', 'line']], ['Text and accent', ['fg', 'fg2', 'dim', 'gray', 'accent', 'on-accent', 'focus']],
    ['Colours', ['red', 'green', 'yellow', 'blue', 'purple', 'aqua', 'orange']], ['Highlight colours', HL_COLORS.map(c => 'hl-' + c)]];

  const V = (a) => Object.fromEntries(TOKEN_ORDER.map((k, i) => [k, a[i]]));
  //            bg0       bg        bg1       bg2       bg3       line      fg        fg2       dim       gray      accent    on-accent focus
  //            red       green     yellow    blue      purple    aqua      orange    hl: yellow  orange  green     aqua      blue      purple    red
  const BUILTIN = [
    { id: 'gruvbox', name: 'Gruvbox', note: 'The default. Warm, low-contrast retro palette (morhetz/gruvbox).',
      dark: V(['#1d2021', '#282828', '#3c3836', '#504945', '#665c54', '#504945', '#ebdbb2', '#d5c4a1', '#a89984', '#928374', '#fabd2f', '#282828', '#83a598',
        '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#fe8019', '#fabd2f', '#fe8019', '#b8bb26', '#8ec07c', '#83a598', '#d3869b', '#fb4934']),
      light: V(['#f9f5d7', '#fbf1c7', '#ebdbb2', '#d5c4a1', '#bdae93', '#d5c4a1', '#3c3836', '#504945', '#7c6f64', '#928374', '#b57614', '#fbf1c7', '#076678',
        '#9d0006', '#79740e', '#b57614', '#076678', '#8f3f71', '#427b58', '#af3a03', '#fabd2f', '#fe8019', '#b8bb26', '#8ec07c', '#83a598', '#d3869b', '#fb4934']) },
    { id: 'catppuccin', name: 'Catppuccin', note: 'Mocha (dark) and Latte (light): soft pastels, very popular. Latte text colours are darkened to pass AA.',
      dark: V(['#181825', '#1e1e2e', '#313244', '#45475a', '#585b70', '#45475a', '#cdd6f4', '#bac2de', '#a6adc8', '#6c7086', '#cba6f7', '#11111b', '#89b4fa',
        '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#cba6f7', '#94e2d5', '#fab387', '#f9e2af', '#fab387', '#a6e3a1', '#94e2d5', '#89b4fa', '#cba6f7', '#f38ba8']),
      light: V(['#e6e9ef', '#eff1f5', '#ccd0da', '#bcc0cc', '#acb0be', '#ccd0da', '#4c4f69', '#5c5f77', '#686b80', '#9ca0b0', '#8839ef', '#eff1f5', '#1d62eb',
        '#d20f39', '#3d9a29', '#bb7718', '#1d62eb', '#8839ef', '#179299', '#e55a0a', '#df8e1d', '#fe640b', '#40a02b', '#179299', '#1e66f5', '#8839ef', '#d20f39']) },
    { id: 'nord', name: 'Nord', note: 'Arctic, cool blues (Polar Night / Snow Storm). Nord has no official light theme: the light variant is built from the Snow Storm colours.',
      dark: V(['#242933', '#2e3440', '#3b4252', '#434c5e', '#4c566a', '#434c5e', '#d8dee9', '#e5e9f0', '#9aa6bb', '#616e88', '#88c0d0', '#2e3440', '#81a1c1',
        '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b793b0', '#8fbcbb', '#d08770', '#ebcb8b', '#d08770', '#a3be8c', '#8fbcbb', '#81a1c1', '#b48ead', '#bf616a']),
      light: V(['#e5e9f0', '#eceff4', '#d8dee9', '#c8d0de', '#b4bdce', '#d8dee9', '#2e3440', '#3b4252', '#4c566a', '#7b88a1', '#4f6c90', '#eceff4', '#4f6c90',
        '#a5434d', '#4f7a3a', '#8a6d1f', '#4f6c90', '#7e5f81', '#3d7773', '#b0512c', '#ebcb8b', '#d08770', '#a3be8c', '#8fbcbb', '#81a1c1', '#b48ead', '#bf616a']) },
    { id: 'dracula', name: 'Dracula', note: 'Dracula (dark) and an Alucard-style light variant (Dracula Pro\'s light palette, approximated).',
      dark: V(['#21222c', '#282a36', '#343746', '#44475a', '#6272a4', '#44475a', '#f8f8f2', '#e2e2dc', '#9aa4cf', '#6272a4', '#bd93f9', '#282a36', '#8be9fd',
        '#ff5555', '#50fa7b', '#f1fa8c', '#8be9fd', '#bd93f9', '#69e0cf', '#ffb86c', '#f1fa8c', '#ffb86c', '#50fa7b', '#69e0cf', '#8be9fd', '#bd93f9', '#ff5555']),
      light: V(['#f5f0da', '#fffbeb', '#efead4', '#cfcfde', '#b0b0c8', '#dcd8c4', '#1f1f1f', '#2d2d3a', '#6c664b', '#9c977c', '#644ac9', '#fffbeb', '#036a96',
        '#cb3a2a', '#14710a', '#846e15', '#036a96', '#644ac9', '#087a6e', '#a34d14', '#e0b52c', '#e07a2c', '#3aa02b', '#1fa294', '#2f8fc4', '#8a6fe0', '#e0463a']) },
    { id: 'solarized', name: 'Solarized', note: 'Ethan Schoonover\'s Solarized Dark / Light. Accent text colours are nudged to reach AA contrast, highlight fills keep the canonical hues.',
      dark: V(['#00212b', '#002b36', '#073642', '#164b59', '#586e75', '#164b59', '#93a1a1', '#eee8d5', '#8a9a9b', '#586e75', '#3c97d7', '#002b36', '#2aa198',
        '#dc322f', '#859900', '#b58900', '#3c97d7', '#868bcf', '#2aa198', '#cb4b16', '#b58900', '#cb4b16', '#859900', '#2aa198', '#268bd2', '#6c71c4', '#dc322f']),
      light: V(['#f5eed9', '#fdf6e3', '#eee8d5', '#ddd6c1', '#93a1a1', '#e0d9c4', '#546a70', '#073642', '#5f747c', '#93a1a1', '#1f72ac', '#fdf6e3', '#1f72ac',
        '#dc322f', '#809300', '#b18600', '#1f72ac', '#6368b4', '#289b92', '#cb4b16', '#b58900', '#cb4b16', '#859900', '#2aa198', '#268bd2', '#6c71c4', '#dc322f']) },
    { id: 'tokyo-night', name: 'Tokyo Night', note: 'Tokyo Night (dark) and Tokyo Night Day (light): crisp blues and purples. Day text colours are darkened to pass AA.',
      dark: V(['#16161e', '#1a1b26', '#292e42', '#3b4261', '#565f89', '#2f3549', '#c0caf5', '#a9b1d6', '#7982b4', '#565f89', '#7aa2f7', '#1a1b26', '#7dcfff',
        '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#73daca', '#ff9e64', '#e0af68', '#ff9e64', '#9ece6a', '#73daca', '#7aa2f7', '#bb9af7', '#f7768e']),
      light: V(['#e9e9ed', '#e1e2e7', '#d0d5e3', '#c4c8da', '#a8aecb', '#c4c8da', '#3256ac', '#343b58', '#516094', '#848cb5', '#2462b6', '#e1e2e7', '#007197',
        '#f52a65', '#587539', '#8c6c3e', '#2462b6', '#7a43c1', '#118c74', '#b15c00', '#d9a441', '#e8803a', '#7fae4f', '#2fb89a', '#5b8fe8', '#a97bf0', '#f55a7f']) },
  ];
  const SHAPE_DEFAULTS = { radius: 8, space: 1, fontUi: '', fontMono: '' };
  const HIGHLIGHT_DEFAULTS = { opacity: 0.42, style: 'background', lineWidth: 2 };
  // fill opacity per theme: the highest at which text on the marks stays readable (gruvbox keeps its original 0.42)
  const HL_OPACITY = { gruvbox: 0.42, catppuccin: 0.30, nord: 0.30, dracula: 0.36, solarized: 0.24, 'tokyo-night': 0.30 };
  for (const t of BUILTIN) { t.builtin = true; t.shape = { ...SHAPE_DEFAULTS }; t.highlight = { ...HIGHLIGHT_DEFAULTS, opacity: HL_OPACITY[t.id] }; t.css = ''; }
  const DEFAULT_ID = 'gruvbox';
  const SURFACES = ['popup', 'options', 'page', 'reader'];
  const FONT_UI_DEFAULT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const FONT_MONO_DEFAULT = 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace';
  const LIMITS = { json: 100000, css: 20000, name: 60, theme_count: 40 };

  // ------------------------------------------------------------------ colour maths
  function normHex(s) {
    if (typeof s !== 'string') return null;
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s.trim());
    if (!m) return null;
    let h = m[1].toLowerCase();
    if (h.length === 3) h = [...h].map(c => c + c).join('');
    return '#' + h.slice(0, 6);
  }
  const rgb = (hex) => { const h = normHex(hex) || '#000000'; return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); };
  const toHex = (c) => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  function luminance(hex) {
    const [r, g, b] = rgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  const blend = (over, under, alpha) => toHex(rgb(over).map((v, i) => v * alpha + rgb(under)[i] * (1 - alpha)));
  const rgba = (hex, a) => { const [r, g, b] = rgb(hex); return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`; };

  // ------------------------------------------------------------------ lookup / validation
  const clamp = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
  function safeFont(s) {
    if (typeof s !== 'string') return '';
    s = s.trim();
    if (!s || s.length > 200 || !/^[\w\s,"'.\-]+$/.test(s) || /url\s*\(/i.test(s)) return '';
    return s;
  }
  const builtin = (id) => BUILTIN.find(t => t.id === id);
  const clone = (o) => JSON.parse(JSON.stringify(o));

  // a theme from untrusted data (storage or an imported file); missing or bad tokens come from `base`
  function normalize(raw, base) {
    const warnings = [];
    base = base || builtin(DEFAULT_ID);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { theme: null, warnings: ['not a theme object'] };
    const t = { id: typeof raw.id === 'string' ? raw.id.replace(/[^\w.-]/g, '').slice(0, 60) : '',
      name: (typeof raw.name === 'string' ? raw.name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, LIMITS.name) : '') || 'Custom theme' };
    if (typeof raw.basedOn === 'string') t.basedOn = raw.basedOn.replace(/[^\w.-]/g, '').slice(0, 60);
    const present = ['dark', 'light'].filter(m => raw[m] && typeof raw[m] === 'object');
    if (!present.length) warnings.push('no dark or light colours: using the base theme\'s');
    for (const m of ['dark', 'light']) {
      if (!raw[m] && present.length) continue;
      const src = raw[m] || {};
      const other = base[m] || base.dark || base.light;
      t[m] = {};
      for (const k of TOKEN_ORDER) {
        const v = normHex(src[k]);
        if (!v && k in src) warnings.push(`${m}.${k}: "${String(src[k]).slice(0, 20)}" is not a #rrggbb colour`);
        t[m][k] = v || other[k];
      }
      for (const k of Object.keys(src)) if (!TOKEN_ORDER.includes(k)) warnings.push(`${m}.${k}: unknown token ignored`);
    }
    const s = raw.shape || {};
    t.shape = { radius: clamp(s.radius, 0, 24, SHAPE_DEFAULTS.radius), space: clamp(s.space, 0.6, 1.6, 1),
      fontUi: safeFont(s.fontUi), fontMono: safeFont(s.fontMono) };
    const h = raw.highlight || {};
    t.highlight = { opacity: clamp(h.opacity, 0.1, 0.9, HIGHLIGHT_DEFAULTS.opacity),
      style: ['background', 'underline', 'both'].includes(h.style) ? h.style : 'background', lineWidth: clamp(h.lineWidth, 1, 6, 2) };
    const c = sanitizeCss(raw.css || '', 'shadow');
    t.css = c.css;
    warnings.push(...c.notes);
    return { theme: t, warnings };
  }

  function find(settings, id) {
    const custom = settings && settings.customThemes && settings.customThemes[id];
    if (custom) { const n = normalize(custom, builtin(custom.basedOn) || builtin(DEFAULT_ID)); if (n.theme) { n.theme.id = id; return n.theme; } }
    return builtin(id) || builtin(DEFAULT_ID);
  }
  const allThemes = (settings) => [...BUILTIN, ...Object.keys((settings && settings.customThemes) || {}).map(id => find(settings, id)).filter(t => !t.builtin)];

  function variantOf(theme, mode) { return theme[mode] || theme[mode === 'dark' ? 'light' : 'dark'] || builtin(DEFAULT_ID).dark; }
  const actualMode = (theme, mode) => (theme[mode] ? mode : (theme.dark ? 'dark' : 'light'));

  // ------------------------------------------------------------------ CSS variables
  function markVars(theme, mode) {
    const v = variantOf(theme, mode), h = theme.highlight || HIGHLIGHT_DEFAULTS;
    const o = {};
    for (const c of HL_COLORS) {
      o['--ocl-hl-' + c] = v['hl-' + c];
      o['--ocl-hl-' + c + '-bg'] = h.style === 'underline' ? 'transparent' : rgba(v['hl-' + c], h.opacity);
    }
    o['--ocl-hl-line'] = h.style === 'background' ? 'none' : 'underline';
    o['--ocl-hl-line-w'] = h.lineWidth + 'px';
    o['--ocl-hl-note'] = v.dim;
    return o;
  }

  function vars(theme, mode) {
    const v = variantOf(theme, mode), s = theme.shape || SHAPE_DEFAULTS, o = {};
    for (const k of TOKEN_ORDER) o['--' + k] = v[k];
    Object.assign(o, markVars(theme, mode));
    const r = clamp(s.radius, 0, 24, 8);
    o['--ocl-radius'] = r + 'px'; o['--ocl-radius-sm'] = Math.round(r * 0.65 * 10) / 10 + 'px'; o['--ocl-radius-lg'] = Math.round(r * 1.25 * 10) / 10 + 'px';
    o['--ocl-space'] = String(clamp(s.space, 0.6, 1.6, 1));
    o['--ocl-font-ui'] = safeFont(s.fontUi) || FONT_UI_DEFAULT;
    o['--ocl-font-mono'] = safeFont(s.fontMono) || FONT_MONO_DEFAULT;
    o['--ocl-selection'] = rgba(v.focus, 0.45);
    return o;
  }

  // which theme and variant a surface uses. settings: { themeId, theme: auto|dark|light, surfaces: {popup:{themeId,mode}}, customThemes, reader:{theme} }
  function resolve(settings, surface, prefersLight) {
    const st = settings || {}, ov = (st.surfaces && st.surfaces[surface]) || {};
    const theme = find(st, ov.themeId || st.themeId || DEFAULT_ID);
    let want = st.theme;
    if (ov.mode === 'auto' || ov.mode === 'dark' || ov.mode === 'light') want = ov.mode;
    if (surface === 'reader' && st.reader && (st.reader.theme === 'dark' || st.reader.theme === 'light')) want = st.reader.theme;
    if (want !== 'dark' && want !== 'light') want = prefersLight ? 'light' : 'dark';
    const mode = actualMode(theme, want);
    return { id: theme.id, theme, mode, vars: vars(theme, mode), css: theme.css || '' };
  }

  // paint an element (documentElement, a shadow host, the reader element); css custom properties inherit into shadow roots
  function apply(el, res) {
    for (const [k, v] of Object.entries(res.vars)) el.style.setProperty(k, v);
    el.style.setProperty('color-scheme', res.mode);
    if (el.dataset) { el.dataset.theme = res.mode; el.dataset.oclThemeId = res.id; }
  }
  function applyMarks(el, theme, mode) { for (const [k, v] of Object.entries(markVars(theme, mode))) el.style.setProperty(k, v); }

  // ------------------------------------------------------------------ the raw CSS snippet
  // Only plain style rules, @media/@supports and @keyframes survive. Anything that could load a resource
  // (url(), image-set(), @import, @font-face, ...) or script a style (expression, -moz-binding, backslash
  // escapes) is dropped. Selectors are re-scoped: 'shadow' (the on-page UI's shadow roots: html/body/:root become
  // :host), 'reader' (prefixed with the reader element) or 'doc' (popup/options: :host becomes :root).
  const BAD_VALUE = /url\s*\(|image-set\s*\(|image\s*\(|element\s*\(|cross-fade\s*\(|paint\s*\(|src\s*\(|expression\s*\(|javascript:|vbscript:|data:|@import|behavior|-moz-binding|\\/i;
  function splitTop(s, sep) {
    const out = []; let depth = 0, q = '', cur = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = ''; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
      if (c === sep && depth === 0) { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur);
    return out;
  }
  function parseBlocks(s) {   // -> [{prelude, body}] ; statements without a block get body null
    const rules = []; let i = 0;
    while (i < s.length) {
      let depth = 0, q = '', j = i;
      for (; j < s.length; j++) {
        const c = s[j];
        if (q) { if (c === q) q = ''; continue; }
        if (c === '"' || c === "'") { q = c; continue; }
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
        else if (depth === 0 && (c === '{' || c === ';' || c === '}')) break;
      }
      const prelude = s.slice(i, j).trim();
      if (j >= s.length) { if (prelude) rules.push({ prelude, body: null }); break; }
      if (s[j] !== '{') { if (prelude) rules.push({ prelude, body: null }); i = j + 1; continue; }
      let d = 1, k = j + 1; q = '';
      for (; k < s.length && d > 0; k++) {
        const c = s[k];
        if (q) { if (c === q) q = ''; continue; }
        if (c === '"' || c === "'") q = c; else if (c === '{') d++; else if (c === '}') d--;
      }
      rules.push({ prelude, body: s.slice(j + 1, d === 0 ? k - 1 : k) });
      i = k;
    }
    return rules;
  }
  function scopeSelector(sel, scope) {
    sel = sel.trim();
    if (!sel || /[\\{}<>]/.test(sel)) return null;
    const root = /^(:host|:root|html|body)(?![\w-])/i;
    if (scope === 'reader') return root.test(sel) ? sel.replace(root, 'org-clipper-reader') : 'org-clipper-reader ' + sel;
    if (scope === 'shadow') return root.test(sel) ? sel.replace(root, ':host') : sel;
    return sel.replace(/^:host(?![\w-])/i, ':root');
  }
  function cleanDecls(body, notes) {
    const out = [];
    for (const chunk of splitTop(body, ';')) {
      const d = chunk.trim();
      if (!d) continue;
      if (/[{}]/.test(d)) { notes.push('nested rules are not supported'); continue; }
      const m = /^(-?-?[a-zA-Z][\w-]*)\s*:\s*([\s\S]+)$/.exec(d);
      if (!m) { notes.push(`ignored "${d.slice(0, 30)}"`); continue; }
      const prop = m[1].toLowerCase(), val = m[2].trim();
      if (BAD_VALUE.test(val) || BAD_VALUE.test(prop)) {
        notes.push(BAD_VALUE.exec(val) && /url|image|src|data:/i.test(BAD_VALUE.exec(val)[0]) ? `${prop}: remote or embedded resources (url()) are not allowed` : `${prop}: value not allowed`);
        continue;
      }
      out.push(`${prop}: ${val}`);
    }
    return out.join('; ');
  }
  function cleanRules(rules, scope, notes, depth) {
    const out = [];
    for (const r of rules) {
      if (r.body === null) { notes.push(/^@import/i.test(r.prelude) ? '@import is not allowed' : `ignored "${r.prelude.slice(0, 30)}"`); continue; }
      if (r.prelude[0] === '@') {
        const name = (/^@([\w-]+)/.exec(r.prelude) || [])[1] || '';
        const low = name.toLowerCase();
        if ((low === 'media' || low === 'supports') && depth < 2 && !BAD_VALUE.test(r.prelude)) {
          const inner = cleanRules(parseBlocks(r.body), scope, notes, depth + 1);
          if (inner) out.push(`${r.prelude.replace(/\s+/g, ' ')} { ${inner} }`);
        } else if (/^(-webkit-)?keyframes$/.test(low) && /^@[\w-]+\s+[\w-]+$/.test(r.prelude)) {
          const frames = parseBlocks(r.body).filter(f => f.body !== null && /^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/i.test(f.prelude))
            .map(f => `${f.prelude} { ${cleanDecls(f.body, notes)} }`);
          out.push(`${r.prelude} { ${frames.join(' ')} }`);
        } else notes.push(`@${name} is not allowed`);
        continue;
      }
      const sels = splitTop(r.prelude, ',').map(s => scopeSelector(s, scope));
      if (sels.some(s => s === null)) { notes.push(`selector "${r.prelude.slice(0, 30)}" is not allowed`); continue; }
      const decls = cleanDecls(r.body, notes);
      if (decls) out.push(`${sels.join(', ')} { ${decls} }`);
    }
    return out.join('\n');
  }
  function sanitizeCss(css, scope) {
    const notes = [];
    let s = String(css == null ? '' : css);
    if (s.length > LIMITS.css) { notes.push(`CSS cut at ${LIMITS.css} characters`); s = s.slice(0, LIMITS.css); }
    s = s.replace(/\/\*[\s\S]*?(\*\/|$)/g, ' ');
    const out = cleanRules(parseBlocks(s), scope || 'shadow', notes, 0);
    return { css: out, notes: [...new Set(notes)] };
  }

  // ------------------------------------------------------------------ contrast report (WCAG 2.x)
  // text tokens must reach 4.5:1 (AA, normal text); the accent hues are headings / status marks: 3:1.
  const CHECKS = [
    ['fg', 'bg', 4.5, 'Text on background'], ['fg', 'bg0', 4.5, 'Text on the deepest surface'], ['fg', 'bg1', 4.5, 'Text on raised surfaces'],
    ['fg2', 'bg', 4.5, 'Soft text on background'], ['dim', 'bg', 4.5, 'Dim text on background'], ['dim', 'bg1', 3, 'Dim text on raised surfaces (hints)'],
    ['accent', 'bg', 4.5, 'Accent on background'], ['on-accent', 'accent', 4.5, 'Text on accent (primary button)'],
    ['blue', 'bg', 4.5, 'Links'], ['purple', 'bg', 4.5, 'Visited links'],
    ['red', 'bg', 3, 'Red (errors)'], ['green', 'bg', 3, 'Green (success)'], ['yellow', 'bg', 3, 'Yellow'], ['aqua', 'bg', 3, 'Aqua'], ['orange', 'bg', 3, 'Orange (headings)'],
  ];
  function contrastReport(theme, mode) {
    const v = variantOf(theme, mode), h = theme.highlight || HIGHLIGHT_DEFAULTS, out = [];
    const level = (r, need) => (r < need ? 'fail' : r >= 7 ? 'aaa' : 'aa');
    for (const [a, b, need, label] of CHECKS) {
      const r = contrast(v[a], v[b]);
      out.push({ fg: a, bg: b, label, ratio: Math.round(r * 100) / 100, need, status: level(r, need), tokens: [a, b] });
    }
    for (const c of HL_COLORS.slice(0, 6)) {   // text over a highlight, as in the reader view
      const under = h.style === 'underline' ? v.bg : blend(v['hl-' + c], v.bg, h.opacity);
      const r = contrast(v.fg, under);
      out.push({ fg: 'fg', bg: 'hl-' + c, label: `Text on ${c} highlight`, ratio: Math.round(r * 100) / 100, need: 4.5, status: level(r, 4.5), tokens: ['hl-' + c, 'fg'], advisory: true });
    }
    return out;
  }
  const contrastProblems = (theme, mode) => contrastReport(theme, mode).filter(c => c.status === 'fail');

  // ------------------------------------------------------------------ export / import / duplicate
  const slug = (s) => String(s || 'theme').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'theme';
  function newId(name, taken) {
    const base = 'custom-' + slug(name);
    let id = base, n = 2;
    while (taken && (taken[id] || builtin(id))) id = base + '-' + n++;
    return id;
  }
  function exportTheme(theme) {
    const t = clone(theme);
    return JSON.stringify({ format: 'org-web-clipper-theme', version: 1, name: t.name, basedOn: t.basedOn || (t.builtin ? t.id : undefined),
      dark: t.dark, light: t.light, shape: t.shape, highlight: t.highlight, css: t.css || '' }, null, 2);
  }
  function importTheme(text, taken) {
    if (typeof text !== 'string' || !text.trim()) return { theme: null, warnings: ['empty'] };
    if (text.length > LIMITS.json) return { theme: null, warnings: [`too big (over ${LIMITS.json} characters)`] };
    let raw;
    try { raw = JSON.parse(text); } catch (e) { return { theme: null, warnings: ['not valid JSON: ' + e.message] }; }
    if (!raw || raw.format !== 'org-web-clipper-theme') return { theme: null, warnings: ['not an Org Web Clipper theme file (format "org-web-clipper-theme")'] };
    const n = normalize(raw, builtin(raw.basedOn) || builtin(DEFAULT_ID));
    if (!n.theme) return n;
    n.theme.id = newId(n.theme.name, taken);
    delete n.theme.builtin;
    return n;
  }
  function duplicate(theme, taken, name) {
    const t = clone(theme);
    t.name = (name || t.name + ' (copy)').slice(0, LIMITS.name);
    t.basedOn = theme.builtin ? theme.id : theme.basedOn;
    t.id = newId(t.name, taken);
    delete t.builtin; delete t.note;
    return t;
  }

  globalThis.OclTheme = { TOKEN_ORDER, TOKEN_INFO, GROUPS, HL_COLORS, BUILTIN, SHAPE_DEFAULTS, HIGHLIGHT_DEFAULTS, DEFAULT_ID, SURFACES, LIMITS,
    FONT_UI_DEFAULT, FONT_MONO_DEFAULT, normHex, luminance, contrast, blend, rgba, normalize, find, allThemes, builtin, variantOf, actualMode,
    vars, markVars, resolve, apply, applyMarks, sanitizeCss, contrastReport, contrastProblems, exportTheme, importTheme, duplicate, newId, safeFont };
})();
