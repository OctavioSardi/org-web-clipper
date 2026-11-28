// Offline clip queue (0.5): a clip that cannot be filed right now (server, Emacs
// or the VPS unreachable, Emacs busy) waits in chrome.storage.local and is
// re-sent, in order, with backoff.  Every clip carries a clip_id; the receiver
// and Emacs file a given id once, so a retry after a lost response is a no-op.
//
// Loaded after common.js: by importScripts in the Chrome service worker, before
// background.js in the Firefox background scripts, and by the unit tests.
//
// Storage (never touches the hl:<url> highlights or other keys):
//   queue:index      [{id, createdAt, title, url, domain, template, label, kind, size,
//                      slimmed, attempts, nextAt, lastAt, lastError, state}]  (no page bodies)
//   queue:item:<id>  {id, clip}      the JSON body that is POSTed to /clip
//   queue:status     {sending: id|null, at}
// state: 'pending' (will be retried) | 'failed' (the receiver refused it for good; waits for
// the user: retry or discard).

var OCL_Q = {
  INDEX: 'queue:index', ITEM: 'queue:item:', STATUS: 'queue:status', ALARM: 'ocl-queue',
  BACKOFF_MS: [5000, 15000, 60000, 300000, 900000],   // after the 1st, 2nd, ... failed attempt; the last repeats
  MAX_ITEMS: 50, MAX_MB: 6, QUOTA_BYTES: 10485760,     // storage.local is 10 MB in Chrome; keep room for highlights
  SEND_TIMEOUT_MS: 75000, PROBE_TIMEOUT_MS: 5000,
};
var oclQueueClock = { now: () => Date.now() };
var oclQueueHooks = { changed: null, delivered: null };
var oclQueueRecent = new Map();   // clip_id -> last result, for the caller of a clip that a concurrent run sent
var oclQueueProc = null, oclQueueTimer = null, oclQueueChain = Promise.resolve();

// ---- pure helpers -------------------------------------------------------------
function oclNewClipId() {
  try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID(); } catch (_) { /* fall through */ }
  let s = '';
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

function oclByteLength(s) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  return unescape(encodeURIComponent(s)).length;
}

// A failed POST is worth retrying when there was no HTTP answer at all (network, timeout) or the
// receiver said "try later" (Emacs busy / not running, proxy errors).  422 (Emacs refused the clip),
// 400, 500 (conversion failed) and 401/403 (token) are not transient.
function oclRetryable(res) {
  if (!res || res.ok || res.config) return false;   // config: no server URL set, not a network problem
  if (!res.status) return true;
  return [408, 425, 429, 502, 503, 504].includes(res.status);
}
function oclAuthError(res) { return !!res && !res.ok && (res.status === 401 || res.status === 403); }

function oclBackoffMs(attempts) {
  const b = OCL_Q.BACKOFF_MS;
  return b[Math.max(0, Math.min(attempts - 1, b.length - 1))];
}

function oclQueueKind(clip) {
  const ic = clip && clip.options && clip.options.include_content;
  if (ic === 'full') return 'full page';
  if (ic === 'selection') return 'selection';
  return (clip && clip.highlights && clip.highlights.length) ? 'highlights' : 'link';
}

function oclQueueLimits(settings) {
  const n = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) && v > 0 ? Math.max(lo, Math.min(hi, v)) : d; };
  return {
    maxItems: Math.round(n(settings && settings.queueMaxItems, 1, 500, OCL_Q.MAX_ITEMS)),
    maxBytes: Math.round(n(settings && settings.queueMaxMB, 0.5, 8, OCL_Q.MAX_MB) * 1048576),
    dropOldest: !!settings && settings.queueOverflow === 'drop-oldest',
  };
}

function oclQueueSummary(idx) {
  const failed = idx.filter(x => x.state === 'failed').length;
  return { total: idx.length, pending: idx.length - failed, failed, bytes: idx.reduce((a, x) => a + (x.size || 0), 0) };
}

// ---- storage ------------------------------------------------------------------
async function oclQueueIndex() {
  const g = await chrome.storage.local.get(OCL_Q.INDEX);
  return Array.isArray(g[OCL_Q.INDEX]) ? g[OCL_Q.INDEX] : [];
}
async function oclQueueSetIndex(idx) {
  await chrome.storage.local.set({ [OCL_Q.INDEX]: idx });
  if (oclQueueHooks.changed) { try { oclQueueHooks.changed(idx); } catch (_) { /* UI only */ } }
}
async function oclQueueLoadClip(id) {
  const g = await chrome.storage.local.get(OCL_Q.ITEM + id);
  const it = g[OCL_Q.ITEM + id];
  return it && it.clip ? it.clip : null;
}
// serialize read-modify-write of the index (the service worker is the only writer)
function oclQueueLocked(fn) {
  const run = oclQueueChain.then(fn, fn);
  oclQueueChain = run.catch(() => {});
  return run;
}
async function oclQueueSetStatus(id) {
  try { await chrome.storage.local.set({ [OCL_Q.STATUS]: { sending: id, at: oclQueueClock.now() } }); } catch (_) { /* UI only */ }
}

async function oclQueueBytesInUse() {
  try {
    if (chrome.storage.local.getBytesInUse) return await chrome.storage.local.getBytesInUse(null);
  } catch (_) { /* not supported (Firefox) */ }
  return 0;
}

// Add a clip.  Returns {ok, item, slimmed, dropped} or {ok:false, error, reason}.
// Too big?  First drop the page body (title, url, note, highlights stay), then the selection;
// still too big or too many: refuse (default) or drop the oldest, as set in the options.
async function oclQueueAdd(clip, { settings, label } = {}) {
  const lim = oclQueueLimits(settings);
  const id = clip.clip_id;
  const meta = (body, slimmed, size) => ({
    id, createdAt: oclQueueClock.now(), title: String(body.title || body.url || '(untitled)').slice(0, 200),
    url: String(body.url || '').slice(0, 500), domain: body.domain || '', template: body.template,
    label: label || body.template, kind: oclQueueKind(body), size, slimmed: slimmed || '',
    attempts: 0, nextAt: oclQueueClock.now(), lastAt: 0, lastError: '', state: 'pending',
  });
  return oclQueueLocked(async () => {
    let idx = await oclQueueIndex();
    if (idx.some(x => x.id === id)) return { ok: true, item: idx.find(x => x.id === id), slimmed: '', dropped: [], existing: true };
    const used = await oclQueueBytesInUse();
    const room = () => Math.min(lim.maxBytes, Math.floor(OCL_Q.QUOTA_BYTES * 0.92) - Math.max(0, used - idx.reduce((a, x) => a + (x.size || 0), 0)));
    const sizeOf = (c) => oclByteLength(JSON.stringify({ id, clip: c }));
    const fits = (sz, list) => list.length < lim.maxItems && list.reduce((a, x) => a + (x.size || 0), 0) + sz <= room();
    let body = clip, slimmed = '', size = sizeOf(body);
    if (!fits(size, idx) && (body.content_html || body.selection_html)) {
      if (body.content_html) { body = { ...clip, content_html: '' }; slimmed = 'page body'; size = sizeOf(body); }
      if (size > room() && body.selection_html) { body = { ...body, selection_html: '' }; slimmed = 'page body and selection'; size = sizeOf(body); }
    }
    const dropped = [];
    if (!fits(size, idx)) {
      if (lim.dropOldest && size <= room()) {
        idx = idx.slice();
        while (idx.length && !fits(size, idx)) dropped.push(idx.shift().id);
      }
      if (!fits(size, idx)) {
        const s = oclQueueSummary(idx);
        const why = idx.length >= lim.maxItems ? `${idx.length} clips are waiting (limit ${lim.maxItems})`
          : `the queue holds ${(s.bytes / 1048576).toFixed(1)} MB (limit ${(room() / 1048576).toFixed(1)} MB)`;
        return { ok: false, reason: 'full', error: `The offline queue is full: ${why}. Retry or discard queued clips in the popup, or raise the limit in Options.` };
      }
    }
    try {
      await chrome.storage.local.set({ [OCL_Q.ITEM + id]: { id, clip: body } });
      const item = meta(body, slimmed, size);
      if (dropped.length) await chrome.storage.local.remove(dropped.map(d => OCL_Q.ITEM + d));
      await oclQueueSetIndex(idx.concat([item]));
      return { ok: true, item, slimmed, dropped };
    } catch (e) {
      try { await chrome.storage.local.remove(OCL_Q.ITEM + id); } catch (_) { /* nothing to clean */ }
      return { ok: false, reason: 'storage', error: 'Could not save the clip for later: ' + (e && e.message || e) };
    }
  });
}

function oclQueueUpdate(id, patch) {
  return oclQueueLocked(async () => {
    const idx = await oclQueueIndex();
    const i = idx.findIndex(x => x.id === id);
    if (i < 0) return null;
    idx[i] = { ...idx[i], ...patch };
    await oclQueueSetIndex(idx);
    return idx[i];
  });
}

function oclQueueRemove(ids) {
  ids = Array.isArray(ids) ? ids : [ids];
  return oclQueueLocked(async () => {
    const idx = await oclQueueIndex();
    await oclQueueSetIndex(idx.filter(x => !ids.includes(x.id)));
    await chrome.storage.local.remove(ids.map(i => OCL_Q.ITEM + i));
    return true;
  });
}

function oclQueueClear() {
  return oclQueueLocked(async () => {
    const idx = await oclQueueIndex();
    await oclQueueSetIndex([]);
    await chrome.storage.local.remove(idx.map(x => OCL_Q.ITEM + x.id));
    return idx.length;
  });
}

// failed items go back to pending (Retry all)
function oclQueueResetFailed() {
  return oclQueueLocked(async () => {
    const idx = await oclQueueIndex();
    let n = 0;
    for (const x of idx) if (x.state === 'failed') { x.state = 'pending'; x.nextAt = oclQueueClock.now(); n++; }
    if (n) await oclQueueSetIndex(idx);
    return n;
  });
}

// ---- sending ------------------------------------------------------------------
// One run at a time, strictly in order: the first non-failed item is sent first, and a
// transient failure stops the run (later clips would fail too and must not jump the line).
// Failed (refused) items are skipped, they do not block the others.
//   force   ignore the backoff clock ("Retry now", a new clip, the browser coming online)
//   only    send just this id (per-item Retry)
//   liveId  the clip the user just made: no health probe; a refusal is returned, not queued
//   until   stop after this id was handled
function oclQueueProcess(opts = {}) {
  if (oclQueueProc) return oclQueueProc.then(() => oclQueueProcess(opts));
  const p = oclQueueRun(opts).finally(() => { if (oclQueueProc === p) oclQueueProc = null; });
  oclQueueProc = p;
  return p;
}

// oclFetch throws only when no server URL is set
function oclSend(path, opts) {
  return oclFetch(path, opts).catch(e => ({ ok: false, config: true, error: (e && e.message) || String(e) }));
}

async function oclQueueProbe() {
  const h = await oclSend('/health?deep=1', { timeoutMs: OCL_Q.PROBE_TIMEOUT_MS });
  if (h.config) return h;
  if (!h.ok) return { ok: false, status: h.status, error: h.error || 'Server not reachable' };
  if (h.emacs_state === 'busy' || h.emacs_state === 'down') {
    return { ok: false, status: 503, emacs_state: h.emacs_state,
      error: h.hint || (h.emacs_state === 'busy' ? 'Emacs is busy (a prompt is open?)' : 'Emacs server not reachable') };
  }
  return null;
}

async function oclQueueRun({ force = false, only = null, liveId = null, until = null } = {}) {
  const out = { delivered: [], refused: [], results: {}, stopped: '' };
  const tried = new Set();
  let healthy = false, sent = false;
  try {
    for (;;) {
      const idx = await oclQueueIndex();
      const cand = only ? idx.find(x => x.id === only && !tried.has(x.id)) : idx.find(x => x.state !== 'failed' && !tried.has(x.id));
      if (!cand) break;
      if (!force && !only && cand.nextAt > oclQueueClock.now()) { out.stopped = 'not due'; break; }
      tried.add(cand.id);
      sent = true;
      await oclQueueSetStatus(cand.id);
      const live = cand.id === liveId;
      let res = (!live && !healthy) ? await oclQueueProbe() : null;
      if (!res) {
        const clip = await oclQueueLoadClip(cand.id);
        if (!clip) { await oclQueueRemove(cand.id); continue; }   // orphan index entry
        res = await oclPostClip(oclSend, clip, OCL_Q.SEND_TIMEOUT_MS);
      }
      if (res.ok) {
        healthy = true;
        await oclQueueRemove(cand.id);
        out.delivered.push({ item: cand, res, live });
        out.results[cand.id] = res;
        oclQueueRecent.set(cand.id, res);
      } else if (oclRetryable(res)) {
        const attempts = (cand.attempts || 0) + 1;
        await oclQueueUpdate(cand.id, { attempts, lastAt: oclQueueClock.now(), lastError: res.error || 'failed',
          nextAt: oclQueueClock.now() + oclBackoffMs(attempts) });
        out.results[cand.id] = { ...res, queued: true };
        out.stopped = 'transient';
        break;
      } else {
        const error = res.error || `HTTP ${res.status}`;
        if (live) { await oclQueueRemove(cand.id); }
        else await oclQueueUpdate(cand.id, { state: 'failed', attempts: (cand.attempts || 0) + 1, lastAt: oclQueueClock.now(), lastError: error });
        out.refused.push({ item: cand, res, live });
        out.results[cand.id] = res;
        oclQueueRecent.set(cand.id, res);
        if (oclAuthError(res)) { out.stopped = 'auth'; break; }
      }
      if ((until && cand.id === until) || only) break;
    }
  } finally {
    if (sent) await oclQueueSetStatus(null);
    while (oclQueueRecent.size > 30) oclQueueRecent.delete(oclQueueRecent.keys().next().value);
    oclQueueSchedule().catch(() => {});
  }
  const later = out.delivered.filter(d => !d.live);
  if (later.length && oclQueueHooks.delivered) { try { oclQueueHooks.delivered(later, out); } catch (_) { /* UI only */ } }
  return out;
}

// ---- timers -------------------------------------------------------------------
// setTimeout while the worker lives, plus an alarm that wakes it (never relied on alone:
// Firefox for Android may unload the background page, so every start / popup / page
// visit also kicks the queue).
async function oclQueueSchedule() {
  const idx = await oclQueueIndex();
  const head = idx.find(x => x.state !== 'failed');
  clearTimeout(oclQueueTimer);
  oclQueueTimer = null;
  if (!head) {
    try { if (chrome.alarms) await chrome.alarms.clear(OCL_Q.ALARM); } catch (_) { /* no alarms */ }
    return null;
  }
  const now = oclQueueClock.now();
  const delay = Math.max(0, head.nextAt - now);
  oclQueueTimer = setTimeout(() => { oclQueueProcess().catch(() => {}); }, Math.min(delay, 2147483000));
  try { if (chrome.alarms) chrome.alarms.create(OCL_Q.ALARM, { when: Math.max(head.nextAt, now + 1000) }); } catch (_) { /* no alarms */ }
  return head.nextAt;
}

// ---- badge --------------------------------------------------------------------
function oclQueueBadge(idx) {
  const a = chrome.action;
  if (!a || !a.setBadgeText) return;
  const s = oclQueueSummary(idx);
  try {
    a.setBadgeText({ text: s.total ? (s.total > 99 ? '99+' : String(s.total)) : '' });
    if (s.total) {
      a.setBadgeBackgroundColor({ color: s.failed ? '#cc241d' : '#d79921' });
      if (a.setBadgeTextColor) a.setBadgeTextColor({ color: '#1d2021' });
    }
    if (a.setTitle) {
      a.setTitle({ title: s.total ? `Org Web Clipper: ${s.pending} clip${s.pending === 1 ? '' : 's'} waiting to be filed${s.failed ? `, ${s.failed} refused` : ''}` : 'Org Web Clipper' });
    }
  } catch (_) { /* badge is cosmetic */ }
}

// ---- messages from the popup / content scripts ----------------------------------
async function oclQueueAction(msg) {
  const act = msg.action;
  let ran = null;
  if (act === 'retry' && msg.id) {
    await oclQueueUpdate(msg.id, { state: 'pending', nextAt: oclQueueClock.now() });
    ran = await oclQueueProcess({ only: msg.id });
  } else if (act === 'retry_all') {
    await oclQueueResetFailed();
    ran = await oclQueueProcess({ force: true });
  } else if (act === 'discard' && msg.id) {
    await oclQueueRemove(msg.id);
    await oclQueueSchedule();
  } else if (act === 'discard_all') {
    await oclQueueClear();
    await oclQueueSchedule();
  } else if (act === 'kick') {
    oclQueueProcess().catch(() => {});   // due items only; answer now
  } else if (act === 'flush') {
    oclQueueProcess({ force: true }).catch(() => {});   // everything waiting, now (the folder was just reconnected); answer now
  } else if (act !== 'state') {
    return { ok: false, error: 'unknown queue action' };
  }
  const idx = await oclQueueIndex();
  const out = { ok: true, items: idx, ...oclQueueSummary(idx) };
  if (ran) {
    out.delivered = ran.delivered.length;
    out.refused = ran.refused.length;
    const firstFail = Object.values(ran.results).find(r => !r.ok);
    if (firstFail) out.error = firstFail.error;
  }
  return out;
}

function oclQueueBoot() {
  oclQueueHooks.changed = oclQueueBadge;
  try {
    if (chrome.alarms && chrome.alarms.onAlarm) chrome.alarms.onAlarm.addListener((a) => { if (a && a.name === OCL_Q.ALARM) oclQueueProcess().catch(() => {}); });
  } catch (_) { /* no alarms */ }
  try {
    if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(() => { oclQueueProcess().catch(() => {}); });
  } catch (_) { /* fine */ }
  // the network is back: retry now, whatever the backoff says
  try {
    if (typeof self !== 'undefined' && self && self.addEventListener) self.addEventListener('online', () => { oclQueueProcess({ force: true }).catch(() => {}); });
  } catch (_) { /* fine */ }
  oclQueueIndex().then(idx => { oclQueueBadge(idx); return oclQueueProcess(); }).catch(() => {});
}
