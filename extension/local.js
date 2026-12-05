// Local mode (0.9): the extension files clips itself, no receiver, no Emacs.
//
// oclFetch (common.js) sends every receiver call here when settings.mode is 'local', and
// this answers the same paths with the same JSON shapes as server/org_clipper_server.py:
//   GET  /health  /templates  /tags  /destinations      POST /clip  /convert
// so the popup, leader, phone toolbar, reader view and offline queue need no second path.
//
// Writing files:
//   folder     File System Access API (Chromium, desktop and Android 132+): a folder the user
//              picked once; its handle lives in IndexedDB.
//              A grant from showDirectoryPicker lasts only while an extension page (the popup,
//              Options, onboarding) stays open — the MV3 service worker does not count as a tab.
//              Chrome 122+ (desktop) offers "Allow on every visit" when requestPermission() is
//              called on a stored handle after that session grant has lapsed; we do that from the
//              popup (opening it or tapping Clip / Reconnect is a user gesture). Android never
//              keeps the grant after a restart: one tap per session is the platform minimum.
//   downloads  chrome.downloads into Downloads/<subfolder>/, one file per clip (Firefox, or no folder).
//
// Loaded after common.js, org-convert.js and local-templates.js (service worker, Firefox
// background, options/onboarding pages).
var OCL_LOCAL = {
  VERSION: '0.11.2',
  TEMPLATES: 'local:templates', LEDGER: 'local:ledger', RECENT_TAGS: 'local:recentTags', TAG_CACHE: 'local:tagCache', FOLDER_NAME: 'local:folderName', FOLDER_ISSUE: 'local:folderIssue',
  LEDGER_MAX: 500, DB: 'org-clipper-local', STORE: 'handles', ROOT: 'root',
  SCAN_FILES: 300, SCAN_BYTES: 2 * 1024 * 1024,
};

// ---- IndexedDB: the picked folder's handle ----------------------------------------------
function oclLocalDb() {
  return new Promise((res, rej) => {
    if (typeof indexedDB === 'undefined') { rej(new Error('IndexedDB is not available')); return; }
    const r = indexedDB.open(OCL_LOCAL.DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(OCL_LOCAL.STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function oclLocalIdb(mode, fn) {
  const db = await oclLocalDb();
  try {
    return await new Promise((res, rej) => {
      const t = db.transaction(OCL_LOCAL.STORE, mode);
      const req = fn(t.objectStore(OCL_LOCAL.STORE));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  } finally { db.close(); }
}
async function oclLocalGetFolder() {
  try { return (await oclLocalIdb('readonly', s => s.get(OCL_LOCAL.ROOT))) || null; } catch (_) { return null; }
}
// like oclLocalGetFolder, but says why there is none (null handle vs. IndexedDB / structured-clone failure)
async function oclLocalGetFolderEx() {
  try { return { handle: (await oclLocalIdb('readonly', s => s.get(OCL_LOCAL.ROOT))) || null, error: '' }; }
  catch (e) { return { handle: null, error: (e && (e.name || e.message)) || 'unreadable' }; }
}
// Remember the picked folder: the handle (IndexedDB) and, in plain storage, its name. If the browser ever
// hands back no handle (a restart on a platform that does not keep it, storage cleared), the name lets us say
// "choose “org” again" instead of silently switching to Downloads.
async function oclLocalSetFolder(handle) {
  if (handle) await oclLocalIdb('readwrite', s => s.put(handle, OCL_LOCAL.ROOT));
  else await oclLocalIdb('readwrite', s => s.delete(OCL_LOCAL.ROOT));
  if (handle) await chrome.storage.local.set({ [OCL_LOCAL.FOLDER_NAME]: handle.name });
  else await chrome.storage.local.remove(OCL_LOCAL.FOLDER_NAME);
  await chrome.storage.local.remove(OCL_LOCAL.FOLDER_ISSUE);
  // ask the browser not to evict our storage (best effort; the handle lives in IndexedDB)
  try { if (handle && typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (_) { /* ignore */ }
}
async function oclLocalFolderIssue() {
  return (await chrome.storage.local.get(OCL_LOCAL.FOLDER_ISSUE))[OCL_LOCAL.FOLDER_ISSUE] || null;
}
async function oclLocalMarkIssue(kind, name) {
  await chrome.storage.local.set({ [OCL_LOCAL.FOLDER_ISSUE]: { kind, name: name || '', at: Date.now() } });
}
// Is the directory still there? 'ok' | 'missing' (deleted / moved / unmounted) | 'noaccess' | 'error'.
// Only meaningful with permission: without it every browser answers NotAllowedError, not NotFoundError.
async function oclLocalProbe(handle) {
  try { await handle.values().next(); return 'ok'; } catch (e) {
    const n = e && e.name;
    if (n === 'NotFoundError') return 'missing';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'noaccess';
    return 'error';
  }
}
function oclLocalHasFsa() {
  return typeof FileSystemHandle !== 'undefined' && typeof FileSystemHandle.prototype.queryPermission === 'function';
}
// in a page: can this browser pick a folder at all?
// (Android: never offered. Clips go to Downloads/org-clips, which Syncthing can watch; no folder prompt anywhere.)
function oclLocalCanPickFolder() {
  return typeof globalThis.showDirectoryPicker === 'function' && !(typeof oclIsAndroid === 'function' && oclIsAndroid());
}
function oclLocalDownloadsHint(dir) {
  const d = oclLocalSanitizeDir(dir).dir;
  const android = typeof oclIsAndroid === 'function' && oclIsAndroid();
  return `Clips land in Downloads/${d}` + (android ? `, usually ${oclLocalDownloadsPath(d)}. Point Syncthing at that folder.` : ' (point Syncthing at that folder).');
}

async function oclLocalPermission(handle) {
  if (!handle) return 'none';
  try { return await handle.queryPermission({ mode: 'readwrite' }); } catch (_) { return 'prompt'; }
}
// requestPermission needs a user gesture in a visible document (not the service worker).
// Call this from the popup, Options or onboarding: after a previous visit, Chrome 122+ desktop
// shows "Allow this time" / "Allow on every visit" / "Don't allow". The persist option is what
// stops Reconnect from coming back after every restart (and often after the popup closes).
async function oclLocalRequestPermission(handle) {
  if (!handle || typeof handle.requestPermission !== 'function') return 'none';
  let p;
  try { p = await handle.requestPermission({ mode: 'readwrite' }); } catch (e) {
    if (e && e.name === 'NotFoundError') { await oclLocalMarkIssue('missing', handle.name); return 'missing'; }
    if (e && (e.name === 'SecurityError' || /User activation|user gesture|User activation is required/i.test(e.message || ''))) return 'prompt';
    throw e;
  }
  if (p === 'granted' && await oclLocalProbe(handle) === 'missing') { await oclLocalMarkIssue('missing', handle.name); return 'missing'; }
  return p;
}
// If the folder is already granted, true. If we can ask (a page with a user gesture), ask.
// Returns the permission string: granted | prompt | denied | none.
async function oclLocalEnsurePermission(handle) {
  if (!handle) return 'none';
  let p = await oclLocalPermission(handle);
  if (p === 'granted' || p === 'denied') return p;
  return oclLocalRequestPermission(handle);
}
const OCL_LOCAL_PERSIST_HINT = 'The next time the browser asks, choose “Allow on every visit” if you see it (Chrome 122+, desktop). Then you will not need to reconnect after a restart. On Android the browser always asks again once per session: open the popup and allow, or tap Clip — that tap is enough.';

// {writer: 'folder'|'downloads', folder, permission, issue, fsa}
//   issue '' | 'missing' (the folder was deleted / moved) | 'lost' (we chose a folder before, but the browser has no
//   handle for it any more). With an issue the writer stays 'folder' (never a silent switch to Downloads) and
//   permission is 'none': nothing asks for access until the user picks a folder again.
async function oclLocalState(s0) {
  const s = s0 || await oclSettings();
  const base = { fsa: oclLocalHasFsa(), downloadsDir: oclLocalDownloadsDir(s),
    downloads: !!(typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.download) };
  if (s.localWriter === 'downloads') return { writer: 'downloads', folder: '', permission: 'none', issue: '', ...base };
  const { handle, error } = await oclLocalGetFolderEx();
  const stored = (await chrome.storage.local.get([OCL_LOCAL.FOLDER_NAME, OCL_LOCAL.FOLDER_ISSUE]));
  const name = stored[OCL_LOCAL.FOLDER_NAME] || '';
  if (!handle) {
    if (name) return { writer: 'folder', folder: name, permission: 'none', issue: 'lost', issue_detail: error || 'no handle', ...base };
    return { writer: 'downloads', folder: '', permission: 'none', issue: '', ...base };
  }
  if (!name) chrome.storage.local.set({ [OCL_LOCAL.FOLDER_NAME]: handle.name }).catch(() => {});   // folders picked before 0.9.2
  let permission = await oclLocalPermission(handle);
  let issue = stored[OCL_LOCAL.FOLDER_ISSUE] ? stored[OCL_LOCAL.FOLDER_ISSUE].kind : '';
  if (permission === 'granted') {
    const pr = await oclLocalProbe(handle);
    if (pr === 'missing') { issue = 'missing'; if (!stored[OCL_LOCAL.FOLDER_ISSUE]) await oclLocalMarkIssue('missing', handle.name); }
    else if (pr === 'ok' && issue) { issue = ''; await chrome.storage.local.remove(OCL_LOCAL.FOLDER_ISSUE); }   // it came back
  }
  if (issue) permission = 'none';
  return { writer: 'folder', folder: handle.name, permission, issue, ...base };
}
// 0.10.1: the Downloads subfolder is the one place a Firefox / Android user can steer clips to (no folder picker there),
// so it takes nested relative paths like org/inbox. Cleaned rather than trusted: a path that tries to leave Downloads
// ("..", a drive letter, a ~ home) is refused as a whole and the default is used instead.
const OCL_DEFAULT_DL_DIR = 'org-clips';
function oclLocalSanitizeDir(input) {
  const out = (dir, valid, changed) => ({ dir, valid, changed });
  const raw = input == null ? '' : String(input);
  if (!raw.trim()) return out(OCL_DEFAULT_DL_DIR, true, false);
  const v = raw.trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:(\/|$)/.test(v) || /^~(\/|$)/.test(v)) return out(OCL_DEFAULT_DL_DIR, false, true);
  const parts = [];
  for (const seg of v.split('/')) {
    const t = seg.trim();
    if (!t || t === '.') continue;                       // collapses "//", drops a leading "/" and "./"
    if (t === '..' || /^\.\.+$/.test(t)) return out(OCL_DEFAULT_DL_DIR, false, true);
    const clean = t.replace(/[\0-\x1f:*?"<>|]/g, '_').replace(/[. ]+$/, '');   // no illegal characters, no trailing dots/spaces
    if (clean) parts.push(clean);
  }
  const dir = parts.join('/');
  if (!dir || dir.length > 180 || parts.length > 8) return out(OCL_DEFAULT_DL_DIR, false, true);
  return out(dir, true, dir !== raw);
}
function oclLocalDownloadsDir(s) { return oclLocalSanitizeDir(s && s.localDownloadsDir).dir; }
// where that is on disk, as a person would type it (Android: the primary storage's Download folder)
function oclLocalDownloadsPath(dir) {
  const d = oclLocalSanitizeDir(dir).dir;
  return typeof oclIsAndroid === 'function' && oclIsAndroid() ? `/storage/emulated/0/Download/${d}` : `Downloads/${d}`;
}

// ---- templates ---------------------------------------------------------------------------
async function oclLocalTemplates() {
  const got = (await chrome.storage.local.get(OCL_LOCAL.TEMPLATES))[OCL_LOCAL.TEMPLATES];
  if (Array.isArray(got) && got.length) {
    const out = [];
    for (const t of got) { try { out.push(OclLocalTpl.normalizeTemplate(t)); } catch (_) { /* skipped; the editor shows why */ } }
    if (out.length) return out;
  }
  return OclLocalTpl.DEFAULT_TEMPLATES.map(t => OclLocalTpl.normalizeTemplate(t));
}
async function oclLocalSaveTemplates(list) {
  const norm = OclLocalTpl.normalizeTemplates(list);
  if (!norm.length) throw new Error('keep at least one template');
  await chrome.storage.local.set({ [OCL_LOCAL.TEMPLATES]: norm });
  await chrome.storage.local.remove(['templates']);   // the popup's cached list
  return norm;
}

// ---- small fs helpers (File System Access) ---------------------------------------------------
async function oclLocalDir(root, rel, create) {
  let d = root;
  for (const seg of String(rel || '').split('/').filter(Boolean)) d = await d.getDirectoryHandle(seg, { create });
  return d;
}
async function oclLocalExists(dir, name) {
  try { await dir.getFileHandle(name); return true; } catch (e) { if (e && e.name === 'TypeMismatchError') return true; return false; }
}
async function oclLocalRead(fh) { return (await fh.getFile()).text(); }
async function oclLocalWrite(fh, text) {
  const w = await fh.createWritable();
  try { await w.write(text); } finally { await w.close(); }
}
let oclLocalChain = Promise.resolve();
function oclLocalSerial(fn) {     // one write at a time: two clips must not read-modify-write one file together
  const run = oclLocalChain.then(fn, fn);
  oclLocalChain = run.catch(() => {});
  return run;
}

// ---- downloads ----------------------------------------------------------------------------------
async function oclLocalDownload(relName, text, s) {
  if (!(chrome.downloads && chrome.downloads.download)) throw Object.assign(new Error('This browser has no downloads API for extensions; pick a folder in Options → Local mode'), { status: 500 });
  const filename = oclLocalDownloadsDir(s) + '/' + relName;
  if (filename.split('/').some(p => p === '..')) throw Object.assign(new Error('Refusing a download path with “..”'), { status: 400 });
  let url, revoke = null;
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    url = URL.createObjectURL(new Blob([text], { type: 'text/x-org;charset=utf-8' }));
    revoke = () => URL.revokeObjectURL(url);
  } else {
    url = 'data:text/x-org;charset=utf-8,' + encodeURIComponent(text);   // text/plain would make Chrome rename it .txt
  }
  let id;
  try {
    id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
  } catch (e) {
    if (revoke) revoke();
    throw Object.assign(new Error('Download failed: ' + ((e && e.message) || e)), { status: 500 });
  }
  // wait (briefly) for the final name: "uniquify" may have added " (1)"
  let final = filename;
  for (let i = 0; i < 40; i++) {
    const [d] = await chrome.downloads.search({ id });
    if (d && d.state === 'complete') { final = d.filename || final; break; }
    if (d && d.state === 'interrupted') { if (revoke) revoke(); throw Object.assign(new Error('Download interrupted: ' + (d.error || 'unknown')), { status: 503 }); }
    await new Promise(r => setTimeout(r, 150));
  }
  if (revoke) setTimeout(revoke, 60000);
  return { id, file: final };
}

// ---- the clip ----------------------------------------------------------------------------------
async function oclLocalLedgerGet(id) {
  if (!id) return null;
  const l = (await chrome.storage.local.get(OCL_LOCAL.LEDGER))[OCL_LOCAL.LEDGER] || [];
  const hit = l.find(x => x[0] === id);
  return hit ? hit[1] : null;
}
async function oclLocalLedgerPut(id, res) {
  if (!id) return;
  const l = (await chrome.storage.local.get(OCL_LOCAL.LEDGER))[OCL_LOCAL.LEDGER] || [];
  l.unshift([id, { file: res.file, heading: res.heading || '', notice: res.notice || '' }, Date.now()]);
  await chrome.storage.local.set({ [OCL_LOCAL.LEDGER]: l.slice(0, OCL_LOCAL.LEDGER_MAX) });
}
async function oclLocalRememberTags(tags) {
  if (!tags || !tags.length) return;
  const cur = (await chrome.storage.local.get(OCL_LOCAL.RECENT_TAGS))[OCL_LOCAL.RECENT_TAGS] || [];
  await chrome.storage.local.set({ [OCL_LOCAL.RECENT_TAGS]: [...new Set([...tags, ...cur])].slice(0, 300) });
}

const OCL_LOCAL_MISSING = (name) => `The clip folder${name ? ' “' + name + '”' : ''} no longer exists or was moved. Choose a folder again (popup → Choose folder, or Options → Local mode). Clips wait in the queue until then.`;
const OCL_LOCAL_LOST = (name) => `The browser no longer has access to the clip folder${name ? ' “' + name + '”' : ''}. Choose it again (popup → Choose folder, or Options → Local mode). Clips wait in the queue until then.`;
const OCL_LOCAL_RECONNECT = 'Folder access needs a tap: open the clipper popup and choose “Reconnect folder” or Clip to Org (that tap is the permission). On desktop, choose “Allow on every visit” so this stops happening after a restart.';

async function oclLocalClip(body, s) {
  const id = typeof body.clip_id === 'string' ? body.clip_id : '';
  const hit = await oclLocalLedgerGet(id);
  if (hit) return { ...hit, ok: true, interactive: false, duplicate: true, local: true, message: 'Already filed (a retry of a clip that went through)' };
  if (!body.template) return { ok: false, status: 400, error: 'template key missing' };
  const templates = await oclLocalTemplates();
  const tpl = templates.find(t => t.key === body.template);
  if (!tpl) return { ok: false, status: 422, error: `No local template "${body.template}" (Options → Local templates)` };
  const now = new Date();
  const payload = OclLocalTpl.buildPayload(body, now);
  let dest = tpl.destination;
  if (payload.destination && (payload.destination.type === 'file' || payload.destination.type === 'directory')) {
    try { dest = OclLocalTpl.normalizeDestination({ ...payload.destination, filename_format: payload.destination.filename_format || tpl.destination.filename_format }); }
    catch (e) { return { ok: false, status: 422, error: e.message }; }
  }
  let r;
  try { r = OclLocalTpl.renderEntry(tpl, payload, { now }); } catch (e) { return { ok: false, status: 422, error: e.message }; }
  const st = await oclLocalState(s);
  const notes = [];
  if (payload.options && payload.options.save_images) notes.push('images stay web links (saving images is a Server-mode feature)');
  let res;
  try {
    if (st.writer === 'folder' && st.issue) {
      const msg = st.issue === 'missing' ? OCL_LOCAL_MISSING(st.folder) : OCL_LOCAL_LOST(st.folder);
      if ((s.localWhenLocked || 'queue') === 'downloads') {
        notes.push(msg.split('. ')[0] + '; this clip was downloaded instead');
        res = await oclLocalWriteDownloads(dest, r, now, s, notes);
      } else return { ok: false, status: 503, local_folder_issue: st.issue, emacs_state: 'down', error: msg };
    } else if (st.writer === 'folder') {
      if (st.permission !== 'granted') {
        const via = await oclLocalAskPageWrite(dest, r, now);
        if (via && via.ok) res = via;
        else if ((s.localWhenLocked || 'queue') === 'downloads') {
          notes.push('the folder needs a permission tap (open the popup and choose “Allow on every visit” if you see it); this clip was downloaded instead');
          res = await oclLocalWriteDownloads(dest, r, now, s, notes);
        } else {
          return { ok: false, status: 503, local_permission: true, emacs_state: 'down', error: (via && via.error) || OCL_LOCAL_RECONNECT };
        }
      } else {
        const root = await oclLocalGetFolder();
        try { res = await oclLocalSerial(() => oclLocalWriteFolder(root, dest, r, now)); }
        catch (e) {
          if (e && e.name === 'NotAllowedError') {
            const via = await oclLocalAskPageWrite(dest, r, now);
            if (via && via.ok) res = via;
            else throw e;
          } else throw e;
        }
      }
    } else {
      res = await oclLocalWriteDownloads(dest, r, now, s, notes);
    }
  } catch (e) {
    if (e && e.name === 'NotFoundError') {   // the folder vanished between the check and the write
      const h = await oclLocalGetFolder();
      await oclLocalMarkIssue('missing', h && h.name);
      return { ok: false, status: 503, local_folder_issue: 'missing', emacs_state: 'down', error: OCL_LOCAL_MISSING(h && h.name) };
    }
    if (e && e.name === 'NotAllowedError') return { ok: false, status: 503, local_permission: true, emacs_state: 'offline', error: OCL_LOCAL_RECONNECT };
    const status = e && e.status ? e.status : 503;   // a folder that vanished or a full disk: keep it queued
    return { ok: false, status, error: 'Could not write the clip: ' + ((e && e.message) || e) };
  }
  if (notes.length) res.notice = notes.join('; ');
  res = { ok: true, interactive: false, message: 'Clipped', local: true, ...res };
  await oclLocalLedgerPut(id, res);
  await oclLocalRememberTags(OclLocalTpl.field(r.ctx, 'tags', []).split(':').filter(Boolean));
  return res;
}

// The service worker often sees queryPermission() === 'prompt' even while a visible
// extension page (the popup) just granted a session permission. Ask that page to write.
async function oclLocalAskPageWrite(dest, r, now) {
  if (typeof document !== 'undefined') return null;   // we are already a page: the caller writes
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return null;
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'local:pageWrite', dest, r, now: now && now.toISOString ? now.toISOString() : now }, (ans) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(ans && ans.ok ? ans : (ans || null));
      });
    } catch (_) { resolve(null); }
  });
}
function oclLocalListenPageWrite() {
  if (typeof document === 'undefined' || typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;
  if (oclLocalListenPageWrite.bound) return;
  oclLocalListenPageWrite.bound = true;
  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (!msg || msg.type !== 'local:pageWrite') return;
    (async () => {
      const h = await oclLocalGetFolder();
      if (!h) return { ok: false, error: 'no folder' };
      // a message from the worker is not a user gesture: only write if already granted
      if (await oclLocalPermission(h) !== 'granted') return { ok: false, local_permission: true, error: OCL_LOCAL_RECONNECT };
      const now = msg.now ? new Date(msg.now) : new Date();
      return { ok: true, ...(await oclLocalSerial(() => oclLocalWriteFolder(h, msg.dest, msg.r, now))) };
    })().then(reply, e => reply({ ok: false, error: (e && e.message) || String(e) }));
    return true;
  });
}
try { oclLocalListenPageWrite(); } catch (_) { /* no chrome.runtime in tests */ }

async function oclLocalWriteFolder(root, dest, r, now) {
  if (dest.type === 'directory') {
    const dir = await oclLocalDir(root, dest.path, true);
    let n = 1, name;
    do { name = OclLocalTpl.standaloneName(dest.filename_format, r.title, now, n++); } while (await oclLocalExists(dir, name) && n < 1000);
    const fh = await dir.getFileHandle(name, { create: true });
    await oclLocalWrite(fh, OclLocalTpl.standaloneHeader(r.ctx) + r.entry);
    return { file: [root.name, dest.path, name].filter(Boolean).join('/'), heading: r.title };
  }
  const parts = dest.path.split('/');
  const fname = parts.pop();
  const dir = await oclLocalDir(root, parts.join('/'), true);
  const fh = await dir.getFileHandle(fname, { create: true });
  const before = await oclLocalRead(fh);
  const ins = OclLocalTpl.insertEntry(before, r.entry, dest, now, r.emptyLines);
  await oclLocalWrite(fh, ins.text);
  return { file: [root.name, dest.path].filter(Boolean).join('/'), heading: [ins.heading, r.title].filter(Boolean).join(' / ') };
}

async function oclLocalWriteDownloads(dest, r, now, s, notes) {
  if (dest.type === 'directory') {
    const name = OclLocalTpl.standaloneName(dest.filename_format, r.title, now);
    const d = await oclLocalDownload([dest.path, name].filter(Boolean).join('/'), OclLocalTpl.standaloneHeader(r.ctx) + r.entry, s);
    return { file: d.file, heading: r.title, download_id: d.id };
  }
  // a download cannot append to an existing file: the entry becomes its own file
  const name = OclLocalTpl.standaloneName(OclLocalTpl.STANDALONE_FORMAT, r.title, now);
  const d = await oclLocalDownload(name, r.entry, s);
  notes.push(`saved as its own file (downloads cannot add to ${dest.path}; ${oclLocalHasFsa() ? 'pick a folder in Options to append' : 'this browser cannot write into a folder: Server mode appends'})`);
  return { file: d.file, heading: r.title, download_id: d.id };
}

// ---- tags and destinations from the folder ------------------------------------------------------------
async function oclLocalWalk(root, onFile, limit) {
  let n = 0;
  const dirs = [];
  const walk = async (d, rel, depth) => {
    for await (const [name, h] of d.entries()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      if (h.kind === 'directory') { if (depth < 6) { dirs.push(rel + name + '/'); await walk(h, rel + name + '/', depth + 1); } }
      else if (/\.org$/i.test(name) && n < limit) { n++; await onFile(rel + name, h); }
    }
  };
  await walk(root, '', 0);
  return dirs;
}
async function oclLocalTags(s) {
  const tags = new Set();
  for (const t of await oclLocalTemplates()) for (const x of (t.options.tags || [])) tags.add(x);
  for (const x of (await chrome.storage.local.get(OCL_LOCAL.RECENT_TAGS))[OCL_LOCAL.RECENT_TAGS] || []) tags.add(x);
  const st = await oclLocalState(s);
  if (st.writer === 'folder' && st.permission === 'granted') {
    try {
      const root = await oclLocalGetFolder();
      await oclLocalWalk(root, async (rel, fh) => {
        const f = await fh.getFile();
        if (f.size > OCL_LOCAL.SCAN_BYTES) return;
        const text = await f.text();
        for (const m of text.matchAll(/^[ \t]*#\+filetags:[ \t]*(.+)$/gim)) m[1].split(':').map(x => x.trim()).filter(Boolean).forEach(x => tags.add(x));
        for (const m of text.matchAll(/^\*+ .*[ \t](:[\p{L}\p{N}_@#%:]+:)[ \t]*$/gmu)) m[1].split(':').filter(Boolean).forEach(x => tags.add(x));
      }, OCL_LOCAL.SCAN_FILES);
    } catch (_) { /* a partial list is fine */ }
  }
  return [...tags].filter(t => /^[\p{L}\p{N}_@#%]+$/u.test(t)).sort().slice(0, 500);
}
async function oclLocalDestinations(s) {
  const st = await oclLocalState(s);
  if (st.writer !== 'folder') return { ok: true, local: true, writer: st.writer, downloadsDir: st.downloadsDir, roots: [], files: [], dirs: [], note: 'Downloads mode: every clip is its own file in Downloads/' + st.downloadsDir };
  if (st.issue) return { ok: false, status: 503, local_folder_issue: st.issue, error: st.issue === 'missing' ? OCL_LOCAL_MISSING(st.folder) : OCL_LOCAL_LOST(st.folder) };
  if (st.permission !== 'granted') return { ok: false, status: 503, local_permission: true, error: OCL_LOCAL_RECONNECT };
  const root = await oclLocalGetFolder();
  const files = [];
  const dirs = await oclLocalWalk(root, async (rel) => { files.push(rel); }, OCL_LOCAL.SCAN_FILES);
  return { ok: true, local: true, writer: 'folder', folder: root.name, roots: [root.name + '/'], files: files.sort(), dirs: ['', ...dirs.sort()] };
}

// ---- the receiver's API, answered locally ------------------------------------------------------------
async function oclLocalFetch(path, { method = 'GET', body } = {}) {
  const s = await oclSettings();
  try {
    const p = path.split('?')[0];
    if (method === 'GET' && p === '/health') {
      const st = await oclLocalState(s);
      const ready = st.writer === 'downloads' ? st.downloads : st.permission === 'granted';
      const out = { ok: true, version: OCL_LOCAL.VERSION, local: true, idempotent_clips: true, ...st, status: 200 };
      if (/deep=1/.test(path)) {
        out.emacs_state = ready ? 'ok' : 'down';
        if (!ready && st.writer === 'folder') { if (st.issue) out.local_folder_issue = st.issue; else out.local_permission = true; }
        if (!ready) out.hint = st.writer === 'folder' ? (st.issue === 'missing' ? OCL_LOCAL_MISSING(st.folder) : st.issue === 'lost' ? OCL_LOCAL_LOST(st.folder) : OCL_LOCAL_RECONNECT) : 'This browser cannot download files from an extension';
      }
      return out;
    }
    if (method === 'GET' && p === '/templates') {
      const list = await oclLocalTemplates();
      const def = list.find(t => t.key === s.localDefaultTemplate) ? s.localDefaultTemplate : list[0].key;
      const st = await oclLocalState(s);
      return { ok: true, local: true, templates: list.map(OclLocalTpl.templateJson), default: def, emacs_state: 'ok', cached: false, status: 200,
        writer: st.writer, folder: st.folder, permission: st.permission, issue: st.issue, downloadsDir: st.downloadsDir };
    }
    if (method === 'GET' && p === '/tags') return { ok: true, local: true, tags: await oclLocalTags(s), emacs_state: 'ok', cached: false, status: 200 };
    if (method === 'GET' && p === '/destinations') return { status: 200, ...(await oclLocalDestinations(s)) };
    if (method === 'POST' && p === '/convert') {
      // the payload (like the receiver) plus, here, the exact entry that /clip would write
      const now = new Date();
      const payload = OclLocalTpl.buildPayload(body || {}, now);
      const out = { ok: true, local: true, payload, status: 200 };
      const tpl = body && body.template ? (await oclLocalTemplates()).find(t => t.key === body.template) : null;
      if (tpl) {
        let dest = tpl.destination;
        try { if (payload.destination && payload.destination.type) dest = OclLocalTpl.normalizeDestination({ ...payload.destination, filename_format: payload.destination.filename_format || dest.filename_format }); } catch (_) { /* /clip reports it */ }
        try {
          const r = OclLocalTpl.renderEntry(tpl, payload, { now });
          out.entry = r.entry;
          out.target = dest.type === 'directory' ? [dest.path, OclLocalTpl.standaloneName(dest.filename_format, r.title, now)].filter(Boolean).join('/') : OclLocalTpl.destinationDesc(dest);
        } catch (e) { out.entry_error = e.message; }
      }
      return out;
    }
    if (method === 'POST' && p === '/clip') {
      const res = await oclLocalClip(body || {}, s);
      return { status: res.ok ? 200 : (res.status || 422), ...res };
    }
    return { ok: false, status: 404, error: 'not found' };
  } catch (e) {
    return { ok: false, status: 500, error: (e && e.message) || String(e) };
  }
}
