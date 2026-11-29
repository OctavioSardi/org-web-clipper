// Options → "Where clips go" and "Local mode" (0.9): mode switch, folder, downloads, local templates editor.
(function () {
  const $ = (id) => document.getElementById(id);
  const T = OclLocalTpl;
  let lt = [];          // the saved, normalized templates
  let editing = -1;     // index in lt, or lt.length for a new one
  let fieldRows = [];

  const SAMPLE = {
    url: 'https://example.com/2026/plain-text', title: 'On Writing Plain Text Notes', site: 'Example Blog', author: 'A. Writer',
    published: '2026-03-03', description: 'Why plain text outlives every format.', tags: ['notes'], note: 'Worth re-reading.',
    content_html: '<h2>Why outlines</h2><p>An outline is a <em>tree</em>. Headings nest; text hangs off the headings.</p><ul><li>Links</li><li>Quotes</li></ul>',
    selection_html: '', selection_text: '', inline_highlights: 'org',
    highlights: [{ id: 'h1', text: 'An outline is a tree.', color: 'green', note: 'the core idea', link: 'https://example.com/2026/plain-text#h1' }],
    clip_id: 'preview-0000',
  };

  async function settings() { return oclSettings(); }

  // ---- mode -----------------------------------------------------------------------------
  async function renderMode() {
    const s = await settings();
    const mode = oclMode(s);
    for (const r of document.querySelectorAll('input[name=mode]')) r.checked = r.value === mode;
    document.body.classList.toggle('mode-local', mode === 'local');
    document.body.classList.toggle('mode-server', mode === 'server');
    $('localSection').hidden = mode !== 'local';
    $('modeHint').textContent = mode === 'local'
      ? 'Local: the extension converts pages to Org itself (no pandoc, no Emacs) and writes .org files. Switch to Server any time; your templates and settings stay.'
      : 'Server: clips go to the receiver and your Emacs org-capture templates. Local templates are kept for when you switch back.';
  }
  for (const r of document.querySelectorAll('input[name=mode]')) {
    r.addEventListener('change', async () => {
      await oclSaveSettings({ mode: r.value });
      await chrome.storage.local.remove(['templates', 'tagSuggestions']);
      await renderMode();
      if (typeof fillTemplates === 'function') fillTemplates((await settings()).quickTemplate).catch(() => {});
      chrome.runtime.sendMessage({ type: 'queue', action: 'flush' }).catch(() => {});
    });
  }

  // ---- folder / downloads -------------------------------------------------------------------
  async function renderFolder() {
    const s = await settings();
    const st = await oclLocalState(s);
    const handle = await oclLocalGetFolder();
    const canPick = oclLocalCanPickFolder();
    $('pickFolder').hidden = !canPick;
    $('noFsaHint').hidden = canPick || !!handle;
    if (oclIsAndroid()) $('noFsaHint').textContent = 'On Android clips are saved as .org files in Downloads/' + (st.downloadsDir || 'org-clips') + '/ (no folder prompt). Choose the subfolder below (for example org/inbox), then point Syncthing at it. Pick the template from the 📋 sheet in reader view.';
    $('folderName').textContent = st.folder || (handle && handle.name) || (canPick ? 'none' : 'not available in this browser');
    const perm = handle ? st.permission : 'none';
    const pill = $('folderState');
    pill.className = 'pill ' + (perm === 'granted' ? 'ok' : (handle || st.issue) ? 'warn' : '');
    pill.textContent = st.issue === 'missing' ? 'this folder no longer exists or was moved: choose a folder again' :
      st.issue === 'lost' ? 'the browser forgot this folder: choose it again' :
      !handle ? (st.downloads ? `clips are downloaded to Downloads/${st.downloadsDir}` : '') :
      perm === 'granted' ? (s.localWriter === 'downloads' ? 'ignored: always download is on' : 'ready') : 'needs a tap to reconnect';
    $('reconnectFolder').hidden = !handle || perm === 'granted' || !!st.issue;
    $('forgetFolder').hidden = !handle && !st.issue;
    $('pickFolder').textContent = st.issue ? 'Choose folder…' : handle ? 'Choose another folder…' : 'Choose folder…';
    if (document.activeElement !== $('localDownloadsDir')) $('localDownloadsDir').value = s.localDownloadsDir || 'org-clips';
    $('forceDownloads').checked = s.localWriter === 'downloads';
    if ($('whenLockedDl')) $('whenLockedDl').checked = s.localWhenLocked === 'downloads';
    dlActive = st.writer === 'downloads';
    updateDlBox();
  }
  // 0.10.1: the Downloads subfolder is shown whenever the downloads writer is (or may be) in use: Firefox, Android, "always download"
  let dlActive = false;
  function updateDlBox() {
    const on = dlActive || $('forceDownloads').checked || ($('whenLockedDl') && $('whenLockedDl').checked);
    $('dlDirBox').hidden = !on;
    const r = oclLocalSanitizeDir($('localDownloadsDir').value);
    $('dlDirPath').textContent = oclLocalDownloadsPath(r.dir);
    const bad = $('localDownloadsDir').value.trim() && !r.valid;
    $('localDownloadsDir').classList.toggle('bad', !!bad);
    if (bad) err('localResult', `“${$('localDownloadsDir').value.trim()}” is not allowed (relative paths only, no “..”): ${r.dir} will be used.`);
    else if ($('localResult').className === 'err') { $('localResult').textContent = ''; $('localResult').className = ''; }
  }
  $('localDownloadsDir').addEventListener('input', updateDlBox);
  $('forceDownloads').addEventListener('change', updateDlBox);
  if ($('whenLockedDl')) $('whenLockedDl').addEventListener('change', updateDlBox);
  $('copyDlPath').onclick = async () => {
    const path = oclLocalDownloadsPath(oclLocalSanitizeDir($('localDownloadsDir').value).dir);
    try { await navigator.clipboard.writeText(path); ok('localResult', '✓ Copied ' + path); }
    catch (_) { err('localResult', 'Could not copy: select and copy ' + path); }
  };
  $('pickFolder').onclick = async () => {
    try {
      const h = await showDirectoryPicker({ id: 'org-clipper', mode: 'readwrite' });
      await oclLocalSetFolder(h);
      try { await oclLocalRequestPermission(h); } catch (_) { /* already granted this session */ }
      await chrome.storage.local.remove(['tagSuggestions']);
      chrome.runtime.sendMessage({ type: 'queue', action: 'flush' }).catch(() => {});
      ok('localResult', `✓ Clips go to “${h.name}”. ` + (typeof OCL_LOCAL_PERSIST_HINT === 'string' ? OCL_LOCAL_PERSIST_HINT : ''));
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      err('localResult', 'Could not use that folder: ' + ((e && e.message) || e));
    }
    renderFolder();
  };
  $('reconnectFolder').onclick = async () => {
    const h = await oclLocalGetFolder();
    if (!h) return;
    try {
      const p = await oclLocalRequestPermission(h);
      if (p === 'granted') { ok('localResult', '✓ Reconnected. ' + (typeof OCL_LOCAL_PERSIST_HINT === 'string' ? OCL_LOCAL_PERSIST_HINT : '')); chrome.runtime.sendMessage({ type: 'queue', action: 'flush' }).catch(() => {}); }
      else if (p === 'missing') err('localResult', 'The clip folder no longer exists or was moved. Choose a folder again.');
      else err('localResult', 'The browser did not allow access');
    } catch (e) { err('localResult', (e && e.message) || String(e)); }
    renderFolder();
  };
  $('forgetFolder').onclick = async () => {
    if (!confirm('Forget the folder? New clips will be downloaded until you choose one again.')) return;
    await oclLocalSetFolder(null);
    renderFolder();
  };
  $('saveLocal').onclick = async () => {
    const chk = oclLocalSanitizeDir($('localDownloadsDir').value);
    const dir = chk.dir;
    $('localDownloadsDir').value = dir;
    await oclSaveSettings({ localDownloadsDir: dir, localWriter: $('forceDownloads').checked ? 'downloads' : 'auto',
      localWhenLocked: $('whenLockedDl') && $('whenLockedDl').checked ? 'downloads' : 'queue' });
    if (chk.valid) ok('localResult', chk.changed ? `✓ Saved as Downloads/${dir}` : '✓ Saved'); else err('localResult', `Not an allowed path: using the default Downloads/${dir}`);
    renderFolder();
  };

  // ---- templates list ---------------------------------------------------------------------------
  async function loadTemplates() {
    lt = await oclLocalTemplates();
    renderList();
  }
  function renderList() {
    const tb = $('ltList').querySelector('tbody');
    tb.replaceChildren();
    lt.forEach((t, i) => {
      const tr = document.createElement('tr');
      const td = (txt, small) => { const c = document.createElement('td'); c.textContent = txt; if (small) { const s = document.createElement('small'); s.textContent = small; c.appendChild(s); } return c; };
      tr.append(td(t.key), td(t.label, t.description), td(T.destinationDesc(t.destination)));
      const act = document.createElement('td');
      const btn = (label, fn, title) => { const b = document.createElement('button'); b.textContent = label; b.title = title || label; b.onclick = fn; act.appendChild(b); };
      btn('Edit', () => edit(i));
      btn('Copy', () => duplicate(i), 'Duplicate');
      btn('↑', () => move(i, -1), 'Move up');
      btn('✕', () => remove(i), 'Delete');
      tr.appendChild(act);
      tb.appendChild(tr);
    });
    const sel = $('ltDefault');
    sel.replaceChildren();
    for (const t of lt) { const o = document.createElement('option'); o.value = t.key; o.textContent = `${t.label} [${t.key}]`; sel.appendChild(o); }
    settings().then(s => { sel.value = lt.some(t => t.key === s.localDefaultTemplate) ? s.localDefaultTemplate : (lt[0] && lt[0].key); });
  }
  async function save(list, note) {
    try {
      lt = await oclLocalSaveTemplates(list);
      renderList();
      ok('ltMsg', note || `✓ Saved ${lt.length} template(s)`);
      if (typeof fillTemplates === 'function') fillTemplates((await settings()).quickTemplate).catch(() => {});
      return true;
    } catch (e) { err('ltMsg', e.message); return false; }
  }
  function duplicate(i) {
    const t = JSON.parse(JSON.stringify(lt[i]));
    let k = t.key + '2', n = 2;
    while (lt.some(x => x.key === k)) k = t.key + (++n);
    t.key = k; t.label += ' (copy)';
    save([...lt.slice(0, i + 1), t, ...lt.slice(i + 1)]);
  }
  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= lt.length) return;
    const l = lt.slice(); [l[i], l[j]] = [l[j], l[i]];
    save(l);
  }
  function remove(i) {
    if (lt.length === 1) { err('ltMsg', 'Keep at least one template'); return; }
    if (!confirm(`Delete the template “${lt[i].label}”?`)) return;
    save(lt.filter((_, k) => k !== i));
  }
  $('ltDefault').onchange = () => oclSaveSettings({ localDefaultTemplate: $('ltDefault').value }).then(() => chrome.storage.local.remove('templates'));
  $('ltNew').onclick = () => edit(lt.length);
  $('ltReset').onclick = async () => {
    if (!confirm('Replace your local templates with the built-in ones?')) return;
    await chrome.storage.local.remove([OCL_LOCAL.TEMPLATES, 'templates']);
    await loadTemplates();
    ok('ltMsg', '✓ Built-in templates restored');
  };
  $('ltExport').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(lt, null, 2) + '\n'], { type: 'application/json' }));
    a.download = 'org-clipper-local-templates.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('ltImport').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.templates) ? data.templates : null);
      if (!list) throw new Error('expected a JSON array of templates');
      const incoming = T.normalizeTemplates(list);
      const keys = new Set(incoming.map(t => t.key));
      await save([...lt.filter(t => !keys.has(t.key)), ...incoming], `✓ Imported ${incoming.length} template(s)`);
    } catch (ex) { err('ltMsg', 'Import failed: ' + ex.message); }
  };
  $('ltFromServer').onclick = async () => {
    const s = await settings();
    if (!s.serverUrl || !s.token) { err('ltMsg', 'Fill in the server URL and token under "Server mode" first (they are only used for this import)'); return; }
    ok('ltMsg', 'Asking the receiver…');
    let data;
    try { data = await oclServerFetch('/templates', { timeoutMs: 15000 }, s); } catch (e) { data = { ok: false, error: e.message }; }
    if (!data || !data.ok || !Array.isArray(data.templates)) { err('ltMsg', 'The receiver did not answer: ' + ((data && data.error) || 'no templates')); return; }
    const conv = [], skipped = [];
    for (const st of data.templates) {
      try { conv.push(T.fromServerTemplate(st)); } catch (e) { skipped.push(`${st.key}: ${e.message}`); }
    }
    const keys = new Set(conv.map(t => t.key));
    const done = await save([...lt.filter(t => !keys.has(t.key)), ...conv],
      `✓ Imported ${conv.length} template(s) from the receiver (options, fields and destination; the text is generated, Elisp is not copied)${skipped.length ? '. Skipped: ' + skipped.join('; ') : ''}`);
    if (done && data.default && keys.has(data.default)) await oclSaveSettings({ localDefaultTemplate: data.default });
  };

  // ---- the editor ------------------------------------------------------------------------------------
  function edit(i) {
    editing = i;
    const t = i < lt.length ? lt[i] : { key: '', label: '', mode: 'article', description: '', sites: [], options: { include_content: 'auto' }, fields: [],
      destination: { type: 'directory', path: 'clips', filename_format: T.STANDALONE_FORMAT },
      template: '* %(org-clipper :title) %(org-clipper :tags)\n%(org-clipper :properties)\n%(org-clipper :note)\n%(org-clipper :section "Highlights" :highlights)\n%(org-clipper :section "Content" :body)' };
    const o = t.options || {};
    $('ltEditor').hidden = false;
    $('ltEdKey').textContent = i < lt.length ? `(${t.key})` : '(new)';
    $('ltKey').value = t.key; $('ltLabel').value = t.label; $('ltMode').value = t.mode || 'article'; $('ltDesc').value = t.description || '';
    $('ltContent').value = o.include_content || 'auto'; $('ltStyle').value = o.highlight_style || 'quote';
    $('ltReader').value = o.reader_tag == null ? 'auto' : String(o.reader_tag);
    $('ltHl').checked = o.include_highlights !== false; $('ltColors').checked = o.include_colors !== false; $('ltColorTags').checked = !!o.color_as_tags;
    $('ltTags').value = (o.tags || []).join(' '); $('ltSites').value = (t.sites || []).join(' ');
    const d = t.destination || {};
    $('ltDestType').value = d.type === 'file' ? 'file' : 'directory';
    $('ltDestPath').value = d.path || '';
    $('ltFmt').value = d.filename_format || T.STANDALONE_FORMAT;
    $('ltHeadline').value = d.headline || (d.olp ? d.olp.join('/') : '');
    $('ltDatetree').checked = !!d.datetree;
    $('ltEmpty').value = String(t.empty_lines == null ? 1 : t.empty_lines);
    fieldRows = (t.fields || []).map(f => ({ ...f }));
    renderFields();
    $('ltText').value = t.template || '';
    onDestType();
    update();
    $('ltEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function onDestType() {
    const f = $('ltDestType').value === 'file';
    $('ltDirOpts').hidden = f; $('ltFileOpts').hidden = !f;
    $('ltDestPath').placeholder = f ? 'clips.org   or   notes/reading.org' : 'clips   (empty = the folder itself)';
  }
  function renderFields() {
    const tb = $('ltFields').querySelector('tbody');
    tb.replaceChildren();
    fieldRows.forEach((f, i) => {
      const tr = document.createElement('tr');
      const inp = (key, type = 'text', val) => {
        const td = document.createElement('td');
        let el;
        if (type === 'from') {
          el = document.createElement('select');
          for (const v of ['', 'title', 'url', 'site', 'domain', 'author', 'description', 'published']) { const o = document.createElement('option'); o.value = v; o.textContent = v || '—'; el.appendChild(o); }
          el.value = f.default_from || '';
          el.onchange = () => { f.default_from = el.value; update(); };
        } else if (type === 'checkbox') {
          el = document.createElement('input'); el.type = 'checkbox'; el.checked = !!f[key];
          el.onchange = () => { f[key] = el.checked; update(); };
        } else {
          el = document.createElement('input'); el.type = 'text'; el.value = val != null ? val : (f[key] || ''); el.spellcheck = false;
          el.oninput = () => { f[key] = key === 'choices' ? el.value.split(',').map(x => x.trim()).filter(Boolean) : el.value; update(); };
        }
        td.appendChild(el);
        return td;
      };
      tr.append(inp('id'), inp('label'), inp('choices', 'text', (f.choices || []).join(', ')), inp('default'), inp('default_from', 'from'),
        inp('required', 'checkbox'), inp('multiline', 'checkbox'));
      const td = document.createElement('td');
      const b = document.createElement('button'); b.textContent = '✕'; b.title = 'Remove field';
      b.onclick = () => { fieldRows.splice(i, 1); renderFields(); update(); };
      td.appendChild(b); tr.appendChild(td);
      tb.appendChild(tr);
    });
  }
  $('ltAddField').onclick = () => { fieldRows.push({ id: '', label: '', choices: [], default: '', default_from: '', required: false, multiline: false }); renderFields(); };
  const words = (v) => v.split(/[\s,]+/).map(x => x.trim()).filter(Boolean);
  function fromForm() {
    const type = $('ltDestType').value;
    const hl = $('ltHeadline').value.trim();
    const destination = type === 'file'
      ? { type: 'file', path: $('ltDestPath').value.trim(), ...(hl.includes('/') ? { olp: hl.split('/').map(x => x.trim()).filter(Boolean) } : hl ? { headline: hl } : {}), ...($('ltDatetree').checked ? { datetree: true } : {}) }
      : { type: 'directory', path: $('ltDestPath').value.trim(), filename_format: $('ltFmt').value.trim() || T.STANDALONE_FORMAT };
    const rt = $('ltReader').value;
    return { key: $('ltKey').value.trim(), label: $('ltLabel').value.trim() || $('ltKey').value.trim(), mode: $('ltMode').value,
      description: $('ltDesc').value.trim(), sites: words($('ltSites').value),
      options: { include_content: $('ltContent').value, highlight_style: $('ltStyle').value, reader_tag: rt === 'auto' ? 'auto' : rt === 'true',
        include_highlights: $('ltHl').checked, include_colors: $('ltColors').checked, color_as_tags: $('ltColorTags').checked, tags: words($('ltTags').value) },
      fields: fieldRows.map(f => ({ ...f, id: (f.id || '').trim(), label: (f.label || f.id || '').trim() })),
      destination, template: $('ltText').value, empty_lines: Number($('ltEmpty').value) };
  }
  function update() {
    const t = fromForm();
    const errs = T.validateTemplate(t);
    if (editing >= 0 && lt.some((x, k) => x.key === t.key && k !== editing)) errs.push(`the key "${t.key}" is already used`);
    $('ltErrors').textContent = errs.length ? '⚠ ' + errs.join(' · ') : '';
    $('ltSave').disabled = errs.length > 0;
    try {
      const n = T.normalizeTemplate({ ...t, key: t.key || 'x', template: t.template || '* x' });
      const now = new Date();
      const payload = T.buildPayload({ ...SAMPLE, template: n.key, options: { ...T.templateOptions(n), save_images: false }, mode: n.mode }, now);
      const r = T.renderEntry(n, payload, { now });
      const where = n.destination.type === 'directory'
        ? `# → ${[n.destination.path, T.standaloneName(n.destination.filename_format, r.title, now)].filter(Boolean).join('/')}\n` + T.standaloneHeader(r.ctx) + r.entry
        : `# → ${T.destinationDesc(n.destination)}\n` + T.insertEntry('', r.entry, n.destination, now, r.emptyLines).text;
      $('ltPreview').textContent = where;
    } catch (e) { $('ltPreview').textContent = '(no preview: ' + e.message + ')'; }
  }
  for (const id of ['ltKey', 'ltLabel', 'ltMode', 'ltDesc', 'ltContent', 'ltStyle', 'ltReader', 'ltHl', 'ltColors', 'ltColorTags', 'ltTags', 'ltSites',
    'ltDestPath', 'ltFmt', 'ltHeadline', 'ltDatetree', 'ltEmpty', 'ltText']) {
    $(id).addEventListener('input', update);
    $(id).addEventListener('change', update);
  }
  $('ltDestType').onchange = () => { onDestType(); update(); };
  $('ltCancel').onclick = () => { $('ltEditor').hidden = true; editing = -1; };
  $('ltSave').onclick = async () => {
    const t = fromForm();
    const l = lt.slice();
    if (editing >= 0 && editing < l.length) l[editing] = t; else l.push(t);
    if (await save(l)) { $('ltEditor').hidden = true; ok('ltEdMsg', ''); editing = -1; }
    else err('ltEdMsg', $('ltMsg').textContent);
  };

  function ok(id, text) { $(id).className = (id === 'ltMsg' ? 'hint ' : '') + 'ok'; $(id).textContent = text; }
  function err(id, text) { $(id).className = (id === 'ltMsg' ? 'hint ' : '') + 'err'; $(id).textContent = text; }

  chrome.storage.onChanged.addListener((ch) => {
    if (ch.settings) { renderMode(); renderFolder(); }
    if (ch[OCL_LOCAL.TEMPLATES] && editing < 0) loadTemplates();
  });
  renderMode();
  renderFolder();
  loadTemplates();
  window.addEventListener('focus', () => renderFolder());
  if (location.hash === '#local') setTimeout(() => $('localSection').scrollIntoView(), 50);
})();
