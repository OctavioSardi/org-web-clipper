const $ = (id) => document.getElementById(id);

async function fillTemplates(selected) {
  const data = await chrome.runtime.sendMessage({ type: 'templates', force: true });
  const sel = $('quickTemplate');
  sel.length = 1;
  for (const t of (data && data.templates) || []) {
    const o = document.createElement('option');
    o.value = t.key; o.textContent = `${t.label} [${t.key}]`;
    sel.appendChild(o);
  }
  sel.value = selected || '';
  return data;
}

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
  $('serverUrl').value = s.serverUrl;
  $('token').value = s.token;
  $('includeHighlights').checked = s.includeHighlights;
  $('inlineHighlights').checked = s.inlineHighlights;
  $('extId').textContent = chrome.runtime.id;
  if (s.token) fillTemplates(s.quickTemplate).catch(() => {});
  renderHighlights();
}

$('save').onclick = async () => {
  await oclSaveSettings({ serverUrl: $('serverUrl').value.trim().replace(/\/+$/, ''), token: $('token').value.trim() });
  await chrome.storage.local.remove('templates');
  test();
};
$('test').onclick = test;
$('quickTemplate').onchange = () => oclSaveSettings({ quickTemplate: $('quickTemplate').value });
$('includeHighlights').onchange = () => oclSaveSettings({ includeHighlights: $('includeHighlights').checked });
$('inlineHighlights').onchange = () => oclSaveSettings({ inlineHighlights: $('inlineHighlights').checked });
$('export').onclick = async () => {
  const all = await chrome.storage.local.get(null);
  const data = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('hl:')));
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = 'org-clipper-highlights.json'; a.click();
};
$('clear').onclick = async () => {
  if (!confirm('Delete every stored highlight in this browser?')) return;
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter(k => k.startsWith('hl:')));
  renderHighlights();
};
init();
