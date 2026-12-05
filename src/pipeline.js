'use strict';
// Walk a folder, write the Markdown vault, scan every output, write the reports.
const fs = require('node:fs');
const path = require('node:path');
const { CONVERTERS, ZIP_TYPES } = require('./convert');
const { ignoreMarks, isIgnored, loadDetectors, scanText } = require('./scan');
const { splitText } = require('./split');
const links = require('./links');
const sarif = require('./sarif');
const { PyError, sha256, jsonText, cmp, errorText } = require('./util');

const MANIFEST = '.docvault-manifest.json';
const MANIFEST_VERSION = 1;
const DEFAULT_OPTS = { comments: true, formulas: false, attachments: false, detectors: null };
const CHECKPOINT = 250; // Files between progress lines and manifest saves.

const posixPath = (p) => p.split(path.sep).join('/');
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => k in b && deepEqual(a[k], b[k]));
}

// A date as YYYY-MM-DD text. Throw a ValueError for anything else.
function isoDate(text) {
  const m = typeof text === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null;
  if (m) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])) return text;
  }
  throw new PyError('ValueError', `Invalid isoformat string: ${JSON.stringify(text)}`);
}

function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function front(source, sha, parts) {
  const date = new Date().toISOString().slice(0, 19) + 'Z';
  const lines = ['---', `source: ${source}`, `sha256: ${sha}`, `converted: ${date}`];
  if (parts) lines.push(`parts: ${parts}`);
  return lines.concat(['---', '']).join('\n');
}

// Run the converter of one type with the options that it knows.
function callConverter(ext, src, limits, opts) {
  const o = Object.assign({}, DEFAULT_OPTS, opts || {});
  const kw = { '.docx': { comments: o.comments }, '.xlsx': { formulas: o.formulas },
    '.eml': { attachments: o.attachments } }[ext] || {};
  return CONVERTERS[ext](src, ZIP_TYPES.has(ext) ? limits : undefined, kw);
}

// Convert one file. Return {files (written paths), body, sha}.
function convertOne(src, rel, outDir, maxChars, sha, limits, opts) {
  const body = callConverter(path.extname(src).toLowerCase(), src, limits, opts);
  const digest = sha || sha256(fs.readFileSync(src));
  const source = posixPath(rel);
  const target = path.join(outDir, source + '.md');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const partsDir = path.join(outDir, source + '.parts');
  fs.rmSync(partsDir, { recursive: true, force: true }); // Remove stale parts from an earlier run.
  const chunks = splitText(body, maxChars);
  if (chunks.length === 1) {
    fs.writeFileSync(target, front(source, digest, 0) + '\n' + body + '\n', 'utf8');
    return { files: [target], body, sha: digest };
  }
  fs.mkdirSync(partsDir, { recursive: true });
  const written = [];
  const linkLines = [];
  const name = path.posix.basename(source);
  chunks.forEach((chunk, k) => {
    const i = k + 1;
    const pname = `${name}.part${String(i).padStart(2, '0')}.md`;
    const p = path.join(partsDir, pname);
    const head = front(source, digest, chunks.length) + `part: ${i} of ${chunks.length}\n`;
    fs.writeFileSync(p, head + '\n' + chunk + '\n', 'utf8');
    written.push(p);
    linkLines.push(`${i}. [${pname}](${path.basename(partsDir)}/${pname})`);
  });
  const stub = front(source, digest, chunks.length)
    + `\n# ${name} (index)\n\nThe output was split into ${chunks.length} parts.\n\n${linkLines.join('\n')}\n`;
  fs.writeFileSync(target, stub, 'utf8');
  return { files: [target].concat(written), body, sha: digest };
}

// Convert one file. Return the list of Markdown files written.
function convertFile(src, rel, outDir, maxChars) {
  return convertOne(src, rel, outDir, maxChars, null, undefined, undefined).files;
}

// Convert and scan one source. Never throws.
function work(task) {
  const { src, source, outDir, maxChars, sha, limits, opts } = task;
  try {
    const r = convertOne(src, source, outDir, maxChars, sha, limits, opts);
    const found = [];
    // The index stub of a split output holds only file names, so it is not scanned.
    for (const f of r.files.length > 1 ? r.files.slice(1) : r.files) {
      let text = fs.readFileSync(f, 'utf8');
      // Blank the front matter. Its source path is not document text. Line numbers stay.
      const end = text.indexOf('\n---\n', 3) + 5;
      text = '\n'.repeat(text.slice(0, end).split('\n').length - 1) + text.slice(end);
      const marks = ignoreMarks(text);
      for (const item of scanText(text, source, (opts || {}).detectors)) {
        item.file = posixPath(path.relative(outDir, f));
        item.source = source;
        if (isIgnored(item, marks)) item.inline = true;
        found.push(item);
      }
    }
    const outputs = r.files.map((f) => posixPath(path.relative(outDir, f)));
    const outSha = {};
    for (const [k, f] of r.files.entries()) outSha[outputs[k]] = sha256(fs.readFileSync(f));
    return { source, sha256: r.sha, outputs, out_sha256: outSha, findings: found,
      links: links.extractLinks(r.body), tags: links.extractTags(r.body) };
  } catch (exc) { // One bad file must not stop the run.
    return { source, error: errorText(exc) };
  }
}

const isStr = (x) => typeof x === 'string';
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

function validEntry(e) {
  return isObj(e) && isStr(e.sha256) && Array.isArray(e.outputs) && e.outputs.every(isStr)
    && Array.isArray(e.findings) && Array.isArray(e.links) && Array.isArray(e.tags)
    && (e.out_sha256 === undefined || isObj(e.out_sha256)); // Old manifests have no out_sha256.
}

// Manifest settings. An option at its default is left out.
function settingsOf(maxChars, opts) {
  const s = { max_chars: maxChars };
  for (const [k, v] of Object.entries(opts)) if (!deepEqual(v, DEFAULT_OPTS[k])) s[k] = v;
  return s;
}

// Return the manifest object. Throw a ValueError when it is missing or damaged.
function readManifest(outDir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(outDir, MANIFEST), 'utf8'));
    if (!('settings' in data)) throw new Error("'settings'");
    if (data.version !== MANIFEST_VERSION || !Object.values(data.entries).every(validEntry)) {
      throw new Error('unsupported or damaged manifest');
    }
    return data;
  } catch (exc) {
    throw new PyError('ValueError', `no usable manifest in ${outDir}: ${exc.message}`);
  }
}

// Return {entries, reusable}. A bad or missing manifest gives no entries.
function loadManifest(outDir, settings) {
  try {
    const data = readManifest(outDir);
    return { entries: new Map(Object.entries(data.entries)), reuse: deepEqual(data.settings, settings) };
  } catch (exc) {
    return { entries: new Map(), reuse: false };
  }
}

function saveManifest(outDir, settings, entries) {
  const data = { version: MANIFEST_VERSION, settings, entries: Object.fromEntries(entries) };
  const tmp = path.join(outDir, MANIFEST + '.tmp');
  fs.writeFileSync(tmp, jsonText(data, 1), 'utf8');
  fs.renameSync(tmp, path.join(outDir, MANIFEST));
}

// Delete output files and the folders they leave empty. Never leave the vault.
function removeOutputs(outDir, outputs) {
  const root = path.resolve(outDir);
  for (const rel of outputs) {
    const p = path.resolve(root, rel);
    if (!p.startsWith(root + path.sep)) continue; // A tampered manifest must not delete outside the vault.
    fs.rmSync(p, { force: true });
    let d = path.dirname(p);
    while (d !== root) {
      try {
        fs.rmdirSync(d);
      } catch (exc) {
        if (exc.code !== 'ENOENT') break; // The folder still holds files.
      }
      d = path.dirname(d);
    }
  }
}

// Return a Map {fingerprint: entry}. An entry may hold "until": "YYYY-MM-DD".
function loadBaseline(file, allowMissing) {
  if (file === null || file === undefined) return new Map();
  if (!fs.existsSync(file)) {
    if (allowMissing) return new Map();
    throw Object.assign(new Error(`baseline file not found: ${file}`), { code: 'ENOENT' });
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isObj(data) || !('findings' in data)) throw new PyError('KeyError', "'findings'");
  const entries = new Map();
  for (const e of data.findings) {
    if (!isObj(e) || !('fingerprint' in e)) throw new PyError('KeyError', "'fingerprint'");
    entries.set(e.fingerprint, e);
  }
  for (const e of entries.values()) {
    if ('until' in e) {
      try {
        isoDate(e.until);
      } catch (exc) {
        throw new PyError('ValueError', `baseline entry ${e.fingerprint}: 'until' must be YYYY-MM-DD`);
      }
    }
  }
  return entries;
}

// The last day that a baseline entry hides its finding.
const untilOf = (e) => ('until' in e ? e.until : '9999-12-31');

// Write the baseline. An entry keeps the "until" date that it had before.
function saveBaseline(file, items, old) {
  const rows = new Map();
  for (const x of items) {
    const row = { fingerprint: x.fingerprint, source: x.source, kind: x.kind };
    const prev = old.get(x.fingerprint);
    if (prev && 'until' in prev) row.until = prev.until;
    rows.set(x.fingerprint, row);
  }
  const sorted = [...rows.values()].sort((a, b) => cmp(a.source, b.source) || cmp(a.kind, b.kind)
    || cmp(a.fingerprint, b.fingerprint));
  fs.writeFileSync(file, jsonText({ version: 1, findings: sorted }, 2) + '\n', 'utf8');
}

const fileSha = (p) => sha256(fs.readFileSync(p));

// True when each output that has a recorded hash still has that hash.
function outputsMatch(outDir, entry) {
  try {
    return Object.entries(entry.out_sha256 || {}).every(([o, h]) => fileSha(path.join(outDir, o)) === h);
  } catch (exc) {
    return false;
  }
}

// Check the outputs against the manifest. Return an object of problems.
// An entry from an old manifest has no hashes, so it gets an existence check only.
function verify(outDirArg) {
  const outDir = outDirArg;
  const entries = readManifest(outDir).entries; // Throws a ValueError for a bad manifest.
  const res = { sources: Object.keys(entries).length, checked: 0, missing: [], modified: [], unhashed: 0 };
  const root = path.resolve(outDir);
  for (const source of Object.keys(entries).sort()) {
    const e = entries[source];
    const hashes = e.out_sha256 || {};
    if (!Object.keys(hashes).length) res.unhashed += 1;
    for (const o of e.outputs) {
      const p = path.resolve(root, o);
      res.checked += 1;
      const isFile = p.startsWith(root + path.sep) && fs.existsSync(p) && fs.statSync(p).isFile();
      if (!isFile) res.missing.push(o);
      else if (o in hashes && fileSha(p) !== hashes[o]) res.modified.push(o);
    }
  }
  return res;
}

// All files below a folder. A missing folder gives an empty list.
function walk(dir) {
  const out = [];
  if (!isDir(dir)) return out;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...walk(p));
    else {
      let ok = d.isFile();
      if (d.isSymbolicLink()) { try { ok = fs.statSync(p).isFile(); } catch (e) { ok = false; } }
      if (ok) out.push(p);
    }
  }
  return out;
}

// Convert inDir into outDir. Return a summary object and write the reports.
// Options: incremental, jobs (accepted, ignored), baseline, updateBaseline, sarifPath, limits,
// skipExt (Set), comments, xlsxFormulas, emlAttachments, detectors (file), today, verifyOutputs.
function run(inDirArg, outDirArg, maxChars = 20000, options = {}) {
  const o = Object.assign({ incremental: false, baseline: null, updateBaseline: false, sarifPath: null,
    limits: undefined, skipExt: new Set(), comments: true, xlsxFormulas: false, emlAttachments: false,
    detectors: null, today: null, verifyOutputs: false }, options);
  const inDir = String(inDirArg);
  const outDir = String(outDirArg);
  fs.mkdirSync(outDir, { recursive: true });
  const today = o.today ? isoDate(o.today) : localToday();
  const base = loadBaseline(o.baseline, o.updateBaseline);
  const expired = [...base.values()].filter((e) => untilOf(e) < today)
    .sort((a, b) => cmp(a.source || '', b.source || '') || cmp(a.fingerprint, b.fingerprint));
  const known = new Set([...base].filter(([, e]) => untilOf(e) >= today).map(([f]) => f));
  const spec = o.detectors ? loadDetectors(o.detectors) : null;
  const opts = { comments: o.comments, formulas: o.xlsxFormulas, attachments: o.emlAttachments, detectors: spec };
  const settings = settingsOf(maxChars, opts);
  const loaded = o.incremental ? loadManifest(outDir, settings) : { entries: new Map(), reuse: false };
  const { entries, reuse } = loaded;

  const present = new Set();
  const skipped = [];
  const tasks = [];
  const final = new Map();
  const files = walk(inDir).map((p) => ({ p, source: posixPath(path.relative(inDir, p)) }))
    .sort((a, b) => cmp(a.source, b.source));
  for (const { p: src, source } of files) {
    // A name that starts with "~$" is the lock file of an open Office document.
    const ext = path.extname(src).toLowerCase();
    if (!(ext in CONVERTERS) || o.skipExt.has(ext) || path.basename(src).startsWith('~$')) {
      skipped.push(source);
      continue;
    }
    present.add(source);
    let sha = null;
    const e = entries.get(source);
    if (reuse && e) { // A new source needs no hash here.
      try {
        sha = sha256(fs.readFileSync(src));
      } catch (exc) {
        sha = null; // The worker reads the file again and records the error.
      }
      if (e.sha256 === sha && e.outputs.every((x) => fs.existsSync(path.join(outDir, x)) && fs.statSync(path.join(outDir, x)).isFile())
          && (!o.verifyOutputs || outputsMatch(outDir, e))) {
        final.set(source, e);
        continue;
      }
    }
    tasks.push({ src, source, outDir, maxChars, sha, limits: o.limits, opts });
  }
  const unchanged = [...final.keys()].sort();

  const converted = [];
  const errors = [];
  tasks.forEach((task, k) => {
    const n = k + 1;
    const r = work(task);
    if (n % CHECKPOINT === 0) {
      process.stderr.write(`docvault: ${n} of ${tasks.length} files done\n`);
      // An interrupted run continues from the last save. Save at most about 50 times.
      if (o.incremental && n % (CHECKPOINT * Math.max(Math.floor(tasks.length / (50 * CHECKPOINT)), 1)) === 0) {
        saveManifest(outDir, settings, final);
      }
    }
    if (r.error !== undefined) {
      errors.push({ file: r.source, error: r.error });
      if (entries.has(r.source)) removeOutputs(outDir, entries.get(r.source).outputs); // The old output is stale now.
      return;
    }
    converted.push({ source: r.source, outputs: r.outputs.length });
    final.set(r.source, { sha256: r.sha256, outputs: r.outputs, out_sha256: r.out_sha256,
      findings: r.findings, links: r.links, tags: r.tags });
  });
  const removed = [...entries.keys()].filter((s) => !present.has(s)).sort();
  for (const s of removed) removeOutputs(outDir, entries.get(s).outputs);

  const findings = [];
  const suppressed = [];
  const seen = new Set();
  for (const source of [...final.keys()].sort()) {
    for (const raw of final.get(source).findings) {
      const item = Object.assign({}, raw);
      if (item.inline) {
        delete item.inline;
        suppressed.push(Object.assign({}, item, { reason: 'inline' }));
        continue;
      }
      seen.add(item.fingerprint);
      if (known.has(item.fingerprint)) suppressed.push(Object.assign({}, item, { reason: 'baseline' }));
      else findings.push(item);
    }
  }
  if (o.updateBaseline && o.baseline) {
    saveBaseline(o.baseline, findings.concat(suppressed.filter((x) => x.reason === 'baseline')), base);
  }
  const summary = {
    converted, skipped, errors, findings,
    unchanged: unchanged.map((s) => ({ source: s, outputs: final.get(s).outputs.length })),
    removed, suppressed,
    baseline_stale: [...known].filter((f) => !seen.has(f)).length,
    baseline_expired: expired.map((e) => ({ fingerprint: e.fingerprint, source: 'source' in e ? e.source : '',
      kind: 'kind' in e ? e.kind : '', until: 'until' in e ? e.until : '' })),
  };
  if (spec) summary.detectors = { names: spec.detectors.map((d) => d.name), disable: spec.disable };
  writeReport(outDir, summary);
  links.writeIndex(outDir, links.buildIndex(Object.fromEntries(final)));
  if (o.sarifPath) sarif.writeSarif(o.sarifPath, summary);
  if (o.incremental) saveManifest(outDir, settings, final);
  return summary;
}

function writeReport(outDir, summary) {
  const f = summary.findings;
  const total = summary.converted.length + (summary.unchanged || []).length;
  const lines = ['# Secret findings', '', `Files converted: ${total}. Findings: ${f.length}.`,
    'Previews are redacted. Rotate any real secret you find.', ''];
  const hidden = summary.suppressed || [];
  if (hidden.length) {
    const inline = hidden.filter((x) => x.reason === 'inline').length;
    lines.push(`Suppressed findings: ${hidden.length} (inline ${inline}, baseline ${hidden.length - inline}). `
      + 'They are listed in findings.json.', '');
  }
  if (f.length) {
    lines.push('| File | Line | Kind | Preview |', '| --- | --- | --- | --- |');
    for (const x of f) lines.push(`| ${x.file} | ${x.line} | ${x.kind} | \`${x.preview.replace(/\|/g, '\\|')}\` |`);
  } else lines.push('No findings.');
  fs.writeFileSync(path.join(outDir, 'findings.md'), lines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'findings.json'), jsonText(summary, 2), 'utf8');
}

module.exports = { run, verify, convertFile, writeReport, MANIFEST };
