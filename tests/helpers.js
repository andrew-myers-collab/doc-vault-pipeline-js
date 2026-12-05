'use strict';
// Shared helpers for the tests.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const GOLDEN = path.join(ROOT, 'golden');

function tmpDir(label = 'dvj') {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`));
}

// Run the command line in a child process. Return {code, stdout, stderr}.
function runCli(args, options = {}) {
  const r = cp.spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', ...options });
  return { code: r.status, stdout: r.stdout.replace(/\r\n/g, '\n'), stderr: r.stderr.replace(/\r\n/g, '\n') };
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}

// Text of an output file in the form that the golden files use.
function normalize(name, text) {
  let s = text.replace(/\r\n/g, '\n').replace(/^converted: .*$/gm, 'converted: X');
  if (name === '.docvault-manifest.json') {
    const o = JSON.parse(s);
    for (const e of Object.values(o.entries)) delete e.out_sha256;
    s = JSON.stringify(o, null, 1);
  }
  return s;
}

// Lines of the summary without the lines that show local paths.
const summaryLines = (stdout) => stdout.split('\n').filter((l) => l && !/^(Report|SARIF|Link index):/.test(l));

module.exports = { ROOT, CLI, GOLDEN, tmpDir, runCli, walk, normalize, summaryLines };
