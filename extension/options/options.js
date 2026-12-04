const $ = (id) => document.getElementById(id);
let templatesList = [];
let hiddenBuiltinKeys = new Set();

async function fillTemplates(selected) {
  const data = await chrome.runtime.sendMessage({ type: 'templates', force: true });
  templatesList = (data && data.templates) || [];
  hiddenBuiltinKeys = new Set((data && data.builtin_hidden_keys) || []);
  const sel = $('quickTemplate');
  sel.length = 1;
  if (selected && !templatesList.some(t => t.key === selected) && hiddenBuiltinKeys.has(selected)) {
    const o = document.createElement('option');
    o.value = selected; o.textContent = `${selected} (hidden — out-of-the-box)`;
    sel.appendChild(o);
  }
  for (const t of templatesList) {
    const o = document.createElement('option');
    o.value = t.key; o.textContent = `${t.label} [${t.key}]`;
    sel.appendChild(o);
  }
  sel.value = selected || '';
  renderEmacsSites();
  for (const s of document.querySelectorAll('#rules select')) fillRuleSelect(s, s.dataset.want || s.value);
  return data;
}

// ---- site rules ---------------------------------------------------------------
function fillRuleSelect(sel, want) {
  sel.innerHTML = '';
  const keys = templatesList.map(t => t.key);
  if (want && !keys.includes(want)) {
    const o = document.createElement('option'); o.value = want;
    o.textContent = hiddenBuiltinKeys.has(want) ? `${want} (hidden — out-of-the-box)` : `${want} (not in Emacs)`;
    sel.appendChild(o);
  }
  for (const t of templatesList) {
    const o = document.createElement('option'); o.value = t.key; o.textContent = `${t.label} [${t.key}]`; sel.appendChild(o);
  }
  sel.value = want || (keys[0] || '');
  sel.dataset.want = sel.value;
}

function addRuleRow(rule = { pattern: '', template: '' }) {
  const tr = document.createElement('tr');
  const td1 = document.createElement('td'); const inp = document.createElement('input');
  inp.type = 'text'; inp.spellcheck = false; inp.value = rule.pattern; inp.placeholder = 'example.com';
  td1.appendChild(inp);
  const td2 = document.createElement('td'); const sel = document.createElement('select');
  fillRuleSelect(sel, rule.template); sel.onchange = () => { sel.dataset.want = sel.value; };
  td2.appendChild(sel);
  const td3 = document.createElement('td'); const up = document.createElement('button'); up.textContent = '↑'; up.title = 'Move up (first match wins)';
  up.onclick = () => { if (tr.previousElementSibling) tr.parentNode.insertBefore(tr, tr.previousElementSibling); };
  const del = document.createElement('button'); del.textContent = '✕'; del.title = 'Delete rule'; del.onclick = () => tr.remove();
  td3.append(up, del);
  tr.append(td1, td2, td3);
  $('rules').tBodies[0].appendChild(tr);
}

function rulesFromTable() {
  return [...$('rules').tBodies[0].rows].map(tr => ({
    pattern: tr.cells[0].querySelector('input').value.trim(),
    template: tr.cells[1].querySelector('select').value,
  })).filter(r => r.pattern && r.template);
}

function renderRules(rules) {
  $('rules').tBodies[0].innerHTML = '';
  for (const r of rules) addRuleRow(r);
  if (!rules.length) addRuleRow();
}

function renderEmacsSites() {
  const ul = document.querySelector('#emacsSites ul'); ul.innerHTML = '';
  for (const t of templatesList) for (const p of t.sites || []) {
    const li = document.createElement('li'); li.textContent = `${p} → ${t.label} [${t.key}]`; ul.appendChild(li);
  }
  if (!ul.children.length) { const li = document.createElement('li'); li.textContent = 'none'; ul.appendChild(li); }
}

function testRule() {
  const url = $('testUrl').value.trim();
  if (!url) { $('testResult').textContent = ''; return; }
  const m = oclMatchTemplate(url, rulesFromTable(), templatesList);
  $('testResult').textContent = m ? `→ ${m.key} (${m.source === 'rule' ? 'rule' : 'Emacs'} “${m.pattern}”)` : '→ no rule (last used / default)';
}

async function saveRules() {
  const rules = rulesFromTable();
  await oclSaveSettings({ siteRules: rules });
  $('rulesResult').className = 'ok'; $('rulesResult').textContent = `Saved ${rules.length} rule(s)`;
}

// ---- highlights ---------------------------------------------------------------
async function renderHighlights() {
  const all = await chrome.storage.local.get(null);
  const pages = Object.entries(all).filter(([k]) => k.startsWith('hl:'));
  const n = pages.reduce((a, [, v]) => a + ((v && v.highlights) || []).length, 0);
  $('hlSummary').textContent = `${n} highlight(s) on ${pages.length} page(s), stored only in this browser.`;
  const ul = $('pages'); ul.innerHTML = '';
  for (const [k, v] of pages.sort((a, b) => (b[1].updated || '').localeCompare(a[1].updated || ''))) {
    const li = document.createElement('li');
    const a = document.createElement('a'); a.href = v.url; a.target = '_blank'; a.textContent = v.title || v.url;
    const c = document.createElement('span'); c.textContent = (v.highlights || []).length;
    const del = document.createElement('button'); del.textContent = 'delete';
    del.onclick = async () => { await chrome.storage.local.remove(k); renderHighlights(); };
    li.append(a, c, del); ul.appendChild(li);
  }
}

function download(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function test() {
  $('result').className = ''; $('result').textContent = 'Testing…';
  const acc = await oclServerAccess($('serverUrl').value, { request: true });   // straight from the click: allowed to ask
  if (acc.ok && !acc.granted && acc.error) { $('result').className = 'err'; $('result').textContent = acc.error; return; }
  const h = await chrome.runtime.sendMessage({ type: 'health' });
  if (!h.ok) { $('result').className = 'err'; $('result').textContent = h.error; return; }
  const s = await oclSettings();
  const data = await fillTemplates(s.quickTemplate);
  if (data && data.ok && !data.templates.length && data.hint) { $('result').className = 'err'; $('result').textContent = `Connected · Emacs ${data.emacs} · ${data.hint}`; }
  else if (data && data.ok) {
    $('result').className = 'ok';
    $('result').textContent = `OK · ${data.templates.length} template(s)` +
      (data.builtin_hidden ? ` (${data.builtin_hidden} out-of-the-box hidden)` : '') + ` · Emacs ${data.emacs}` +
      (h.idempotent_clips ? '' : ' · receiver older than 0.5: restart it from the new files, or a queued retry after a lost answer can file a clip twice');
  }
  else { $('result').className = 'err'; $('result').textContent = (data && data.error) || 'Template request failed'; }
}

async function init() {
  const s = await oclSettings();
  await oclApplyTheme(s, 'options');
  $('serverUrl').value = s.serverUrl;
  paintServerUrl();
  $('token').value = s.token;
  $('disableBuiltinTemplates').checked = !!s.disableBuiltinTemplates;
  $('includeHighlights').checked = s.includeHighlights;
  $('highlightMarks').value = oclHighlightMarks(s);
  const origin = new URL(chrome.runtime.getURL('/')).origin;
  $('extOrigin').textContent = origin; $('extOrigin2').textContent = origin;
  renderRules(s.siteRules || []);
  if (s.token || oclIsLocal(s)) fillTemplates(s.quickTemplate).catch(() => {});
  renderHighlights();
  renderQueueSettings(s);
  renderQueueList();
}

// ---- offline queue ------------------------------------------------------------------
function renderQueueSettings(s) {
  $('queueOn').checked = s.queue !== false;
  $('queueMaxItems').value = s.queueMaxItems;
  $('queueMaxMB').value = s.queueMaxMB;
  $('queueOverflow').value = s.queueOverflow === 'drop-oldest' ? 'drop-oldest' : 'refuse';
}
async function renderQueueList() {
  const g = await chrome.storage.local.get('queue:index');
  const idx = Array.isArray(g['queue:index']) ? g['queue:index'] : [];
  const failed = idx.filter(x => x.state === 'failed').length;
  const mb = idx.reduce((a, x) => a + (x.size || 0), 0) / 1048576;
  $('queueSummary').textContent = idx.length ? `${idx.length - failed} waiting${failed ? `, ${failed} refused by the server` : ''} · ${mb.toFixed(2)} MB used` : 'Nothing is waiting.';
  const ul = $('queueItems'); ul.replaceChildren();
  for (const it of idx) {
    const li = document.createElement('li');
    li.textContent = `${it.state === 'failed' ? '✗ ' : '⏳ '}${it.title || it.url} · ${it.kind} · ${it.domain || ''} · ${it.attempts} attempt(s)${it.lastError ? ' · ' + it.lastError : ''}`;
    ul.appendChild(li);
  }
}
$('saveQueue').onclick = async () => {
  const items = Math.max(1, Math.min(500, Math.round(+$('queueMaxItems').value) || OCL_DEFAULTS.queueMaxItems));
  const mb = Math.max(0.5, Math.min(8, +$('queueMaxMB').value || OCL_DEFAULTS.queueMaxMB));
  const s = await oclSaveSettings({ queue: $('queueOn').checked, queueMaxItems: items, queueMaxMB: mb, queueOverflow: $('queueOverflow').value });
  renderQueueSettings(s);
  $('queueResult').className = 'ok'; $('queueResult').textContent = '✓ Saved';
};
$('queueRetryAll').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: 'queue', action: 'retry_all' });
  $('queueResult').className = r && r.ok && !r.pending ? 'ok' : 'err'; $('queueResult').textContent = oclQueueText(r);
  renderQueueList();
};
$('queueDiscardAll').onclick = async () => {
  if (!confirm('Discard every queued clip? They will not be filed.')) return;
  await chrome.runtime.sendMessage({ type: 'queue', action: 'discard_all' });
  renderQueueList();
};
chrome.storage.onChanged.addListener((ch) => { if (ch['queue:index']) renderQueueList(); });

function paintServerUrl() {
  const info = oclServerUrlInfo($('serverUrl').value);
  const w = $('serverUrlWarn');
  const msg = !$('serverUrl').value.trim() ? '' : !info.ok ? info.error : (info.warning || '');
  w.hidden = !msg; w.textContent = msg;
}
$('serverUrl').addEventListener('input', paintServerUrl);
$('save').onclick = async () => {
  const info = oclServerUrlInfo($('serverUrl').value);
  if (!info.ok) { $('result').className = 'err'; $('result').textContent = info.error; return; }
  // first, in the click itself: Firefox (and Android) need a user gesture to give host access to one address
  const acc = await oclServerAccess(info.url, { request: true });
  $('serverUrl').value = info.url;
  await oclSaveSettings({ serverUrl: info.url, token: $('token').value.trim() });
  await chrome.storage.local.remove('templates');
  paintServerUrl();
  if (acc.ok && !acc.granted) { $('result').className = 'err'; $('result').textContent = acc.error || `Access to ${info.origin} was not allowed.`; return; }
  test();
};
$('test').onclick = test;
$('addRule').onclick = () => addRuleRow();
$('saveRules').onclick = saveRules;
$('testUrl').oninput = testRule;
$('exportRules').onclick = () => download('org-clipper-site-rules.json', rulesFromTable());
$('importRules').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const rules = oclValidRules(JSON.parse(await f.text()));
    renderRules(rules);
    await saveRules();
    $('rulesResult').textContent = `Imported and saved ${rules.length} rule(s)`;
  } catch (err) {
    $('rulesResult').className = 'err'; $('rulesResult').textContent = 'Import failed: ' + err.message;
  }
  e.target.value = '';
};
// 0.11: the background applies it to every template list; refill this page's dropdowns at once
$('disableBuiltinTemplates').onchange = async () => {
  const s = await oclSaveSettings({ disableBuiltinTemplates: $('disableBuiltinTemplates').checked });
  if (oclIsLocal(s)) {
    $('result').className = 'ok';
    $('result').textContent = '✓ Saved (takes effect in Server mode)';
    return;
  }
  const data = await fillTemplates(s.quickTemplate).catch(() => null);
  if (!data || !data.ok) {
    $('result').className = 'ok';
    $('result').textContent = '✓ Saved' + (data && data.error ? ` (${data.error})` : ' (could not refresh templates)');
    return;
  }
  const n = data.templates ? data.templates.length : 0;
  $('result').className = n ? 'ok' : 'err';
  $('result').textContent = s.disableBuiltinTemplates
    ? (data.hint && !n ? data.hint : `Out-of-the-box templates hidden · ${n} template(s) of your own`)
    : `Out-of-the-box templates shown · ${n} template(s)`;
};
$('quickTemplate').onchange = () => oclSaveSettings({ quickTemplate: $('quickTemplate').value });
$('includeHighlights').onchange = () => oclSaveSettings({ includeHighlights: $('includeHighlights').checked });
$('highlightMarks').onchange = () => oclSaveSettings({ highlightMarks: $('highlightMarks').value });
$('export').onclick = async () => {
  const all = await chrome.storage.local.get(null);
  download('org-clipper-highlights.json', Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('hl:'))));
};
$('clear').onclick = async () => {
  if (!confirm('Delete every stored highlight in this browser?')) return;
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter(k => k.startsWith('hl:')));
  renderHighlights();
};
init();

// ---- keyboard -------------------------------------------------------------------
function renderKeymap(km) {
  const tb = $('keymap').tBodies[0]; tb.innerHTML = '';
  for (const a of Object.keys(OCL_KEYMAP_DEFAULTS)) {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td'); td1.textContent = OCL_ACTION_LABELS[a] + (OCL_HL_ACTIONS.includes(a) ? '  (also in highlighter mode)' : '');
    const td2 = document.createElement('td'); const inp = document.createElement('input');
    inp.type = 'text'; inp.maxLength = 1; inp.size = 2; inp.value = km[a]; inp.dataset.action = a; inp.spellcheck = false;
    inp.className = 'key'; inp.setAttribute('aria-label', 'Key for ' + OCL_ACTION_LABELS[a]);
    td2.appendChild(inp); tr.append(td1, td2); tb.appendChild(tr);
  }
}

function keymapFromTable() {
  const km = {};
  for (const inp of $('keymap').querySelectorAll('input[data-action]')) km[inp.dataset.action] = inp.value;
  return km;
}

async function renderCommands() {
  const ul = $('commands'); ul.innerHTML = '';
  const cmds = chrome.commands && chrome.commands.getAll ? await chrome.commands.getAll() : [];
  for (const c of cmds) {
    const li = document.createElement('li');
    const k = document.createElement('kbd'); k.textContent = c.shortcut || 'not set';
    li.append(k, ' ' + (c.description || (c.name === '_execute_action' ? 'Open the clipper popup' : c.name)));
    ul.appendChild(li);
  }
}

async function initKeys() {
  const s = await oclSettings();
  $('leader').value = s.leader || OCL_DEFAULTS.leader;
  renderKeymap(oclKeymap(s));
  renderCommands();
  $('leader').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') return;
    e.preventDefault();
    if (e.key === 'Escape') { $('leader').blur(); return; }
    const c = oclComboFromEvent(e);
    if (c) $('leader').value = oclComboString(c);
    else if (!['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) $('keysResult').textContent = 'The leader needs Ctrl, Alt or Meta.';
  });
  $('saveKeys').onclick = async () => {
    const km = keymapFromTable();
    const errs = oclKeymapErrors(km);
    const leader = oclParseCombo($('leader').value);
    if (!leader) errs.unshift('Leader: needs a key with Ctrl, Alt or Meta');
    if (errs.length) { $('keysResult').textContent = '✕ ' + errs.join('; '); $('keysResult').className = 'err'; return; }
    const diff = {};
    for (const [a, k] of Object.entries(km)) if (OCL_KEYMAP_DEFAULTS[a] !== k) diff[a] = k;
    await oclSaveSettings({ leader: oclComboString(leader), keymap: diff });
    $('keysResult').textContent = '✓ Saved (open pages pick it up at once)'; $('keysResult').className = 'ok';
  };
  $('resetKeys').onclick = () => { $('leader').value = OCL_DEFAULTS.leader; renderKeymap({ ...OCL_KEYMAP_DEFAULTS }); };
  $('shortcutsLink').onclick = async (e) => {
    e.preventDefault();
    if (chrome.commands && chrome.commands.openShortcutSettings) return chrome.commands.openShortcutSettings(); // Firefox 137+
    if (typeof browser !== 'undefined') { $('keysResult').textContent = 'Firefox: about:addons → ⚙ → Manage Extension Shortcuts'; return; }
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  };
}
initKeys();

// ---- reader view ------------------------------------------------------------------
const R_FIELDS = ['font', 'size', 'width', 'lineHeight', 'theme', 'focus', 'fab', 'toolbar'];

function renderReader(r, km, popupKey) {
  for (const k of R_FIELDS) {
    const el = $('r_' + k);
    if (el.type === 'checkbox') el.checked = !!r[k]; else el.value = r[k];
  }
  const tb = $('readerKeymap').tBodies[0]; tb.innerHTML = '';
  for (const a of Object.keys(OCL_READER_KEYMAP_DEFAULTS)) {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td'); td1.textContent = OCL_READER_KEY_LABELS[a];
    const td2 = document.createElement('td'); const inp = document.createElement('input');
    inp.type = 'text'; inp.maxLength = 1; inp.size = 2; inp.value = km[a]; inp.dataset.raction = a; inp.spellcheck = false;
    inp.className = 'key'; inp.setAttribute('aria-label', 'Reader key for ' + OCL_READER_KEY_LABELS[a]);
    td2.appendChild(inp); tr.append(td1, td2); tb.appendChild(tr);
  }
  $('popupReaderKey').value = popupKey;
  const always = $('fabAlways');
  if (always) always.checked = r.fab === 'on';
}

async function initReader() {
  const s = await oclSettings();
  renderReader(oclReaderSettings(s), oclReaderKeymap(s), s.popupReaderKey || 'v');
  $('saveReader').onclick = async () => {
    const r = {};
    for (const k of R_FIELDS) {
      const el = $('r_' + k);
      r[k] = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? +el.value : el.value);
    }
    const clean = oclReaderSettings({ reader: r });
    const km = {};
    for (const inp of $('readerKeymap').querySelectorAll('input[data-raction]')) km[inp.dataset.raction] = inp.value;
    const cur = await oclSettings();
    const errs = oclReaderKeymapErrors(km, oclKeymap(cur));
    const pk = $('popupReaderKey').value;
    const pe = oclPopupReaderKeyError(pk);
    if (pe) errs.push('Popup key: ' + pe);
    if (errs.length) { $('readerResult').textContent = '✕ ' + errs.join('; '); $('readerResult').className = 'err'; return; }
    const diff = {};
    for (const [a, k] of Object.entries(km)) if (OCL_READER_KEYMAP_DEFAULTS[a] !== k) diff[a] = k;
    if ($('fabAlways') && $('fabAlways').checked) clean.fab = 'on';
    else if (clean.fab === 'on' && $('fabAlways') && !$('fabAlways').checked) clean.fab = 'auto';
    await oclSaveSettings({ reader: clean, readerKeymap: diff, popupReaderKey: pk });
    renderReader(clean, km, pk);
    $('readerResult').textContent = '✓ Saved (open pages pick it up at once)'; $('readerResult').className = 'ok';
  };
  $('resetReader').onclick = () => renderReader({ ...OCL_READER_DEFAULTS }, { ...OCL_READER_KEYMAP_DEFAULTS }, 'v');
  const always = $('fabAlways');
  if (always) always.addEventListener('change', () => {
    $('r_fab').value = always.checked ? 'on' : 'auto';
  });
  $('r_fab').addEventListener('change', () => { if (always) always.checked = $('r_fab').value === 'on'; });
}
initReader();
