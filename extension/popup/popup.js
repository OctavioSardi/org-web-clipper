// Org Web Clipper popup.
const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const BOOL_OPTS = ['include_highlights', 'include_colors', 'color_as_tags'];
let tabId = null, page = null, tpls = [], tplData = {}, settings = null, hlMode = false;
let tplOpts = { ...OCL_OPTION_DEFAULTS }, draft = null, tagsDirty = false, destCache = null;

function msg(text, kind = '') {
  const m = $('msg');
  m.hidden = !text;
  m.textContent = text || '';
  m.className = 'msg ' + kind;
}

function tagsOf(s) { return s.split(/[\s,]+/).map(t => t.replace(/^[#:]+|:+$/g, '')).filter(Boolean); }
function label(c) { return ((tplData.color_labels || {})[c]) || c; }
function host(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return ''; } }

async function resolveTab() {
  const q = new URLSearchParams(location.search).get('tab'); // used by tests
  if (q) return Number(q);
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t && t.id;
}

// ---- clip options -----------------------------------------------------------
function getOptions() {
  const o = { include_content: (document.querySelector('input[name=content]:checked') || {}).value || 'full',
              highlight_style: $('o_highlight_style').value };
  for (const k of BOOL_OPTS) o[k] = $('o_' + k).checked;
  return o;
}

function setOptions(o) {
  const c = document.querySelector(`input[name=content][value="${o.include_content}"]`);
  if (c) c.checked = true;
  $('o_highlight_style').value = o.highlight_style || 'quote';
  for (const k of BOOL_OPTS) $('o_' + k).checked = !!o[k];
  markChanged();
}

function markChanged() {
  const o = getOptions();
  document.querySelector('.seg').classList.toggle('changed', o.include_content !== tplOpts.include_content);
  for (const el of document.querySelectorAll('[data-opt]')) {
    const k = el.dataset.opt;
    el.classList.toggle('changed', o[k] !== tplOpts[k]);
  }
  const anyChanged = document.querySelectorAll('#optsBox .changed').length > 0;
  $('resetOpts').hidden = !anyChanged;
  const hlOn = o.include_highlights;
  $('o_include_colors').disabled = $('o_color_as_tags').disabled = $('o_highlight_style').disabled = !hlOn;
}

// ---- destination ------------------------------------------------------------
function tplDest() { const t = currentTpl(); return (t && t.destination) || { type: 'template', path: t && t.target }; }

function getDestination() {
  const type = $('destType').value;
  if (type === 'template') return null;
  const d = { type, path: $('destPath').value.trim() };
  if (type === 'file') {
    if ($('destHeadline').value.trim()) d.headline = $('destHeadline').value.trim();
    if ($('destDatetree').checked) d.datetree = true;
  }
  return d;
}

async function loadDestinations() {
  if (destCache) return destCache;
  const r = await send({ type: 'destinations' });
  destCache = r && r.ok ? r : { files: [], dirs: [], roots: [], error: r && r.error };
  return destCache;
}

async function onDestType() {
  const type = $('destType').value;
  $('destFields').hidden = type === 'template';
  $('destFileOpts').hidden = type !== 'file';
  if (type === 'template') return;
  $('destPath').placeholder = type === 'file' ? '~/org/notes.org (existing or new)' : '~/org/clips/';
  const d = await loadDestinations();
  const list = $('destList'); list.innerHTML = '';
  for (const p of (type === 'file' ? d.files : d.dirs) || []) {
    const o = document.createElement('option'); o.value = p; list.appendChild(o);
  }
  const td = tplDest();
  if (!$('destPath').value && td.type === type) $('destPath').value = td.path || '';
  if (!$('destPath').value && type === 'directory' && d.roots && d.roots[0]) $('destPath').value = d.roots[0] + 'clips/';
  if (d.error) msg('Could not list Org files: ' + d.error, 'err');
  else if (d.roots && d.roots.length) $('destDefault').textContent = 'Allowed roots: ' + d.roots.join(', ');
}

function setDestination(dest) {
  $('destType').value = dest ? dest.type : 'template';
  $('destPath').value = (dest && dest.path) || '';
  $('destHeadline').value = (dest && dest.headline) || '';
  $('destDatetree').checked = !!(dest && dest.datetree);
  onDestType();
}

function describeDest() {
  const d = tplDest();
  const where = d.type === 'directory' ? `standalone files in ${d.path} (${d.filename_format || ''})`
    : [d.path, d.headline && `› ${d.headline}`, d.datetree && 'date tree'].filter(Boolean).join(' ');
  $('destType').options[0].textContent = 'Template default' + (where ? ' → ' + where : '');
  if ($('destType').value === 'template') $('destDefault').textContent = '';
}

// ---- templates ---------------------------------------------------------------
function currentTpl() { return tpls.find(x => x.key === $('template').value); }

function chooseTemplate(data) {
  const keys = new Set(tpls.map(t => t.key));
  if (draft && keys.has(draft.template)) return { key: draft.template, why: 'Restored from your unsent draft' };
  const m = page && oclMatchTemplate(page.url, settings.siteRules, tpls);
  if (m) return { key: m.key, why: `Auto: ${m.source === 'rule' ? 'site rule' : 'Emacs :sites'} “${m.pattern}”` };
  if (keys.has(settings.lastTemplate)) return { key: settings.lastTemplate, why: 'Last used template' };
  if (keys.has(data.default)) return { key: data.default, why: 'Emacs default (org-clipper-default-template)' };
  return { key: tpls[0].key, why: '' };
}

function renderTemplates(data) {
  const sel = $('template');
  sel.innerHTML = '';
  tplData = data || {};
  tpls = tplData.templates || [];
  if (!tpls.length) {
    const o = document.createElement('option');
    o.textContent = data && data.error ? 'No templates (see message)' : 'No templates exposed in Emacs';
    sel.appendChild(o);
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  for (const t of tpls) {
    const o = document.createElement('option');
    o.value = t.key;
    o.textContent = `${t.label}  [${t.key}]${t.interactive ? '  ✎' : ''}`;
    sel.appendChild(o);
  }
  const pick = chooseTemplate(tplData);
  sel.value = pick.key;
  $('autoWhy').textContent = pick.why;
  onTemplate(true);
  for (const b of $('swatches').children) b.title = label(b.dataset.c);
}

function onTemplate(initial) {
  const t = currentTpl();
  if (!t) return;
  tplOpts = oclTemplateOptions(t);
  $('tplDesc').textContent = [t.description, t.interactive && 'opens in Emacs for editing'].filter(Boolean).join(' · ');
  if (!initial) $('autoWhy').textContent = 'Picked by you';
  const pinned = (settings.siteRules || []).find(r => r.pattern === host(page && page.url) && r.template === t.key);
  $('pinSite').hidden = !page || !host(page.url) || !!pinned;
  if (initial && draft && draft.options) setOptions(draft.options);
  else {
    const o = { ...tplOpts };
    if (initial && page && page.selection_html && o.include_content === 'full') o.include_content = 'selection';
    setOptions(o);
  }
  if (initial && draft) {
    tagsDirty = !!draft.tagsDirty;
    $('tags').value = draft.tags || '';
  }
  if (!tagsDirty) $('tags').value = (tplOpts.tags || []).join(' ');
  describeDest();
  if (initial && draft && draft.dest) setDestination(draft.dest);
  else if (!initial) setDestination(null);
  saveDraft();
}

async function loadTemplates(force) {
  const data = await send({ type: 'templates', force });
  $('status').className = 'dot ' + (data && data.ok ? 'ok' : (data && data.stale ? '' : 'err'));
  $('status').title = data && data.ok ? `Connected · Emacs ${data.emacs || ''} · Org ${data.org || ''}` : (data && data.error) || 'Server unreachable';
  if (!data || !data.ok) msg((data && data.error) || 'Server unreachable. Check the options page.', 'err');
  else if (!(data.templates || []).length) msg(data.hint || 'No templates exposed in Emacs', 'err');
  else if ($('msg').classList.contains('err')) msg('');
  renderTemplates(data);
}

// ---- highlights -------------------------------------------------------------
function renderHighlights() {
  const ul = $('hlList');
  ul.innerHTML = '';
  const hls = (page && page.highlights) || [];
  $('hlCount').textContent = hls.length;
  if (!hls.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No highlights yet. Turn on the highlighter (Alt+Shift+H) and select text.';
    ul.appendChild(li);
    return;
  }
  for (const h of hls) {
    const li = document.createElement('li');
    const c = document.createElement('span'); c.className = 'c c-' + h.color; c.title = label(h.color);
    const t = document.createElement('span'); t.className = 't'; t.textContent = h.text;
    if (label(h.color) !== h.color) { const l = document.createElement('span'); l.className = 'lab'; l.textContent = '  · ' + label(h.color); t.appendChild(l); }
    if (h.note) { const n = document.createElement('span'); n.className = 'n'; n.textContent = '✎ ' + h.note; t.appendChild(n); }
    if (!h.found) { const l = document.createElement('span'); l.className = 'lost'; l.textContent = ' (not found on page)'; t.appendChild(l); }
    const b = document.createElement('button'); b.textContent = 'note'; b.title = 'Edit annotation on the page';
    b.onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:edit', id: h.id }); window.close(); };
    li.append(c, t, b);
    ul.appendChild(li);
  }
}

async function refreshPage() {
  const r = await send({ type: 'extract', tabId, opts: { inlineHighlights: $('inlineHl').checked } });
  if (!r || !r.ok) throw new Error((r && r.error) || 'Cannot read this page');
  page = r.page;
  renderHighlights();
}

// ---- clip -------------------------------------------------------------------
function currentClip() {
  return {
    template: $('template').value,
    title: $('title').value.trim(),
    tags: tagsOf($('tags').value),
    note: $('note').value,
    options: getOptions(),
    destination: getDestination(),
    inlineHighlights: $('inlineHl').checked,
  };
}

async function doClip() {
  if (!page || $('template').disabled) return;
  const dest = getDestination();
  if (dest && !dest.path) { msg('Pick a destination file or folder (or use the template default).', 'err'); return; }
  $('clip').disabled = true;
  msg('Clipping…');
  try {
    const built = await send({ type: 'build', page, opts: currentClip() });
    const res = await send({ type: 'clip', clip: built.clip });
    if (res.ok) {
      msg(res.interactive ? 'Opened in Emacs — finish with C-c C-c there.' :
        `Clipped → ${res.file || 'Emacs'}${res.heading ? ' · ' + res.heading : ''}`, 'ok');
      await chrome.storage.local.remove('draft:' + tabId);
      destCache = null;
    } else {
      msg('Clip failed: ' + (res.error || 'unknown error'), 'err');
    }
  } finally {
    $('clip').disabled = false;
  }
}

async function doPreview() {
  const pre = $('preview');
  if (!pre.hidden) { pre.hidden = true; return; }
  const built = await send({ type: 'build', page, opts: currentClip() });
  const res = await send({ type: 'convert', clip: built.clip });
  pre.hidden = false;
  if (!res.ok) { pre.textContent = 'Error: ' + res.error; return; }
  const p = res.payload;
  const parts = [];
  if (p.selection) parts.push('# selection\n' + p.selection);
  if (p.content) parts.push('# content\n' + p.content);
  if (p.highlights.length) parts.push('# highlights\n' + p.highlights.map(h => `- [${label(h.color)}] ${h.org}${h.note ? '\n  - ' + h.note : ''}`).join('\n'));
  pre.textContent = (parts.join('\n\n') || '(no content or highlights with these options)').slice(0, 20000);
}

async function hlState() {
  try {
    const s = await chrome.tabs.sendMessage(tabId, { type: 'ocl:state' });
    hlMode = s.mode;
    $('hlToggle').classList.toggle('on', hlMode);
    $('hlToggle').textContent = hlMode ? 'Highlighter on' : 'Highlighter';
    $('swatches').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.c === s.color));
  } catch (_) { /* no content script (restricted page) */ }
}

function saveDraft() {
  if (!page || !tabId) return;
  chrome.storage.local.set({ ['draft:' + tabId]: {
    url: page.url, template: $('template').value, title: $('title').value, tags: $('tags').value, tagsDirty,
    note: $('note').value, options: getOptions(), dest: getDestination() } });
}

async function pinSite() {
  const h = host(page && page.url);
  const key = $('template').value;
  if (!h || !key) return;
  const rules = (settings.siteRules || []).filter(r => r.pattern !== h);
  rules.unshift({ pattern: h, template: key });
  settings = await oclSaveSettings({ siteRules: rules });
  $('pinSite').hidden = true;
  $('autoWhy').textContent = `Auto: site rule “${h}” (just pinned)`;
}

async function cycleTheme() {
  const order = ['auto', 'dark', 'light'];
  const next = order[(order.indexOf(settings.theme || 'auto') + 1) % order.length];
  settings = await oclSaveSettings({ theme: next });
  await oclApplyTheme(next);
  $('themeBtn').title = 'Theme: ' + next;
}

async function init() {
  settings = await oclSettings();
  await oclApplyTheme(settings.theme);
  $('themeBtn').title = 'Theme: ' + (settings.theme || 'auto');
  $('inlineHl').checked = settings.inlineHighlights;
  for (const c of OCL_COLORS) {
    const b = document.createElement('button'); b.dataset.c = c; b.className = 'c-' + c; b.title = c;
    b.onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:setColor', color: c }); hlState(); };
    $('swatches').appendChild(b);
  }
  tabId = await resolveTab();
  try {
    await refreshPage();
  } catch (e) {
    msg('This page cannot be clipped: ' + e.message, 'err');
    $('clip').disabled = true;
  }
  if (page) {
    const d = (await chrome.storage.local.get('draft:' + tabId))['draft:' + tabId];
    draft = d && d.url === page.url ? d : null;
    $('title').value = draft && draft.title ? draft.title : page.title;
    $('note').value = draft ? draft.note : '';
  }
  await loadTemplates(false);
  draft = null;
  hlState();
}

$('template').addEventListener('change', () => onTemplate(false));
$('refresh').onclick = () => { destCache = null; loadTemplates(true); };
$('openOptions').onclick = () => chrome.runtime.openOptionsPage();
$('themeBtn').onclick = cycleTheme;
$('pinSite').onclick = pinSite;
$('resetOpts').onclick = () => { setOptions(tplOpts); saveDraft(); };
$('clip').onclick = doClip;
$('previewBtn').onclick = doPreview;
$('destType').onchange = async () => { await onDestType(); saveDraft(); };
for (const el of document.querySelectorAll('#optsBox input, #optsBox select')) {
  if (el.id !== 'inlineHl') el.addEventListener('change', () => { markChanged(); saveDraft(); });
}
['destPath', 'destHeadline', 'destDatetree'].forEach(id => $(id).addEventListener('change', saveDraft));
$('inlineHl').onchange = async () => { await oclSaveSettings({ inlineHighlights: $('inlineHl').checked }); refreshPage(); };
$('hlToggle').onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:toggle' }); await hlState(); if (hlMode && !new URLSearchParams(location.search).get('tab')) window.close(); };
$('hlSel').onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:highlightSelection' }); await refreshPage(); };
$('tags').addEventListener('input', () => { tagsDirty = true; saveDraft(); });
['title', 'note'].forEach(id => $(id).addEventListener('input', saveDraft));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doClip(); }
});
init();
