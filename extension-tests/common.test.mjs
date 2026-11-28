// Unit tests for the extension's shared logic (site rules, clip options). Run: node --test extension-tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = vm.createContext({ URL, console });
vm.runInContext(fs.readFileSync(new URL('../extension/common.js', import.meta.url), 'utf8') +
  '\nthis.api = { oclRuleMatches, oclMatchTemplate, oclValidRules, oclTemplateOptions, oclModeFor };', ctx);
const { oclRuleMatches, oclMatchTemplate, oclValidRules, oclTemplateOptions, oclModeFor } = ctx.api;

test('domain patterns match the domain and its subdomains only', () => {
  assert.ok(oclRuleMatches('wikipedia.org', 'https://en.wikipedia.org/wiki/X'));
  assert.ok(oclRuleMatches('www.example.com', 'https://example.com/'));
  assert.ok(!oclRuleMatches('example.com', 'https://notexample.com/'));
  assert.ok(!oclRuleMatches('example.com', 'https://example.com.evil.net/'));
});

test('host + path prefix, globs and regexes', () => {
  assert.ok(oclRuleMatches('github.com/emacs-mirror/', 'https://github.com/emacs-mirror/emacs'));
  assert.ok(!oclRuleMatches('github.com/emacs-mirror/', 'https://github.com/other/emacs'));
  assert.ok(oclRuleMatches('https://*.substack.com/p/*', 'https://astral.substack.com/p/hello'));
  assert.ok(!oclRuleMatches('https://*.substack.com/p/*', 'https://astral.substack.com/about'));
  assert.ok(oclRuleMatches(String.raw`/arxiv\.org\/abs\//i`, 'https://ARXIV.org/abs/1234'));
  assert.ok(!oclRuleMatches('/[unclosed/', 'https://x.org/'), 'bad regex never matches');
  assert.ok(!oclRuleMatches('x.org', 'not a url'));
});

test('user rules win over Emacs :sites; unknown templates are skipped', () => {
  const tpls = [{ key: 'wa' }, { key: 'wr', sites: ['wikipedia.org'] }];
  assert.deepEqual({ ...oclMatchTemplate('https://en.wikipedia.org/', [{ pattern: 'en.wikipedia.org', template: 'wa' }], tpls) },
    { key: 'wa', pattern: 'en.wikipedia.org', source: 'rule' });
  assert.equal(oclMatchTemplate('https://de.wikipedia.org/', [{ pattern: 'en.wikipedia.org', template: 'wa' }], tpls).source, 'emacs');
  assert.equal(oclMatchTemplate('https://en.wikipedia.org/', [{ pattern: 'wikipedia.org', template: 'gone' }], tpls).key, 'wr');
  assert.equal(oclMatchTemplate('https://example.org/', [], tpls), null);
});

test('rule import validation', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(oclValidRules([{ pattern: ' a.org ', template: 'wa' }, { pattern: '' }, 3]))),
    [{ pattern: 'a.org', template: 'wa' }]);
  assert.throws(() => oclValidRules({}));
});

test('template options and the legacy mode', () => {
  assert.equal(oclTemplateOptions({ mode: 'bookmark' }).include_content, 'none');
  assert.equal(oclTemplateOptions({ options: { include_content: 'selection', highlight_style: 'list' } }).highlight_style, 'list');
  assert.equal(oclModeFor({ include_content: 'none', include_highlights: true }), 'highlights');
  assert.equal(oclModeFor({ include_content: 'none', include_highlights: false }), 'bookmark');
  assert.equal(oclModeFor({ include_content: 'full' }), 'article');
});
