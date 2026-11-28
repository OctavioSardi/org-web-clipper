// Org Web Clipper popup.
const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'];
let tabId = null, page = null, tpls = [], settings = null, hlMode = false;

function msg(text, kind = '') {
  const m = $('msg');
  m.hidden = !text;
  m.textContent = text || '';
  m.className = 'msg ' + kind;
}

function mode() { return (document.querySelector('input[name=mode]:checked') || {}).value || 'article'; }
function setMode(m) { const el = document.querySelector(`input[name=mode][value="${m}"]`); if (el) el.checked = true; }
function tagsOf(s) { return s.split(/[\s,]+/).map(t => t.replace(/^[#:]+|:+$/g, '')).filter(Boolean); }

async function resolveTab() {
  const q = new URLSearchParams(location.search).get('tab'); // used by tests
  if (q) return Number(q);
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t && t.id;
}

function renderTemplates(data) {
  const sel = $('template');
  sel.innerHTML = '';
  tpls = (data && data.templates) || [];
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
  const want = settings.lastTemplate || data.default;
  if (tpls.some(t => t.key === want)) sel.value = want;
  else if (tpls.some(t => t.key === data.default)) sel.value = data.default;
  onTemplate(true);
}

function onTemplate(initial) {
  const t = tpls.find(x => x.key === $('template').value);
  if (!t) return;
  $('tplDesc').textContent = [t.description, t.target && `→ ${t.target}`, t.interactive && 'opens in Emacs for editing'].filter(Boolean).join(' · ');
  let m = t.mode || 'article';
  if (initial && page && page.selection_html && (m === 'article')) m = 'selection';
  setMode(m);
}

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
    const c = document.createElement('span'); c.className = 'c c-' + h.color;
    const t = document.createElement('span'); t.className = 't'; t.textContent = h.text;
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

async function loadTemplates(force) {
  const data = await send({ type: 'templates', force });
  $('status').className = 'dot ' + (data && data.ok ? 'ok' : (data && data.stale ? '' : 'err'));
  $('status').title = data && data.ok ? `Connected · Emacs ${data.emacs || ''} · Org ${data.org || ''}` : (data && data.error) || 'Server unreachable';
  if (!data || !data.ok) msg((data && data.error) || 'Server unreachable. Check the options page.', 'err');
  else if (!(data.templates || []).length) msg(data.hint || 'No templates exposed in Emacs', 'err');
  else if ($('msg').classList.contains('err')) msg('');
  renderTemplates(data);
}

function currentClip() {
  return {
    template: $('template').value,
    mode: mode(),
    title: $('title').value.trim(),
    tags: tagsOf($('tags').value),
    note: $('note').value,
    includeHighlights: $('includeHl').checked,
    inlineHighlights: $('inlineHl').checked,
  };
}

async function doClip() {
  if (!page || $('template').disabled) return;
  $('clip').disabled = true;
  msg('Clipping…');
  try {
    const built = await send({ type: 'build', page, opts: currentClip() });
    const res = await send({ type: 'clip', clip: built.clip });
    if (res.ok) {
      msg(res.interactive ? 'Opened in Emacs — finish with C-c C-c there.' :
        `Clipped → ${res.file || 'Emacs'}${res.heading ? ' · ' + res.heading : ''}`, 'ok');
      await chrome.storage.local.remove('draft:' + tabId);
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
  if (p.highlights.length) parts.push('# highlights\n' + p.highlights.map(h => `- [${h.color}] ${h.org}${h.note ? '\n  - ' + h.note : ''}`).join('\n'));
  pre.textContent = (parts.join('\n\n') || '(nothing to convert in this mode)').slice(0, 20000);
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
  chrome.storage.local.set({ ['draft:' + tabId]: { title: $('title').value, tags: $('tags').value, note: $('note').value, url: page && page.url } });
}

async function init() {
  settings = await oclSettings();
  $('includeHl').checked = settings.includeHighlights;
  $('inlineHl').checked = settings.inlineHighlights;
  for (const c of COLORS) {
    const b = document.createElement('button'); b.dataset.c = c; b.className = 'c-' + c; b.title = c;
    b.onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:setColor', color: c }); hlState(); };
    $('swatches').appendChild(b);
  }
  tabId = await resolveTab();
  const tplPromise = loadTemplates(false);
  try {
    await refreshPage();
  } catch (e) {
    msg('This page cannot be clipped: ' + e.message, 'err');
    $('clip').disabled = true;
  }
  if (page) {
    const d = (await chrome.storage.local.get('draft:' + tabId))['draft:' + tabId];
    const same = d && d.url === page.url;
    $('title').value = same && d.title ? d.title : page.title;
    $('tags').value = same ? d.tags : '';
    $('note').value = same ? d.note : '';
  }
  await tplPromise;
  hlState();
}

$('template').addEventListener('change', () => onTemplate(false));
$('refresh').onclick = () => loadTemplates(true);
$('openOptions').onclick = () => chrome.runtime.openOptionsPage();
$('clip').onclick = doClip;
$('previewBtn').onclick = doPreview;
$('includeHl').onchange = () => oclSaveSettings({ includeHighlights: $('includeHl').checked });
$('inlineHl').onchange = async () => { await oclSaveSettings({ inlineHighlights: $('inlineHl').checked }); refreshPage(); };
$('hlToggle').onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:toggle' }); await hlState(); if (hlMode && !new URLSearchParams(location.search).get('tab')) window.close(); };
$('hlSel').onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:highlightSelection' }); await refreshPage(); };
['title', 'tags', 'note'].forEach(id => $(id).addEventListener('input', saveDraft));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doClip(); }
});
init();
