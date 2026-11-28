const $ = (id) => document.getElementById(id);
let templatesList = [];

async function fillTemplates(selected) {
  const data = await chrome.runtime.sendMessage({ type: 'templates', force: true });
  templatesList = (data && data.templates) || [];
  const sel = $('quickTemplate');
  sel.length = 1;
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
    const o = document.createElement('option'); o.value = want; o.textContent = `${want} (not in Emacs)`; sel.appendChild(o);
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
  const h = await chrome.runtime.sendMessage({ type: 'health' });
  if (!h.ok) { $('result').className = 'err'; $('result').textContent = h.error; return; }
  const s = await oclSettings();
  const data = await fillTemplates(s.quickTemplate);
  if (data && data.ok) { $('result').className = 'ok'; $('result').textContent = `OK · ${data.templates.length} template(s) · Emacs ${data.emacs}`; }
  else { $('result').className = 'err'; $('result').textContent = (data && data.error) || 'Template request failed'; }
}

async function init() {
  const s = await oclSettings();
  await oclApplyTheme(s.theme);
  $('theme').value = s.theme || 'auto';
  $('serverUrl').value = s.serverUrl;
  $('token').value = s.token;
  $('includeHighlights').checked = s.includeHighlights;
  $('inlineHighlights').checked = s.inlineHighlights;
  const origin = new URL(chrome.runtime.getURL('/')).origin;
  $('extOrigin').textContent = origin; $('extOrigin2').textContent = origin;
  renderRules(s.siteRules || []);
  if (s.token) fillTemplates(s.quickTemplate).catch(() => {});
  renderHighlights();
}

$('save').onclick = async () => {
  await oclSaveSettings({ serverUrl: $('serverUrl').value.trim().replace(/\/+$/, ''), token: $('token').value.trim() });
  await chrome.storage.local.remove('templates');
  test();
};
$('test').onclick = test;
$('theme').onchange = async () => { await oclSaveSettings({ theme: $('theme').value }); oclApplyTheme($('theme').value); };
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
$('quickTemplate').onchange = () => oclSaveSettings({ quickTemplate: $('quickTemplate').value });
$('includeHighlights').onchange = () => oclSaveSettings({ includeHighlights: $('includeHighlights').checked });
$('inlineHighlights').onchange = () => oclSaveSettings({ inlineHighlights: $('inlineHighlights').checked });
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
