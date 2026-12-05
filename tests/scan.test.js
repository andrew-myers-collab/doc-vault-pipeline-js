'use strict';
// Rule tests for the secret scanner: each detector fires and does not fire.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers');
const scan = require('../src/scan');

const kinds = (text, det) => scan.scanText(text, 'src.txt', det).map((f) => f.kind);

test('private_key: a full block fires, a block with a wrong END line does not', () => {
  const key = '-----BEGIN RSA PRIVATE KEY-----\nQUJD\nREVG\n-----END RSA PRIVATE KEY-----';
  const f = scan.scanText(`before\n${key}\nafter`, 's');
  assert.equal(f.length, 1);
  assert.equal(f[0].kind, 'private_key');
  assert.equal(f[0].line, 2);
  assert.equal(f[0].preview, '[REDACTED PRIVATE KEY BLOCK]');
  assert.deepEqual(kinds('-----BEGIN RSA PRIVATE KEY-----\nQUJD\n-----END EC PRIVATE KEY-----'), []);
});

test('cloud_access_key: AKIA, ASIA, Google and Azure keys fire; a short key does not', () => {
  assert.deepEqual(kinds('k=AKIAIOSFODNN7EXAMPLE'), ['cloud_access_key']);
  assert.deepEqual(kinds('k=ASIAABCDEFGHIJKLMNOP'), ['cloud_access_key']);
  assert.deepEqual(kinds('k=AIzaSyA1234567890abcdefghijklmnopqrstuv'), ['cloud_access_key']);
  assert.deepEqual(kinds(`AccountKey=${'A'.repeat(44)}==`), ['cloud_access_key']);
  assert.deepEqual(kinds('k=AKIAIOSFODNN7EXAMP'), []);
});

test('connection_password: password and pwd settings and URL credentials fire', () => {
  assert.deepEqual(kinds('Server=x;Password=Abc123;'), ['connection_password']);
  assert.deepEqual(kinds('pwd = hunter22'), ['connection_password']);
  assert.deepEqual(kinds('postgres://demo_user:S3cretPass@db.example.test/app'), ['connection_password']);
  assert.deepEqual(kinds('password=ab'), []); // fewer than 3 characters
  assert.deepEqual(kinds('https://example.test/path'), []);
});

test('bearer_token: needs 20 characters after the word Bearer', () => {
  assert.deepEqual(kinds('Authorization: Bearer abcdefghij0123456789xyz'), ['bearer_token']);
  assert.deepEqual(kinds('Authorization: bearer short'), []);
});

test('high_entropy: a mixed random token fires, plain words and low entropy do not', () => {
  assert.deepEqual(kinds('s q8Zk2Lw9Xv3Rt7Yb1Nm5Hc4Jd6Fg0Sp e'), ['high_entropy']);
  assert.deepEqual(kinds('abcdefghijklmnopqrstuvwxyzabcdef'), []); // no capitals or digits
  assert.deepEqual(kinds('Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1'), []); // low entropy
  assert.deepEqual(kinds('short1A'), []);
});

test('an overlapping range is reported once (the first rule wins)', () => {
  const f = scan.scanText('Bearer eyJhbGciOiJub25lIn0.ZmFrZS1wYXlsb2FkLW5vdC1yZWFs.ZmFrZXNpZw', 's');
  assert.deepEqual(f.map((x) => x.kind), ['bearer_token']);
});

test('redact shows at most 4 characters and the length', () => {
  assert.equal(scan.redact('AKIAIOSFODNN7EXAMPLE', 'cloud_access_key'), 'AKIA[REDACTED:20]');
  assert.equal(scan.redact('x', 'high_entropy'), 'x[REDACTED:1]');
});

test('preview is cut at 120 characters with three dots', () => {
  const f = scan.scanText(`${'x '.repeat(70)}AKIAIOSFODNN7EXAMPLE`, 's');
  assert.equal(f[0].preview.length, 120);
  assert.ok(f[0].preview.endsWith('...'));
});

test('fingerprint is stable when the line moves and changes with the source', () => {
  const a = scan.scanText('AKIAIOSFODNN7EXAMPLE', 'a.txt')[0];
  const b = scan.scanText('\n\n\nAKIAIOSFODNN7EXAMPLE', 'a.txt')[0];
  const c = scan.scanText('AKIAIOSFODNN7EXAMPLE', 'b.txt')[0];
  assert.equal(a.fingerprint, b.fingerprint);
  assert.notEqual(a.fingerprint, c.fingerprint);
  assert.match(a.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(b.line, 4);
});

test('findings sort by line, then by kind', () => {
  const f = scan.scanText('pwd=abcdef AKIAIOSFODNN7EXAMPLE\nAKIAIOSFODNN7EXAMPL2', 's');
  assert.deepEqual(f.map((x) => [x.line, x.kind]),
    [[1, 'cloud_access_key'], [1, 'connection_password'], [2, 'cloud_access_key']]);
});

test('inline markers: ignore, ignore-next-line and kind lists', () => {
  const text = 'a docvault:ignore\nb docvault:ignore-next-line\nc\nd docvault:ignore[high_entropy, bearer_token]\ne';
  const marks = scan.ignoreMarks(text);
  assert.ok(scan.isIgnored({ line: 1, kind: 'private_key' }, marks));
  assert.ok(scan.isIgnored({ line: 3, kind: 'cloud_access_key' }, marks));
  assert.ok(scan.isIgnored({ line: 4, kind: 'bearer_token' }, marks));
  assert.ok(!scan.isIgnored({ line: 4, kind: 'private_key' }, marks));
  assert.ok(!scan.isIgnored({ line: 5, kind: 'private_key' }, marks));
});

function detectorFile(obj) {
  const p = path.join(tmpDir('det'), 'd.json');
  fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj));
  return p;
}

test('detector file: custom pattern, group 1 is the secret, severity is kept', () => {
  const spec = scan.loadDetectors(detectorFile({ detectors: [
    { name: 'ticket_key', pattern: 'DEMO-KEY-[A-Z0-9]{8}', severity: 'error' },
    { name: 'grouped', pattern: 'Kind only (\\w+)' }], disable: ['high_entropy'] }));
  const f = scan.scanText('Ticket DEMO-KEY-AB12CD34 and Kind only secretvalue', 's', spec);
  assert.deepEqual(f.map((x) => [x.kind, x.severity]), [['grouped', 'warning'], ['ticket_key', 'error']]);
  assert.equal(f[0].preview, 'Ticket DEMO-KEY-AB12CD34 and Kind only secr[REDACTED:11]');
  assert.deepEqual(kinds('q8Zk2Lw9Xv3Rt7Yb1Nm5Hc4Jd6Fg0Sp', spec), []); // disabled built-in
});

test('detector file: bad input is a ValueError', () => {
  const bad = [
    { detectors: [{ name: 'Bad Name', pattern: 'x' }] },
    { detectors: [{ name: 'private_key', pattern: 'x' }] },
    { detectors: [{ name: 'ok', pattern: 'x', severity: 'fatal' }] },
    { detectors: [{ name: 'ok', pattern: 'x*' }] },
    { detectors: [{ name: 'ok', pattern: '(' }] },
    { detectors: [{ name: 'ok' }] },
    { detectors: [{ name: 'ok', pattern: 'x', extra: 1 }] },
    { disable: ['nothing'] },
    { unknown: 1 },
  ];
  for (const b of bad) {
    assert.throws(() => scan.loadDetectors(detectorFile(b)), (e) => e.pyType === 'ValueError', JSON.stringify(b));
  }
});

test('detector file: Python-style (?i) flag and (?P<name>) groups work', () => {
  const spec = scan.loadDetectors(detectorFile({ detectors: [{ name: 'tok', pattern: '(?i)tok-(?P<id>[a-z]{6})' }] }));
  assert.deepEqual(kinds('x TOK-abcdef y', spec), ['tok']);
});
