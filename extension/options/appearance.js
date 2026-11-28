// Options -> Appearance (0.8): theme picker with a live preview, mode, per-surface overrides, and the custom theme
// editor (every colour token, shape, highlight style, raw CSS snippet), plus import / export / duplicate / reset.
// All theme logic lives in ../theme.js (OclTheme); this file is the form around it.
(() => {
  const T = OclTheme;
  let S = null, sel = T.DEFAULT_ID, work = null, mode = 'dark', saveTimer = null, delArmed = false;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const SURFACE_LABELS = { popup: 'Popup', options: 'This options page', page: 'On-page UI and highlights (menus, toasts, marks)', reader: 'Reader view' };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const customs = () => S.customThemes || {};
  const msg = (text, cls) => { const m = $('thMsg'); m.textContent = text || ''; m.className = 'hint ' + (cls || ''); };

  async function persist(patch) {
    S = await oclSaveSettings(patch);
    return S;
  }
  const theme = () => T.find(S, sel);

  // ------------------------------------------------------------------ cards
  function renderCards() {
    const box = $('themeCards'); box.replaceChildren();
    for (const t of T.allThemes(S)) {
      const v = T.variantOf(t, mode);
      const c = el('button', 'card'); c.type = 'button'; c.dataset.id = t.id; c.setAttribute('role', 'radio');
      c.setAttribute('aria-checked', String(t.id === sel));
      const nm = el('span', 'nm', t.name);
      nm.append(el('span', 'tag', t.builtin ? (t.dark && t.light ? 'dark · light' : t.dark ? 'dark' : 'light') : 'custom'));
      const half = el('span', 'half');
      for (const m of ['dark', 'light']) {
        const vv = t[m]; const h = el('span', '', m === 'dark' ? 'Dark' : 'Light');
        if (vv) { h.style.background = vv.bg; h.style.color = vv.fg; } else { h.style.background = 'transparent'; h.style.opacity = '.4'; h.textContent = '–'; }
        half.append(h);
      }
      const chips = el('span', 'chips');
      for (const k of ['accent', 'hl-yellow', 'hl-orange', 'hl-green', 'hl-aqua', 'hl-blue', 'hl-purple']) { const i = el('i'); i.style.background = v[k]; chips.append(i); }
      c.append(nm, half, chips);
      if (t.note) c.append(el('small', '', t.note));
      c.onclick = () => select(t.id);
      box.append(c);
    }
  }

  async function select(id) {
    sel = id;
    await persist({ themeId: id });
    work = theme().builtin ? null : clone(theme());
    delArmed = false; $('edDelete').textContent = 'Delete this theme';
    msg('');
    renderAll();
  }

  // ------------------------------------------------------------------ preview + contrast
  function renderPreview() {
    const t = work || theme();
    const m = T.actualMode(t, mode);
    T.apply($('pv'), { vars: T.vars(t, m), mode: m, id: t.id });
    // the custom snippet is previewed too: it is already applied to this page by oclApplyTheme when this theme is the options theme
    renderContrast(t, m);
  }
  function renderContrast(t, m) {
    const box = $('contrast'); box.replaceChildren();
    const rep = T.contrastReport(t, m);
    const hard = rep.filter(r => r.status === 'fail' && !r.advisory), adv = rep.filter(r => r.status === 'fail' && r.advisory);
    const hd = el('div', 'hd', hard.length ? `Contrast (WCAG 2.x, ${m} variant): ${hard.length} text pairing${hard.length > 1 ? 's' : ''} below the recommended ratio`
      : `Contrast (WCAG 2.x, ${m} variant): all text pairings reach the recommended ratio`);
    box.append(hd);
    for (const r of hard) box.append(el('span', 'cb fail', `⚠ ${r.label} ${r.ratio}:1 (needs ${r.need}:1)`));
    for (const r of adv) box.append(el('span', 'cb adv', `${r.label} ${r.ratio}:1`));
    if (adv.length) box.append(el('div', 'hd', 'Orange: body text over a highlight fill is below 4.5:1; lower the fill opacity or use an underline style.'));
    if (!hard.length && !adv.length) box.append(el('span', 'cb ok', '✓ all checks pass'));
    // the per-token warnings in the editor
    document.querySelectorAll('#edTokens .tok').forEach(row => {
      const k = row.dataset.k, bad = hard.filter(r => r.tokens.includes(k));
      const w = row.querySelector('.w'); w.textContent = bad.length ? '⚠' : '';
      w.title = bad.map(r => `${r.label}: ${r.ratio}:1, needs ${r.need}:1`).join('\n');
    });
  }

  // ------------------------------------------------------------------ editor
  function buildTokens() {
    const box = $('edTokens'); box.replaceChildren();
    for (const [gname, keys] of T.GROUPS) {
      const g = el('div', 'tok-group'); g.append(el('h5', '', gname));
      for (const k of keys) {
        const row = el('div', 'tok'); row.dataset.k = k;
        const pick = el('input'); pick.type = 'color'; pick.dataset.k = k; pick.setAttribute('aria-label', T.TOKEN_INFO[k][0] + ' colour');
        const tn = el('span', 'tn', T.TOKEN_INFO[k][0]); tn.append(el('small', '', T.TOKEN_INFO[k][1]));
        const hex = el('input'); hex.type = 'text'; hex.maxLength = 7; hex.spellcheck = false; hex.dataset.k = k; hex.setAttribute('aria-label', T.TOKEN_INFO[k][0] + ' hex');
        const w = el('span', 'w');
        const set = (v) => { if (!work[mode]) work[mode] = clone(T.variantOf(work, mode)); work[mode][k] = v; pick.value = v; hex.value = v; hex.classList.remove('bad'); changed(); };
        pick.oninput = () => set(pick.value);
        hex.onchange = () => { const v = T.normHex(hex.value.trim().startsWith('#') ? hex.value.trim() : '#' + hex.value.trim()); if (v) set(v); else hex.classList.add('bad'); };
        row.append(pick, tn, hex, w); g.append(row);
      }
      box.append(g);
    }
  }
  function fillEditor() {
    const ed = $('editor');
    const t = work || theme();
    ed.hidden = false;
    const ro = !work;     // built-ins are read-only: duplicate first
    $('edBuiltin').textContent = ro ? '— built-in themes are read-only: press “Duplicate selected as a custom theme” to edit a copy' : '';
    $('edName').value = t.name; $('edName').disabled = ro;
    $('edDelete').hidden = ro;
    $('edMode').value = mode;
    const v = T.variantOf(t, mode);
    document.querySelectorAll('#edTokens .tok').forEach(row => {
      const k = row.dataset.k; row.querySelector('input[type=color]').value = v[k]; row.querySelector('input[type=text]').value = v[k];
      row.querySelector('input[type=color]').disabled = ro; row.querySelector('input[type=text]').disabled = ro;
    });
    $('edRadius').value = t.shape.radius; $('edRadiusV').textContent = t.shape.radius;
    $('edSpace').value = t.shape.space; $('edSpaceV').textContent = t.shape.space;
    $('edFontUi').value = t.shape.fontUi; $('edFontMono').value = t.shape.fontMono;
    $('edHlStyle').value = t.highlight.style; $('edHlOpacity').value = t.highlight.opacity; $('edHlOpacityV').textContent = t.highlight.opacity;
    $('edHlLine').value = t.highlight.lineWidth; $('edHlLineV').textContent = t.highlight.lineWidth;
    $('edCss').value = t.css || ''; $('edCss').disabled = ro;
    for (const id of ['edRadius', 'edSpace', 'edFontUi', 'edFontMono', 'edHlStyle', 'edHlOpacity', 'edHlLine']) $(id).disabled = ro;
    $('edCssNotes').textContent = '';
  }

  function readShape() {
    work.shape = { radius: +$('edRadius').value, space: +$('edSpace').value, fontUi: $('edFontUi').value.trim(), fontMono: $('edFontMono').value.trim() };
    work.highlight = { style: $('edHlStyle').value, opacity: +$('edHlOpacity').value, lineWidth: +$('edHlLine').value };
    $('edRadiusV').textContent = work.shape.radius; $('edSpaceV').textContent = work.shape.space;
    $('edHlOpacityV').textContent = work.highlight.opacity; $('edHlLineV').textContent = work.highlight.lineWidth;
  }
  function changed() {
    if (!work) return;
    renderPreview();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(commit, 250);
  }
  async function commit() {
    if (!work) return;
    clearTimeout(saveTimer); saveTimer = null;
    const n = T.normalize(work, T.builtin(work.basedOn) || T.builtin(T.DEFAULT_ID));
    if (!n.theme) return;
    n.theme.id = work.id; if (work.basedOn) n.theme.basedOn = work.basedOn;
    await persist({ customThemes: { ...customs(), [work.id]: n.theme } });
    $('edCssNotes').textContent = n.warnings.filter(w => /CSS|dropped|removed|rule|url|import|selector|declaration/i.test(w)).join(' · ');
    renderCards();
  }

  // ------------------------------------------------------------------ surfaces
  function renderSurfaces() {
    const tb = $('surfaceTable').tBodies[0]; tb.replaceChildren();
    for (const s of T.SURFACES) {
      const ov = (S.surfaces && S.surfaces[s]) || {};
      const tr = el('tr'); const td0 = el('td', '', SURFACE_LABELS[s]);
      const ts = el('select'); ts.id = 'sf_' + s + '_theme'; ts.append(new Option('Same as above', ''));
      for (const t of T.allThemes(S)) ts.append(new Option(t.name, t.id));
      ts.value = ov.themeId && T.allThemes(S).some(t => t.id === ov.themeId) ? ov.themeId : '';
      const ms = el('select'); ms.id = 'sf_' + s + '_mode';
      for (const [v, l] of [['', 'Same as above'], ['auto', 'Follow the system'], ['dark', 'Dark'], ['light', 'Light']]) ms.append(new Option(l, v));
      ms.value = ov.mode || '';
      const upd = async () => {
        const cur = { ...(S.surfaces || {}) }; const o = {};
        if (ts.value) o.themeId = ts.value; if (ms.value) o.mode = ms.value;
        if (Object.keys(o).length) cur[s] = o; else delete cur[s];
        await persist({ surfaces: cur });
        if (s === 'options') await oclApplyTheme(S, 'options');
      };
      ts.onchange = upd; ms.onchange = upd;
      const td1 = el('td'), td2 = el('td'); td1.append(ts); td2.append(ms);
      tr.append(td0, td1, td2); tb.append(tr);
    }
  }

  function renderAll() {
    renderCards(); renderPreview(); fillEditor(); renderSurfaces();
  }

  // ------------------------------------------------------------------ actions
  async function dup() {
    if (Object.keys(customs()).length >= T.LIMITS.theme_count) { msg('Too many custom themes: delete one first', 'err'); return; }
    const d = T.duplicate(work || theme(), customs());
    const n = T.normalize(d, T.builtin(d.basedOn) || T.builtin(T.DEFAULT_ID));
    n.theme.id = d.id; if (d.basedOn) n.theme.basedOn = d.basedOn;
    await persist({ customThemes: { ...customs(), [d.id]: n.theme }, themeId: d.id });
    sel = d.id; work = clone(n.theme);
    msg(`Created “${n.theme.name}”: edit it below`, 'ok');
    await oclApplyTheme(S, 'options');
    renderAll();
  }
  function exportSel() {
    const t = work || theme();
    const safe = t.id.replace(/[^\w.-]/g, '-');
    const url = URL.createObjectURL(new Blob([T.exportTheme(t)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `org-web-clipper-theme-${safe}.json`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    msg(`Exported “${t.name}”`, 'ok');
  }
  async function importFile(e) {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    if (Object.keys(customs()).length >= T.LIMITS.theme_count) { msg('Too many custom themes: delete one first', 'err'); return; }
    const r = T.importTheme(await f.text(), customs());
    if (!r.theme) { msg('Import failed: ' + r.warnings.join('; '), 'err'); return; }
    await persist({ customThemes: { ...customs(), [r.theme.id]: r.theme }, themeId: r.theme.id });
    sel = r.theme.id; work = clone(r.theme);
    await oclApplyTheme(S, 'options');
    renderAll();
    msg(`Imported “${r.theme.name}”` + (r.warnings.length ? ` (${r.warnings.length} note${r.warnings.length > 1 ? 's' : ''}: ${r.warnings.slice(0, 4).join('; ')})` : ''), r.warnings.length ? '' : 'ok');
  }
  async function del() {
    if (!work) return;
    if (!delArmed) { delArmed = true; $('edDelete').textContent = 'Click again to delete'; return; }
    const id = work.id, cs = { ...customs() }; delete cs[id];
    const sf = { ...(S.surfaces || {}) };
    for (const [k, o] of Object.entries(sf)) if (o.themeId === id) { const { themeId, ...rest } = o; if (Object.keys(rest).length) sf[k] = rest; else delete sf[k]; }
    await persist({ customThemes: cs, surfaces: sf, themeId: T.DEFAULT_ID });
    sel = T.DEFAULT_ID; work = null; delArmed = false; $('edDelete').textContent = 'Delete this theme';
    await oclApplyTheme(S, 'options');
    renderAll(); msg('Deleted', 'ok');
  }
  async function reset() {
    await persist({ themeId: T.DEFAULT_ID, theme: 'auto', surfaces: {} });
    sel = T.DEFAULT_ID; work = null;
    $('theme').value = 'auto';
    await oclApplyTheme(S, 'options');
    renderAll(); msg('Back to Gruvbox, following the system', 'ok');
  }

  async function init() {
    S = await oclSettings();
    sel = T.find(S, S.themeId).id;
    work = T.find(S, sel).builtin ? null : clone(T.find(S, sel));
    mode = (T.resolve(S, 'options', matchMedia('(prefers-color-scheme: light)').matches)).mode;
    $('pvMode').value = mode;
    $('theme').value = S.theme || 'auto';
    buildTokens();
    $('theme').onchange = async () => { await persist({ theme: $('theme').value }); await oclApplyTheme(S, 'options'); };
    $('pvMode').onchange = () => { mode = $('pvMode').value; $('edMode').value = mode; renderAll(); };
    $('edMode').onchange = () => { mode = $('edMode').value; $('pvMode').value = mode; renderAll(); };
    $('edName').oninput = () => { if (!work) return; work.name = $('edName').value; changed(); };
    for (const id of ['edRadius', 'edSpace', 'edHlStyle', 'edHlOpacity', 'edHlLine']) $(id).oninput = () => { if (work) { readShape(); changed(); } };
    for (const id of ['edFontUi', 'edFontMono']) $(id).oninput = () => { if (work) { readShape(); changed(); } };
    $('edCss').oninput = () => {
      if (!work) return;
      work.css = $('edCss').value;
      const r = T.sanitizeCss(work.css, 'shadow');
      $('edCssNotes').textContent = r.notes.length ? 'Removed or cut: ' + r.notes.join('; ') : (r.css ? 'OK' : '');
      changed();
    };
    $('thDup').onclick = dup; $('thExport').onclick = exportSel; $('thImport').onchange = importFile;
    $('thReset').onclick = reset; $('edDelete').onclick = del;
    chrome.storage.onChanged.addListener((ch) => {   // another page (popup) changed the mode: keep the controls honest
      if (ch.settings && ch.settings.newValue) { const nv = ch.settings.newValue; if (nv.theme !== $('theme').value && document.activeElement !== $('theme')) $('theme').value = nv.theme || 'auto'; }
    });
    renderAll();
  }
  init();
})();
