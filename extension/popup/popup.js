// Org Web Clipper popup.
const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const BOOL_OPTS = ['include_highlights', 'include_colors', 'color_as_tags', 'reader_tag', 'save_images'];
let tabId = null, page = null, tpls = [], tplData = {}, settings = null, hlMode = false;
let tplOpts = { ...OCL_OPTION_DEFAULTS }, draft = null, tagsDirty = false, destCache = null;
let fieldTouched = {};   // template fields the user typed or picked (the rest follow the defaults)
let userPicked = false, activeKey = '', retryTimer = null, retryN = 0, loading = null;
const RETRY_MS = [1000, 2000, 3000, 5000]; // then every 5 s while the popup is open

function msg(text, kind = '') {
  const m = $('msg');
  m.hidden = !text;
  m.textContent = text || '';
  m.className = 'msg ' + kind;
}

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
  if (settings && oclIsLocal(settings)) o.save_images = false;   // a Server-mode feature
  return o;
}

function setOptions(o) {
  const c = document.querySelector(`input[name=content][value="${o.include_content}"]`);
  if (c) c.checked = true;
  $('o_highlight_style').value = o.highlight_style || 'quote';
  for (const k of BOOL_OPTS) $('o_' + k).checked = !!o[k];
  if (settings && oclIsLocal(settings)) $('o_save_images').checked = false;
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
  $('destPath').placeholder = oclIsLocal(settings) ? (type === 'file' ? 'notes.org (in your folder; existing or new)' : 'clips (a subfolder; empty = the folder)')
    : type === 'file' ? '~/org/notes.org (existing or new)' : '~/org/clips/';
  const d = await loadDestinations();
  const list = $('destList'); list.innerHTML = '';
  for (const p of (type === 'file' ? d.files : d.dirs) || []) {
    const o = document.createElement('option'); o.value = p; list.appendChild(o);
  }
  const td = tplDest();
  if (!$('destPath').value && td.type === type) $('destPath').value = td.path || '';
  if (!$('destPath').value && type === 'directory' && d.roots && d.roots[0] && !d.local) $('destPath').value = d.roots[0] + 'clips/';
  if (d.error) msg('Could not list Org files: ' + d.error, 'err');
  else if (d.local) $('destDefault').textContent = d.writer === 'folder' ? `Paths are inside “${d.folder}”` : `Downloads: everything becomes its own file in Downloads/${d.downloadsDir}/`;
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
  if (activeKey && keys.has(activeKey)) return { key: activeKey, why: 'Active template for this tab (leader t / T)' };
  const m = page && oclMatchTemplate(page.url, settings.siteRules, tpls);
  if (m) return { key: m.key, why: `Auto: ${m.source === 'rule' ? 'site rule' : tplData && tplData.local ? 'template sites' : 'Emacs :sites'} “${m.pattern}”` };
  if (keys.has(settings.lastTemplate)) return { key: settings.lastTemplate, why: 'Last used template' };
  if (keys.has(data.default)) return { key: data.default, why: data.local ? 'Default template (Options → Local templates)' : 'Emacs default (org-clipper-default-template)' };
  return { key: tpls[0].key, why: '' };
}

// Never leaves the list empty: with no data yet it shows a placeholder, and a
// failed refresh keeps whatever list is already shown.
function renderTemplates(data) {
  const sel = $('template');
  const keep = userPicked && sel.value;
  const newTpls = (data && data.templates) || [];
  if (!newTpls.length && tpls.length && !(data && data.ok && !data.stale)) return; // keep the list we have (a live empty answer replaces it)
  sel.innerHTML = '';
  tplData = data || {};
  tpls = newTpls;
  if (!tpls.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = data && data.ok && !data.stale ? (data.builtin_hidden ? 'No templates of your own in Emacs' : 'No templates exposed in Emacs') : '⟳ Waiting for Emacs…';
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
  if (keep && tpls.some(t => t.key === keep)) { sel.value = keep; return; } // refresh: keep the user's pick
  const pick = chooseTemplate(tplData);
  sel.value = pick.key;
  $('autoWhy').textContent = pick.why;
  onTemplate(true);
  for (const b of $('swatches').children) b.title = label(b.dataset.c);
}

async function onTemplate(initial) {
  const t = currentTpl();
  if (!t) return;
  tplOpts = oclTemplateOptions(t);
  $('tplDesc').textContent = [t.description, t.interactive && 'opens in Emacs for editing'].filter(Boolean).join(' · ');
  if (!initial) {
    $('autoWhy').textContent = 'Picked by you';
    userPicked = true;
    if (tabId) send({ type: 'setActive', tabId, key: t.key });
  }
  const pinned = (settings.siteRules || []).find(r => r.pattern === host(page && page.url) && r.template === t.key);
  $('pinSite').hidden = !page || !host(page.url) || !!pinned;
  // a draft written for another template (0.11: one now hidden) keeps its text and tags, not that template's options
  const draftFits = initial && draft && draft.template === t.key;
  if (draftFits && draft.options) setOptions(draft.options);
  else {
    const o = { ...tplOpts };
    if (initial && page && page.selection_html && o.include_content === 'full') o.include_content = 'selection';
    setOptions(o);
  }
  if (initial && draft) {
    tagsDirty = !!draft.tagsDirty;
    $('tags').value = draft.tags || '';
  }
  if (!tagsDirty) {
    const pinned = (await send({ type: 'getTabTags', tabId })) || {};
    $('tags').value = oclMergeTags(tplOpts.tags, pinned.tags || []).join(' ');
  }
  // template fields: a draft's answers, or the ones already typed that still fit this template
  if (initial && draft && draft.fields) fieldTouched = oclCarryFields(draft.fields, t);
  else fieldTouched = oclCarryFields(fieldTouched, t);
  renderFields();
  updateTagsHint();
  describeDest();
  if (draftFits && draft.dest) setDestination(draft.dest);
  else if (!initial) setDestination(null);
  saveDraft();
}

// connection line under the template list: ok | busy | offline | error | loading
function setConn(state, text) {
  const c = $('conn');
  c.hidden = state === 'ok';
  c.className = 'row conn ' + state;
  $('connDot').className = 'dot ' + ({ ok: 'ok', busy: 'busy', loading: '' }[state] ?? 'err');
  $('connText').textContent = text;
  $('status').className = 'dot ' + ({ ok: 'ok', busy: 'busy', stale: 'busy', loading: '' }[state] ?? 'err');
  $('status').title = text || 'Connected';
}

function describeState(data) {
  if (data && data.local) {
    const issue = data.writer === 'folder' && data.issue;
    $('reconnect').hidden = !(data.writer === 'folder' && !issue && data.permission !== 'granted');
    $('chooseFolder').hidden = !issue;
    if (issue) return ['err', issue === 'missing'
      ? `Local · the clip folder “${data.folder}” no longer exists or was moved. Choose a folder again; clips wait in the queue until then.`
      : `Local · the browser no longer has access to the clip folder “${data.folder}”. Choose it again; clips wait in the queue until then.`];
    if (data.writer === 'folder') return data.permission === 'granted' ? ['ok', `Local · writing to the folder “${data.folder}”`]
      : ['busy', `Local · the folder “${data.folder}” needs reconnecting (browsers ask again after a restart). Clips wait in the queue until then.`];
    return ['ok', `Local · clips are downloaded to Downloads/${data.downloadsDir || 'org-clips'}/`];
  }
  $('chooseFolder').hidden = true;
  $('reconnect').hidden = true;
  const age = data && data.age ? ` (${Math.round(data.age / 60000)} min old)` : '';
  switch (data && data.state) {
    case 'busy': return ['busy', `Emacs is busy: a prompt is probably waiting in its minibuffer. Answer it (or C-g) there. Showing the saved list${age}.`];
    case 'stale': return ['busy', `Emacs did not answer; showing the saved list${age}.`];
    case 'offline': return ['offline', `Server offline (${(data && data.error) || 'no answer'}). ${data && data.templates ? 'Showing the saved list' + age + '.' : ''}`];
    case 'error': return ['error', `Server: ${(data && data.error) || 'error'}${data && data.templates ? '. Showing the saved list' + age + '.' : ''}`];
    default: return data && data.ok ? ['ok', `Connected · Emacs ${data.emacs || ''} · Org ${data.org || ''}`] : ['offline', (data && data.error) || 'Server unreachable'];
  }
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  const wait = RETRY_MS[Math.min(retryN++, RETRY_MS.length - 1)];
  retryTimer = setTimeout(() => loadTemplates(true), wait);
}

async function loadTemplates(force) {
  if (loading) return loading;
  loading = (async () => {
    if (!tpls.length) setConn('loading', oclIsLocal(settings) ? 'Loading templates…' : 'Asking Emacs for templates…');
    const data = await send({ type: 'templates', force, timeoutMs: 6000 });
    const [state, text] = describeState(data);
    setConn(state, text);
    if (data && data.ok && !(data.templates || []).length) msg(data.hint || 'No templates exposed in Emacs', 'err');
    renderTemplates(data);
    if (state === 'ok') { retryN = 0; clearTimeout(retryTimer); } else scheduleRetry();
  })().finally(() => { loading = null; });
  return loading;
}

// instant first paint from the last good list
async function renderCachedTemplates() {
  const c = await oclCacheGet('templates');
  const d = c && c.data && oclFilterTemplates(c.data, settings);   // 0.11: never flash hidden built-ins
  if (d && (d.templates || []).length) renderTemplates({ ...d, stale: true });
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
  const r = await send({ type: 'extract', tabId, opts: { highlightMarks: $('hlMarks').value } });
  if (!r || !r.ok) throw new Error((r && r.error) || 'Cannot read this page');
  page = r.page;
  renderHighlights();
}

// ---- offline queue (0.5) ----------------------------------------------------------
let queueItems = [];
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 90 ? s + 's' : s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h';
}
async function renderQueue() {
  const g = await chrome.storage.local.get('queue:index');
  queueItems = Array.isArray(g['queue:index']) ? g['queue:index'] : [];
  const failed = queueItems.filter(x => x.state === 'failed').length, pend = queueItems.length - failed;
  $('queueBox').hidden = !queueItems.length;
  $('queueBox').classList.toggle('bad', failed > 0);
  $('queueText').textContent = !queueItems.length ? '' :
    `⏳ ${pend} clip${pend === 1 ? '' : 's'} waiting to be filed${failed ? `, ${failed} refused` : ''}`;
  const ul = $('queueList'); ul.replaceChildren();
  for (const it of queueItems) {
    const li = document.createElement('li');
    const ti = document.createElement('span'); ti.className = 'ti'; ti.textContent = (it.state === 'failed' ? '✗ ' : '') + (it.title || it.url); ti.title = it.url || '';
    const r = document.createElement('button'); r.textContent = 'Retry'; r.onclick = () => queueDo({ action: 'retry', id: it.id });
    const d = document.createElement('button'); d.textContent = 'Discard'; d.title = 'Remove it from the queue (it will not be filed)';
    d.onclick = () => queueDo({ action: 'discard', id: it.id });
    const meta = document.createElement('span'); meta.className = 'meta' + (it.state === 'failed' ? ' bad' : '');
    meta.textContent = [it.label || it.template, it.kind, it.domain, ago(it.createdAt) + ' ago',
      it.attempts ? `${it.attempts} attempt${it.attempts === 1 ? '' : 's'}: ${it.lastError}` : '',
      it.slimmed ? `${it.slimmed} dropped (too big)` : ''].filter(Boolean).join(' · ');
    li.append(ti, r, d, meta);
    ul.appendChild(li);
  }
  if (!queueItems.length) ul.hidden = true;
}
async function queueDo(m) {
  const r = await send({ type: 'queue', ...m });
  if (r && r.ok && (m.action === 'retry' || m.action === 'retry_all')) msg(oclQueueText(r), r.pending ? 'warn' : 'ok');
  renderQueue();
}
$('queueRetry').onclick = () => queueDo({ action: 'retry_all' });
$('queueReview').onclick = toggleQueueList;
function toggleQueueList() { if (!queueItems.length) return; $('queueList').hidden = !$('queueList').hidden; }
chrome.storage.onChanged.addListener((ch) => { if (ch['queue:index']) renderQueue(); });

// ---- clip -------------------------------------------------------------------
function currentClip() {
  return {
    template: $('template').value,
    title: $('title').value.trim(),
    tags: oclTagsOf($('tags').value),
    note: $('note').value,
    options: getOptions(),
    destination: getDestination(),
    highlightMarks: $('hlMarks').value,
    fields: oclFieldsOf(currentTpl()).length ? fieldValues().values : undefined,
  };
}

// ---- template fields ----------------------------------------------------------
function fieldValues() {
  const tpl = currentTpl();
  const given = {};
  for (const f of oclFieldsOf(tpl)) {
    const c = document.querySelector(`#fieldsList [data-fid="${f.id}"]`);
    if (c) given[f.id] = c.value;
  }
  return oclFieldValues(tpl, given, page);
}
function renderFields() {
  const tpl = currentTpl();
  const fs = oclFieldsOf(tpl);
  const box = $('fieldsBox'), list = $('fieldsList');
  list.replaceChildren();
  box.hidden = !fs.length;
  if (!fs.length) return;
  for (const f of fs) {
    const wrap = document.createElement('label'); wrap.className = 'ff'; wrap.dataset.fwrap = f.id;
    const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = f.label;
    if (f.required) { const r = document.createElement('span'); r.className = 'req'; r.textContent = ' *'; lbl.append(r); }
    let c;
    const def = oclFieldDefault(f, page);
    const val = Object.prototype.hasOwnProperty.call(fieldTouched, f.id) ? fieldTouched[f.id] : def;
    if (f.choices.length) {
      c = document.createElement('select');
      const none = document.createElement('option'); none.value = ''; none.textContent = f.required ? 'Choose…' : '(none)'; c.append(none);
      for (const ch of f.choices) { const o = document.createElement('option'); o.value = ch; o.textContent = ch; c.append(o); }
      c.value = f.choices.includes(val) ? val : '';
    } else if (f.multiline) {
      c = document.createElement('textarea'); c.rows = 3; c.value = val;
    } else {
      c = document.createElement('input'); c.type = 'text'; c.value = val; c.spellcheck = false; c.autocomplete = 'off';
    }
    c.dataset.fid = f.id;
    c.addEventListener('input', () => { fieldTouched[f.id] = c.value; wrap.classList.remove('bad'); saveDraft(); });
    c.addEventListener('change', () => { fieldTouched[f.id] = c.value; wrap.classList.remove('bad'); saveDraft(); });
    wrap.append(lbl, c);
    if (def && !f.choices.length) { const sm = document.createElement('small'); sm.className = 'dflt'; sm.textContent = 'default: ' + def; wrap.append(sm); }
    list.append(wrap);
  }
}
// -> true when every required field has a value; otherwise marks and focuses the first missing one
function checkFields() {
  const { missing } = fieldValues();
  document.querySelectorAll('#fieldsList .ff.bad').forEach(w => w.classList.remove('bad'));
  if (!missing.length || (currentTpl() && currentTpl().interactive)) return true;
  for (const f of missing) { const w = document.querySelector(`#fieldsList [data-fwrap="${f.id}"]`); if (w) w.classList.add('bad'); }
  const first = document.querySelector(`#fieldsList [data-fid="${missing[0].id}"]`);
  if (first) first.focus();
  msg('Fill in: ' + missing.map(f => f.label).join(', '), 'err');
  return false;
}

async function doClip() {
  if (!page || $('template').disabled) return;
  const dest = getDestination();
  if (dest && !dest.path) { msg('Pick a destination file or folder (or use the template default).', 'err'); return; }
  if (!checkFields()) return;
  $('clip').disabled = true;
  msg('Clipping…');
  try {
    // this click is a user gesture: ask for folder access here so the worker can write while the popup is open
    await ensureFolderAccess({ flush: false });
    const built = await send({ type: 'build', page, opts: currentClip() });
    if (!built || !built.ok) { msg((built && built.error) || 'Could not build the clip', 'err'); return; }
    const res = await send({ type: 'clip', clip: built.clip });
    if (res.queued) {   // saved for later: the draft is done with, the queue row shows it
      msg(res.error, 'warn');
      await chrome.storage.local.remove('draft:' + tabId);
      renderQueue();
      if (oclIsLocal(settings)) loadTemplates(true);   // shows "Reconnect folder" when that is why
    } else if (res.ok) {
      msg((res.notice ? res.notice + '. ' : '') + (res.interactive ? 'Opened in Emacs — finish with C-c C-c there.' :
        `Clipped → ${res.file || oclTargetName(settings)}${res.heading ? ' · ' + res.heading : ''}${res.duplicate ? ' (already filed)' : ''}${oclImagesText(res.images) ? '. ' + oclImagesText(res.images) : ''}`), 'ok');
      await chrome.storage.local.remove('draft:' + tabId);
      destCache = null;
    } else {
      msg('Clip failed: ' + (res.error || 'unknown error'), 'err');
      if (res.status === 503) { const [st, tx] = describeState({ ...tplData, state: 'busy' }); setConn(st, tx); retryN = 0; scheduleRetry(); }
    }
  } finally {
    $('clip').disabled = false;
  }
}

async function doPreview() {
  const pre = $('preview');
  if (!pre.hidden) { pre.hidden = true; return; }
  const built = await send({ type: 'build', page, opts: currentClip() });
  pre.hidden = false;
  if (!built || !built.ok) { pre.textContent = 'Error: ' + ((built && built.error) || 'could not build the clip'); return; }
  const res = await send({ type: 'convert', clip: built.clip });
  if (!res.ok) { pre.textContent = 'Error: ' + res.error; return; }
  if (res.local && (res.entry || res.entry_error)) {   // Local mode: the exact entry that will be written
    pre.textContent = [built.clip.notice && '# ' + built.clip.notice, res.target && '# → ' + res.target,
      res.entry_error ? '# ' + res.entry_error : res.entry].filter(Boolean).join('\n').slice(0, 20000);
    return;
  }
  const p = res.payload;
  const parts = [];
  if (built.clip.notice) parts.push('# ' + built.clip.notice);
  if (built.clip.fields) parts.push('# fields\n' + oclFieldsOf(currentTpl()).map(f => `- ${f.label}: ${built.clip.fields[f.id] || '(empty)'}`).join('\n'));
  if (p.selection) parts.push('# selection\n' + p.selection);
  if (built.clip.options.save_images && (p.image_candidates || []).length) parts.push(`# images: ${p.image_candidates.length} will be saved locally when clipped (failures keep the web link)`);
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
    note: $('note').value, options: getOptions(), dest: getDestination(), fields: { ...fieldTouched } } });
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
  // cycles auto / dark / light for the popup (its own override if Options -> Appearance set one, else the global mode)
  const order = ['auto', 'dark', 'light'];
  const ov = (settings.surfaces && settings.surfaces.popup) || {};
  const cur = ov.mode || settings.theme || 'auto';
  const next = order[(order.indexOf(cur) + 1) % order.length];
  settings = await oclSaveSettings(ov.mode ? { surfaces: { ...settings.surfaces, popup: { ...ov, mode: next } } } : { theme: next });
  await oclApplyTheme(settings, 'popup');
  $('themeBtn').title = 'Mode: ' + next + ' (' + OclTheme.find(settings, (ov.themeId || settings.themeId)).name + ')';
}

// Request (or refresh) folder access in this page. Must run in a user-gesture turn
// (popup opened from the icon, or a click on Clip / Reconnect). Returns true if the folder
// is writable (or we are not using a folder).
async function ensureFolderAccess({ force = false, flush = false } = {}) {
  if (!settings || !oclIsLocal(settings)) return true;
  if (settings.localWriter === 'downloads') return true;
  if (typeof oclLocalGetFolder !== 'function') return true;
  const st = await oclLocalState(settings);
  if (st.writer !== 'folder') return true;
  // a folder that is gone (or that the browser forgot) cannot be fixed by asking for permission:
  // never prompt in that case, the status line offers “Choose folder”
  if (st.issue) { if (force) msg(st.issue === 'missing' ? 'The clip folder no longer exists or was moved. Use Choose folder.' : 'The browser no longer has the clip folder. Use Choose folder.', 'err'); return false; }
  let p = st.permission;
  if (p !== 'granted') {
    const h = await oclLocalGetFolder();
    try { p = await oclLocalRequestPermission(h); } catch (e) {
      msg((e && e.message) || String(e), 'err');
      return false;
    }
  }
  if (p === 'granted') {
    if (flush || force) chrome.runtime.sendMessage({ type: 'queue', action: 'flush' }).catch(() => {});
    loadTemplates(true).catch(() => {});
    return true;
  }
  if (p === 'missing') { msg('The clip folder no longer exists or was moved. Use Choose folder.', 'err'); loadTemplates(true).catch(() => {}); return false; }
  if (force) msg(p === 'denied' ? 'The browser refused access to the folder.' : 'The browser did not allow access. Try Reconnect folder again, or choose “Allow on every visit” if you see that option.', 'err');
  return false;
}

// Local mode: no image saving (server-only), neutral wording, a Reconnect button for the folder
function localUi() {
  const local = oclIsLocal(settings);
  document.body.classList.toggle('mode-local', local);
  const si = $('o_save_images');
  const lbl = si.closest('label');
  si.disabled = local;
  if (local) si.checked = false;
  lbl.title = local ? 'Server mode only: in Local mode images stay web links' : lbl.dataset.title || lbl.title;
  if (!lbl.dataset.title && !local) lbl.dataset.title = lbl.title;
  $('saveImagesNote').hidden = !local;
  $('refresh').title = local ? 'Reload templates (r)' : 'Reload templates from Emacs (r)';
  $('retry').title = local ? 'Check again (r)' : 'Ask Emacs again (r)';
}

// 0.10: on a phone the popup is a small launcher: it opens reader view, where the capture controls live.
// ?tab= (tests) and ?full=1 keep the full form.
async function miniInit() {
  document.body.classList.add('mini');
  $('mini').hidden = false;
  tabId = await resolveTab();
  if (oclIsLocal(settings)) {
    const st = await oclLocalState(settings);
    $('miniHint').textContent = st.writer === 'folder' ? `Clips are written into “${st.folder}”.` : oclLocalDownloadsHint(st.downloadsDir);
    if (st.writer !== 'folder') {
      $('miniDl').hidden = false;
      const path = oclLocalDownloadsPath(st.downloadsDir);
      $('miniCopy').onclick = async () => { try { await navigator.clipboard.writeText(path); $('miniStatus').textContent = 'Copied ' + path; } catch (_) { $('miniStatus').textContent = 'Could not copy. The path is ' + path; } };
      $('miniChange').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#localDownloadsDir') });
    }
  } else $('miniHint').textContent = 'Clips go to Emacs through the receiver (Server mode).';
  const open = async () => {
    $('miniStatus').textContent = 'Opening reader view…';
    const r = await send({ type: 'reader', tabId, on: true });
    if (r && r.ok) { $('miniStatus').textContent = 'Reader view is on. Use 📋 at the bottom right to clip.'; window.close(); }
    else $('miniStatus').textContent = ((r && r.error) || 'Reader view is not available on this page') + '. Try an article.';
  };
  $('miniReader').onclick = open;
  $('miniOptions').onclick = () => { chrome.runtime.openOptionsPage(); };
  $('miniFull').onclick = () => { location.search = '?full=1'; };
  $('openOptions').onclick = () => chrome.runtime.openOptionsPage();
  open();
}

async function init() {
  settings = await oclSettings();
  await oclApplyTheme(settings, 'popup');
  const qs = new URLSearchParams(location.search);
  if (oclIsTouch() && !qs.get('tab') && !qs.get('full')) { await miniInit(); return; }
  $('themeBtn').title = 'Mode: ' + ((settings.surfaces && settings.surfaces.popup && settings.surfaces.popup.mode) || settings.theme || 'auto') + ' (' + OclTheme.find(settings, (settings.surfaces && settings.surfaces.popup && settings.surfaces.popup.themeId) || settings.themeId).name + ')';
  $('hlMarks').value = oclHighlightMarks(settings);
  const rk = settings.popupReaderKey;
  if (!oclPopupReaderKeyError(rk) && rk !== 'v') { POPUP_KEYS[rk] = POPUP_KEYS.v; delete POPUP_KEYS.v; }
  $('readerKeyHelp').textContent = oclPopupReaderKeyError(rk) ? 'v' : rk;
  $('readerBtn').title = `Reader view (${$('readerKeyHelp').textContent})`;
  for (const c of OCL_COLORS) {
    const b = document.createElement('button'); b.dataset.c = c; b.className = 'c-' + c; b.title = c;
    b.onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:setColor', color: c }); hlState(); };
    $('swatches').appendChild(b);
  }
  tabId = await resolveTab();
  const act = tabId && await send({ type: 'getActive', tabId });
  activeKey = (act && act.key) || '';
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
  localUi();
  const fab = $('fabAlways');
  if (fab) {
    fab.checked = (settings.reader || {}).fab === 'on';
    fab.onchange = async () => {
      const cur = await oclSettings();
      settings = await oclSaveSettings({ reader: { ...(cur.reader || {}), fab: fab.checked ? 'on' : 'auto' } });
    };
  }
  await renderCachedTemplates();   // instant, from the last good list
  await loadTemplates(true);       // then ask Emacs (short timeout, retries with backoff)
  draft = null;
  hlState();
  renderQueue();
  // No permission prompt here: opening the popup is not a user gesture the browser honours, and a prompt that
  // fires on every open (or that the popup's own focus loss cancels) is exactly the loop we must not create.
  // Access is requested only from a click: Clip to Org or Reconnect folder.
}

$('template').addEventListener('change', () => onTemplate(false));
$('refresh').onclick = () => { destCache = null; retryN = 0; loadTemplates(true); };
$('retry').onclick = () => { retryN = 0; loadTemplates(true); };
// Reconnect: ask for access right here (a click is a user gesture). Some Chromium versions cannot show a permission
// prompt from the toolbar popup at all (it has no permission-request host, so the request is refused without a
// prompt). In that case, or without the handle API, a real tab can: the reconnect page asks from there.
$('reconnect').onclick = async () => {
  const ok = await ensureFolderAccess({ force: true, flush: true });
  if (ok) { msg('Reconnected. Waiting clips are being filed.' + (typeof OCL_LOCAL_PERSIST_HINT === 'string' ? ' ' + OCL_LOCAL_PERSIST_HINT : ''), 'ok'); return; }
  const st = typeof oclLocalState === 'function' ? await oclLocalState(settings) : {};
  if (st.issue) return;          // folder gone: “Choose folder” is the fix, not another prompt
  chrome.tabs.create({ url: chrome.runtime.getURL('onboarding/onboarding.html?reconnect=1') });
  window.close();
};
$('chooseFolder').onclick = () => {
  // the folder picker closes (or aborts in) an extension popup: use the Options tab, where it works
  chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#localSection') });
  window.close();
};
$('helpBtn').onclick = () => { $('keyHelp').hidden = !$('keyHelp').hidden; };
$('openOptions').onclick = () => chrome.runtime.openOptionsPage();
$('themeBtn').onclick = cycleTheme;
$('pinSite').onclick = pinSite;
$('resetOpts').onclick = () => { setOptions(tplOpts); saveDraft(); };
$('clip').onclick = doClip;
$('previewBtn').onclick = doPreview;
$('destType').onchange = async () => { await onDestType(); updateTagsHint(); saveDraft(); };
for (const el of document.querySelectorAll('#optsBox input, #optsBox select')) {
  if (el.id !== 'hlMarks') el.addEventListener('change', () => { markChanged(); saveDraft(); });
}
['destPath', 'destHeadline', 'destDatetree'].forEach(id => $(id).addEventListener('change', saveDraft));
$('hlMarks').onchange = async () => { await oclSaveSettings({ highlightMarks: $('hlMarks').value }); refreshPage(); };
async function toggleReader() {
  const r = await send({ type: 'reader', tabId });
  if (!r || !r.ok) { msg('Reader view: ' + ((r && r.error) || 'not available here'), 'err'); return; }
  if (!new URLSearchParams(location.search).get('tab')) window.close();
  else { msg(r.on ? 'Reader view on' : 'Reader view off', 'ok'); refreshPage().catch(() => {}); }
}
$('readerBtn').onclick = toggleReader;
$('hlToggle').onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:toggle' }); await hlState(); if (hlMode && !new URLSearchParams(location.search).get('tab')) window.close(); };
$('hlSel').onclick = async () => { await chrome.tabs.sendMessage(tabId, { type: 'ocl:highlightSelection' }); await refreshPage(); };
$('tags').addEventListener('input', () => { tagsDirty = true; saveDraft(); onTagsInput(); });
$('tags').addEventListener('keydown', onTagsKey);
$('tags').addEventListener('blur', () => { setTimeout(() => hideSuggest(), 150); commitTagsField(); });

let tagSuggestions = [], tagSel = 0;
send({ type: 'tags' }).then(r => { tagSuggestions = (r && r.tags) || []; });

function tagsParts() {
  const v = $('tags').value;
  const ends = /[\s,]$/.test(v);
  const all = oclTagsOf(v);
  const rawTail = ends ? '' : (v.split(/[\s,]+/).pop() || '');
  return { committed: ends ? all : all.slice(0, Math.max(0, all.length - (rawTail ? 1 : 0))), rawTail, cleanTail: oclCleanTag(rawTail) };
}
function writeTags(committed, tail) {
  const head = committed.join(' ');
  $('tags').value = head + (head && (tail || tail === '') ? ' ' : '') + (tail || '');
  tagsDirty = true; saveDraft();
}
function commitTagsField() {
  const { committed, rawTail, cleanTail } = tagsParts();
  const next = oclMergeTags(committed, cleanTail ? [cleanTail] : []);
  if (rawTail && cleanTail && rawTail.replace(/^[#:]+/, '') !== cleanTail) {
    $('tagsHint').textContent = `"${rawTail}" was rewritten to ${cleanTail} (Org tags allow letters, digits, _ @ # %).`;
    $('tagsHint').classList.add('rewrite');
  }
  writeTags(next, '');
  hideSuggest();
  updateTagsHint();
  return next;
}
function updateTagsHint() {
  if ($('tagsHint').classList.contains('rewrite') && $('tagsHint').textContent.startsWith('"')) return;
  const type = $('destType').value;
  const dest = type === 'template' ? (currentTpl() && currentTpl().destination) : { type };
  const standalone = dest && dest.type === 'directory';
  $('tagsHint').className = '';
  $('tagsHint').textContent = standalone
    ? 'These become #+filetags on the new standalone file. Space or comma adds a tag.'
    : 'These become heading tags. Space or comma adds a tag.';
}
function hideSuggest() { $('tagsSuggest').hidden = true; $('tags').setAttribute('aria-expanded', 'false'); }
function showSuggest(items) {
  const ul = $('tagsSuggest'); ul.replaceChildren();
  items.slice(0, 12).forEach((t, i) => {
    const li = document.createElement('li'); li.textContent = t; li.role = 'option';
    if (i === tagSel) li.className = 'on';
    li.onmousedown = (e) => { e.preventDefault(); acceptTag(t); };
    ul.append(li);
  });
  ul.hidden = !items.length;
  $('tags').setAttribute('aria-expanded', items.length ? 'true' : 'false');
  const on = ul.querySelector('li.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
}
function acceptTag(t) {
  const { committed } = tagsParts();
  writeTags(oclMergeTags(committed, [t]), '');
  hideSuggest(); updateTagsHint();
}
function onTagsInput() {
  const { committed, rawTail, cleanTail } = tagsParts();
  if (rawTail && /[,\s]/.test($('tags').value.slice(-1))) { commitTagsField(); return; }
  tagSel = 0;
  showSuggest(oclFilterTagSuggestions(rawTail, tagSuggestions, committed));
  if (rawTail && cleanTail && rawTail.replace(/^[#:]+/, '') !== cleanTail) {
    $('tagsHint').textContent = `Will be filed as ${cleanTail}`;
    $('tagsHint').classList.add('rewrite');
  } else { $('tagsHint').classList.remove('rewrite'); updateTagsHint(); }
}
function onTagsKey(e) {
  const ul = $('tagsSuggest');
  const open = !ul.hidden;
  const items = [...ul.querySelectorAll('li')].map(li => li.textContent);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!open) return;
    e.preventDefault(); e.stopPropagation();
    tagSel = (tagSel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    showSuggest(items.length ? oclFilterTagSuggestions(tagsParts().rawTail, tagSuggestions, tagsParts().committed) : items);
    return;
  }
  if ((e.key === 'Enter' || e.key === 'Tab') && open && items[tagSel]) {
    e.preventDefault(); e.stopPropagation(); acceptTag(items[tagSel]); return;
  }
  if (e.key === 'Enter') { commitTagsField(); return; } // then POPUP_KEYS may clip
  if (e.key === 'Escape' && open) { e.preventDefault(); hideSuggest(); }
  if (e.key === ' ' || e.key === ',') { /* input handler commits on trailing space */ }
}

['title', 'note'].forEach(id => $(id).addEventListener('input', saveDraft));
// ---- keyboard ------------------------------------------------------------------
function setContent(v) {
  const r = document.querySelector(`input[name=content][value="${v}"]`);
  if (r) { r.checked = true; markChanged(); saveDraft(); r.focus(); }
}

function rotateTemplate(dir) {
  if (!tpls.length) return;
  $('template').value = oclRotate(tpls, $('template').value, dir);
  onTemplate(false);
  const t = currentTpl();
  msg(oclTemplateToast(t), '');
}

function focusables() {
  return [...document.querySelectorAll('select, input, textarea, button, [tabindex]:not([tabindex="-1"])')]
    .filter(el => !el.disabled && !el.hidden && el.offsetParent !== null && el.tabIndex >= 0);
}

function moveFocus(dir) {
  const els = focusables();
  const i = els.indexOf(document.activeElement);
  const next = els[(i < 0 ? (dir > 0 ? 0 : els.length - 1) : (i + dir + els.length) % els.length)];
  if (next) next.focus();
}

const POPUP_KEYS = {
  f: () => setContent('full'), s: () => setContent('selection'), l: () => setContent('none'),
  H: () => { setContent('none'); $('o_include_highlights').checked = true; markChanged(); saveDraft(); },
  t: () => rotateTemplate(1), T: () => rotateTemplate(-1), '/': () => $('template').focus(),
  P: () => pinSite(), r: () => { retryN = 0; loadTemplates(true); },
  j: () => moveFocus(1), k: () => moveFocus(-1), ArrowDown: () => moveFocus(1), ArrowUp: () => moveFocus(-1),
  i: () => $('title').focus(), g: () => $('tags').focus(), n: () => $('note').focus(),
  e: () => { const c = document.querySelector('#fieldsList [data-fid]'); if (c) c.focus(); else msg('This template has no fields', ''); },
  h: () => $('hlToggle').click(), m: () => $('hlSel').click(), v: () => toggleReader(),
  q: () => toggleQueueList(),
  c: () => doClip(), Enter: () => doClip(), p: () => doPreview(), o: () => chrome.runtime.openOptionsPage(),
  '?': () => { $('keyHelp').hidden = !$('keyHelp').hidden; },
};

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doClip(); return; }
  const typing = oclIsTyping(e.target);
  if (e.key === 'Escape' && typing) { e.preventDefault(); e.target.blur(); return; }
  let key = '';
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    // Alt+letter works inside fields too (mnemonics); letters by physical key
    const n = oclKeyName(e);
    key = n.length === 1 ? (e.shiftKey ? n : n.toLowerCase()) : '';
    if (!POPUP_KEYS[key] || ['j', 'k'].includes(key)) return;
  } else {
    if (typing || e.ctrlKey || e.metaKey || e.isComposing) return;
    key = e.key;
    // on buttons/checkboxes Enter/arrows keep their native meaning
    const tag = (e.target.tagName || '').toLowerCase();
    if ((key === 'Enter' && (tag === 'button' || tag === 'a')) || ((key === 'ArrowDown' || key === 'ArrowUp') && e.target.type === 'radio')) return;
  }
  const fn = POPUP_KEYS[key];
  if (!fn) return;
  e.preventDefault();
  fn();
});
init();
