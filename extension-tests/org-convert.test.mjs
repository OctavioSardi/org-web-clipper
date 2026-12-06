// v0.9: extension/org-convert.js (Local mode HTML -> Org) against the receiver's pandoc output.
// Regenerate the expected files with: python3 scripts/gen-golden.py
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const O = require('../extension/org-convert.js');
const DIR = new URL('./golden/', import.meta.url);
const BASE = 'https://example.com/post/page.html';

for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.html')).sort()) {
  test(`golden: ${f} matches pandoc`, () => {
    const html = fs.readFileSync(new URL(f, DIR), 'utf8');
    const want = fs.readFileSync(new URL(f.replace(/\.html$/, '.org'), DIR), 'utf8').replace(/\n$/, '');
    assert.equal(O.htmlToOrg(html, { baseUrl: BASE, markAs: f.includes('.hl.') ? 'org' : 'unwrap' }), want);
  });
}

test('golden: highlight fragments (one line per paragraph, headings kept)', () => {
  const frags = JSON.parse(fs.readFileSync(new URL('highlights.json', DIR), 'utf8'));
  const want = JSON.parse(fs.readFileSync(new URL('highlights.expected.json', DIR), 'utf8'));
  assert.deepEqual(O.htmlListToOrg(frags, { baseUrl: BASE }), want);
});

test('empty and whitespace input give empty Org', () => {
  assert.equal(O.htmlToOrg(''), '');
  assert.equal(O.htmlToOrg('   \n'), '');
  assert.equal(O.htmlToOrg('<script>x</script>'), '');
});

test('mark modes: unwrap, strong, em', () => {
  const h = '<p>a <mark>b</mark> c</p>';
  assert.equal(O.htmlToOrg(h), 'a b c');
  assert.equal(O.htmlToOrg(h, { markAs: 'strong' }), 'a *b* c');
  assert.equal(O.htmlToOrg(h, { markAs: 'em' }), 'a /b/ c');
});

test('wrap none keeps paragraphs on one line', () => {
  const long = '<p>' + 'word '.repeat(40) + '</p>';
  assert.equal(O.htmlToOrg(long, { wrap: 'none' }).split('\n').length, 1);
  assert.ok(O.htmlToOrg(long).split('\n').every(l => l.length <= 80));
});

test('tidy: comma-escapes * and #+ inside blocks, removes CUSTOM_ID drawers and targets', () => {
  assert.equal(O.tidyOrg('#+begin_src\n* x\n#+y\n#+end_src'), '#+begin_src\n,* x\n,#+y\n#+end_src');
  assert.equal(O.tidyOrg('** a\n:PROPERTIES:\n:CUSTOM_ID: a\n:END:\ntext <<t>>'), '* a\ntext');
  assert.equal(O.tidyOrg('[[u][ ]] [[[x]]]'), '[[u]] [ [[x]] ]');
});

test('relative URLs resolve like Python urljoin (no normalization)', () => {
  const b = 'https://e.com/a/b/c.html?q#f';
  assert.equal(O._absUrl('../x', b), 'https://e.com/a/x');
  assert.equal(O._absUrl('//cdn.e/i.png', b), 'https://cdn.e/i.png');
  assert.equal(O._absUrl('https://x.org', b), 'https://x.org');
  assert.equal(O._absUrl('?z=1', b), 'https://e.com/a/b/c.html?z=1');
  assert.equal(O._absUrl('mailto:a@b', b), 'mailto:a@b');
});

test('markedIds records only highlight IDs that actually emitted [[hl:...]]', () => {
  const html = '<p><mark data-hl="green" data-hl-id="h1">ok</mark> <a href="/p"><mark data-hl="red" data-hl-id="h2">in link</mark></a> <mark data-hl="yellow" data-hl-id="h3">array[0]</mark></p>';
  const markedIds = new Set();
  const org = O.htmlToOrg(html, { baseUrl: BASE, markAs: 'org', markedIds });
  assert.equal(org, '[[hl:green][ok]] [[https://example.com/p][in link]] array[0]');
  assert.deepEqual([...markedIds], ['h1']);
});
