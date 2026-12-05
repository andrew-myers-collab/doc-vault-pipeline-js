'use strict';
// A small MIME reader for the email converter. Messages are read as bytes (latin1 text).
const { posix } = require('./util');

function splitHeaderBody(raw) {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return [raw, ''];
  return [raw.slice(0, m.index), raw.slice(m.index + m[0].length)];
}

function parseHeaders(block) {
  const headers = [];
  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length) headers[headers.length - 1][1] += ' ' + line.trim();
    else {
      const k = line.indexOf(':');
      if (k > 0) headers.push([line.slice(0, k).trim(), line.slice(k + 1).trim()]);
    }
  }
  return headers;
}

// Parameters of a header such as: text/plain; charset="utf-8".
function parseParams(value) {
  const parts = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '"' && value[i - 1] !== '\\') q = !q;
    if (c === ';' && !q) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  const main = parts.shift().trim();
  const params = {};
  for (const p of parts) {
    const k = p.indexOf('=');
    if (k < 0) continue;
    const name = p.slice(0, k).trim().toLowerCase();
    let v = p.slice(k + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    if (!(name in params)) params[name] = v;
  }
  return { main, params };
}

const fromLatin1 = (s) => Buffer.from(s, 'latin1').toString('utf8');

function decodeBytes(buf, charset) {
  let label = charset || 'utf-8';
  try {
    return new TextDecoder(label, { ignoreBOM: true }).decode(buf);
  } catch (e) {
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf);
  }
}

// Decode RFC 2047 words such as =?utf-8?q?Caf=C3=A9?=. Words that touch only by spaces join.
function decodeWords(value) {
  const re = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
  let out = '';
  let last = 0;
  let prevEnd = -1;
  let m;
  while ((m = re.exec(value)) !== null) {
    const gap = value.slice(last, m.index);
    out += prevEnd === last && /^\s*$/.test(gap) ? '' : gap;
    let bytes;
    if (m[2].toLowerCase() === 'b') bytes = Buffer.from(m[3], 'base64');
    else bytes = qpDecode(m[3].replace(/_/g, ' '));
    out += decodeBytes(bytes, m[1].split('*')[0]);
    last = re.lastIndex;
    prevEnd = last;
  }
  return out + value.slice(last);
}

function qpDecode(text) {
  const s = text.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(s.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}

class Part {
  constructor(raw) {
    const [head, body] = splitHeaderBody(raw);
    this.headers = parseHeaders(head);
    this.body = body;
    const ct = parseParams(this.header('content-type') || 'text/plain');
    this.type = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(ct.main) ? ct.main.toLowerCase() : 'text/plain';
    this.params = ct.params;
    this.parts = [];
    if (this.type.startsWith('multipart/') && this.params.boundary) this.parts = this._split();
  }

  header(name) {
    const h = this.headers.find((x) => x[0].toLowerCase() === name.toLowerCase());
    return h ? h[1] : null;
  }

  get isMultipart() { return this.parts.length > 0 || this.type.startsWith('multipart/'); }

  get disposition() {
    return parseParams(this.header('content-disposition') || '');
  }

  get isAttachment() { return this.disposition.main.toLowerCase() === 'attachment'; }

  get filename() {
    const d = this.disposition.params;
    if (d.filename === undefined && d['filename*'] !== undefined) {
      const m = /^([^']*)'[^']*'(.*)$/.exec(d['filename*']);
      if (m) return decodeBytes(Buffer.from(decodeURIComponentBytes(m[2])), m[1]);
    }
    const name = d.filename !== undefined ? d.filename : this.params.name;
    return name === undefined ? null : decodeWords(fromLatin1(name));
  }

  _split() {
    const boundary = this.params.boundary;
    const parts = [];
    let cur = null;
    const push = () => {
      let s = cur.join('\n');
      if (s.endsWith('\r')) s = s.slice(0, -1);
      parts.push(s);
    };
    for (const line of this.body.split('\n')) {
      const t = line.replace(/[ \t\r]+$/, '');
      if (t === '--' + boundary) {
        if (cur) push();
        cur = [];
      } else if (t === '--' + boundary + '--') {
        if (cur) push();
        cur = null;
        break;
      } else if (cur) cur.push(line);
    }
    if (cur) push();
    return parts.map((p) => new Part(p));
  }

  // The decoded bytes of the body.
  payload() {
    const cte = (this.header('content-transfer-encoding') || '').toLowerCase();
    if (cte === 'base64') return Buffer.from(this.body, 'base64');
    if (cte === 'quoted-printable') return qpDecode(this.body);
    return Buffer.from(this.body, 'latin1');
  }

  text() {
    return decodeBytes(this.payload(), (this.params.charset || 'utf-8'));
  }
}

function decodeURIComponentBytes(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { out.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(s.charCodeAt(i) & 0xff);
  }
  return out;
}

// Candidates for the message body, like Python EmailMessage.get_body.
function* findBody(part, prefs) {
  if (part.isAttachment) return;
  const [major, minor] = part.type.split('/');
  if (major === 'text') {
    if (prefs.includes(minor)) yield [prefs.indexOf(minor), part];
    return;
  }
  if (major !== 'multipart' || !part.isMultipart) return;
  if (minor !== 'related') {
    for (const sub of part.parts) yield* findBody(sub, prefs);
    return;
  }
  let candidate = part.parts[0];
  const start = part.params.start;
  if (start) {
    const hit = part.parts.find((p) => p.header('content-id') === start);
    if (hit) candidate = hit;
  }
  if (candidate) yield* findBody(candidate, prefs);
}

function getBody(msg, prefs) {
  let best = null;
  let bestPrio = prefs.length;
  for (const [prio, part] of findBody(msg, prefs)) {
    if (prio < bestPrio) {
      best = part;
      bestPrio = prio;
    }
    if (prio === 0) break;
  }
  return best;
}

const BODY_TYPES = new Set(['text/plain', 'text/html', 'multipart/related', 'multipart/alternative']);

function attachments(msg) {
  const [major, minor] = msg.type.split('/');
  if (major !== 'multipart' || minor === 'alternative') return [];
  const parts = msg.parts.slice();
  if (minor === 'related') {
    const start = msg.params.start;
    const k = start ? parts.findIndex((p) => p.header('content-id') === start) : 0;
    if (k >= 0) parts.splice(k, 1);
    return parts;
  }
  const seen = [];
  const out = [];
  for (const p of parts) {
    const sub = p.type.split('/')[1];
    if (BODY_TYPES.has(p.type) && !p.isAttachment && !seen.includes(sub)) {
      seen.push(sub);
      continue;
    }
    out.push(p);
  }
  return out;
}

function parseMessage(buf) {
  return new Part(buf.toString('latin1'));
}

// Header text as one line, with encoded words decoded.
function headerText(msg, name) {
  const v = msg.header(name);
  if (v === null) return '';
  return decodeWords(fromLatin1(v)).split(/\s+/).filter(Boolean).join(' ');
}

module.exports = { parseMessage, getBody, attachments, headerText, posix };
