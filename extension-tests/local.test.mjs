// v0.9 Local mode: the template engine (local-templates.js) and the receiver-shaped
// local API (local.js) with an in-memory File System Access folder and a fake chrome.downloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v));

// ---- an in-memory folder with the File System Access shape ---------------------------------
class FakeFile {
  constructor(name, text = '') { this.kind = 'file'; this.name = name; this.text = text; }
  async getFile() { const t = this.text; return { size: Buffer.byteLength(t), text: async () => t }; }
  async createWritable() { let buf = ''; const f = this; return { write: async (t) => { buf += t; }, close: async () => { f.text = buf; } }; }
}
class FakeDir {
  constructor(name, perm = 'granted') { this.kind = 'directory'; this.name = name; this.kids = new Map(); this.perm = perm; this.root = this; }
  check() {
    if (this.root.perm !== 'granted') throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    if (this.root.gone) throw Object.assign(new Error('the directory was removed'), { name: 'NotFoundError' });   // deleted / moved
  }
  async queryPermission() { return this.root.perm; }      // a removed directory still reports its permission
  async requestPermission() { this.root.asked = (this.root.asked || 0) + 1; if (this.root.willGrant) this.root.perm = 'granted'; return this.root.perm; }
  values() { return this.entries(); }
  async getDirectoryHandle(n, { create } = {}) {
    this.check();
    let d = this.kids.get(n);
    if (d && d.kind !== 'directory') throw Object.assign(new Error('file'), { name: 'TypeMismatchError' });
    if (!d) { if (!create) throw Object.assign(new Error('nf'), { name: 'NotFoundError' }); d = new FakeDir(n); d.root = this.root; this.kids.set(n, d); }
    return d;
  }
  async getFileHandle(n, { create } = {}) {
    this.check();
    let f = this.kids.get(n);
    if (f && f.kind !== 'file') throw Object.assign(new Error('dir'), { name: 'TypeMismatchError' });
    if (!f) { if (!create) throw Object.assign(new Error('nf'), { name: 'NotFoundError' }); f = new FakeFile(n); this.kids.set(n, f); }
    return f;
  }
  async *entries() { this.check(); yield* this.kids.entries(); }
  file(path) { let d = this; const parts = path.split('/'); const last = parts.pop(); for (const p of parts) d = d.kids.get(p); return d && d.kids.get(last) && d.kids.get(last).text; }
  list(prefix = '') { const out = []; for (const [n, h] of this.kids) out.push(...(h.kind === 'directory' ? h.list(prefix + n + '/') : [prefix + n])); return out.sort(); }
}

function setup({ settings = { mode: 'local' }, folder = null, downloads = true, storedName = '' } = {}) {
  const store = { settings };
  if (storedName) store['local:folderName'] = storedName;
  const area = (obj) => ({
    get: async (k) => (typeof k === 'string' ? (k in obj ? { [k]: plain(obj[k]) } : {}) : { ...obj }),
    set: async (o) => { Object.assign(obj, plain(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete obj[x]; },
  });
  const dl = [];
  const chrome = { storage: { local: area(store), onChanged: { addListener() {} } } };
  if (downloads) chrome.downloads = {
    download: async (o) => { let name = o.filename; let n = 0; while (dl.some(d => d.filename === name)) name = o.filename.replace(/\.org$/, ` (${++n}).org`); dl.push({ id: dl.length + 1, filename: name, url: o.url, state: 'complete', opts: o }); return dl.length; },
    search: async ({ id }) => dl.filter(d => d.id === id),
  };
  const ctx = vm.createContext({ URL, console, setTimeout, clearTimeout, AbortController, TextEncoder, chrome, fetch: async () => { throw new Error('no network in local mode'); } });
  vm.runInContext(read('common.js') + '\n' + read('org-convert.js') + '\n' + read('local-templates.js') + '\n' + read('local.js'), ctx);
  let handle = folder;
  ctx.oclLocalGetFolder = async () => handle;           // IndexedDB stands in for this in the browser
  ctx.oclLocalGetFolderEx = async () => ({ handle, error: '' });
  ctx.oclLocalSetFolder = async (h) => { handle = h; delete store['local:folderIssue']; if (h) store['local:folderName'] = h.name; };
  ctx.FileSystemHandle = function () {}; ctx.FileSystemHandle.prototype.queryPermission = () => {};
  return { ctx, T: ctx.OclLocalTpl, store, dl, fetch: (p, o) => ctx.oclFetch(p, o) };
}
const decode = (url) => decodeURIComponent(url.replace(/^data:[^,]*,/, ''));
const NOW = new Date(2026, 10, 28, 17, 30);
const PAGE = { url: 'https://example.com/a/b.html', title: 'Plain Text Forever', site: 'Example', author: 'A. W.', published: '2026-03-03',
  description: 'Why plain text.', content_html: '<h2>Why</h2><p>An <em>outline</em> is a tree.</p>', tags: ['notes'], note: 'Re-read.',
  highlights: [{ id: 'h1', text: 'An outline is a tree.', color: 'green', note: 'core' }], clip_id: 'c-1', options: { include_content: 'full' } };

test('mode: explicit setting wins, a token means a pre-0.9 server install, else local', () => {
  const { ctx } = setup();
  assert.equal(ctx.oclMode({}), 'local');
  assert.equal(ctx.oclMode({ token: 't' }), 'server');
  assert.equal(ctx.oclMode({ token: 't', mode: 'local' }), 'local');
  assert.equal(ctx.oclMode({ mode: 'server' }), 'server');
  assert.equal(ctx.oclTargetName({ mode: 'local' }), 'the folder');
});

test('template parser: only (org-clipper :field ...) data, never Lisp', () => {
  const { T } = setup();
  assert.deepEqual([...T.templateErrors('* %(org-clipper :title)\n%(org-clipper :section "Notes" :note)')], []);
  assert.match(T.templateErrors('* %(shell-command "rm -rf ~")').join(), /only \(org-clipper :field/);
  assert.match(T.templateErrors('* %(org-clipper :title (eval 1))').join(), /nested/);
  assert.match(T.templateErrors("* %(org-clipper :title 'x)").join(), /quoted/);
  assert.match(T.templateErrors('* %(org-clipper :nope)').join(), /unknown field :nope/);
  assert.match(T.templateErrors('no heading').join(), /heading/);
  assert.match(T.templateErrors('* %(org-clipper :title').join(), /unclosed/);
});

test('entry: fields, properties, tags aligned, highlights, %U timestamps', () => {
  const { T } = setup();
  const tpl = T.normalizeTemplate({ key: 'x', options: { include_content: 'full', tags: ['clip'] }, destination: { type: 'file', path: 'c.org' },
    template: '* %(org-clipper :title) %(org-clipper :tags)\n%U\n%(org-clipper :properties)\n%(org-clipper :if :author "By ")\n%(org-clipper :section "Highlights" :highlights)\n%(org-clipper :section "Content" :body)%?' });
  const r = T.renderEntry(tpl, T.buildPayload({ ...PAGE, template: 'x' }, NOW), { now: NOW });
  const lines = r.entry.split('\n');
  assert.match(lines[0], /^\* Plain Text Forever +:notes:reader:$/, 'the tags the popup sent, plus the reader tag for a full page');
  assert.equal(lines[0].length, 77);
  assert.equal(lines[1], '[2026-11-28 Sat 17:30]');
  assert.match(r.entry, /:URL: +https:\/\/example\.com\/a\/b\.html/);
  assert.match(r.entry, /^By A\. W\.$/m);
  assert.match(r.entry, /^\*\* Highlights\n#\+begin_quote\nAn outline is a tree\.\n#\+end_quote/m);
  assert.match(r.entry, /^\*\*\* Why\nAn \/outline\/ is a tree\.$/m);
  assert.ok(!r.entry.includes('%?'));
});

test('template fields: choices, required, defaults from the page, :var', () => {
  const { T } = setup();
  const tpl = T.normalizeTemplate({ key: 'r', fields: [{ id: 'status', label: 'Status', choices: ['todo', 'done'], default: 'todo' },
    { id: 'src', label: 'Source', default_from: 'site' }, { id: 'why', label: 'Why', required: true }],
    destination: { type: 'file', path: 'r.org' }, template: '* %(org-clipper :var "status") %(org-clipper :title)\n:SRC: %(org-clipper :var "src")\n%(org-clipper :var "why")' });
  assert.throws(() => T.renderEntry(tpl, T.buildPayload({ ...PAGE, template: 'r' }, NOW), { now: NOW }), /Why/);
  const r = T.renderEntry(tpl, T.buildPayload({ ...PAGE, template: 'r', fields: { why: 'because' } }, NOW), { now: NOW });
  assert.match(r.entry, /^\* todo Plain Text Forever\n:SRC: Example\nbecause/);
  assert.throws(() => T.renderEntry(tpl, T.buildPayload({ ...PAGE, template: 'r', fields: { why: 'x', status: 'maybe' } }, NOW), { now: NOW }), /todo, done|one of/);
});

test('insertEntry: headline, olp, datetree (created as needed, sorted), demoted with tags realigned', () => {
  const { T } = setup();
  const entry = '* Note A' + ' '.repeat(62) + ':x:\nbody\n';
  let r = T.insertEntry('', entry, { type: 'file', path: 'c.org', headline: 'Bookmarks' }, NOW);
  assert.match(r.text, /^\* Bookmarks\n\n\*\* Note A +:x:\nbody\n\n$/, ':empty-lines 1 (the default): one blank line before and after');
  assert.equal(r.text.split('\n')[2].length, 77, 'tags realigned to column 77 after demotion');
  r = T.insertEntry(r.text, '* Note B\n', { type: 'file', path: 'c.org', headline: 'Bookmarks' }, NOW);
  assert.match(r.text, /\nbody\n\n\*\* Note B\n\n$/);
  r = T.insertEntry('* Bookmarks\n** Old\n', '* New\n', { type: 'file', path: 'c.org', headline: 'Bookmarks' }, NOW, 0);
  assert.equal(r.text, '* Bookmarks\n** Old\n** New\n', 'empty_lines 0 (the bookmark template)');
  assert.equal(T.insertEntry('', '* N\n', { type: 'file', path: 'c.org', datetree: true }, NOW).text,
    '\n* 2026\n** 2026-11 November\n*** 2026-11-28 Saturday\n\n**** N\n\n', 'an empty file starts like org-datetree');
  r = T.insertEntry('* Top\n** Sub\n* Other\n', '* N\n', { type: 'file', path: 'c.org', olp: ['Top', 'Sub', 'New'] }, NOW);
  assert.equal(r.text, '* Top\n** Sub\n*** New\n\n**** N\n\n* Other\n');
  r = T.insertEntry('* 2027\n', '* N\n', { type: 'file', path: 'c.org', datetree: true }, NOW);
  assert.equal(r.text, '* 2026\n** 2026-11 November\n*** 2026-11-28 Saturday\n\n**** N\n\n* 2027\n');
  r = T.insertEntry(r.text, '* M\n', { type: 'file', path: 'c.org', datetree: true }, NOW);
  assert.match(r.text, /\*\*\*\* N\n\n\*\*\*\* M\n\n\* 2027\n$/);
});

test('standalone names and header; destinations stay inside the folder', () => {
  const { T } = setup();
  assert.equal(T.standaloneName('%Y%m%d-<slug>.org', 'Plain Text: Forever!', NOW), '20261128-plain-text-forever.org');
  assert.equal(T.standaloneName('%Y%m%d-<slug>.org', 'Plain', NOW, 2), '20261128-plain-2.org');
  assert.throws(() => T.normalizeDestination({ type: 'file', path: '../x.org' }), /inside/);
  assert.throws(() => T.normalizeDestination({ type: 'file', path: 'x.txt' }), /\.org/);
  assert.equal(T.normalizeDestination({ type: 'directory', path: '/clips/' }).path, 'clips');
});

test('server templates import as local ones (options, fields, destination; no Elisp)', () => {
  const { T } = setup();
  const t = T.fromServerTemplate({ key: 'wr', label: 'Reading', mode: 'highlights', options: { highlight_style: 'subheading', tags: ['reading'] },
    fields: [{ id: 'status', label: 'Status', choices: ['a', 'b'] }], destination: { type: 'file', path: '~/org/reading.org', headline: 'Reading notes' } });
  assert.equal(t.destination.path, 'reading.org');
  assert.equal(t.destination.headline, 'Reading notes');
  assert.deepEqual([...T.templateErrors(t.template)], []);
  assert.equal(t.fields[0].id, 'status');
});

test('local /templates and /health answer in the receiver shape', async () => {
  const { fetch } = setup();
  const t = await fetch('/templates');
  assert.equal(t.ok, true);
  assert.equal(t.local, true);
  assert.deepEqual(plain(t.templates.map(x => x.key)), ['wn', 'wa', 'wb', 'wk', 'wr']);
  assert.equal(t.default, 'wn');
  assert.equal(t.writer, 'downloads');
  const h = await fetch('/health?deep=1');
  assert.equal(h.emacs_state, 'ok');
});

test('folder: standalone files with conflict-safe names; file+heading appends; dedupe by clip id', async () => {
  const root = new FakeDir('org');
  const { fetch, store } = setup({ folder: root });
  let r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.ok, true, r.error);
  const day = new Date(); const ymd = `${day.getFullYear()}${String(day.getMonth() + 1).padStart(2, '0')}${String(day.getDate()).padStart(2, '0')}`;
  assert.equal(r.file, `org/clips/${ymd}-plain-text-forever.org`);
  const text = root.file(`clips/${ymd}-plain-text-forever.org`);
  assert.match(text, /^:PROPERTIES:\n:ROAM_REFS: https:\/\/example\.com\/a\/b\.html\n:END:\n#\+title: Plain Text Forever\n#\+filetags: :notes:reader:\n/);
  assert.match(text, /\n\* Plain Text Forever\n:PROPERTIES:\n:URL: /);
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.duplicate, true, 'the same clip id is filed once');
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn', clip_id: 'c-2' } });
  assert.equal(r.file, `org/clips/${ymd}-plain-text-forever-2.org`);
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wb', clip_id: 'c-3', options: {} } });
  assert.equal(r.file, 'org/clips.org');
  assert.match(root.file('clips.org'), /^\* Bookmarks\n\*\* \[\[https:\/\/example\.com\/a\/b\.html\]\[Plain Text Forever\]\]/);
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wb', clip_id: 'c-4', options: {} } });
  assert.equal((root.file('clips.org').match(/^\*\* /gm) || []).length, 2);
  assert.ok(store['local:recentTags'].includes('notes'), 'tags used in clips are suggested later');
  const tags = await fetch('/tags');
  assert.ok(tags.tags.includes('bookmark') && tags.tags.includes('notes'));
  const d = await fetch('/destinations');
  assert.ok(d.files.includes('clips.org') && d.dirs.includes('clips/'));
});

test('folder without permission: 503 (stays queued), reconnect hint; images are a server feature', async () => {
  const root = new FakeDir('org', 'prompt');
  const { fetch } = setup({ folder: root });
  let r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.status, 503);
  assert.equal(r.local_permission, true);
  assert.match(r.error, /Reconnect folder/);
  const h = await fetch('/health?deep=1');
  assert.equal(h.emacs_state, 'down');
  root.perm = 'granted';
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn', options: { include_content: 'full', save_images: true } } });
  assert.equal(r.ok, true);
  assert.match(r.notice, /Server-mode/);
});

test('downloads: own files under the subfolder, uniquified; a file template becomes its own file with a notice', async () => {
  const { fetch, dl } = setup({ settings: { mode: 'local', localDownloadsDir: 'notes/org-clips' } });
  let r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.ok, true, r.error);
  assert.match(dl[0].filename, /^notes\/org-clips\/clips\/\d{8}-plain-text-forever\.org$/);
  assert.equal(dl[0].opts.conflictAction, 'uniquify');
  assert.match(decode(dl[0].url), /\n#\+title: Plain Text Forever\n/);
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn', clip_id: 'c-2' } });
  assert.match(r.file, / \(1\)\.org$/);
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wb', clip_id: 'c-3' } });
  assert.match(r.notice, /own file/);
  assert.match(decode(dl[2].url), /^\* \[\[https/);
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'zz', clip_id: 'c-9' } });
  assert.equal(r.status, 422);
});

test('custom destinations from the popup are checked; saved templates are validated', async () => {
  const root = new FakeDir('org');
  const { fetch, ctx } = setup({ folder: root });
  let r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wb', destination: { type: 'file', path: '../../etc/x.org' } } });
  assert.equal(r.status, 422);
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wb', clip_id: 'c-5', destination: { type: 'file', path: 'inbox/new.org', headline: 'In' } } });
  assert.equal(r.file, 'org/inbox/new.org');
  await assert.rejects(ctx.oclLocalSaveTemplates([{ key: 'bad key', template: '* x' }]), /key/);
  const saved = await ctx.oclLocalSaveTemplates([{ key: 'one', template: '* %(org-clipper :title)', destination: { type: 'file', path: 'one.org' } }]);
  assert.equal(saved.length, 1);
  const t = await fetch('/templates');
  assert.deepEqual(plain(t.templates.map(x => x.key)), ['one']);
});


test('when the folder is locked, localWhenLocked=downloads files the clip instead of queueing', async () => {
  const root = new FakeDir('org', 'prompt');
  const { fetch, dl } = setup({ folder: root, settings: { mode: 'local', localWhenLocked: 'downloads' } });
  const r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.ok, true, r.error);
  assert.match(r.notice || '', /downloaded instead/);
  assert.match(dl[0].filename, /org-clips\/clips\/\d{8}-plain-text-forever\.org$/);
});

test('requestPermission is how a page restores access (the worker cannot prompt)', () => {
  const { ctx } = setup();
  assert.equal(typeof ctx.oclLocalRequestPermission, 'function');
  assert.equal(typeof ctx.oclLocalEnsurePermission, 'function');
  assert.match(vm.runInContext("OCL_LOCAL_PERSIST_HINT", ctx), /Allow on every visit/);
});


test('a folder that was deleted or moved: no permission loop, a clear message, clips wait; re-picking fixes it', async () => {
  const root = new FakeDir('org');
  const { fetch, ctx, store } = setup({ folder: root });
  assert.equal((await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } })).ok, true);
  root.gone = true;                                    // the user deleted ~/org
  let st = await ctx.oclLocalState();
  assert.equal(st.issue, 'missing');
  assert.equal(st.writer, 'folder', 'never a silent switch to Downloads');
  assert.equal(st.folder, 'org');
  assert.equal(st.permission, 'none', 'nothing to ask permission for');
  const r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn', clip_id: 'gone-1' } });
  assert.equal(r.ok, false);
  assert.equal(r.status, 503, '503 keeps it in the queue');
  assert.equal(r.local_folder_issue, 'missing');
  assert.equal(r.local_permission, undefined, 'not a permission problem: the popup must not prompt');
  assert.match(r.error, /no longer exists or was moved/);
  assert.equal(root.asked || 0, 0, 'the extension never asked for permission for a folder that is gone');
  const h = await fetch('/health?deep=1');
  assert.equal(h.local_folder_issue, 'missing');
  assert.match(h.hint, /no longer exists or was moved/);
  assert.equal(store['local:folderIssue'].kind, 'missing', 'remembered, so the popup does not probe again and again');
  // the user picks another folder: the issue clears and the queued clip files
  const fresh = new FakeDir('org2');
  await ctx.oclLocalSetFolder(fresh);
  st = await ctx.oclLocalState();
  assert.equal(st.issue, '');
  assert.equal(st.permission, 'granted');
  const ok = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn', clip_id: 'gone-1' } });
  assert.equal(ok.ok, true, ok.error);
  assert.match(ok.file, /^org2\//);
});

test('missing folder + permission prompt: requestPermission that finds the folder gone reports missing, once', async () => {
  const root = new FakeDir('org', 'prompt');
  root.gone = true; root.willGrant = true;
  const { ctx, store } = setup({ folder: root });
  assert.equal((await ctx.oclLocalState()).issue, '', 'without permission the browser only says NotAllowed; no verdict yet');
  const p = await ctx.oclLocalRequestPermission(root);
  assert.equal(p, 'missing');
  assert.equal(root.asked, 1);
  assert.equal(store['local:folderIssue'].kind, 'missing');
  const st = await ctx.oclLocalState();
  assert.equal(st.issue, 'missing');
  assert.equal(st.permission, 'none');
  root.gone = false;                                   // restored from the trash: self-heals
  const st2 = await ctx.oclLocalState();
  assert.equal(st2.issue, '');
  assert.equal(st2.permission, 'granted');
});

test('a write that hits a vanished folder becomes the same “moved” message (queued), not a generic error', async () => {
  const root = new FakeDir('org');
  const { fetch } = setup({ folder: root });
  const real = root.getDirectoryHandle.bind(root);
  root.getDirectoryHandle = async (n, o) => { if (n === 'clips') { root.gone = true; } return real(n, o); };   // vanishes mid-clip
  const r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.status, 503);
  assert.equal(r.local_folder_issue, 'missing');
});

test('missing folder with “download when locked”: the clip is downloaded, with a notice', async () => {
  const root = new FakeDir('org'); root.gone = true;
  const { fetch, dl } = setup({ folder: root, settings: { mode: 'local', localWhenLocked: 'downloads' } });
  const r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.ok, true, r.error);
  assert.match(r.notice, /no longer exists or was moved/);
  assert.equal(dl.length, 1);
});

test('the browser handing back no handle after a restart is “lost” (the name is remembered), not a silent fall back to Downloads', async () => {
  const { ctx, fetch, dl } = setup({ folder: null, storedName: 'org' });
  const st = await ctx.oclLocalState();
  assert.equal(st.issue, 'lost');
  assert.equal(st.folder, 'org');
  assert.equal(st.writer, 'folder');
  const r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.status, 503);
  assert.equal(r.local_folder_issue, 'lost');
  assert.match(r.error, /no longer has access to the clip folder “org”/);
  assert.equal(dl.length, 0);
  // never picked a folder: plain Downloads mode, no complaint
  const none = setup({ folder: null });
  assert.equal((await none.ctx.oclLocalState()).writer, 'downloads');
  assert.equal((await none.ctx.oclLocalState()).issue, '');
});

test('0.10 Android: never offers a folder picker, whatever the browser claims; Downloads/org-clips is the default', async () => {
  const { ctx } = setup({ downloads: true });
  ctx.showDirectoryPicker = () => {};
  ctx.navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile' };
  assert.equal(vm.runInContext('oclLocalCanPickFolder()', ctx), false);
  ctx.navigator = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130' };
  assert.equal(vm.runInContext('oclLocalCanPickFolder()', ctx), true);
  assert.match(vm.runInContext('oclLocalDownloadsHint("org-clips")', ctx), /Downloads\/org-clips.*Syncthing/);
  const st = await ctx.oclLocalState();
  assert.equal(st.writer, 'downloads');
  assert.equal(st.downloadsDir, 'org-clips');
});

test('0.10.1 Downloads subfolder: nested relative paths pass, anything that could leave Downloads falls back to org-clips', () => {
  const { ctx } = setup({ downloads: true });
  const san = (v) => JSON.parse(JSON.stringify(vm.runInContext('oclLocalSanitizeDir(' + JSON.stringify(v) + ')', ctx)));
  assert.deepEqual(san('org/inbox'), { dir: 'org/inbox', valid: true, changed: false });
  assert.equal(san('/org//inbox/').dir, 'org/inbox', 'leading slash and repeated slashes collapse');
  assert.equal(san('  notes / sub  ').dir, 'notes/sub', 'trimmed');
  assert.equal(san('a\\b\\c').dir, 'a/b/c', 'backslashes are separators');
  assert.equal(san('./x/.').dir, 'x');
  assert.equal(san('my:notes/a*b?').dir, 'my_notes/a_b_', 'illegal characters become _');
  assert.equal(san('x. /y.').dir, 'x/y', 'no trailing dots or spaces (Windows)');
  for (const bad of ['..', '../x', 'a/../b', 'a/..', '...', 'C:\\x', 'C:/x', '~/org', '/../etc'])
    assert.deepEqual(san(bad), { dir: 'org-clips', valid: false, changed: true }, bad + ' is refused');
  for (const empty of ['', '   ', null, undefined, '/', '///', './'])
    assert.equal(san(empty).dir, 'org-clips', JSON.stringify(empty) + ' is the default');
  assert.equal(san('a/'.repeat(9)).valid, false, 'too deep');
  assert.equal(san('x'.repeat(200)).valid, false, 'too long');
  assert.equal(vm.runInContext('oclLocalDownloadsDir({ localDownloadsDir: "org/inbox" })', ctx), 'org/inbox');
  assert.equal(vm.runInContext('oclLocalDownloadsDir({})', ctx), 'org-clips');
  assert.equal(vm.runInContext('oclLocalDownloadsPath("org/inbox")', ctx), 'Downloads/org/inbox');
  assert.match(vm.runInContext('oclLocalDownloadsHint("org/inbox")', ctx), /Downloads\/org\/inbox.*Syncthing/);
  ctx.navigator = { userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0' };
  assert.equal(vm.runInContext('oclLocalDownloadsPath("org/inbox")', ctx), '/storage/emulated/0/Download/org/inbox');
});

test('0.10.1 downloads build the relative filename from the nested subfolder (standalone file, uniquified, and a hostile setting)', async () => {
  let { fetch, dl } = setup({ settings: { mode: 'local', localDownloadsDir: 'org/inbox' } });
  let r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.ok, true, r.error);
  assert.match(dl[0].filename, /^org\/inbox\/clips\/\d{8}-plain-text-forever\.org$/);
  assert.ok(!dl[0].filename.startsWith('/') && !dl[0].filename.includes('..'));
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wb', clip_id: 'b-1' } });
  assert.match(dl[1].filename, /^org\/inbox\//, 'a bookmark (its own file in Downloads mode) goes to the same place');
  ({ fetch, dl } = setup({ settings: { mode: 'local', localDownloadsDir: '../../etc' } }));
  r = await fetch('/clip', { method: 'POST', body: { ...PAGE, template: 'wn' } });
  assert.equal(r.ok, true, r.error);
  assert.match(dl[0].filename, /^org-clips\/clips\//, 'an escaping setting is ignored');
});

test('selection_html converts highlight marks with markAs just like content_html', () => {
  const { ctx } = setup();
  const T = ctx.OclLocalTpl;
  const sel = '<p><mark data-hl="green" data-hl-id="s1" data-note="n">picked</mark> text</p>';
  assert.equal(T.buildPayload({ url: 'https://e.org/', selection_html: sel, inline_highlights: 'org' }, NOW).selection, '[[hl:green][picked]][fn:: n] text');
  assert.equal(T.buildPayload({ url: 'https://e.org/', selection_html: sel, inline_highlights: 'bold' }, NOW).selection, '*picked* text');
  assert.equal(T.buildPayload({ url: 'https://e.org/', selection_html: sel }, NOW).selection, 'picked text');
});

test('buildPayload records inline_highlights and per-highlight in_content/in_selection flags', () => {
  const { ctx } = setup();
  const T = ctx.OclLocalTpl;
  const body = {
    url: 'https://e.org/',
    inline_highlights: 'org',
    content_html: '<p><mark data-hl="green" data-hl-id="h1">in body</mark> <a href="/p"><mark data-hl="red" data-hl-id="h2">in link</mark></a> <mark data-hl="yellow" data-hl-id="h3">array[0]</mark></p>',
    selection_html: '<p><mark data-hl="blue" data-hl-id="h4">in sel</mark></p>',
    highlights: [
      { id: 'h1', text: 'in body', color: 'green' },
      { id: 'h2', text: 'in link', color: 'red' },
      { id: 'h3', text: 'array[0]', color: 'yellow' },
      { id: 'h4', text: 'in sel', color: 'blue' },
      { id: 'h5', text: 'outside', color: 'purple' },
    ],
  };
  const p = T.buildPayload(body, NOW);
  assert.equal(p.inline_highlights, 'org');
  const byId = Object.fromEntries(p.highlights.map(h => [h.id, h]));
  assert.deepEqual([byId.h1.in_content, byId.h1.in_selection], [true, false]);
  assert.deepEqual([byId.h2.in_content, byId.h2.in_selection], [false, false]);
  assert.deepEqual([byId.h3.in_content, byId.h3.in_selection], [false, false]);
  assert.deepEqual([byId.h4.in_content, byId.h4.in_selection], [false, true]);
  assert.deepEqual([byId.h5.in_content, byId.h5.in_selection], [false, false]);

  const pNone = T.buildPayload({ ...body, options: { include_content: 'none' } }, NOW);
  for (const h of pNone.highlights) assert.deepEqual([h.in_content, h.in_selection], [false, false]);

  const pBold = T.buildPayload({ ...body, inline_highlights: 'bold' }, NOW);
  assert.equal(pBold.inline_highlights, 'strong');
  for (const h of pBold.highlights) assert.deepEqual([h.in_content, h.in_selection], [false, false]);
});

test('inline_highlights="org" wraps missing highlights across quote/subheading/list/highlight-list and omits duplicate notes', () => {
  const { ctx } = setup();
  const T = ctx.OclLocalTpl;
  const wr = T.DEFAULT_TEMPLATES.find(t => t.key === 'wr');
  const pWr = T.buildPayload({
    url: 'https://e.org/a', title: 'Reading', inline_highlights: 'org',
    highlights: [{ id: 'h1', text: 'Key point', color: 'green', note: 'why [it] matters', link: 'https://e.org/a#h1' }],
  }, NOW);
  const rWr = T.renderEntry(wr, pWr, { now: NOW }).entry;
  assert.match(rWr, /#\+begin_quote\n\[\[hl:green\]\[Key point\]\]\[fn:: why \(it\) matters\]\n#\+end_quote/);
  assert.doesNotMatch(rWr, /- Note ::/);
  assert.match(rWr, /- Color :: green/);
  assert.match(rWr, /- Source :: /);

  const wa = T.DEFAULT_TEMPLATES.find(t => t.key === 'wa');
  const pWa = T.buildPayload({
    url: 'https://e.org/b', title: 'Article', inline_highlights: 'org',
    content_html: '<p><mark data-hl="green" data-hl-id="h1" data-note="note 1">In body</mark></p>',
    highlights: [
      { id: 'h1', text: 'In body', color: 'green', note: 'note 1' },
      { id: 'h2', text: 'Outside', color: 'blue', note: 'note 2' },
    ],
  }, NOW);
  const rWa = T.renderEntry(wa, pWa, { now: NOW }).entry;
  assert.match(rWa, /#\+begin_quote\nIn body\n#\+end_quote\n- Note :: note 1/);
  assert.match(rWa, /#\+begin_quote\n\[\[hl:blue\]\[Outside\]\]\[fn:: note 2\]\n#\+end_quote/);
  assert.doesNotMatch(rWa, /- Note :: note 2/);

  // Selection mode
  const pSel = T.buildPayload({
    url: 'https://e.org/s', title: 'Sel', inline_highlights: 'org',
    mode: 'selection', options: { include_content: 'selection' },
    selection_html: '<p><mark data-hl="green" data-hl-id="s1">In sel</mark></p>',
    highlights: [
      { id: 's1', text: 'In sel', color: 'green', note: 'sel note' },
      { id: 's2', text: 'Out sel', color: 'red', note: 'out note' },
    ],
  }, NOW);
  const rSel = T.renderEntry(wa, pSel, { now: NOW }).entry;
  assert.match(rSel, /\[\[hl:green\]\[In sel\]\]/);
  assert.match(rSel, /#\+begin_quote\nIn sel\n#\+end_quote\n- Note :: sel note/);
  assert.match(rSel, /#\+begin_quote\n\[\[hl:red\]\[Out sel\]\]\[fn:: out note\]\n#\+end_quote/);
  assert.doesNotMatch(rSel, /- Note :: out note/);

  // List + highlight-list truncation before wrapping
  const longTxt = 'a'.repeat(420);
  const listTpl = T.normalizeTemplate({ key: 'l1', options: { highlight_style: 'list', include_content: 'none' }, template: '* %(org-clipper :title)\n%(org-clipper :highlights)\n%(org-clipper :highlight-list)' });
  const rList = T.renderEntry(listTpl, T.buildPayload({
    url: 'https://e.org/l', title: 'List', inline_highlights: 'org',
    highlights: [{ id: 'l1', text: longTxt, color: 'yellow', note: 'short' }],
  }, NOW), { now: NOW }).entry;
  assert.match(rList, /^- \[\[hl:yellow\]\[a+…\]\]\[fn:: short\] \(yellow\)$/m);
  assert.match(rList, /^- \[\[hl:yellow\]\[a+…\]\]\[fn:: short\]$/m);
  assert.doesNotMatch(rList, /^  - short$/m);

  // Multi-paragraph, embedded link, purely-a-link fallback, unsafe brackets, and non-org
  const qTpl = T.normalizeTemplate({ key: 'q1', options: { highlight_style: 'quote', include_content: 'none' }, template: '* %(org-clipper :title)\n%(org-clipper :highlights)' });
  const rEdge = T.renderEntry(qTpl, T.buildPayload({
    url: 'https://e.org/e', title: 'Edge', inline_highlights: 'org',
    highlights: [
      { id: 'm1', text: 'Para 1\n\nPara 2', html: '<p>Para 1</p><p>Para 2</p>', color: 'aqua', note: 'multi' },
      { id: 'e1', text: 'see link end', html: 'see <a href="https://e.org">link</a> end', color: 'purple', note: 'emb' },
      { id: 'p1', text: 'pure link', html: '<a href="https://e.org">pure link</a>', color: 'orange', note: 'pure' },
      { id: 'b1', text: 'arr[0]', color: 'yellow', note: '' },
    ],
  }, NOW), { now: NOW }).entry;
  assert.match(rEdge, /\[\[hl:aqua\]\[Para 1\]\]\n\n\[\[hl:aqua\]\[Para 2\]\]\[fn:: multi\]/);
  assert.match(rEdge, /\[\[hl:purple\]\[see\]\] \[\[https:\/\/e\.org\]\[link\]\] \[\[hl:purple\]\[end\]\]\[fn:: emb\]/);
  assert.match(rEdge, /\[\[hl:orange\]\[pure link\]\]\[fn:: pure\]/);
  assert.match(rEdge, /\[\[hl:yellow\]\[arr\[0\]\]/);

  const rBold = T.renderEntry(qTpl, T.buildPayload({
    url: 'https://e.org/b', title: 'Bold', inline_highlights: 'bold',
    highlights: [{ id: 'x1', text: 'Plain', color: 'green', note: 'kept' }],
  }, NOW), { now: NOW }).entry;
  assert.match(rBold, /#\+begin_quote\nPlain\n#\+end_quote\n- Note :: kept/);
  assert.doesNotMatch(rBold, /\[\[hl:/);

  // Selection mode with empty selection: :body falls back to :content, so in_content must NOT duplicate
  const pSelFallback = T.buildPayload({
    url: 'https://e.org/fb', title: 'Fallback', inline_highlights: 'org',
    options: { include_content: 'selection' },
    selection_html: '',
    content_html: '<p><mark data-hl="green" data-hl-id="h1" data-note="note 1">In body</mark></p>',
    highlights: [
      { id: 'h1', text: 'In body', color: 'green', note: 'note 1' },
      { id: 'h2', text: 'Outside', color: 'blue', note: 'note 2' },
    ],
  }, NOW);
  const rSelFallback = T.renderEntry(wa, pSelFallback, { now: NOW }).entry;
  assert.match(rSelFallback, /#\+begin_quote\nIn body\n#\+end_quote\n- Note :: note 1/);
  assert.match(rSelFallback, /#\+begin_quote\n\[\[hl:blue\]\[Outside\]\]\[fn:: note 2\]\n#\+end_quote/);
  assert.doesNotMatch(rSelFallback, /- Note :: note 2/);
});
