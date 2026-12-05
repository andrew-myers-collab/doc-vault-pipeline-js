'use strict';
// Detect plaintext secrets in text. Findings carry redacted previews only.
const fs = require('node:fs');
const { sha256, cps, cpLen } = require('./util');

// [kind, regex, group that holds the secret value]
const PATTERNS = [
  ['private_key', /-----BEGIN ((?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY)-----.*?-----END \1-----/gsd, 0],
  ['cloud_access_key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gd, 0],
  ['cloud_access_key', /\bAIza[0-9A-Za-z_-]{35}\b/gd, 0],
  ['cloud_access_key', /AccountKey=([A-Za-z0-9+/=]{40,})/gid, 1],
  ['connection_password', /\b(?:password|pwd)\s*=\s*([^;\s'"]{3,})/gid, 1],
  ['connection_password', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]{3,})@/gd, 1],
  ['bearer_token', /\bbearer\s+([A-Za-z0-9._~+/=-]{20,})/gid, 1],
  ['high_entropy', /[A-Za-z0-9+/=_-]{24,}/gd, 0],
];
const ENTROPY_MIN = 4.0;
// Inline suppression: "docvault:ignore", "docvault:ignore-next-line", or either one
// followed by a kind list such as "docvault:ignore[high_entropy,bearer_token]".
const IGNORE = /docvault:ignore(-next-line)?(?:\[([a-z_,\s]+)\])?/g;

function entropy(s) {
  const counts = new Map();
  let n = 0;
  for (const ch of s) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
    n++;
  }
  let sum = 0;
  for (const c of counts.values()) sum += (c / n) * Math.log2(c / n);
  return -sum;
}

// A token looks random when it mixes cases and digits and has high entropy.
function isRandom(tok) {
  return /[a-z]/.test(tok) && /[A-Z]/.test(tok) && /\d/.test(tok) && entropy(tok) >= ENTROPY_MIN;
}

// Show at most the first 4 characters, then a length marker.
function redact(value, kind) {
  if (kind === 'private_key') return '[REDACTED PRIVATE KEY BLOCK]';
  return `${cps(value).slice(0, 4).join('')}[REDACTED:${cpLen(value)}]`;
}

// A short stable id for one secret in one source. It survives line moves.
function fingerprint(scope, kind, value) {
  return sha256(Buffer.from([scope, kind, value].join('\x1f'), 'utf8')).slice(0, 16);
}

// Map line number to the set of kinds that inline markers ignore ('*' means all).
function ignoreMarks(text) {
  const marks = new Map();
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(IGNORE)) {
      const kinds = m[2] ? m[2].split(',').map((k) => k.trim()) : ['*'];
      const n = i + 1 + (m[1] ? 1 : 0);
      if (!marks.has(n)) marks.set(n, new Set());
      for (const k of kinds) marks.get(n).add(k);
    }
  });
  return marks;
}

function isIgnored(finding, marks) {
  const kinds = marks.get(finding.line);
  return Boolean(kinds) && (kinds.has('*') || kinds.has(finding.kind));
}

const SEVERITIES = ['error', 'warning', 'note']; // The SARIF levels that a custom detector may use.
const BUILTIN_KINDS = new Set(PATTERNS.map((p) => p[0]));

// Turn a Python-style pattern into a JavaScript RegExp. Supports leading (?i)(?m)(?s)
// flags and (?P<name>...) groups. Throws SyntaxError for a bad pattern.
function compilePattern(pattern, extraFlags) {
  let flags = extraFlags;
  let src = pattern;
  const m = /^\(\?([aiLmsux]+)\)/.exec(src);
  if (m) {
    src = src.slice(m[0].length);
    for (const f of m[1]) {
      if (f === 'x') throw new SyntaxError('verbose mode (?x) is not supported');
      if ('ims'.includes(f) && !flags.includes(f)) flags += f;
    }
  }
  src = src.replace(/\(\?P</g, '(?<').replace(/\(\?P=(\w+)\)/g, '\\k<$1>');
  return new RegExp(src, flags);
}

// Read and check a detector rule file. Return a plain object, or throw an Error
// with the type "ValueError". Keys: "detectors" (list of {name, pattern, severity}), "disable".
function loadDetectors(path) {
  const bad = (msg) => Object.assign(new Error(msg), { pyType: 'ValueError' });
  const data = JSON.parse(fs.readFileSync(path, 'utf8'));
  const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (!isObj(data) || Object.keys(data).some((k) => !['detectors', 'disable'].includes(k))) {
    throw bad("detector file: allowed keys are 'detectors' and 'disable'");
  }
  const disable = data.disable === undefined ? [] : data.disable;
  if (!Array.isArray(disable) || disable.some((k) => !BUILTIN_KINDS.has(k))) {
    throw bad(`detector file: 'disable' must list built-in kinds ${JSON.stringify([...BUILTIN_KINDS].sort())}`);
  }
  const custom = [];
  const names = new Set();
  for (const d of data.detectors === undefined ? [] : data.detectors) {
    if (!isObj(d) || Object.keys(d).some((k) => !['name', 'pattern', 'severity'].includes(k))
        || !('name' in d) || !('pattern' in d)) {
      throw bad("detector file: each detector needs 'name' and 'pattern' and may have 'severity'; no other keys");
    }
    const sev = d.severity === undefined ? 'warning' : d.severity;
    if (!(typeof d.name === 'string' && /^[a-z][a-z_]*$/.test(d.name))) {
      throw bad(`detector file: bad name ${JSON.stringify(d.name)} (use lowercase letters and _)`);
    }
    if (BUILTIN_KINDS.has(d.name) || names.has(d.name)) throw bad(`detector file: name ${JSON.stringify(d.name)} is already used`);
    if (!SEVERITIES.includes(sev)) throw bad(`detector file: severity of ${d.name} must be one of ${SEVERITIES.join(', ')}`);
    let rx;
    try {
      rx = compilePattern(String(d.pattern), 'g');
    } catch (exc) {
      throw bad(`detector file: bad pattern for ${d.name}: ${exc.message}`);
    }
    if (rx.test('')) throw bad(`detector file: pattern of ${d.name} matches empty text`);
    names.add(d.name);
    custom.push({ name: d.name, pattern: d.pattern, severity: sev });
  }
  return { detectors: custom, disable: [...new Set(disable)].sort() };
}

// Return findings as objects with kind, line, a redacted preview and a fingerprint.
// The scope (normally the source path) is part of the fingerprint. detectors comes from
// loadDetectors; custom patterns run after the built-in ones.
function scanText(text, scope = '', detectors = null) {
  const det = detectors || {};
  const disabled = det.disable || [];
  const rules = PATTERNS.filter((p) => !disabled.includes(p[0])).map(([k, rx, g]) => [k, rx, g, null]);
  for (const d of det.detectors || []) {
    const rx = compilePattern(d.pattern, 'gd');
    const groups = new RegExp(`${rx.source}|`).exec('').length - 1;
    rules.push([d.name, rx, groups > 0 ? 1 : 0, d.severity]);
  }
  const findings = [];
  const taken = [];
  for (const [kind, rx, grp, severity] of rules) {
    rx.lastIndex = 0;
    for (const m of text.matchAll(rx)) {
      if (!m.indices[grp]) continue;
      const [s, e] = m.indices[grp];
      if (taken.some(([a, b]) => s < b && a < e)) continue;
      const value = text.slice(s, e);
      if (kind === 'high_entropy' && !isRandom(value)) continue;
      const lineStart = s === 0 ? 0 : text.lastIndexOf('\n', s - 1) + 1;
      let lineEnd = text.indexOf('\n', s);
      if (lineEnd < 0) lineEnd = text.length;
      // A multi-line match ends the preview at the end of its first line.
      const cut = Math.min(e, lineEnd);
      let preview = (text.slice(lineStart, s) + redact(value, kind) + text.slice(cut, lineEnd)).trim();
      if (kind === 'private_key') preview = redact(value, kind);
      if (cpLen(preview) > 120) preview = cps(preview).slice(0, 117).join('') + '...';
      taken.push([s, e]);
      const item = {
        kind, line: text.slice(0, s).split('\n').length, preview,
        fingerprint: fingerprint(scope, kind, value),
      };
      if (severity) item.severity = severity;
      findings.push(item);
    }
  }
  findings.sort((a, b) => a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return findings;
}

module.exports = {
  PATTERNS, ENTROPY_MIN, entropy, redact, fingerprint, ignoreMarks, isIgnored, loadDetectors,
  scanText, SEVERITIES, BUILTIN_KINDS,
};
