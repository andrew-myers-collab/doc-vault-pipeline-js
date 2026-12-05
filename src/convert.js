'use strict';
// Convert office documents to Markdown. Node standard library only.
const fs = require('node:fs');
const { openSafe } = require('./zip');
const { parseXml } = require('./xml');
const { mdTable } = require('./table');
const { parseCsv } = require('./csv');
const { htmlText } = require('./html');
const { formatNumber } = require('./decimal');
const eml = require('./eml');
const { PyError, posix, normpath } = require('./util');

const NS = {
  W: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  A: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  S: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  R: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  PR: 'http://schemas.openxmlformats.org/package/2006/relationships',
  P: 'http://schemas.openxmlformats.org/presentationml/2006/main',
};
const q = (ns, local) => `{${NS[ns]}}${local}`;
const W = (l) => q('W', l);
const A = (l) => q('A', l);
const S = (l) => q('S', l);
const R = (l) => q('R', l);
const PR = (l) => q('PR', l);
const P = (l) => q('P', l);

const readXml = (z, name) => parseXml(z.read(name).toString('utf8'));

// Text files: drop a BOM, replace bad bytes, and turn CRLF and CR into LF.
function readText(path) {
  let s = fs.readFileSync(path).toString('utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return s.replace(/\r\n?/g, '\n');
}

// ---------------------------------------------------------------- Word

// Join the text runs of one paragraph. rels maps hyperlink ids to URLs.
function wText(p, rels) {
  const parts = [];
  for (const el of p.children) {
    const url = rels ? rels[el.get(R('id'))] : undefined;
    if (el.tag === W('hyperlink') && url) {
      const text = wText(el, null);
      if (text.trim()) {
        const lead = text.slice(0, text.length - text.trimStart().length);
        const trail = text.slice(text.trimEnd().length);
        parts.push(`${lead}[${text.trim()}](${url})${trail}`);
        continue;
      }
    } else if (el.tag === W('t')) parts.push(el.text);
    else if (el.tag === W('tab')) parts.push('\t');
    else if (el.tag === W('br')) parts.push('\n');
    parts.push(wText(el, rels));
  }
  return parts.join('');
}

// Hyperlink targets of the main document: {relationship id: URL}.
function docxRels(z) {
  const name = 'word/_rels/document.xml.rels';
  if (!z.has(name)) return {};
  const out = {};
  for (const r of readXml(z, name).findall(PR('Relationship'))) {
    if ((r.get('Type', '')).endsWith('/hyperlink') && r.get('Target')) {
      out[r.get('Id')] = r.get('Target').trim().replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
    }
  }
  return out;
}

// Rows of one Word table. Merged cells keep their column. Nested tables become text.
function tableRows(tbl, rels) {
  const rows = [];
  for (const tr of tbl.findall(W('tr'))) {
    let row = [];
    for (const tc of tr.findall(W('tc'))) {
      let span = 1;
      let continued = false;
      const pr = tc.find(W('tcPr'));
      if (pr) {
        const gs = pr.find(W('gridSpan'));
        if (gs) span = Math.max(parseInt(gs.get(W('val'), '1'), 10), 1);
        const vm = pr.find(W('vMerge'));
        continued = vm !== null && vm.get(W('val')) !== 'restart';
      }
      let text = '';
      if (!continued) {
        const texts = [];
        for (const p of tc.iter(W('p'))) {
          const t = wText(p, rels).trim();
          if (t) texts.push(t);
        }
        text = texts.join(' ');
      }
      row = row.concat([text], Array(span - 1).fill(''));
    }
    rows.push(row);
  }
  return rows;
}

function docxBlocks(parent, rels) {
  let blocks = [];
  for (const el of parent.children) {
    if (el.tag === W('sdt')) {
      // A content control wraps paragraphs, tables or more controls.
      const content = el.find(W('sdtContent'));
      if (content) blocks = blocks.concat(docxBlocks(content, rels));
    } else if (el.tag === W('p')) {
      let text = wText(el, rels).trim();
      if (!text) continue;
      const style = el.find(`${W('pPr')}/${W('pStyle')}`);
      const val = style ? style.get(W('val'), '') : '';
      const m = /^heading\s*(\d)/i.exec(val);
      if (m) text = '#'.repeat(Math.min(parseInt(m[1], 10), 6)) + ' ' + text;
      else if (el.find(`${W('pPr')}/${W('numPr')}`)) text = '- ' + text;
      blocks.push(text);
    } else if (el.tag === W('tbl')) blocks.push(mdTable(tableRows(el, rels)));
  }
  return blocks;
}

// Header or footer text as quoted lines. Identical text in several files appears once.
function docxNotes(z, kind) {
  const re = new RegExp(`^word/${kind}\\d*\\.xml$`);
  const key = (n) => parseInt(/(\d*)\.xml/.exec(n)[1] || '0', 10);
  const names = z.namelist().filter((n) => re.test(n)).sort((a, b) => key(a) - key(b));
  const seen = new Set();
  const out = [];
  for (const name of names) {
    const texts = [];
    for (const p of readXml(z, name).iter(W('p'))) {
      const t = wText(p, null).trim();
      if (t) texts.push(t);
    }
    const text = texts.join(' / ');
    if (text && !seen.has(text)) {
      seen.add(text);
      out.push(`> ${kind[0].toUpperCase()}${kind.slice(1)}: ${text}`);
    }
  }
  return out;
}

function docxParas(root) {
  const texts = [];
  for (const p of root.iter(W('p'))) {
    const t = wText(p, null).trim();
    if (t) texts.push(t);
  }
  return texts.join(' ');
}

// Footnote texts in file order. Separator notes are not text.
function docxFootnotes(z) {
  if (!z.has('word/footnotes.xml')) return [];
  const skip = ['separator', 'continuationSeparator', 'continuationNotice'];
  const texts = readXml(z, 'word/footnotes.xml').findall(W('footnote'))
    .filter((fn) => !skip.includes(fn.get(W('type'))))
    .map(docxParas)
    .filter(Boolean);
  return texts.map((t, i) => `${i + 1}. ${t}`);
}

// Comments as "- author: text" lines.
function docxComments(z) {
  if (!z.has('word/comments.xml')) return [];
  const out = [];
  for (const c of readXml(z, 'word/comments.xml').findall(W('comment'))) {
    const text = docxParas(c);
    if (text) out.push(`- ${c.get(W('author')) || '(unknown)'}: ${text}`);
  }
  return out;
}

function docxToMd(path, limits, { comments = true } = {}) {
  const z = openSafe(path, limits);
  const body = readXml(z, 'word/document.xml').find(W('body'));
  const rels = docxRels(z);
  const headers = docxNotes(z, 'header');
  const footers = docxNotes(z, 'footer');
  const foot = docxFootnotes(z);
  const notes = comments ? docxComments(z) : [];
  const blocks = headers.concat(docxBlocks(body, rels), footers);
  if (foot.length) blocks.push('## Footnotes\n\n' + foot.join('\n'));
  if (notes.length) blocks.push('## Comments\n\n' + notes.join('\n'));
  return blocks.filter(Boolean).join('\n\n');
}

// --------------------------------------------------------------- Excel

function sharedStrings(z) {
  if (!z.has('xl/sharedStrings.xml')) return [];
  return readXml(z, 'xl/sharedStrings.xml').findall(S('si'))
    .map((si) => Array.from(si.iter(S('t'))).map((t) => t.text).join(''));
}

function colIndex(ref) {
  const m = /^[A-Z]+/.exec(ref || '');
  if (!m) throw new PyError('TypeError', 'cell reference is missing');
  let n = 0;
  for (const ch of m[0]) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

// Built-in number formats that Excel treats as dates or times.
const BUILTIN_DATE = { 14: 'date', 15: 'date', 16: 'date', 17: 'date', 18: 'time', 19: 'time',
  20: 'time', 21: 'time', 22: 'datetime', 45: 'time', 46: 'time', 47: 'time' };
for (let i = 27; i < 37; i++) BUILTIN_DATE[i] = 'date';
for (let i = 50; i < 59; i++) BUILTIN_DATE[i] = 'date';

// Classify a custom number format as date, time, datetime or null.
function fmtKind(code) {
  let c = code.split(';')[0].replace(/\[(h+|m+|s+)\]/gi, 'h');
  c = c.replace(/"[^"]*"|\\.|\[[^\]]*\]|_.|\*./g, '').toLowerCase();
  const hasTime = /h|s|am\/pm|a\/p/.test(c);
  const hasDate = /[yd]/.test(c) || (c.includes('m') && !hasTime);
  if (hasDate && hasTime) return 'datetime';
  return hasDate ? 'date' : hasTime ? 'time' : null;
}

// Classify a number format as currency, elapsed, "percent:N" (N decimals) or null.
function numKind(fid, code) {
  if (code === undefined) {
    if (fid === 9 || fid === 10) return `percent:${fid === 9 ? 0 : 2}`;
    return [5, 6, 7, 8, 41, 42, 43, 44].includes(fid) ? 'currency' : null;
  }
  const first = code.split(';')[0].replace(/"[^"]*"|\\./g, '');
  if (/\[h\]/i.test(first)) return 'elapsed'; // Only [h]. The older [hh] rule stays a time of day.
  if (first.includes('%')) {
    const m = /\.(0+)/.exec(first);
    return `percent:${m ? m[1].length : 0}`;
  }
  return null;
}

// For each cell style index, the kind of its number format, or null.
function dateStyles(z) {
  if (!z.has('xl/styles.xml')) return [];
  const root = readXml(z, 'xl/styles.xml');
  const custom = {};
  for (const n of root.iter(S('numFmt'))) custom[parseInt(n.get('numFmtId'), 10)] = n.get('formatCode', '');
  const xfs = root.find(S('cellXfs'));
  const kinds = [];
  for (const xf of xfs ? xfs.children : []) {
    const fid = parseInt(xf.get('numFmtId', '0'), 10);
    const code = custom[fid];
    kinds.push(numKind(fid, code) || (code !== undefined ? fmtKind(code) : (BUILTIN_DATE[fid] || null)));
  }
  return kinds;
}

const FLOAT = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/;

// Python round(): half to even.
function roundHalfEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

// Turn an Excel serial number into ISO text. Return the raw text if it is not valid.
function serialText(raw, kind, date1904) {
  if (!FLOAT.test(raw)) return raw;
  const serial = Number(raw);
  if (serial < 0) return raw;
  let base;
  if (date1904) base = Date.UTC(1904, 0, 1);
  else base = serial < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const secs = roundHalfEven(serial * 86400);
  const dt = new Date(base + secs * 1000);
  if (Number.isNaN(dt.getTime()) || dt.getUTCFullYear() > 9999) return raw;
  const p = (v, n = 2) => String(v).padStart(n, '0');
  const date = `${p(dt.getUTCFullYear(), 4)}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
  const time = `${p(dt.getUTCHours())}:${p(dt.getUTCMinutes())}:${p(dt.getUTCSeconds())}`;
  return kind === 'date' ? date : kind === 'time' ? time : `${date} ${time}`;
}

function xlsxToMd(path, limits, { formulas = false } = {}) {
  const z = openSafe(path, limits);
  const shared = sharedStrings(z);
  const dateKinds = dateStyles(z);
  const rels = {};
  for (const r of readXml(z, 'xl/_rels/workbook.xml.rels').findall(PR('Relationship'))) {
    rels[r.get('Id')] = r.get('Target');
  }
  const book = readXml(z, 'xl/workbook.xml');
  const pr = book.find(S('workbookPr'));
  const date1904 = pr !== null && ['1', 'true'].includes(pr.get('date1904'));
  const blocks = [];
  for (const sh of book.find(S('sheets')).children) {
    let target = rels[sh.get(R('id'))].replace(/^\/+/, '');
    if (!target.startsWith('xl/')) target = 'xl/' + target;
    const rows = [];
    for (const row of readXml(z, target).iter(S('row'))) {
      const cells = new Map();
      for (const c of row.findall(S('c'))) {
        const t = c.get('t');
        const v = c.find(S('v'));
        let val;
        if (t === 'inlineStr') val = Array.from(c.iter(S('t'))).map((x) => x.text).join('');
        else if (v === null) val = '';
        else if (t === 's') {
          val = shared[parseInt(v.text, 10)];
          if (val === undefined) throw new PyError('IndexError', 'list index out of range');
        } else {
          val = v.text || '';
          const s = c.get('s');
          const kind = s !== undefined && parseInt(s, 10) < dateKinds.length ? dateKinds[parseInt(s, 10)] : null;
          if ((t === undefined || t === 'n') && kind) {
            val = ['date', 'time', 'datetime'].includes(kind) ? serialText(val, kind, date1904) : formatNumber(val, kind);
          }
        }
        const f = c.find(S('f'));
        if (formulas && f && f.text) val = val ? `${val} (=${f.text})` : `(=${f.text})`;
        cells.set(colIndex(c.get('r')), val);
      }
      if (cells.size) {
        const width = Math.max(...cells.keys()) + 1;
        rows.push(Array.from({ length: width }, (_, i) => (cells.has(i) ? cells.get(i) : '')));
      }
    }
    blocks.push(`## ${sh.get('name')}\n\n${mdTable(rows)}`);
  }
  return blocks.join('\n\n');
}

// ---------------------------------------------------------- PowerPoint

function paraTexts(root) {
  const out = [];
  for (const p of root.iter(A('p'))) {
    const text = Array.from(p.iter(A('t'))).map((t) => t.text).join('').trim();
    if (text) out.push(text);
  }
  return out;
}

// The speaker notes of one slide, found through its relationships. Empty if none.
function slideNotes(z, slide) {
  const rels = posix.join('ppt/slides/_rels', posix.basename(slide) + '.rels');
  if (!z.has(rels)) return [];
  for (const r of readXml(z, rels).findall(PR('Relationship'))) {
    if ((r.get('Type', '')).endsWith('/notesSlide')) {
      const target = r.get('Target', '');
      const name = target.startsWith('/') ? target.replace(/^\/+/, '') : normpath(posix.join('ppt/slides', target));
      if (!z.has(name)) return [];
      const paras = [];
      for (const sp of readXml(z, name).iter(P('sp'))) {
        const ph = sp.find(`${P('nvSpPr')}/${P('nvPr')}/${P('ph')}`);
        if (ph && ph.get('type') === 'sldNum') continue; // The slide number is not a note.
        paras.push(...paraTexts(sp));
      }
      return paras;
    }
  }
  return [];
}

function pptxToMd(path, limits) {
  const z = openSafe(path, limits);
  const names = z.namelist().filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => parseInt(/(\d+)\.xml/.exec(a)[1], 10) - parseInt(/(\d+)\.xml/.exec(b)[1], 10));
  const blocks = [];
  names.forEach((name, k) => {
    const paras = paraTexts(readXml(z, name));
    const title = paras.length ? paras[0] : '(empty)';
    const body = paras.slice(1).map((p) => '- ' + p).join('\n');
    let block = `## Slide ${k + 1}: ${title}\n\n${body}`.replace(/\s+$/, '');
    const notes = slideNotes(z, name);
    if (notes.length) block += '\n\n### Notes\n\n' + notes.join('\n');
    blocks.push(block);
  });
  return blocks.join('\n\n');
}

// --------------------------------------------------------- Text types

const csvToMd = (path) => mdTable(parseCsv(readText(path)));
const txtToMd = (path) => readText(path).trim();
const htmlToMd = (path) => htmlText(readText(path));

const EML_TEXT_TYPES = ['.txt', '.csv', '.md', '.json'];
const EML_ATTACH_MAX = 200 * 1024; // Largest attachment, in bytes, that the converter reads.

// Subject, main headers, the best text body, and a list of attachments.
function emlToMd(path, limits, { attachments = false } = {}) {
  const msg = eml.parseMessage(fs.readFileSync(path));
  const lines = ['# ' + (eml.headerText(msg, 'subject') || '(no subject)'), ''];
  for (const label of ['From', 'To', 'Cc', 'Date']) {
    const v = eml.headerText(msg, label);
    if (v) lines.push(`- **${label}:** ${v}`);
  }
  const part = eml.getBody(msg, ['plain', 'html']);
  if (part) {
    let text = part.text();
    if (part.type === 'text/html') text = htmlText(text);
    lines.push('', text.trim());
  }
  const names = [];
  const sections = [];
  for (const a of eml.attachments(msg)) {
    const name = (a.filename || '(unnamed)').split(/\s+/).filter(Boolean).join(' ');
    if (!attachments) {
      names.push(`- ${name} (${a.type})`);
      continue;
    }
    const size = a.payload().length;
    const readable = EML_TEXT_TYPES.includes(posix.extname(name.toLowerCase()));
    const over = readable && size > EML_ATTACH_MAX;
    names.push(`- ${name} (${a.type}, ${size} bytes` + (over ? ', not read: over 200 KB)' : ')'));
    if (readable && !over) {
      let text = a.text().trim();
      if (name.toLowerCase().endsWith('.csv')) text = mdTable(parseCsv(text));
      sections.push('', `### Attachment: ${name}`, '', text);
    }
  }
  if (names.length) lines.push('', '## Attachments', '', ...names, ...sections);
  return lines.join('\n').trim();
}

const CONVERTERS = {
  '.docx': docxToMd, '.xlsx': xlsxToMd, '.pptx': pptxToMd, '.csv': csvToMd, '.txt': txtToMd,
  '.html': htmlToMd, '.htm': htmlToMd, '.eml': emlToMd,
};
const ZIP_TYPES = new Set(['.docx', '.xlsx', '.pptx']); // Converters that take zip limits.

module.exports = { CONVERTERS, ZIP_TYPES, docxToMd, xlsxToMd, pptxToMd, csvToMd, txtToMd, htmlToMd, emlToMd };
