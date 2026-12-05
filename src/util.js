'use strict';
// Small helpers shared by the modules.
const crypto = require('node:crypto');

class PyError extends Error {
  // An error with the type name that the report shows, for example "BadZipFile".
  constructor(type, message) {
    super(message);
    this.pyType = type;
  }
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// JSON with ASCII-only output, like the original report writer.
function jsonText(value, indent) {
  return JSON.stringify(value, null, indent).replace(
    /[^\x00-\x7f]/g, (c) => String.fromCharCode(92) + 'u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

// Characters as code points, so lengths and cuts match the original.
const cps = (s) => Array.from(s);
const cpLen = (s) => (/[\ud800-\udfff]/.test(s) ? cps(s).length : s.length);

// Compare strings by code unit order (same as code point order for sorted ASCII paths).
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Python repr of a string, for the KeyError text.
const BS = String.fromCharCode(92);
function pyRepr(s) {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  return q + s.split(BS).join(BS + BS).split(q).join(BS + q) + q;
}

// Text that the report shows for an exception.
function errorText(exc) {
  return `${exc.pyType || exc.constructor.name}: ${exc.message}`;
}

// posix path helpers with Python normpath behavior.
const posix = require('node:path').posix;
function normpath(p) {
  let r = posix.normalize(p === '' ? '.' : p);
  if (r.length > 1 && r.endsWith('/')) r = r.slice(0, -1);
  return r;
}

module.exports = { PyError, sha256, jsonText, cps, cpLen, cmp, pyRepr, errorText, normpath, posix };
