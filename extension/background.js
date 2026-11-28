// Org Web Clipper service worker: server calls, commands, context menus.
// Chrome loads common.js here; Firefox lists it before this file in background.scripts.
if (typeof OCL_DEFAULTS === 'undefined' && typeof importScripts === 'function') importScripts('common.js');

const RESTRICTED = /^(chrome|edge|about|chrome-extension|moz-extension|view-source|devtools):/;

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function ensureHighlighter(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => !!window.__orgClipperHL });
    if (r && r.result) return;
  } catch (_) { /* fall through */ }
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/highlighter.css'] }).catch(() => {});
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content/highlighter.js'] });
}

// reader view: content/reader.js is a content script; pages opened before the
// extension was installed (or reloaded) get it here
async function ensureReader(tabId) {
  await ensureHighlighter(tabId);
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => !!window.__orgClipperReader });
    if (r && r.result) return;
  } catch (_) { /* fall through */ }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/Readability-readerable.js', 'content/reader.js'] });
}

async function toggleReader(tab, on) {
  if (!tab || RESTRICTED.test(tab.url || '')) return { ok: false, error: 'Reader view is not available on this page' };
  await ensureReader(tab.id);
  const [r] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: async (want) => { const R = window.__orgClipperReader; if (want === undefined) await R.toggle(); else if (want) await R.enter(); else R.exit(); return R.isOn(); },
    args: on === undefined ? [] : [on],
  });
  return { ok: true, on: !!(r && r.result) };
}

async function extract(tabId, opts = {}) {
  await ensureHighlighter(tabId);
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/Readability.js', 'content/extract.js'] });
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (o) => window.__orgClipperExtract(o),
    args: [opts],
  });
  if (!r || !r.result) throw new Error('Could not read this page');
  return r.result;
}

// opts.options: the clip options (template defaults + popup overrides), see common.js
function buildClip(page, { template, title, tags, note, options, destination, inlineHighlights, highlightMarks, mode }) {
  const marks = highlightMarks || (inlineHighlights === true ? 'bold' : inlineHighlights === false ? 'off' : (page.highlight_marks || 'off'));
  const o = { ...OCL_OPTION_DEFAULTS, ...(options || {}) };
  if (mode && !options) o.include_content = { article: 'full', selection: 'selection' }[mode] || 'none';
  const clip = {
    template, mode: oclModeFor(o),
    url: page.url, title: title ?? page.title, author: page.author, published: page.published,
    site: page.site, description: page.description, image: page.image, lang: page.lang,
    favicon: page.favicon, domain: page.domain,
    tags: tags || [], note: note || '',
    content_html: '', selection_html: '', selection_text: '',
    highlights: o.include_highlights ? (page.highlights || []) : [],
    inline_highlights: marks === 'org' ? 'org' : marks === 'bold',
    options: {
      include_content: o.include_content, include_highlights: !!o.include_highlights,
      include_colors: !!o.include_colors, color_as_tags: !!o.color_as_tags,
      highlight_style: o.highlight_style,
      reader_tag: typeof o.reader_tag === 'boolean' ? o.reader_tag : o.include_content === 'full',
    },
  };
  if (destination && (destination.type === 'file' || destination.type === 'directory')) clip.destination = destination;
  if (o.include_content === 'full') clip.content_html = page.content_html;
  if (o.include_content === 'selection') {
    if (page.selection_html) {
      clip.selection_html = page.selection_html;
      clip.selection_text = page.selection_text;
    } else if ((page.highlights || []).length) {
      // "selection" with nothing selected but highlights on the page: send the highlights, say so
      clip.options.include_content = 'none';
      clip.options.include_highlights = true;
      clip.highlights = page.highlights;
      clip.mode = 'highlights';
      clip.notice = `Nothing selected: clipped your ${page.highlights.length} highlight${page.highlights.length > 1 ? 's' : ''} instead`;
    } else {
      throw new Error('Nothing is selected on the page. Select some text (or highlight it), or clip the full page / link only.');
    }
  }
  if (o.include_content === 'highlights') { // leader "H": highlights only
    if (!(page.highlights || []).length) throw new Error('No highlights on this page yet (turn on the highlighter: Alt+Shift+H).');
    clip.options.include_content = 'none';
    clip.options.include_highlights = true;
    clip.highlights = page.highlights;
    clip.mode = 'highlights';
  }
  return clip;
}

// Templates: always answer quickly. The last good list lives in storage and is
// returned (flagged stale) whenever the server or Emacs cannot answer, so a
// blocked Emacs never empties the template list. `state`: ok | busy | offline | error.
let templatesInflight = null;
async function templates(force, timeoutMs = 6000) {
  const cached = (await chrome.storage.local.get('templates')).templates;
  if (cached && !force && Date.now() - cached.at < 30000 && cached.data.state === 'ok') return { ...cached.data, age: Date.now() - cached.at };
  if (!templatesInflight) {
    templatesInflight = oclFetch('/templates', { timeoutMs }).finally(() => { templatesInflight = null; });
  }
  const data = await templatesInflight;
  if (data.ok && (data.templates || []).length) {
    const state = data.cached ? (data.emacs_state === 'busy' ? 'busy' : 'stale') : 'ok';
    const out = { ...data, state };
    if (!data.cached) await chrome.storage.local.set({ templates: { at: Date.now(), data: out } });
    return out;
  }
  const state = data.emacs_state === 'busy' ? 'busy' : data.error === 'Server timed out' ? 'stale'
    : data.status ? 'error' : 'offline';
  if (cached) return { ...cached.data, ok: true, stale: true, state, error: data.error, hint: data.hint, age: Date.now() - cached.at };
  return { ...data, ok: false, state };
}

async function clip(clipBody) {
  const res = await oclFetch('/clip', { method: 'POST', body: clipBody, timeoutMs: 45000 });
  if (res.ok) {
    await oclSaveSettings({ lastTemplate: clipBody.template });
    if (clipBody.notice) res.notice = clipBody.notice;
  }
  return res;
}

// ---- active template per tab (leader rotation, popup choice) -------------------
const sessionArea = (chrome.storage.session && chrome.storage.session.get) ? chrome.storage.session : chrome.storage.local;
async function getActive(tabId) { return (await sessionArea.get('active:' + tabId))['active:' + tabId] || ''; }
async function setActive(tabId, key) {
  await sessionArea.set({ ['active:' + tabId]: key });
  // an unsent popup draft follows the newer choice
  const d = (await chrome.storage.local.get('draft:' + tabId))['draft:' + tabId];
  if (d && d.template !== key) await chrome.storage.local.set({ ['draft:' + tabId]: { ...d, template: key, options: undefined } });
}
chrome.tabs.onRemoved.addListener(id => { sessionArea.remove('active:' + id).catch(() => {}); });

async function activeTemplate(tab, t) {
  const list = (t && t.templates) || [];
  const keys = new Set(list.map(x => x.key));
  const a = await getActive(tab.id);
  if (keys.has(a)) return a;
  return pickTemplate(list, t && t.default, tab.url);
}

async function notifyTab(tabId, text, kind) {
  try { await chrome.tabs.sendMessage(tabId, { type: 'ocl:toast', text, kind }); } catch (_) { /* page without content script */ }
}

function setBadge(tabId, ok) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: ok ? '#98971a' : '#cc241d' });
  chrome.action.setBadgeText({ tabId, text: ok ? '✓' : '!' });
  setTimeout(() => chrome.action.setBadgeText({ tabId, text: '' }), 4000);
}

// Template for a quick clip: forced mode > site rule > quick template > Emacs default
async function pickTemplate(list, def, url, forcedMode) {
  const s = await oclSettings();
  if (forcedMode) {
    const want = { article: 'full', selection: 'selection', bookmark: 'none' }[forcedMode];
    const t = list.find(x => !x.interactive && oclTemplateOptions(x).include_content === want);
    if (t) return t.key;
  }
  const m = oclMatchTemplate(url, s.siteRules, list);
  if (m) return m.key;
  return s.quickTemplate || def || (list[0] && list[0].key);
}

// forcedMode: article | selection | bookmark | highlights (overrides the content option)
// useActive: the tab's active template (leader keys) instead of a mode-matching one
async function quickClip(tab, forcedMode, useActive) {
  if (!tab || RESTRICTED.test(tab.url || '')) return { ok: false, error: 'This page cannot be clipped' };
  const s = await oclSettings();
  try {
    const t = await templates();
    const list = t.templates || [];
    const key = useActive ? await activeTemplate(tab, t) : await pickTemplate(list, t.ok && t.default, tab.url, forcedMode);
    if (!key) throw new Error(t.error || 'No templates from Emacs');
    const marks = oclHighlightMarks(s);
    const page = await extract(tab.id, { highlightMarks: marks });
    const tpl = list.find(x => x.key === key) || {};
    const options = oclTemplateOptions(tpl);
    if (forcedMode) options.include_content = { article: 'full', selection: 'selection', highlights: 'highlights' }[forcedMode] || 'none';
    else if (page.selection_html && options.include_content === 'full' && tpl.mode === 'selection') options.include_content = 'selection';
    if (!s.includeHighlights && forcedMode !== 'highlights') options.include_highlights = false;
    const body = buildClip(page, { template: key, tags: options.tags, options, highlightMarks: marks });
    await notifyTab(tab.id, `Clipping to Org with ${tpl.label || key}…`);
    const res = await clip(body);
    setBadge(tab.id, res.ok);
    await notifyTab(tab.id, res.ok ? `${res.notice ? res.notice + '. ' : ''}Clipped → ${res.file || 'Emacs'}${res.heading ? ' · ' + res.heading : ''}`
      : `Clip failed: ${res.error}`, res.ok ? 'ok' : 'err');
    return res;
  } catch (e) {
    setBadge(tab.id, false);
    await notifyTab(tab.id, 'Clip failed: ' + e.message, 'err');
    return { ok: false, error: e.message };
  }
}

// ---- leader actions (from the in-page overlay, content/highlighter.js) --------
async function leader(tab, action, arg) {
  const t = await templates();
  const list = t.templates || [];
  const find = (k) => list.find(x => x.key === k);
  switch (action) {
    case 'state': {
      const key = await activeTemplate(tab, t);
      return { ok: true, templates: list, active: key, state: t.state, error: t.error, text: oclTemplateToast(find(key)) };
    }
    case 'next_template': case 'prev_template': case 'set_template': {
      if (!list.length) return { ok: false, error: t.error || 'No templates from Emacs' };
      const cur = await activeTemplate(tab, t);
      const key = action === 'set_template' ? arg : oclRotate(list, cur, action === 'next_template' ? 1 : -1);
      if (!find(key)) return { ok: false, error: 'Unknown template ' + key };
      await setActive(tab.id, key);
      return { ok: true, active: key, text: oclTemplateToast(find(key)) + (t.stale ? '  (cached list: Emacs not answering)' : '') };
    }
    case 'pin_template': {
      const key = await activeTemplate(tab, t);
      let h = '';
      try { h = new URL(tab.url).hostname.replace(/^www\./, ''); } catch (_) { /* no host */ }
      if (!h || !key) return { ok: false, error: 'Nothing to pin here' };
      const st = await oclSettings();
      const rules = (st.siteRules || []).filter(r => r.pattern !== h);
      rules.unshift({ pattern: h, template: key });
      await oclSaveSettings({ siteRules: rules });
      return { ok: true, text: `Pinned ${find(key) ? find(key).label : key} to ${h}` };
    }
    case 'clip_full': return quickClip(tab, 'article', true);
    case 'clip_selection': return quickClip(tab, 'selection', true);
    case 'clip_link': return quickClip(tab, 'bookmark', true);
    case 'clip_highlights': return quickClip(tab, 'highlights', true);
    case 'clip': return quickClip(tab, null, true);
    case 'preview': {
      const key = await activeTemplate(tab, t);
      const tpl = find(key) || {};
      const s = await oclSettings();
      const marks = oclHighlightMarks(s);
      const page = await extract(tab.id, { highlightMarks: marks });
      const options = oclTemplateOptions(tpl);
      if (page.selection_html && options.include_content === 'full' && tpl.mode === 'selection') options.include_content = 'selection';
      let body;
      try { body = buildClip(page, { template: key, tags: options.tags, options, highlightMarks: marks }); } catch (e) { return { ok: false, error: e.message }; }
      const res = await oclFetch('/convert', { method: 'POST', body, timeoutMs: 15000 });
      if (!res.ok) return res;
      const p = res.payload || {};
      const parts = [`#+template: ${tpl.label || key} (${key})`, `#+target: ${oclTemplateTarget(tpl) || '?'}`, `* ${p.title || page.title}`, p.url ? `  ${p.url}` : ''];
      if (body.notice) parts.push('# ' + body.notice);
      if (p.selection) parts.push(p.selection);
      if (p.content) parts.push(p.content);
      if ((p.highlights || []).length) parts.push(p.highlights.map(h => `#+begin_quote\n${h.org}\n#+end_quote${h.note ? '\n- ' + h.note : ''}`).join('\n'));
      return { ok: true, text: parts.filter(Boolean).join('\n').slice(0, 30000) };
    }
    case 'reader_toggle': return toggleReader(tab);
    case 'options': chrome.runtime.openOptionsPage(); return { ok: true };
    case 'open_popup':
      if (chrome.action.openPopup) {
        try { await chrome.action.openPopup(); return { ok: true }; } catch (e) { return { ok: false, error: 'Use Alt+Shift+O to open the popup' }; }
      }
      return { ok: false, error: 'Use Alt+Shift+O to open the popup' };
    default: return { ok: false, error: 'unknown action ' + action };
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  const tab = await activeTab();
  if (!tab || RESTRICTED.test(tab.url || '')) return;
  if (command === 'quick_clip') return quickClip(tab);
  if (command === 'toggle_reader') return toggleReader(tab).catch(() => {});
  await ensureHighlighter(tab.id).catch(() => {});
  if (command === 'leader') chrome.tabs.sendMessage(tab.id, { type: 'ocl:leader' }).catch(() => {});
  if (command === 'toggle_highlighter') chrome.tabs.sendMessage(tab.id, { type: 'ocl:toggle' }).catch(() => {});
  if (command === 'highlight_selection') chrome.tabs.sendMessage(tab.id, { type: 'ocl:highlightSelection' }).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'ocl-page', title: 'Clip page to Org', contexts: ['page', 'link', 'image'] });
    chrome.contextMenus.create({ id: 'ocl-selection', title: 'Clip selection to Org', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ocl-hl', title: 'Highlight selection', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ocl-hl-note', title: 'Highlight selection with a note…', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ocl-bookmark', title: 'Bookmark page to Org', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'ocl-reader', title: 'Reader view on/off', contexts: ['page'] });
  });
  oclSettings().then(s => { if (!s.token) chrome.runtime.openOptionsPage(); });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || RESTRICTED.test(tab.url || '')) return;
  if (info.menuItemId === 'ocl-page') return quickClip(tab, 'article');
  if (info.menuItemId === 'ocl-selection') return quickClip(tab, 'selection');
  if (info.menuItemId === 'ocl-bookmark') return quickClip(tab, 'bookmark');
  if (info.menuItemId === 'ocl-reader') return toggleReader(tab).catch(() => {});
  await ensureHighlighter(tab.id).catch(() => {});
  chrome.tabs.sendMessage(tab.id, { type: 'ocl:highlightSelection', askNote: info.menuItemId === 'ocl-hl-note' }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg.type) {
      case 'templates': return templates(!!msg.force, msg.timeoutMs);
      case 'leader': {
        const tab = msg.tabId ? await chrome.tabs.get(msg.tabId) : sender.tab;
        if (!tab) return { ok: false, error: 'no tab' };
        return leader(tab, msg.action, msg.arg);
      }
      case 'reader:lib': {
        // the reader view asks for Readability.js only when it opens
        if (!sender.tab) return { ok: false, error: 'no tab' };
        const target = { tabId: sender.tab.id };
        if (typeof sender.frameId === 'number') target.frameIds = [sender.frameId];
        await chrome.scripting.executeScript({ target, files: ['lib/Readability.js'] });
        return { ok: true };
      }
      case 'reader': {
        const tab = msg.tabId ? await chrome.tabs.get(msg.tabId) : sender.tab;
        return toggleReader(tab, msg.on);
      }
      case 'getActive': return { ok: true, key: await getActive(msg.tabId) };
      case 'setActive': await setActive(msg.tabId, msg.key); return { ok: true };
      case 'extract': return { ok: true, page: await extract(msg.tabId, msg.opts || {}) };
      case 'clip': return clip(msg.clip);
      case 'convert': return oclFetch('/convert', { method: 'POST', body: msg.clip });
      case 'build': return { ok: true, clip: buildClip(msg.page, msg.opts) }; // throws -> {ok:false, error}
      case 'destinations': return oclFetch('/destinations', { timeoutMs: 20000 });
      case 'health': return oclFetch(msg.deep ? '/health?deep=1' : '/health', { timeoutMs: 5000 });
      default: return { ok: false, error: 'unknown message' };
    }
  })().then(reply, e => reply({ ok: false, error: e.message }));
  return true;
});
