'use strict';
// Generate synthetic sample documents. All secrets here are fake and planted on purpose.
const fs = require('node:fs');
const path = require('node:path');
const { writeZip } = require('./zip');

// Fake values. They match the detector shapes but open nothing.
const FAKE_AWS = 'AKIAIOSFODNN7EXAMPLE';
const FAKE_CONN = 'Server=db.example.test;Database=demo;User Id=demo_user;Password=Dem0P@ssw0rd!';
const FAKE_BEARER = 'Bearer eyJhbGciOiJub25lIn0.ZmFrZS1wYXlsb2FkLW5vdC1yZWFs.ZmFrZXNpZw';
const FAKE_ENTROPY = 'q8Zk2Lw9Xv3Rt7Yb1Nm5Hc4Jd6Fg0Sp';

// MT19937, so the fake key has the same text as the key of the original samples.
class MersenneTwister {
  constructor(seed) {
    this.mt = new Uint32Array(624);
    this.index = 624;
    this._initByArray([seed]);
  }

  _initGenrand(s) {
    const mt = this.mt;
    mt[0] = s >>> 0;
    for (let i = 1; i < 624; i++) mt[i] = (Math.imul(1812433253, mt[i - 1] ^ (mt[i - 1] >>> 30)) + i) >>> 0;
  }

  _initByArray(key) {
    const mt = this.mt;
    this._initGenrand(19650218);
    let i = 1;
    let j = 0;
    for (let k = Math.max(624, key.length); k > 0; k--) {
      mt[i] = ((mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1664525)) + key[j] + j) >>> 0;
      i++;
      j++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
      if (j >= key.length) j = 0;
    }
    for (let k = 623; k > 0; k--) {
      mt[i] = ((mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1566083941)) - i) >>> 0;
      i++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    mt[0] = 0x80000000;
  }

  _next() {
    const mt = this.mt;
    if (this.index >= 624) {
      for (let k = 0; k < 624; k++) {
        const y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
        mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.index = 0;
    }
    let y = mt[this.index++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  // Same as Python random.choice for a sequence of 64 items.
  choice64() {
    for (;;) {
      const r = this._next() >>> 25; // getrandbits(7)
      if (r < 64) return r;
    }
  }
}

function fakeKey() {
  const rng = new MersenneTwister(1001);
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const body = [];
  for (let n = 0; n < 4; n++) {
    let line = '';
    for (let k = 0; k < 64; k++) line += b64[rng.choice64()];
    body.push(line);
  }
  return ['-----BEGIN RSA PRIVATE KEY-----', ...body, '-----END RSA PRIVATE KEY-----'].join('\n');
}

const escape = (s, quote) => {
  let r = String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (quote) r = r.replace(/"/g, '&quot;');
  return r;
};
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

// paragraphs: list of [style or null, text]. header and footer: text or null.
// links: [text, URL] pairs, each in its own paragraph. footnotes: list of text.
// comments: [author, text] pairs. rawBody: extra XML placed after the table.
function makeDocx(file, paragraphs, { table = null, header = null, footer = null, links = [],
  footnotes = [], comments = [], rawBody = '' } = {}) {
  let ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  if (links.length) ns += ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  let body = '';
  for (const [style, text] of paragraphs) {
    const ppr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '';
    body += `<w:p>${ppr}<w:r><w:t>${escape(text)}</w:t></w:r></w:p>`;
  }
  if (table) {
    body += '<w:tbl>' + table.map((row) => '<w:tr>' + row.map(
      (c) => `<w:tc><w:p><w:r><w:t>${escape(c)}</w:t></w:r></w:p></w:tc>`).join('') + '</w:tr>').join('') + '</w:tbl>';
  }
  body += links.map(([text], i) => `<w:p><w:hyperlink r:id="rIdL${i + 1}"><w:r><w:t>${escape(text)}</w:t></w:r></w:hyperlink></w:p>`).join('') + rawBody;
  const files = { 'word/document.xml': `${XML_HEAD}<w:document ${ns}><w:body>${body}</w:body></w:document>` };
  if (links.length) {
    const rel = links.map(([, url], i) => `<Relationship Id="rIdL${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escape(url, true)}" TargetMode="External"/>`).join('');
    files['word/_rels/document.xml.rels'] = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel}</Relationships>`;
  }
  if (footnotes.length) {
    const notes = '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
      + footnotes.map((t, i) => `<w:footnote w:id="${i + 1}"><w:p><w:r><w:t>${escape(t)}</w:t></w:r></w:p></w:footnote>`).join('');
    files['word/footnotes.xml'] = `${XML_HEAD}<w:footnotes ${ns}>${notes}</w:footnotes>`;
  }
  if (comments.length) {
    const notes = comments.map(([a, t], i) => `<w:comment w:id="${i}" w:author="${escape(a)}"><w:p><w:r><w:t>${escape(t)}</w:t></w:r></w:p></w:comment>`).join('');
    files['word/comments.xml'] = `${XML_HEAD}<w:comments ${ns}>${notes}</w:comments>`;
  }
  for (const [kind, text] of [['header', header], ['footer', footer]]) {
    if (text) {
      const tag = kind === 'header' ? 'hdr' : 'ftr';
      files[`word/${kind}1.xml`] = `${XML_HEAD}<w:${tag} ${ns}><w:p><w:r><w:t>${escape(text)}</w:t></w:r></w:p></w:${tag}>`;
    }
  }
  writeZip(file, files);
}

// A numeric cell with a number format: a code such as "dd/mm/yyyy" or a built-in id such as 9.
class Fmt { constructor(serial, code) { this.serial = serial; this.code = code; } }
// A cell with a formula and its stored value (a number or text).
class Formula { constructor(value, formula) { this.value = value; this.formula = formula; } }
// A calendar date, or a date with a time of day.
class DateCell { constructor(y, m, d, h = null, mi = 0) { Object.assign(this, { y, m, d, h, mi }); } }

// sheets: {name: rows}. Text cells use inline strings; numbers stay numeric.
function makeXlsx(file, sheets, { date1904 = false } = {}) {
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const rns = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const codes = []; // Format codes (text) or built-in ids (number). Style index is 3 + position.
  const files = {};
  let sheetTags = '';
  let relTags = '';
  let styled = false;
  Object.entries(sheets).forEach(([name, rows], si) => {
    const i = si + 1;
    let xml = '';
    rows.forEach((row, r0) => {
      const r = r0 + 1;
      let cells = '';
      row.forEach((val, c) => {
        const ref = `${String.fromCharCode(65 + c)}${r}`;
        if (val instanceof Fmt) {
          if (!codes.includes(val.code)) codes.push(val.code);
          cells += `<c r="${ref}" s="${3 + codes.indexOf(val.code)}"><v>${val.serial}</v></c>`;
          styled = true;
        } else if (val instanceof Formula) {
          if (typeof val.value === 'string') cells += `<c r="${ref}" t="str"><f>${escape(val.formula)}</f><v>${escape(val.value)}</v></c>`;
          else cells += `<c r="${ref}"><f>${escape(val.formula)}</f><v>${val.value}</v></c>`;
        } else if (val instanceof DateCell && val.h !== null) {
          const serial = (Date.UTC(val.y, val.m - 1, val.d, val.h, val.mi) - base) / 1000 / 86400;
          cells += `<c r="${ref}" s="2"><v>${serial.toFixed(10)}</v></c>`;
          styled = true;
        } else if (val instanceof DateCell) {
          const days = Math.round((Date.UTC(val.y, val.m - 1, val.d) - base) / 86400000);
          cells += `<c r="${ref}" s="1"><v>${days}</v></c>`;
          styled = true;
        } else if (typeof val === 'number') cells += `<c r="${ref}"><v>${val}</v></c>`;
        else cells += `<c r="${ref}" t="inlineStr"><is><t>${escape(val)}</t></is></c>`;
      });
      xml += `<row r="${r}">${cells}</row>`;
    });
    files[`xl/worksheets/sheet${i}.xml`] = `${XML_HEAD}<worksheet ${ns}><sheetData>${xml}</sheetData></worksheet>`;
    sheetTags += `<sheet name="${escape(name)}" sheetId="${i}" r:id="rId${i}"/>`;
    relTags += `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`;
  });
  if (styled) {
    const texts = codes.filter((c) => typeof c === 'string');
    const fmts = texts.map((code, k) => `<numFmt numFmtId="${164 + k}" formatCode="${escape(code, true)}"/>`).join('');
    const xfs = ['<xf numFmtId="0"/>', '<xf numFmtId="14"/>', '<xf numFmtId="22"/>'];
    for (const c of codes) xfs.push(`<xf numFmtId="${typeof c === 'number' ? c : 164 + texts.indexOf(c)}"/>`);
    files['xl/styles.xml'] = `${XML_HEAD}<styleSheet ${ns}><numFmts count="${texts.length}">${fmts}</numFmts><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs></styleSheet>`;
    relTags += '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>';
  }
  const pr = date1904 ? '<workbookPr date1904="1"/>' : '';
  files['xl/workbook.xml'] = `${XML_HEAD}<workbook ${ns} ${rns}>${pr}<sheets>${sheetTags}</sheets></workbook>`;
  files['xl/_rels/workbook.xml.rels'] = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTags}</Relationships>`;
  writeZip(file, files);
}

// slides: list of lists of strings. The first string is the title.
// notes: optional list, one entry per slide: a list of note lines or null.
// The notes of slide N go in notesSlide(N+1), so a file name never equals the slide number.
function makePptx(file, slides, notes = []) {
  const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const files = {};
  slides.forEach((lines, k) => {
    const paras = lines.map((t) => `<a:p><a:r><a:t>${escape(t)}</a:t></a:r></a:p>`).join('');
    files[`ppt/slides/slide${k + 1}.xml`] = `${XML_HEAD}<p:sld ${ns}><p:cSld><p:spTree><p:sp><p:txBody>${paras}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  });
  notes.forEach((lines, k) => {
    if (!lines) return;
    const i = k + 1;
    const n = i + 1;
    const body = lines.map((t) => `<a:p><a:r><a:t>${escape(t)}</a:t></a:r></a:p>`).join('');
    files[`ppt/notesSlides/notesSlide${n}.xml`] = `${XML_HEAD}<p:notes ${ns}><p:cSld><p:spTree>`
      + '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>'
      + '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>'
      + `<p:txBody>${body}</p:txBody></p:sp>`
      + '<p:sp><p:nvSpPr><p:cNvPr id="4" name="Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" idx="5"/></p:nvPr></p:nvSpPr><p:spPr/>'
      + `<p:txBody><a:p><a:fld type="slidenum"><a:t>${i}</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`;
    files[`ppt/slides/_rels/slide${i}.xml.rels`] = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/></Relationships>`;
  });
  writeZip(file, files);
}

const BOUNDARY = '===============0987110583101584257==';

// Write a simple email. attachments: list of [file name, Buffer]. body is plain text.
function makeEml(file, subject, sender, to, body, attachments = []) {
  const head = [`Subject: ${subject}`, `From: ${sender}`, `To: ${to}`, 'Date: Mon, 02 Mar 2026 09:30:00 +0000'];
  const text = body.endsWith('\n') ? body : body + '\n';
  let out;
  if (!attachments.length) {
    out = head.concat(['Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: 7bit',
      'MIME-Version: 1.0', '', text]).join('\n');
  } else {
    const parts = [`--${BOUNDARY}`, 'Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: 7bit', '', text];
    for (const [name, data] of attachments) {
      const b64 = data.toString('base64').replace(/(.{76})/g, '$1\n');
      parts.push(`--${BOUNDARY}`, 'Content-Type: application/octet-stream', 'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${name}"`, 'MIME-Version: 1.0', '', b64, '');
    }
    parts.push(`--${BOUNDARY}--`, '');
    out = head.concat(['MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${BOUNDARY}"`, '']).concat(parts).join('\n');
  }
  fs.writeFileSync(file, out, 'utf8');
}

function listFiles(dir) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

// Write the sample folder. Return the list of files created.
// extras: also write an email and a note that show links, tags and inline suppression.
// rich: also write files for the Word, Excel, PowerPoint and email options (the demo uses it).
function generate(outDir, { extras = false, rich = false } = {}) {
  const out = String(outDir);
  const eng = path.join(out, 'engineering');
  const fin = path.join(out, 'finance');
  fs.mkdirSync(eng, { recursive: true });
  fs.mkdirSync(fin, { recursive: true });
  makeDocx(path.join(eng, 'deploy_runbook.docx'), [
    ['Heading1', 'Acme Distribution Deploy Runbook'],
    [null, 'Run the nightly sync for DEMO-1001 after the batch window.'],
    ['Heading2', 'Credentials'],
    [null, `Service account key: ${FAKE_AWS}`],
    [null, `Connection: ${FAKE_CONN}`],
  ], { table: [['Step', 'Owner'], ['Stage build', 'Team A'], ['Run smoke test', 'Team B']],
    header: 'Acme Distribution - Internal Use', footer: 'Confidential - DEMO-1001 draft' });
  makeXlsx(path.join(fin, 'budget.xlsx'), {
    Q1: [['Item', 'Cost'], ['Pallets', 1200], ['Labels', 340.5]],
    Notes: [['Key', 'Value'], ['api_token', FAKE_BEARER]],
    Dates: [['Event', 'Date'], ['Kickoff', new DateCell(2026, 1, 15)], ['Go live', new DateCell(2026, 3, 2, 9, 30)]],
  });
  makePptx(path.join(eng, 'kickoff.pptx'), [
    ['Project Kickoff', 'Goal: sync DEMO-1001 orders', 'Owner: Acme Distribution'],
    ['Access', `Shared secret: ${FAKE_ENTROPY}`],
  ]);
  fs.writeFileSync(path.join(fin, 'vendors.csv'), 'vendor,terms\nAcme Supply,Net 30\nDemo Freight Co,Net 45\n', 'utf8');
  fs.writeFileSync(path.join(eng, 'notes.txt'),
    'Meeting notes for the demo project.\n\nTemporary key, delete later:\n' + fakeKey() + '\n', 'utf8');
  fs.writeFileSync(path.join(eng, 'status.html'),
    '<html><head><title>x</title><style>p{}</style></head><body><h1>Status</h1>'
    + '<p>All systems <b>nominal</b>.</p><ul><li>Queue empty</li></ul>'
    + '<table><tr><th>Svc</th><th>State</th></tr><tr><td>sync</td><td>up</td></tr></table>'
    + '</body></html>', 'utf8');
  const logLines = [];
  for (let i = 1; i < 900; i++) logLines.push(`Log line ${i}: demo event processed for DEMO-${1000 + i}.`);
  fs.writeFileSync(path.join(eng, 'big_log.txt'), logLines.join('\n'), 'utf8');
  fs.writeFileSync(path.join(eng, 'image.bin'), Buffer.from([0, 1])); // Unsupported type: skipped.
  if (extras) {
    makeEml(path.join(eng, 'thread.eml'), 'Q1 vendor review', 'ana@example.test', 'team@example.test',
      'Hi team,\n\nPlease check [the budget](../finance/budget.xlsx) before Friday.\n'
      + 'The steps are in [[deploy_runbook.docx]].\n\nTags: #vendor-review #q1-planning\n');
    fs.writeFileSync(path.join(eng, 'legacy_notes.txt'),
      'Old notes. See [[thread.eml]] and [[missing_page]]. #vendor-review\n'
      + `Legacy key, already rotated: ${FAKE_AWS}  docvault:ignore\n`, 'utf8');
  }
  if (rich) {
    makeDocx(path.join(eng, 'design_review.docx'), [
      ['Heading1', 'Design Review'], [null, 'The plan for DEMO-1002 is in the wiki.']], {
      links: [['Design wiki', 'https://wiki.example.test/demo-1002']],
      footnotes: ['Numbers come from the DEMO-1002 pilot.'],
      comments: [['Reviewer A', 'Check the sizing before sign-off.']] });
    makeXlsx(path.join(fin, 'forecast.xlsx'), { Plan: [
      ['Item', 'Growth', 'Cost', 'Total'],
      ['Pallets', new Fmt(0.125, 10), new Fmt(1234.5, 7), new Formula(1388.81, 'C2*(1+B2)')],
      ['Hours', '', new Fmt(1.5, '[h]:mm'), '']] });
    makePptx(path.join(eng, 'review_deck.pptx'),
      [['Review Deck', 'Scope: DEMO-1002'], ['Next steps', 'Pilot in Q2']],
      [['Say that the pilot is small.'], null]);
    makeEml(path.join(eng, 'handoff.eml'), 'Pilot handoff', 'ana@example.test', 'team@example.test',
      'The pilot list is attached.',
      [['pilot.csv', Buffer.from('site,units\nNorth,12\nSouth,8\n')], ['photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1])]]);
  }
  return listFiles(out).sort();
}

module.exports = { generate, fakeKey, FAKE_AWS, FAKE_CONN, FAKE_BEARER, FAKE_ENTROPY, makeDocx, makeXlsx,
  makePptx, makeEml, Fmt, Formula, DateCell };
