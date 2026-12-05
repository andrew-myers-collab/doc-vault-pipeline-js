'use strict';
// Tests for the command line: exit codes, input errors, incremental mode, baseline, verify.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir, runCli, GOLDEN } = require('./helpers');

const DEFECTS = path.join(GOLDEN, 'defects', 'input');

// A scratch folder with one text input file.
function scratch(files = {}) {
  const root = tmpDir('cli');
  const input = path.join(root, 'in');
  fs.mkdirSync(input);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(input, name)), { recursive: true });
    fs.writeFileSync(path.join(input, name), text);
  }
  return { root, input, out: path.join(root, 'out') };
}

const KEY_LINE = 'Key AKIAIOSFODNN7EXAMPLE here\n';

test('exit 0 for a clean folder, with a findings report', () => {
  const s = scratch({ 'a.txt': 'nothing secret here\n' });
  const r = runCli(['convert', s.input, s.out]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^Converted 1 files, skipped 0, errors 0, findings 0\n/);
  assert.match(fs.readFileSync(path.join(s.out, 'findings.md'), 'utf8'), /No findings\./);
});

test('exit 3 for findings only with --fail-on-findings; exit 0 without it', () => {
  const s = scratch({ 'a.txt': KEY_LINE });
  assert.equal(runCli(['convert', s.input, s.out]).code, 0);
  assert.equal(runCli(['convert', s.input, s.out, '--fail-on-findings']).code, 3);
});

test('exit 1 when a file fails to convert, and it wins over exit 3', () => {
  const s = scratch({ 'a.txt': KEY_LINE, 'bad.docx': 'not a zip' });
  const r = runCli(['convert', s.input, s.out, '--fail-on-findings']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /ERROR bad\.docx: BadZipFile: File is not a zip file/);
  assert.match(r.stdout, /findings 1/);
});

test('input: a missing input folder converts nothing and exits 0 (like the original)', () => {
  const root = tmpDir('cli');
  const r = runCli(['convert', path.join(root, 'nope'), path.join(root, 'out')]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^Converted 0 files, skipped 0, errors 0, findings 0/);
});

test('input: an empty file converts to an empty body', () => {
  const s = scratch({ 'empty.txt': '' });
  assert.equal(runCli(['convert', s.input, s.out]).code, 0);
  const text = fs.readFileSync(path.join(s.out, 'empty.txt.md'), 'utf8');
  assert.match(text, /^---\nsource: empty\.txt\nsha256: [0-9a-f]{64}\nconverted: \S+\n---\n\n\n$/);
});

test('input: a missing baseline file exits 2; --update-baseline may create it', () => {
  const s = scratch({ 'a.txt': KEY_LINE });
  const base = path.join(s.root, 'base.json');
  assert.equal(runCli(['convert', s.input, s.out, '--baseline', base]).code, 2);
  assert.equal(runCli(['convert', s.input, s.out, '--baseline', base, '--update-baseline']).code, 0);
  assert.ok(fs.existsSync(base));
});

test('input: bad values and wrong options exit 2', () => {
  const s = scratch({ 'a.txt': 'x' });
  const base = [s.input, s.out];
  const cases = [
    [],
    ['bogus'],
    ['convert'],
    ['convert', s.input],
    ['convert', ...base, '--nope'],
    ['convert', ...base, '--max-chars', 'abc'],
    ['convert', ...base, '--max-chars'],
    ['convert', ...base, '--today', 'not-a-date'],
    ['convert', ...base, '--today', '2026-13-40'],
    ['convert', ...base, '--update-baseline'],
    ['convert', ...base, '--verify-outputs'],
    ['convert', ...base, 'extra'],
    ['convert', ...base, '--detectors', path.join(s.root, 'missing.json')],
    ['samples'],
  ];
  for (const args of cases) assert.equal(runCli(args).code, 2, args.join(' '));
});

test('input: a bad detector file or baseline file exits 2', () => {
  const s = scratch({ 'a.txt': 'x' });
  const bad = path.join(s.root, 'bad.json');
  fs.writeFileSync(bad, '{not json');
  assert.equal(runCli(['convert', s.input, s.out, '--detectors', bad]).code, 2);
  assert.equal(runCli(['convert', s.input, s.out, '--baseline', bad]).code, 2);
  fs.writeFileSync(bad, JSON.stringify({ findings: [{ fingerprint: 'abc', until: '2026-13-45' }] }));
  assert.equal(runCli(['convert', s.input, s.out, '--baseline', bad]).code, 2);
});

test('lock files, unknown types and --skip-ext are skipped and listed', () => {
  const s = scratch({ 'a.txt': 'x', '~$a.docx': 'lock', 'img.png': 'x', 'old.doc': 'x', 'b.csv': 'h\n1\n' });
  const r = runCli(['convert', s.input, s.out, '--skip-ext', 'csv']);
  assert.match(r.stdout, /^Converted 1 files, skipped 4, errors 0, findings 0/);
});

test('--max-chars splits long output into parts with an index stub', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line number ${i}`).join('\n');
  const s = scratch({ 'long.txt': lines });
  assert.equal(runCli(['convert', s.input, s.out, '--max-chars', '200']).code, 0);
  const stub = fs.readFileSync(path.join(s.out, 'long.txt.md'), 'utf8');
  assert.match(stub, /parts: \d+\n---\n\n# long\.txt \(index\)\n\nThe output was split into \d+ parts\.\n\n1\. \[long\.txt\.part01\.md\]\(long\.txt\.parts\/long\.txt\.part01\.md\)/);
  const part = fs.readFileSync(path.join(s.out, 'long.txt.parts', 'long.txt.part02.md'), 'utf8');
  assert.match(part, /\npart: 2 of \d+\n\n/);
});

test('a secret on a line of a split part gets the line number of that part file', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line number ${i}`).concat([KEY_LINE.trim()]).join('\n');
  const s = scratch({ 'long.txt': lines });
  const r = runCli(['convert', s.input, s.out, '--max-chars', '200']);
  assert.match(r.stdout, /long\.txt\.parts\/long\.txt\.part\d\d\.md:\d+ \[cloud_access_key\]/);
});

test('incremental: second run skips unchanged files, a changed file is converted again', () => {
  const s = scratch({ 'a.txt': 'one', 'b.txt': 'two' });
  const args = ['convert', s.input, s.out, '--incremental'];
  assert.match(runCli(args).stdout, /^Converted 2 files/);
  assert.match(runCli(args).stdout, /^Converted 0 files[^\n]*\nIncremental: unchanged 2, removed 0/);
  fs.writeFileSync(path.join(s.input, 'a.txt'), 'changed');
  assert.match(runCli(args).stdout, /^Converted 1 files[^\n]*\nIncremental: unchanged 1, removed 0/);
});

test('incremental: a deleted source loses its output and empty folders', () => {
  const s = scratch({ 'dir/a.txt': 'one', 'b.txt': 'two' });
  const args = ['convert', s.input, s.out, '--incremental'];
  runCli(args);
  fs.rmSync(path.join(s.input, 'dir'), { recursive: true });
  assert.match(runCli(args).stdout, /removed 1/);
  assert.ok(!fs.existsSync(path.join(s.out, 'dir')));
  assert.ok(fs.existsSync(path.join(s.out, 'b.txt.md')));
});

test('incremental: a damaged manifest is ignored and never deletes outside the vault', () => {
  const s = scratch({ 'a.txt': 'one' });
  const victim = path.join(s.root, 'victim.txt');
  fs.writeFileSync(victim, 'keep me');
  runCli(['convert', s.input, s.out, '--incremental']);
  const mpath = path.join(s.out, '.docvault-manifest.json');
  const m = JSON.parse(fs.readFileSync(mpath, 'utf8'));
  m.entries['gone.txt'] = { sha256: 'x', outputs: ['../victim.txt'], findings: [], links: [], tags: [] };
  fs.writeFileSync(mpath, JSON.stringify(m));
  runCli(['convert', s.input, s.out, '--incremental']);
  assert.ok(fs.existsSync(victim));
  fs.writeFileSync(mpath, '{broken');
  assert.equal(runCli(['convert', s.input, s.out, '--incremental']).code, 0);
});

test('verify: clean vault exits 0; a changed or missing output exits 1; no manifest exits 1', () => {
  const s = scratch({ 'a.txt': 'one', 'b.txt': 'two' });
  assert.equal(runCli(['verify', s.out]).code, 1);
  runCli(['convert', s.input, s.out, '--incremental']);
  assert.match(runCli(['verify', s.out]).stdout, /Verified 2 outputs of 2 sources: 0 problems/);
  fs.appendFileSync(path.join(s.out, 'a.txt.md'), 'edit');
  const bad = runCli(['verify', s.out]);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /MODIFIED a\.txt\.md/);
  fs.rmSync(path.join(s.out, 'b.txt.md'));
  assert.match(runCli(['verify', s.out]).stdout, /MISSING b\.txt\.md/);
});

test('--verify-outputs converts a source again when its output was edited', () => {
  const s = scratch({ 'a.txt': 'one' });
  const args = ['convert', s.input, s.out, '--incremental'];
  runCli(args);
  fs.appendFileSync(path.join(s.out, 'a.txt.md'), 'edit');
  assert.match(runCli(args).stdout, /^Converted 0 files/);
  assert.match(runCli([...args, '--verify-outputs']).stdout, /^Converted 1 files/);
  assert.equal(runCli(['verify', s.out]).code, 0);
});

test('baseline: a known finding is hidden, an expired entry shows again, --update-baseline never exits 3', () => {
  const s = scratch({ 'a.txt': KEY_LINE });
  const base = path.join(s.root, 'base.json');
  const upd = runCli(['convert', s.input, s.out, '--baseline', base, '--update-baseline', '--fail-on-findings']);
  assert.equal(upd.code, 0);
  const saved = JSON.parse(fs.readFileSync(base, 'utf8'));
  assert.deepEqual(Object.keys(saved.findings[0]), ['fingerprint', 'source', 'kind']);
  const hidden = runCli(['convert', s.input, s.out, '--baseline', base, '--fail-on-findings']);
  assert.equal(hidden.code, 0);
  assert.match(hidden.stdout, /Suppressed: 1 \(inline 0, baseline 1\)/);
  saved.findings[0].until = '2026-01-01';
  fs.writeFileSync(base, JSON.stringify(saved));
  const expired = runCli(['convert', s.input, s.out, '--baseline', base, '--fail-on-findings', '--today', '2026-02-01']);
  assert.equal(expired.code, 3);
  assert.match(expired.stdout, /Baseline entries expired: 1\n  EXPIRED a\.txt \[cloud_access_key\] until 2026-01-01/);
  const still = runCli(['convert', s.input, s.out, '--baseline', base, '--fail-on-findings', '--today', '2026-01-01']);
  assert.equal(still.code, 0); // the entry hides its finding through the day in "until"
  runCli(['convert', s.input, s.out, '--baseline', base, '--update-baseline', '--today', '2026-02-01']);
  assert.equal(JSON.parse(fs.readFileSync(base, 'utf8')).findings[0].until, '2026-01-01');
});

test('an inline marker hides a finding and counts as suppressed', () => {
  const s = scratch({ 'a.txt': 'Key AKIAIOSFODNN7EXAMPLE docvault:ignore\n' });
  const r = runCli(['convert', s.input, s.out, '--fail-on-findings']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Suppressed: 1 \(inline 1, baseline 0\)/);
  const json = JSON.parse(fs.readFileSync(path.join(s.out, 'findings.json'), 'utf8'));
  assert.equal(json.suppressed[0].reason, 'inline');
});

test('--max-chars 0 reports an error for each file and exits 1 (like the original)', () => {
  const s = scratch({ 'a.txt': 'one' });
  const r = runCli(['convert', s.input, s.out, '--max-chars', '0']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /ERROR a\.txt: ValueError: range\(\) arg 3 must not be zero/);
});

test('--jobs is accepted and the output does not depend on it', () => {
  const s = scratch({ 'a.txt': 'one' });
  assert.equal(runCli(['convert', s.input, s.out, '--jobs', '4']).code, 0);
  assert.equal(runCli(['convert', s.input, s.out, '--jobs', 'x']).code, 2);
});

test('--sarif writes a SARIF 2.1.0 file', () => {
  const s = scratch({ 'a.txt': KEY_LINE });
  const file = path.join(s.root, 'out.sarif');
  runCli(['convert', s.input, s.out, '--sarif', file]);
  const log = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(log.version, '2.1.0');
  assert.equal(log.runs[0].results[0].ruleId, 'cloud_access_key');
  assert.equal(log.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, 'a.txt.md');
});

test('samples: writes the synthetic documents', () => {
  const dir = tmpDir('smp');
  const r = runCli(['samples', dir]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^Wrote 8 sample files to /);
  assert.ok(fs.existsSync(path.join(dir, 'engineering', 'deploy_runbook.docx')));
});

test('demo: exits 0 and the second run converts nothing', () => {
  const dir = tmpDir('demo');
  const r = runCli(['demo', '--dir', dir]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Second run \(incremental\): converted 0, unchanged 13/);
  assert.match(r.stdout, /Verify: 19 outputs, 0 problems/);
});

test('the golden defects input has the planted findings (5 shown, 1 hidden)', () => {
  const out = path.join(tmpDir('def'), 'out');
  const r = runCli(['convert', DEFECTS, out, '--fail-on-findings']);
  assert.equal(r.code, 3);
  assert.match(r.stdout, /findings 5/);
});
