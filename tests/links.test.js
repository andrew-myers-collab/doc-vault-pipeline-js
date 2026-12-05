'use strict';
// Tests for links, tags, the link index and SARIF output.
const test = require('node:test');
const assert = require('node:assert/strict');
const links = require('../src/links');
const sarif = require('../src/sarif');

test('links: markdown, wiki and external links; credentials, query and fragment are dropped', () => {
  const found = links.extractLinks('[a](page.txt#x) [b](HTTPS://User:Pw@Host.test:8443/p?token=1#f) [[Wiki Page|alias]] ![i](pic.png) [a](page.txt)');
  assert.deepEqual(found, [
    { kind: 'md', target: 'page.txt' },
    { kind: 'external', target: 'https://Host.test:8443/p' },
    { kind: 'md', target: 'pic.png' },
    { kind: 'wiki', target: 'Wiki Page' },
  ]);
});

test('links: percent escapes are decoded in a path', () => {
  assert.deepEqual(links.extractLinks('[x](my%20file%C3%A9.txt)'), [{ kind: 'md', target: 'my fileé.txt' }]);
});

test('tags: need a letter first and a space or line start before them', () => {
  const text = '# Heading\n#Alpha x#nope #123 `#code` #beta/gamma- #q1-planning.\n```\n#fenced\n```';
  assert.deepEqual(links.extractTags(text), ['alpha', 'beta/gamma', 'q1-planning']);
});

test('index: internal, broken and ambiguous links; backlinks; tag index', () => {
  const entries = {
    'a/index.txt': { tags: ['t1'], links: [{ kind: 'md', target: '../b/page.txt' }, { kind: 'md', target: 'gone.txt' },
      { kind: 'wiki', target: 'page' }, { kind: 'wiki', target: 'only' }, { kind: 'external', target: 'https://e.test/x' }] },
    'a/page.txt': { tags: ['t1'], links: [] },
    'b/page.txt': { tags: [], links: [] },
    'c/only.txt': { tags: [], links: [{ kind: 'md', target: '/a/index.txt' }] },
  };
  const idx = links.buildIndex(entries);
  const out = idx.documents['a/index.txt'].links;
  assert.deepEqual(out.map((x) => [x.kind, x.resolved ?? x.reason ?? null]), [['internal', 'b/page.txt'], ['broken', 'not found'],
    ['broken', 'ambiguous'], ['internal', 'c/only.txt'], ['external', null]]);
  assert.deepEqual(idx.documents['b/page.txt'].backlinks, ['a/index.txt']);
  assert.deepEqual(idx.documents['a/index.txt'].backlinks, ['c/only.txt']);
  assert.deepEqual({ ...idx.tags }, { t1: ['a/index.txt', 'a/page.txt'] });
});

test('index: a link to the .md output name resolves to its source', () => {
  const idx = links.buildIndex({ 'x.txt': { tags: [], links: [{ kind: 'md', target: 'y.txt.md' }] }, 'y.txt': { tags: [], links: [] } });
  assert.equal(idx.documents['x.txt'].links[0].resolved, 'y.txt');
});

test('quote encodes like Python quote with "/" safe', () => {
  assert.equal(links.quote('a b/cé.md'), 'a%20b/c%C3%A9.md');
});

test('sarif: one rule per kind, error and warning levels, suppressions, notifications', () => {
  const item = (kind, extra = {}) => ({ kind, line: 3, preview: 'p', fingerprint: 'f'.repeat(16), file: 'x.md', source: 'x', ...extra });
  const log = sarif.toSarif({
    findings: [item('private_key'), item('high_entropy'), item('ticket', { severity: 'note' })],
    suppressed: [item('bearer_token', { reason: 'inline' }), item('bearer_token', { reason: 'baseline' })],
    errors: [{ file: 'bad.docx', error: 'BadZipFile: File is not a zip file' }],
    detectors: { names: ['ticket'], disable: [] },
  });
  const run = log.runs[0];
  assert.equal(log.version, '2.1.0');
  assert.deepEqual(run.tool.driver.rules.map((r) => r.id),
    ['bearer_token', 'cloud_access_key', 'connection_password', 'high_entropy', 'private_key', 'ticket']);
  assert.deepEqual(run.results.map((r) => r.level), ['error', 'warning', 'note', 'error', 'error']);
  assert.equal(run.results[3].suppressions[0].kind, 'inSource');
  assert.equal(run.results[4].suppressions[0].kind, 'external');
  assert.equal(run.invocations[0].executionSuccessful, false);
  assert.equal(run.results[0].partialFingerprints['docvaultFingerprint/v1'], 'f'.repeat(16));
});
