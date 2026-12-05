'use strict';
// Golden tests: the port must give the same vault, reports and summary as the original.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { GOLDEN, tmpDir, runCli, walk, normalize, summaryLines } = require('./helpers');
const samples = require('../src/samples');

const CASES = fs.readdirSync(GOLDEN, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);

test('golden: at least 3 cases exist', () => {
  assert.ok(CASES.length >= 3, `found ${CASES.length}`);
});

for (const name of CASES) {
  test(`golden case "${name}": exit code, summary and every output file`, () => {
    const dir = path.join(GOLDEN, name);
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'case.json'), 'utf8'));
    const inDir = path.join(GOLDEN, info.input || name, 'input');
    const extra = path.join(dir, 'extra');
    const outDir = path.join(tmpDir('golden'), 'out');
    const args = info.args.map((a) => a.replace('{out}', outDir).replace('{extra}', extra));
    const r = runCli(['convert', inDir, outDir, ...args]);
    assert.equal(r.code, info.exit, r.stderr);
    assert.deepEqual(summaryLines(r.stdout), info.stdout);
    const expectedDir = path.join(dir, 'expected');
    const want = walk(expectedDir);
    assert.deepEqual(walk(outDir), want, 'set of output files');
    for (const f of want) {
      const a = normalize(f, fs.readFileSync(path.join(expectedDir, f), 'utf8'));
      const b = normalize(f, fs.readFileSync(path.join(outDir, f), 'utf8'));
      assert.equal(b, a, `content of ${f}`);
    }
    fs.rmSync(path.dirname(outDir), { recursive: true, force: true });
  });
}

test('golden: the demo prints the summary lines of the original demo', () => {
  const dir = tmpDir('demo');
  const r = runCli(['demo', '--dir', dir]);
  assert.equal(r.code, 0, r.stderr);
  const want = fs.readFileSync(path.join(GOLDEN, 'demo_stdout.txt'), 'utf8').replace(/\r\n/g, '\n').split('\n').filter(Boolean);
  assert.deepEqual(summaryLines(r.stdout), want);
  assert.ok(fs.existsSync(path.join(dir, 'findings.sarif')));
  assert.ok(fs.existsSync(path.join(dir, 'vault', 'links.md')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('golden: generated samples convert to the same vault as the original samples', () => {
  const dir = tmpDir('samples');
  samples.generate(path.join(dir, 'input'), { extras: true, rich: true });
  const out = path.join(dir, 'vault');
  const r = runCli(['convert', path.join(dir, 'input'), out, '--max-chars', '8000', '--xlsx-formulas', '--eml-attachments']);
  assert.equal(r.code, 0, r.stderr);
  const expectedDir = path.join(GOLDEN, 'defects', 'expected');
  const strip = (s) => normalize('x.md', s).replace(/^sha256: .*$/gm, 'sha256: X');
  // The binary sample files have their own bytes, so only the sha256 lines may differ.
  for (const f of walk(expectedDir).filter((x) => x.endsWith('.md') && !x.startsWith('findings'))) {
    assert.equal(strip(fs.readFileSync(path.join(out, f), 'utf8')), strip(fs.readFileSync(path.join(expectedDir, f), 'utf8')), f);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('golden: text and fake key of the generated samples equal the original samples', () => {
  const dir = tmpDir('samples2');
  samples.generate(path.join(dir, 'input'), { extras: true, rich: true });
  const orig = path.join(GOLDEN, 'defects', 'input');
  for (const f of ['engineering/notes.txt', 'engineering/big_log.txt', 'engineering/legacy_notes.txt',
    'engineering/status.html', 'finance/vendors.csv']) {
    const a = fs.readFileSync(path.join(orig, f), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(fs.readFileSync(path.join(dir, 'input', f), 'utf8'), a, f);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
