// The theme system (0.8): built-in palettes, resolution, CSS variables, the CSS sanitizer, contrast checks, import / export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p) => fs.readFileSync(ROOT + p, 'utf8');
const ctx = vm.createContext({});
vm.runInContext(read('extension/theme.js'), ctx);
const T = ctx.OclTheme;
const J = (x) => JSON.parse(JSON.stringify(x));   // out of the vm realm

test('built-ins: gruvbox is the default and six themes ship, each with every token as #rrggbb', () => {
  assert.equal(T.DEFAULT_ID, 'gruvbox');
  assert.deepEqual(J(T.BUILTIN.map(t => t.id)), ['gruvbox', 'catppuccin', 'nord', 'dracula', 'solarized', 'tokyo-night']);
  assert.equal(T.TOKEN_ORDER.length, 27);
  for (const t of T.BUILTIN) {
    assert.ok(t.dark && t.light, t.id + ' has both variants');
    assert.ok(t.note && t.name, t.id + ' is documented');
    for (const m of ['dark', 'light']) for (const k of T.TOKEN_ORDER) assert.match(t[m][k], /^#[0-9a-f]{6}$/, `${t.id}.${m}.${k}`);
  }
});

test('highlight colour names stay semantic: the keys are the ones the Org output uses', () => {
  assert.deepEqual(J(T.HL_COLORS), ['yellow', 'orange', 'green', 'aqua', 'blue', 'purple', 'red']);
  for (const t of T.BUILTIN) for (const c of T.HL_COLORS) assert.ok(t.dark['hl-' + c] && t.light['hl-' + c]);
});

test('theme.css fallbacks (what a surface shows before JS runs) are exactly the gruvbox built-in', () => {
  const css = read('extension/theme.css');
  const block = (re) => { const m = css.match(re); assert.ok(m, String(re)); return m[1]; };
  const decls = (b) => Object.fromEntries([...b.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map(m => [m[1], m[2].toLowerCase()]));
  const g = T.builtin('gruvbox');
  const dark = decls(block(/:root, :root\[data-theme="dark"\] \{([^}]*)\}/));
  const light = decls(block(/:root\[data-theme="light"\] \{([^}]*)\}/));
  for (const k of T.TOKEN_ORDER.filter(k => !k.startsWith('hl-'))) {
    assert.equal(dark[k], g.dark[k], 'dark ' + k);
    assert.equal(light[k], g.light[k], 'light ' + k);
  }
});

test('contrast maths (WCAG): black on white is 21, identical colours 1', () => {
  assert.equal(Math.round(T.contrast('#000000', '#ffffff')), 21);
  assert.equal(T.contrast('#336699', '#336699'), 1);
  assert.ok(Math.abs(T.contrast('#767676', '#ffffff') - 4.54) < 0.02);   // the classic AA-grey
});

test('contrast: every built-in passes its text checks, except three known gruvbox light values (the original palette, kept as the default)', () => {
  const known = { 'gruvbox/light': ['Dim text on background', 'Accent on background', 'Text on accent (primary button)'] };
  for (const t of T.BUILTIN) for (const m of ['dark', 'light']) {
    const bad = J(T.contrastReport(t, m).filter(r => r.status === 'fail' && !r.advisory).map(r => r.label));
    assert.deepEqual(bad, known[t.id + '/' + m] || [], `${t.id} ${m}`);
  }
});

test('resolve: per-surface override > global; the reader\'s own dark/light wins for the reader only', () => {
  const st = { themeId: 'nord', theme: 'dark', surfaces: { popup: { themeId: 'dracula' }, page: { mode: 'light' } }, reader: { theme: 'light' } };
  assert.equal(T.resolve(st, 'popup', false).id, 'dracula');
  assert.equal(T.resolve(st, 'options', false).id, 'nord');
  assert.equal(T.resolve(st, 'page', false).mode, 'light');
  assert.equal(T.resolve(st, 'options', true).mode, 'dark');       // explicit dark beats the system
  assert.equal(T.resolve(st, 'reader', false).mode, 'light');      // reader.theme
  assert.equal(T.resolve(st, 'popup', false).mode, 'dark');
  assert.equal(T.resolve({ themeId: 'nord', theme: 'auto' }, 'popup', true).mode, 'light');
  assert.equal(T.resolve({ themeId: 'nord', theme: 'auto' }, 'popup', false).mode, 'dark');
  assert.equal(T.resolve({}, 'popup', false).id, 'gruvbox');
  assert.equal(T.resolve({ themeId: 'nope' }, 'popup', false).id, 'gruvbox');
});

test('resolve: a theme with one variant falls back to the one it has', () => {
  const only = { format: 'org-web-clipper-theme', name: 'Dark only', dark: { bg: '#101010' } };
  const r = T.importTheme(JSON.stringify(only), {});
  assert.ok(r.theme && !r.theme.light);
  const st = { themeId: r.theme.id, theme: 'light', customThemes: { [r.theme.id]: r.theme } };
  const res = T.resolve(st, 'popup', true);
  assert.equal(res.mode, 'dark');
  assert.equal(res.vars['--bg'], '#101010');
});

test('vars: tokens, highlight fills, shape and fonts become custom properties', () => {
  const g = T.builtin('gruvbox');
  const v = J(T.vars(g, 'dark'));
  assert.equal(v['--bg'], '#282828'); assert.equal(v['--accent'], '#fabd2f');
  assert.equal(v['--ocl-hl-yellow'], '#fabd2f');
  assert.equal(v['--ocl-hl-yellow-bg'], 'rgba(250, 189, 47, 0.42)');
  assert.equal(v['--ocl-hl-line'], 'none');
  assert.equal(v['--ocl-radius'], '8px');
  const u = J(T.vars({ ...g, highlight: { opacity: 0.5, style: 'underline', lineWidth: 3 }, shape: { ...g.shape, radius: 0, space: 1.2, fontUi: 'Inter, sans-serif' } }, 'dark'));
  assert.equal(u['--ocl-hl-line'], 'underline'); assert.equal(u['--ocl-hl-line-w'], '3px');
  assert.equal(u['--ocl-hl-yellow-bg'], 'transparent');
  assert.equal(u['--ocl-radius'], '0px'); assert.equal(u['--ocl-space'], '1.2'); assert.match(u['--ocl-font-ui'], /^Inter/);
  const both = J(T.vars({ ...g, highlight: { opacity: 0.3, style: 'both', lineWidth: 2 } }, 'light'));
  assert.equal(both['--ocl-hl-line'], 'underline'); assert.match(both['--ocl-hl-yellow-bg'], /0\.3\)$/);
});

test('every --ocl-* custom property a stylesheet or script reads is one that vars() emits', () => {
  const emitted = new Set(Object.keys(J(T.vars(T.builtin('gruvbox'), 'dark'))));
  for (const f of ['extension/content/highlighter.css', 'extension/content/highlighter.js', 'extension/content/reader.js',
    'extension/popup/popup.css', 'extension/options/options.css', 'extension/theme.css']) {
    const used = [...read(f).matchAll(/var\((--ocl-[\w-]+)/g)].map(m => m[1]);
    for (const u of used) if (!['--ocl-font', '--ocl-size', '--ocl-width', '--ocl-lh', '--ocl-r-bg', '--ocl-r-scheme'].includes(u)) assert.ok(emitted.has(u), `${f} reads ${u}`);
  }
});

test('no surface keeps a hard-coded theme colour outside a var() fallback', () => {
  // any #hex in these files must sit inside var(--x, #hex) (or be a :host fallback line / comment)
  for (const f of ['extension/content/highlighter.css', 'extension/popup/popup.css', 'extension/options/options.css']) {
    const bad = read(f).split('\n').filter(l => /#[0-9a-f]{3,8}\b/i.test(l.replace(/var\(--[\w-]+,\s*#[0-9a-f]{3,8}\)/gi, '')));
    assert.deepEqual(bad, [], f);
  }
});

test('CSS sanitizer: plain rules survive, anything that could load or script is dropped', () => {
  const ok = T.sanitizeCss('.bar { color: red; border-radius: 3px } @media (min-width: 10px) { .a { color: blue } }', 'shadow');
  assert.match(ok.css, /\.bar \{ color: red; border-radius: 3px \}/); assert.match(ok.css, /@media \(min-width: 10px\)/);
  for (const bad of ['.a { background: url(http://evil/x.png) }', '.a { background: url("data:image/png;base64,AAAA") }', '.a { background-image: image-set("x" 1x) }',
    '@import "http://evil/x.css"; .a { color: red }', '@font-face { font-family: X; src: local(Y) }', '.a { width: expression(alert(1)) }',
    '.a { color: \\72 ed }', '.a { -moz-binding: url(x) }', '.a { behavior: url(x) }', '.a { background: javascript:alert(1) }']) {
    const r = T.sanitizeCss(bad, 'shadow');
    assert.doesNotMatch(r.css, /url|image-set|import|font-face|expression|binding|behavior|javascript|\\/i, bad);
  }
  assert.match(T.sanitizeCss('.a { color: red } @import "x";', 'shadow').css, /color: red/);   // the good rule is kept
});

test('CSS sanitizer scopes: shadow roots, the reader element, extension pages', () => {
  assert.match(T.sanitizeCss('html { --x: 1 } :root { --y: 2 } .bar { top: 0 }', 'shadow').css, /^:host \{ --x: 1 \}\n:host \{ --y: 2 \}\n\.bar \{ top: 0 \}$/);
  assert.match(T.sanitizeCss(':host { --x: 1 } .ocl-r-head { top: 0 }', 'reader').css, /^org-clipper-reader \{ --x: 1 \}\norg-clipper-reader \.ocl-r-head \{ top: 0 \}$/);
  assert.match(T.sanitizeCss(':host { --x: 1 } h2 { color: red }', 'doc').css, /^:root \{ --x: 1 \}\nh2 \{ color: red \}$/);
  for (const line of T.sanitizeCss('a, b { color: red }\n@media print { c { color: blue } }', 'reader').css.split('\n')) assert.match(line, /^(@media print \{ )?org-clipper-reader /);
  const big = T.sanitizeCss('.a { color: red }\n'.repeat(5000), 'shadow');
  assert.ok(big.css.length <= T.LIMITS.css + 100 && big.notes.some(n => /cut/.test(n)));
});

test('normalize: bad colours, unknown tokens, silly fonts and out-of-range numbers are repaired, not trusted', () => {
  const r = T.normalize({ name: '<img src=x onerror=alert(1)>Mine', dark: { bg: 'red', fg: '#ABC', evil: '#000000' }, light: { bg: '#ffffff' },
    shape: { radius: 999, space: -4, fontUi: 'Inter, url(http://x)', fontMono: '"JetBrains Mono", monospace' },
    highlight: { opacity: 7, style: 'glow', lineWidth: 99 }, css: '.a { background: url(x) }' }, T.builtin('nord'));
  const t = J(r.theme);
  assert.equal(t.dark.bg, T.builtin('nord').dark.bg);         // 'red' is not #rrggbb: base value
  assert.equal(t.dark.fg, '#aabbcc');
  assert.equal(t.light.bg, '#ffffff');
  assert.ok(!('evil' in t.dark));
  assert.doesNotMatch(t.name, /[<>]/);
  assert.equal(t.shape.radius, 24); assert.equal(t.shape.space, 0.6); assert.equal(t.shape.fontUi, ''); assert.match(t.shape.fontMono, /JetBrains/);
  assert.equal(t.highlight.opacity, 0.9); assert.equal(t.highlight.style, 'background'); assert.equal(t.highlight.lineWidth, 6);
  assert.equal(t.css, '');
  assert.ok(r.warnings.length >= 3);
  assert.equal(T.normalize('nope').theme, null);
});

test('export then import round-trips; foreign, broken and oversized files are refused', () => {
  const d = T.duplicate(T.builtin('dracula'), {});
  d.dark.accent = '#123456'; d.css = '.bar { opacity: .9 }';
  const text = T.exportTheme(d);
  assert.equal(JSON.parse(text).format, 'org-web-clipper-theme');
  const r = T.importTheme(text, { [d.id]: d });
  assert.ok(r.theme); assert.notEqual(r.theme.id, d.id);                 // never overwrites an existing id
  assert.equal(r.theme.dark.accent, '#123456'); assert.equal(r.theme.css, '.bar { opacity: 0.9 }'.replace('0.9', '.9'));
  assert.equal(r.theme.basedOn, 'dracula');
  assert.ok(!r.theme.builtin);
  assert.equal(T.importTheme('{"format":"other"}', {}).theme, null);
  assert.equal(T.importTheme('not json', {}).theme, null);
  assert.equal(T.importTheme('x'.repeat(T.LIMITS.json + 1), {}).theme, null);
  assert.equal(T.importTheme('', {}).theme, null);
  // an imported file cannot smuggle a builtin id, a script, or a remote URL
  const evil = T.importTheme(JSON.stringify({ format: 'org-web-clipper-theme', id: 'gruvbox', builtin: true, name: 'x', css: '.a{background:url(http://e/x)}', dark: { bg: '#000' } }), {});
  assert.notEqual(evil.theme.id, 'gruvbox'); assert.ok(!evil.theme.builtin); assert.equal(evil.theme.css, '');
});

test('duplicate: a new id and name, remembers its base, drops the built-in flag; find() never returns junk', () => {
  const d = T.duplicate(T.builtin('nord'), {}, 'My Nord');
  assert.equal(d.name, 'My Nord'); assert.match(d.id, /^custom-my-nord/); assert.equal(d.basedOn, 'nord'); assert.ok(!d.builtin);
  const st = { customThemes: { [d.id]: d } };
  assert.equal(T.find(st, d.id).name, 'My Nord');
  assert.equal(T.find(st, 'ghost').id, 'gruvbox');
  assert.equal(T.find({ customThemes: { x: 'garbage' } }, 'x').id, 'gruvbox');
  assert.equal(T.allThemes(st).length, T.BUILTIN.length + 1);
  assert.notEqual(T.duplicate(T.builtin('nord'), { [d.id]: d }, 'My Nord').id, d.id);
});
