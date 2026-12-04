// Org Web Clipper service worker: server calls, commands, context menus.
// Chrome loads common.js here; Firefox lists it before this file in background.scripts.
if (typeof OCL_DEFAULTS === 'undefined' && typeof importScripts === 'function') importScripts('common.js');
if (typeof oclQueueBoot === 'undefined' && typeof importScripts === 'function') importScripts('queue.js');
if (typeof oclLocalFetch === 'undefined' && typeof importScripts === 'function') importScripts('org-convert.js', 'local-templates.js', 'local.js');

const RESTRICTED = /^(chrome|edge|about|chrome-extension|moz-extension|view-source|devtools):/;

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function ensureHighlighter(tabId) {
  try {
    // ready only with the colour-key helper too: a tab injected without it (before 0.11.1) heals here
    const [r] = await chrome.scripting.executeScript({ target: { tabId },
      func: () => !!window.__orgClipperHL && typeof oclColorIndexFromEvent === 'function' });
    if (r && r.result) return;
  } catch (_) { /* fall through */ }
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/highlighter.css'] }).catch(() => {});
  // same order as the manifest's content scripts: the highlighter calls oclColorIndexFromEvent (color-key.js)
  await chrome.scripting.executeScript({ target: { tabId }, files: ['theme.js', 'content/color-key.js', 'content/highlighter.js'] });
}

// reader view: content/reader.js is a content script; pages opened before the
// extension was installed (or reloaded) get it here
async function ensureReader(tabId) {
  await ensureHighlighter(tabId);
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => !!window.__orgClipperReader });
    if (r && r.result) return;
  } catch (_) { /* fall through */ }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['theme.js', 'content/reader.js'] });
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
function buildClip(page, { template, title, tags, note, options, destination, inlineHighlights, highlightMarks, mode, fields }) {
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
      save_images: o.save_images === 'auto' ? o.include_content === 'full' : !!o.save_images,
    },
  };
  if (clip.options.save_images) clip.image_fallback = true;   // a 409 lets the browser fetch login-only images
  if (destination && (destination.type === 'file' || destination.type === 'directory')) clip.destination = destination;
  if (fields && typeof fields === 'object' && Object.keys(fields).length) clip.fields = { ...fields };   // template :fields answers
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

// Templates: always answer quickly. The last cached list lives in storage and is
// returned (flagged stale) whenever the server or Emacs cannot answer; a live
// empty answer (`ok: true`, `templates: []`) is authoritative and updates the cache.
// `state`: ok | busy | offline | error.
let templatesInflight = null;
// The cache keeps Emacs' full list; "Disable out-of-the-box templates" (0.11) is applied on every
// way out, so toggling it takes effect at once, online or not.
async function templates(force, timeoutMs = 6000) {
  const s = await oclSettings();
  const shown = (d) => oclFilterTemplates(d, s);
  const cached = await oclCacheGet('templates');
  if (cached && !force && Date.now() - cached.at < 30000 && cached.data.state === 'ok') return shown({ ...cached.data, age: Date.now() - cached.at });
  if (!templatesInflight) {
    templatesInflight = oclFetch('/templates', { timeoutMs }).finally(() => { templatesInflight = null; });
  }
  const data = await templatesInflight;
  if (data.ok && Array.isArray(data.templates) && (!data.cached || data.templates.length)) {   // a live empty list is an answer too
    const state = data.cached ? (data.emacs_state === 'busy' ? 'busy' : 'stale') : 'ok';
    const out = { ...data, state };
    if (!data.cached) await oclCacheSet('templates', out);
    return shown(out);
  }
  const state = data.emacs_state === 'busy' ? 'busy' : data.error === 'Server timed out' ? 'stale'
    : data.status ? 'error' : 'offline';
  if (cached) return shown({ ...cached.data, ok: true, stale: true, state, error: data.error, hint: data.hint, age: Date.now() - cached.at });
  return { ...data, ok: false, state };
}

// Every clip is written to the offline queue first and sent from there (queue.js), in order:
// if the server, Emacs or the network is down, the clip simply stays queued and is retried;
// if the worker dies mid-send the clip is still there.  Same clip_id on every attempt, so the
// receiver files it once.  Interactive templates (they open Emacs) and "queue off" go direct.
//   -> {ok:true, file, heading, ...}            filed
//   -> {ok:false, queued:true, count, text, error}   waiting in the queue
//   -> {ok:false, error, status}                refused / not queued
async function templateInfo(key) {
  const c = await oclCacheGet('templates');
  return ((c && c.data && c.data.templates) || []).find(t => t.key === key) || null;
}

async function clipDirect(body) {
  const res = await oclPostClip(oclFetch, body, 75000);
  if (res.ok) {
    await oclSaveSettings({ lastTemplate: body.template });
    if (body.notice) res.notice = body.notice;
  }
  return res;
}

async function clip(clipBody) {
  const s = await oclSettings();
  const body = { ...clipBody, clip_id: clipBody.clip_id || oclNewClipId() };
  const tpl = await templateInfo(body.template);
  if (s.queue === false || (tpl && tpl.interactive)) return clipDirect(body);
  const added = await oclQueueAdd(body, { settings: s, label: tpl && tpl.label });
  if (!added.ok) {            // cannot be stored: behave as before 0.5, and say why it was not queued
    const res = await clipDirect(body);
    if (!res.ok && oclRetryable(res)) res.error += ` (not queued: ${added.error})`;
    return res;
  }
  const run = await oclQueueProcess({ force: true, liveId: body.clip_id, until: body.clip_id });
  let res = run.results[body.clip_id] || oclQueueRecent.get(body.clip_id);
  if (res && res.ok) {
    await oclSaveSettings({ lastTemplate: body.template });
    if (body.notice) res = { ...res, notice: body.notice };
    return res;
  }
  if (res && !res.queued) return res;                // refused for good (not stored)
  const idx = await oclQueueIndex();
  const mine = idx.find(x => x.id === body.clip_id);
  if (!mine) return { ok: true, message: 'Filed by the queue' };   // a concurrent run sent it
  const why = (res && res.error) || mine.lastError || 'the server is not reachable';
  const n = oclQueueSummary(idx).pending;
  const note = [added.slimmed ? `the ${added.slimmed} was too big to keep: only title, link, note and highlights are queued` : '',
                added.dropped.length ? `${added.dropped.length} oldest queued clip${added.dropped.length > 1 ? 's were' : ' was'} dropped to make room` : ''].filter(Boolean).join('; ');
  return { ok: false, queued: true, id: body.clip_id, count: n, lastError: why, slimmed: added.slimmed, dropped: added.dropped.length,
    text: `Queued (${n} waiting): will retry when ${oclTargetName(s)} is reachable.${note ? ' Note: ' + note + '.' : ''}`,
    error: `Saved to the queue (${n} waiting), it will be filed when ${oclTargetName(s)} is reachable. ${why}${note ? ' (' + note + ')' : ''}` };
}

// clips the queue filed later, with nobody waiting for the answer
if (typeof oclQueueHooks !== 'undefined') oclQueueHooks.delivered = async (items) => {
  try {
    const tab = await activeTab();
    const first = items[0].res;
    const text = items.length === 1
      ? `Queued clip filed → ${first.file || 'Emacs'}${first.heading ? ' · ' + first.heading : ''}${oclImagesText(first.images) ? ' · ' + oclImagesText(first.images) : ''}`
      : `${items.length} queued clips filed`;
    if (tab && tab.id) { await notifyTab(tab.id, text, 'ok'); }
  } catch (_) { /* no tab */ }
};

// ---- active template per tab (leader rotation, popup choice) -------------------
const sessionArea = (chrome.storage.session && chrome.storage.session.get) ? chrome.storage.session : chrome.storage.local;
async function getActive(tabId) { return (await sessionArea.get('active:' + tabId))['active:' + tabId] || ''; }
async function setActive(tabId, key) {
  await sessionArea.set({ ['active:' + tabId]: key });
  // an unsent popup draft follows the newer choice
  const d = (await chrome.storage.local.get('draft:' + tabId))['draft:' + tabId];
  if (d && d.template !== key) await chrome.storage.local.set({ ['draft:' + tabId]: { ...d, template: key, options: undefined } });
}
chrome.tabs.onRemoved.addListener(id => { sessionArea.remove(['active:' + id, 'tags:' + id, 'fields:' + id]).catch(() => {}); });

// ---- per-tab ad-hoc tags (leader g / phone Tags). null = unset (use template defaults)
async function getTabTags(tabId) {
  const v = (await sessionArea.get('tags:' + tabId))['tags:' + tabId];
  return (v && v.set) ? (v.tags || []) : null;
}
async function setTabTags(tabId, tags, unset) {
  if (unset) await sessionArea.remove('tags:' + tabId);
  else await sessionArea.set({ ['tags:' + tabId]: { set: true, tags: oclMergeTags(tags) } });
}

// ---- per-tab template field answers (leader e). Used by the next leader clip, then cleared.
async function getTabFields(tabId) { return (await sessionArea.get('fields:' + tabId))['fields:' + tabId] || null; }
async function setTabFields(tabId, values) { await sessionArea.set({ ['fields:' + tabId]: values }); }
async function clearTabFields(tabId) { await sessionArea.remove('fields:' + tabId); }

// what the leader / phone overlay asks: the fields (defaults resolved for this page) and the starting values
function fieldsPrompt(tpl, page, values) {
  return { template: tpl.key, label: tpl.label || tpl.key,
    fields: oclFieldsOf(tpl).map(f => ({ ...f, default: oclFieldDefault(f, page) })), values };
}
async function pageForFieldDefaults(tab, tpl) {
  if (!oclFieldsOf(tpl).some(f => f.default_from)) return {};
  try { return await extract(tab.id, { highlightMarks: oclHighlightMarks(await oclSettings()) }); } catch (_) { return {}; }
}

let tagsInflight = null;
async function tagSuggestions(force, timeoutMs = 4000) {
  const cached = await oclCacheGet('tagSuggestions');
  if (cached && !force && Date.now() - cached.at < 60000) return { ...cached.data, age: Date.now() - cached.at };
  if (!tagsInflight) {
    tagsInflight = oclFetch('/tags', { timeoutMs }).finally(() => { tagsInflight = null; });
  }
  const data = await tagsInflight;
  if (data && data.ok && Array.isArray(data.tags)) {
    const out = { ok: true, local: !!data.local, tags: data.tags.map(String).filter(Boolean), cached: !!data.cached, stale: !!data.stale, state: data.cached ? (data.emacs_state === 'busy' ? 'busy' : 'stale') : 'ok' };
    if (!data.cached) await oclCacheSet('tagSuggestions', out);
    return out;
  }
  if (cached) return { ...cached.data, ok: true, stale: true, state: (data && data.emacs_state) === 'busy' ? 'busy' : 'offline', warning: data && data.error };
  return { ok: true, tags: [], stale: true, state: 'offline', warning: (data && data.error) || 'no suggestions' };
}

async function activeTemplate(tab, t) {
  const list = (t && t.templates) || [];
  if (t && t.ok && !list.length) return null;   // an answer with no templates: nothing to remember (0.11: all hidden)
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
  setTimeout(() => chrome.action.setBadgeText({ tabId, text: null }), 4000);   // null: back to the global text (queue count)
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
  const quick = s.quickTemplate && (!list.length || list.some(x => x.key === s.quickTemplate)) ? s.quickTemplate : '';   // 0.11: not a hidden one
  return quick || def || (list[0] && list[0].key) || s.lastTemplate;   // offline with no cached list: the last one used
}

// forcedMode: article | selection | bookmark | highlights (overrides the content option)
// useActive: the tab's active template (leader keys) instead of a mode-matching one
async function quickClip(tab, forcedMode, useActive, given) {
  if (!tab || RESTRICTED.test(tab.url || '')) return { ok: false, error: 'This page cannot be clipped' };
  const s = await oclSettings();
  try {
    const t = await templates();
    const list = t.templates || [];
    // an answer with no templates (0.11: all of them hidden) is final; remembered keys are only for "no list at all"
    if (t.ok && !list.length) throw new Error(t.hint || t.error || 'No templates from Emacs');
    const key = useActive ? await activeTemplate(tab, t) : await pickTemplate(list, t.ok && t.default, tab.url, forcedMode);
    if (!key) throw new Error(t.error || 'No templates from Emacs');
    const marks = oclHighlightMarks(s);
    const page = await extract(tab.id, { highlightMarks: marks });
    const tpl = list.find(x => x.key === key) || {};
    const options = oclTemplateOptions(tpl);
    if (forcedMode) options.include_content = { article: 'full', selection: 'selection', highlights: 'highlights' }[forcedMode] || 'none';
    else if (page.selection_html && options.include_content === 'full' && tpl.mode === 'selection') options.include_content = 'selection';
    if (!s.includeHighlights && forcedMode !== 'highlights') options.include_highlights = false;
    const pinned = useActive ? await getTabTags(tab.id) : null;
    const tags = pinned ? oclMergeTags(pinned) : (options.tags || []);
    // template fields: defaults (quick clip, context menu), what the leader collected, or ask first
    let fieldVals = null;
    if (oclFieldsOf(tpl).length) {
      const stored = useActive ? await getTabFields(tab.id) : null;
      const fv = oclFieldValues(tpl, given || (stored && oclCarryFields(stored, tpl)), page);
      if (fv.missing.length && !tpl.interactive) {
        if (useActive && !given) return { ok: false, needs_fields: true, ...fieldsPrompt(tpl, page, fv.values) };
        throw new Error(oclFieldsError(tpl, fv.missing));
      }
      fieldVals = fv.values;
    }
    const body = buildClip(page, { template: key, tags, options, highlightMarks: marks, fields: fieldVals });
    const fline = fieldVals ? oclFieldsLine(tpl, fieldVals) : '';
    await notifyTab(tab.id, `Clipping to Org with ${tpl.label || key}…${fline ? ' (' + fline + ')' : ''}`);
    const res = await clip(body);
    if (useActive && (res.ok || res.queued)) await clearTabFields(tab.id);
    if (!res.queued) setBadge(tab.id, res.ok);   // queued: the badge shows the queue count
    const imgs = oclImagesText(res.images);
    await notifyTab(tab.id, res.ok ? `${res.notice ? res.notice + '. ' : ''}Clipped → ${res.file || 'Emacs'}${res.heading ? ' · ' + res.heading : ''}${res.duplicate ? ' (already filed)' : ''}${imgs ? ' · ' + imgs : ''}`
      : res.queued ? res.text : `Clip failed: ${res.error}`, res.ok ? 'ok' : res.queued ? 'warn' : 'err');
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
  const emptyErr = () => (t.ok && !list.length) ? { ok: false, error: t.hint || t.error || 'No templates from Emacs' } : null;
  switch (action) {
    case 'state': {
      const key = await activeTemplate(tab, t);
      oclQueueProcess().catch(() => {});   // opening the menu is a good moment to retry what is due
      const q = oclQueueSummary(await oclQueueIndex());
      const pinned = await getTabTags(tab.id);
      const text = !list.length && t.ok ? (t.hint || 'No templates exposed in Emacs') : oclTemplateToast(find(key));
      return { ok: true, templates: list, active: key, state: t.state, error: t.error, hint: t.hint, text, queue: q, tags: pinned };
    }
    case 'capture_state': {       // the reader view's capture sheet (0.10)
      if (!list.length) return { ok: false, error: t.hint || t.error || 'No templates', templates: [] };
      const s = await oclSettings();
      let key = (await getActive(tab.id));
      if (!find(key)) { key = find(s.readerTemplate) ? s.readerTemplate : await activeTemplate(tab, t); await setActive(tab.id, key); }
      const out = { ok: true, templates: list.map(x => ({ key: x.key, label: x.label || x.key })), active: key, mode: oclMode(s), text: oclTemplateToast(find(key)) };
      if (oclIsLocal(s)) {
        const st = await oclLocalState(s);
        const stored = (await chrome.storage.local.get('local:folderName'))['local:folderName'] || '';
        const folderOk = !!stored && !oclIsAndroid() && st.fsa;
        out.dest = { kind: st.writer, folder: st.folder || stored, canFolder: folderOk || st.writer === 'folder', issue: st.issue || '', permission: st.permission,
          downloadsDir: st.downloadsDir, path: oclLocalDownloadsPath(st.downloadsDir), hint: oclLocalDownloadsHint(st.downloadsDir), android: oclIsAndroid() };
      } else out.dest = { kind: 'server', folder: '', canFolder: false, issue: '', hint: 'Clips go to Emacs through the receiver.' };
      return out;
    }
    case 'capture_template': {
      if (!find(arg)) return { ok: false, error: 'Unknown template ' + arg };
      await setActive(tab.id, arg);
      await oclSaveSettings({ readerTemplate: arg });
      return { ok: true, active: arg, text: oclTemplateToast(find(arg)) };
    }
    case 'capture_writer': {      // Downloads or the folder; remembered
      const s = await oclSettings();
      if (!oclIsLocal(s)) return { ok: false, error: 'The destination is set by Emacs in Server mode' };
      await oclSaveSettings({ localWriter: arg === 'downloads' ? 'downloads' : 'auto' });
      const st = await oclLocalState();
      return { ok: true, kind: st.writer, issue: st.issue || '', permission: st.permission, path: oclLocalDownloadsPath(st.downloadsDir), hint: oclLocalDownloadsHint(st.downloadsDir) };
    }
    case 'next_template': case 'prev_template': case 'set_template': {
      if (!list.length) return { ok: false, error: t.hint || t.error || 'No templates from Emacs' };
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
    case 'tags_state': {
      if (emptyErr()) return emptyErr();
      const key = await activeTemplate(tab, t);
      const defaults = oclTemplateOptions(find(key) || {}).tags || [];
      const pinned = await getTabTags(tab.id);
      const tags = pinned || defaults.slice();
      const sug = await tagSuggestions();
      return { ok: true, tags, defaults, pinned, suggestions: sug.tags || [], stale: !!sug.stale, text: oclTagsLine(tags) };
    }
    case 'tags_set': {
      const next = oclMergeTags(arg || []);
      await setTabTags(tab.id, next);
      return { ok: true, tags: next, text: oclTagsLine(next) };
    }
    case 'tags_clear': {
      if (emptyErr()) return emptyErr();
      await setTabTags(tab.id, [], true);
      const key = await activeTemplate(tab, t);
      const defaults = oclTemplateOptions(find(key) || {}).tags || [];
      return { ok: true, tags: defaults, cleared: true, text: 'Tags cleared (template defaults will still apply)' };
    }
    case 'queue_state': return oclQueueAction({ action: 'state' });
    case 'queue_retry_item': { const r = await oclQueueAction({ action: 'retry', id: arg }); return { ...r, text: oclQueueText(r) }; }
    case 'queue_retry': { const r = await oclQueueAction({ action: 'retry_all' }); return { ...r, text: oclQueueText(r) }; }
    case 'queue_discard': return oclQueueAction({ action: 'discard', id: arg });
    case 'fields_state': {
      if (emptyErr()) return emptyErr();
      const key = await activeTemplate(tab, t);
      const tpl = find(key) || {};
      if (!oclFieldsOf(tpl).length) return { ok: false, error: `Template “${tpl.label || key}” has no fields` };
      const page = await pageForFieldDefaults(tab, tpl);
      const stored = await getTabFields(tab.id);
      return { ok: true, ...fieldsPrompt(tpl, page, oclFieldValues(tpl, stored && oclCarryFields(stored, tpl), page).values) };
    }
    case 'fields_set': {
      if (emptyErr()) return emptyErr();
      const key = await activeTemplate(tab, t);
      const tpl = find(key) || {};
      const fv = oclFieldValues(tpl, arg && arg.values, await pageForFieldDefaults(tab, tpl));
      await setTabFields(tab.id, fv.values);
      return { ok: true, text: oclFieldsLine(tpl, fv.values) ? 'Fields: ' + oclFieldsLine(tpl, fv.values) : 'Fields set' };
    }
    case 'clip_full': return quickClip(tab, 'article', true, arg && arg.fields);
    case 'clip_selection': return quickClip(tab, 'selection', true, arg && arg.fields);
    case 'clip_link': return quickClip(tab, 'bookmark', true, arg && arg.fields);
    case 'clip_highlights': return quickClip(tab, 'highlights', true, arg && arg.fields);
    case 'clip': return quickClip(tab, null, true, arg && arg.fields);
    case 'share_text': {          // 0.10.1: the clip as Org text for the share sheet, nothing is filed
      if (emptyErr()) return emptyErr();
      const key = await activeTemplate(tab, t);
      const tpl = find(key) || {};
      const s = await oclSettings();
      const marks = oclHighlightMarks(s);
      const page = await extract(tab.id, { highlightMarks: marks });
      const options = oclTemplateOptions(tpl);
      if (page.selection_html && options.include_content === 'full' && tpl.mode === 'selection') options.include_content = 'selection';
      let body;
      try {
        const pinned = await getTabTags(tab.id);
        const stored = await getTabFields(tab.id);
        const fv = oclFieldValues(tpl, stored && oclCarryFields(stored, tpl), page);
        body = buildClip(page, { template: key, tags: pinned || options.tags || [], options: { ...options, save_images: false }, highlightMarks: marks,
          fields: oclFieldsOf(tpl).length ? fv.values : null });
      } catch (e) { return { ok: false, error: e.message }; }
      const res = await oclFetch('/convert', { method: 'POST', body, timeoutMs: 15000 });
      if (!res.ok) return res;
      const p = res.payload || {};
      let org = res.entry;
      if (!org) {                  // Server mode: the receiver converts, Emacs files: compose what it would receive
        const parts = [`* ${p.title || page.title}`];
        if (p.selection) parts.push(p.selection);
        if (p.content) parts.push(p.content);
        if ((p.highlights || []).length) parts.push(p.highlights.map(h => `#+begin_quote\n${h.org}\n#+end_quote${h.note ? '\n- ' + h.note : ''}`).join('\n'));
        org = parts.join('\n');
      }
      return { ok: true, ...oclShareText({ url: page.url || tab.url, title: p.title || page.title, org }), template: key };
    }
    case 'preview': {
      if (emptyErr()) return emptyErr();
      const key = await activeTemplate(tab, t);
      const tpl = find(key) || {};
      const s = await oclSettings();
      const marks = oclHighlightMarks(s);
      const page = await extract(tab.id, { highlightMarks: marks });
      const options = oclTemplateOptions(tpl);
      if (page.selection_html && options.include_content === 'full' && tpl.mode === 'selection') options.include_content = 'selection';
      let body, fv = { values: {}, missing: [] };
      try {
        const pinned = await getTabTags(tab.id);
        const stored = await getTabFields(tab.id);
        fv = oclFieldValues(tpl, stored && oclCarryFields(stored, tpl), page);
        body = buildClip(page, { template: key, tags: pinned || options.tags || [], options, highlightMarks: marks,
          fields: oclFieldsOf(tpl).length ? fv.values : null });
      } catch (e) { return { ok: false, error: e.message }; }
      const res = await oclFetch('/convert', { method: 'POST', body, timeoutMs: 15000 });
      if (!res.ok) return res;
      const p = res.payload || {};
      const parts = [`#+template: ${tpl.label || key} (${key})`, `#+target: ${oclTemplateTarget(tpl) || '?'}`, `* ${p.title || page.title}`, p.url ? `  ${p.url}` : ''];
      if (body.notice) parts.push('# ' + body.notice);
      if (body.options.save_images && (p.image_candidates || []).length) parts.push(`# images: ${p.image_candidates.length} will be saved locally when clipped`);
      if (oclFieldsOf(tpl).length) parts.push(`#+fields: ${oclFieldsLine(tpl, fv.values) || '(none)'}${fv.missing.length ? '   ← needs: ' + fv.missing.map(f => f.label).join(', ') : ''}`);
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

// "Always show the floating reader button": pages that were open before the extension was installed, updated or
// reloaded have no content script (the browser only injects into pages that load afterwards), and a tab that is
// already open gets the setting live, but only if the script is there. Inject it into open tabs.
async function oclInjectReaderEverywhere() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] }).catch(() => []);
  for (const t of tabs) { if (t.id != null && !t.discarded) await ensureReader(t.id).catch(() => {}); }
}
chrome.storage.onChanged.addListener((ch) => {
  const nv = ch.settings && ch.settings.newValue, ov = ch.settings && ch.settings.oldValue;
  if (nv && nv.reader && nv.reader.fab === 'on' && !(ov && ov.reader && ov.reader.fab === 'on')) oclInjectReaderEverywhere().catch(() => {});
});

chrome.runtime.onInstalled.addListener((details) => {
  oclSettings().then(s => { if (s.reader && s.reader.fab === 'on') oclInjectReaderEverywhere(); }).catch(() => {});
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'ocl-page', title: 'Clip page to Org', contexts: ['page', 'link', 'image'] });
    chrome.contextMenus.create({ id: 'ocl-selection', title: 'Clip selection to Org', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ocl-hl', title: 'Highlight selection', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ocl-hl-note', title: 'Highlight selection with a note…', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ocl-bookmark', title: 'Bookmark page to Org', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'ocl-reader', title: 'Reader view on/off', contexts: ['page'] });
  });
  oclOnInstalled(details).catch(() => {});
});

// 0.9: a new install starts with the first-run page (Local or Server); an update keeps a
// configured receiver in Server mode (oclMode also reads a pre-0.9 token as Server)
async function oclOnInstalled(details) {
  const onboarding = () => chrome.tabs.create({ url: chrome.runtime.getURL('onboarding/onboarding.html') });
  const got = (await chrome.storage.local.get('settings')).settings;
  if (details && details.reason === 'install') {
    if (!got || !got.mode) {
      if (oclIsAndroid()) await oclSaveSettings({ mode: 'local', localWriter: 'downloads' });   // 0.10: Android defaults to Downloads, no folder prompt
      onboarding();
    }
    return;
  }
  if (details && details.reason === 'update' && got && !got.mode) {
    const cached = (await chrome.storage.local.get('templates')).templates;
    if (got.token || cached) await oclSaveSettings({ mode: 'server' });
    else onboarding();
  }
}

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
      case 'options': {        // 0.10.1: the reader sheet's "change in Options" (content scripts cannot open it themselves)
        const hash = String(msg.hash || '').replace(/[^A-Za-z0-9_-]/g, '');
        await chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html') + (hash ? '#' + hash : '') });
        return { ok: true };
      }
      case 'getActive': return { ok: true, key: await getActive(msg.tabId) };
      case 'setActive': await setActive(msg.tabId, msg.key); return { ok: true };
      case 'extract': return { ok: true, page: await extract(msg.tabId, msg.opts || {}) };
      case 'clip': return clip(msg.clip);
      case 'queue': return oclQueueAction(msg);
      case 'convert': return oclFetch('/convert', { method: 'POST', body: msg.clip });
      case 'build': return { ok: true, clip: buildClip(msg.page, msg.opts) }; // throws -> {ok:false, error}
      case 'destinations': return oclFetch('/destinations', { timeoutMs: 20000 });
      case 'health': return oclFetch(msg.deep ? '/health?deep=1' : '/health', { timeoutMs: 5000 });
      case 'tags': return tagSuggestions(!!msg.force, msg.timeoutMs);
      case 'getTabTags': return { ok: true, tags: await getTabTags(msg.tabId) };
      case 'local:state': return { ok: true, mode: oclMode(await oclSettings()), ...(await oclLocalState()) };
      default: return { ok: false, error: 'unknown message' };
    }
  })().then(reply, e => reply({ ok: false, error: e.message }));
  return true;
});

if (typeof oclQueueBoot === 'function') oclQueueBoot();   // badge, alarms, and send what is due (every worker start)
