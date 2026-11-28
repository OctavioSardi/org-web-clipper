// Helper for scripts/parity-local.py: files extension-tests/parity-clips.json with the Local
// engine (built-in templates) into an in-memory folder and prints {path: text} as JSON.
import fs from 'node:fs';
import vm from 'node:vm';
const read = (p) => fs.readFileSync(new URL('../extension/' + p, import.meta.url), 'utf8');
const ctx = vm.createContext({ URL, console });
vm.runInContext(read('org-convert.js') + '\n' + read('local-templates.js'), ctx);
const T = ctx.OclLocalTpl;
const clips = JSON.parse(fs.readFileSync(new URL('./parity-clips.json', import.meta.url), 'utf8'));
const files = {};
const tpls = T.DEFAULT_TEMPLATES.map(t => T.normalizeTemplate(t));
for (const c of clips) {
  const now = new Date();
  const tpl = tpls.find(t => t.key === c.template);
  const r = T.renderEntry(tpl, T.buildPayload(c, now), { now });
  const d = tpl.destination;
  if (d.type === 'directory') files[[d.path, T.standaloneName(d.filename_format, r.title, now)].filter(Boolean).join('/')] = T.standaloneHeader(r.ctx) + r.entry;
  else files[d.path] = T.insertEntry(files[d.path] || '', r.entry, d, now, r.emptyLines).text;
}
process.stdout.write(JSON.stringify(files));
