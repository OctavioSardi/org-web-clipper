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
function buildClip(page, { template, title, tags, note, options, destination, inlineHighlights, mode }) {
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
    inline_highlights: !!inlineHighlights,
    options: {
      include_content: o.include_content, include_highlights: !!o.include_highlights,
      include_colors: !!o.include_colors, color_as_tags: !!o.color_as_tags,
      highlight_style: o.highlight_style,
    },
  };
  if (destination && (destination.type === 'file' || destination.type === 'directory')) clip.destination = destination;
  if (o.include_content === 'full') clip.content_html = page.content_html;
  if (o.include_content === 'selection') {
    clip.selection_html = page.selection_html;
    clip.selection_text = page.selection_text;
    if (!page.selection_html) clip.content_html = page.content_html; // nothing selected: fall back
  }
  return clip;
}

async function templates(force) {
  const cached = (await chrome.storage.local.get('templates')).templates;
  if (cached && !force && Date.now() - cached.at < 30000) return cached.data;
  const data = await oclFetch('/templates', { timeoutMs: 20000 });
  if (data.ok) await chrome.storage.local.set({ templates: { at: Date.now(), data } });
  else if (cached) return { ...cached.data, stale: true, error: data.error };
  return data;
}

async function clip(clipBody) {
  const res = await oclFetch('/clip', { method: 'POST', body: clipBody, timeoutMs: 90000 });
  if (res.ok) await oclSaveSettings({ lastTemplate: clipBody.template });
  return res;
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

async function quickClip(tab, forcedMode) {
  if (!tab || RESTRICTED.test(tab.url || '')) return;
  const s = await oclSettings();
  try {
    const t = await templates();
    const list = t.templates || [];
    const key = await pickTemplate(list, t.ok && t.default, tab.url, forcedMode);
    if (!key) throw new Error(t.error || 'No templates from Emacs');
    const page = await extract(tab.id, { inlineHighlights: s.inlineHighlights });
    const tpl = list.find(x => x.key === key) || {};
    const options = oclTemplateOptions(tpl);
    if (forcedMode) options.include_content = { article: 'full', selection: 'selection' }[forcedMode] || 'none';
    else if (page.selection_html && options.include_content === 'full' && tpl.mode === 'selection') options.include_content = 'selection';
    if (!s.includeHighlights) options.include_highlights = false;
    await notifyTab(tab.id, 'Clipping to Org…');
    const res = await clip(buildClip(page, { template: key, tags: options.tags, options, inlineHighlights: s.inlineHighlights }));
    setBadge(tab.id, res.ok);
    await notifyTab(tab.id, res.ok ? `Clipped → ${res.file || 'Emacs'}${res.heading ? ' · ' + res.heading : ''}` : `Clip failed: ${res.error}`, res.ok ? 'ok' : 'err');
  } catch (e) {
    setBadge(tab.id, false);
    await notifyTab(tab.id, 'Clip failed: ' + e.message, 'err');
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  const tab = await activeTab();
  if (!tab || RESTRICTED.test(tab.url || '')) return;
  if (command === 'quick_clip') return quickClip(tab);
  await ensureHighlighter(tab.id).catch(() => {});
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
  });
  oclSettings().then(s => { if (!s.token) chrome.runtime.openOptionsPage(); });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || RESTRICTED.test(tab.url || '')) return;
  if (info.menuItemId === 'ocl-page') return quickClip(tab, 'article');
  if (info.menuItemId === 'ocl-selection') return quickClip(tab, 'selection');
  if (info.menuItemId === 'ocl-bookmark') return quickClip(tab, 'bookmark');
  await ensureHighlighter(tab.id).catch(() => {});
  chrome.tabs.sendMessage(tab.id, { type: 'ocl:highlightSelection', askNote: info.menuItemId === 'ocl-hl-note' }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    switch (msg.type) {
      case 'templates': return templates(!!msg.force);
      case 'extract': return { ok: true, page: await extract(msg.tabId, msg.opts || {}) };
      case 'clip': return clip(msg.clip);
      case 'convert': return oclFetch('/convert', { method: 'POST', body: msg.clip });
      case 'build': return { ok: true, clip: buildClip(msg.page, msg.opts) };
      case 'destinations': return oclFetch('/destinations', { timeoutMs: 20000 });
      case 'health': return oclFetch('/health', { timeoutMs: 5000 });
      default: return { ok: false, error: 'unknown message' };
    }
  })().then(reply, e => reply({ ok: false, error: e.message }));
  return true;
});
