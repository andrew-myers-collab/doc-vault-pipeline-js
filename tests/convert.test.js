'use strict';
// Tests for the converters and their helpers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { tmpDir } = require('./helpers');
const conv = require('../src/convert');
const samples = require('../src/samples');
const { parseCsv } = require('../src/csv');
const { splitText } = require('../src/split');
const { mdTable } = require('../src/table');
const { htmlText } = require('../src/html');
const { formatNumber } = require('../src/decimal');
const { parseXml } = require('../src/xml');
const { writeZip, openSafe } = require('../src/zip');

const dir = tmpDir('conv');
const file = (name) => path.join(dir, name);

test('mdTable escapes pipes and newlines, pads short rows, skips empty rows', () => {
  assert.equal(mdTable([['a|b', 'c'], [], ['1']]), '| a\\|b | c |\n| --- | --- |\n| 1 |  |');
  assert.equal(mdTable([]), '');
});

test('csv: quotes, doubled quotes, embedded newline, blank line', () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi"""\n\n"two\nlines",z\n'),
    [['a', 'b'], ['x, y', 'say "hi"'], [], ['two\nlines', 'z']]);
  assert.deepEqual(parseCsv('a,\n,,\nlast'), [['a', ''], ['', '', ''], ['last']]);
});

test('split: short text stays whole, long text breaks on lines, a long line is cut', () => {
  assert.deepEqual(splitText('abc', 10), ['abc']);
  assert.deepEqual(splitText('aa\nbb\ncc\ndd', 6), ['aa\nbb', 'cc\ndd']);
  assert.deepEqual(splitText('abcdefgh', 3), ['abc', 'def', 'gh']);
  assert.throws(() => splitText('abc', 0), (e) => e.pyType === 'ValueError');
});

test('number formats: percent, currency, elapsed time', () => {
  assert.equal(formatNumber('0.125', 'percent:0'), '13%');
  assert.equal(formatNumber('0.125', 'percent:2'), '12.50%');
  assert.equal(formatNumber('-1234.565', 'currency'), '-$1,234.57');
  assert.equal(formatNumber('1234.5', 'currency'), '$1,234.50');
  assert.equal(formatNumber('1.5', 'elapsed'), '36:00:00');
  assert.equal(formatNumber('abc', 'currency'), 'abc');
});

test('xml reader: namespaces, entities, CDATA, text before the first child', () => {
  const root = parseXml('<?xml version="1.0"?><a:r xmlns:a="urn:x" k="1&amp;2">t&lt;<![CDATA[<c>]]><a:b/>tail</a:r>');
  assert.equal(root.tag, '{urn:x}r');
  assert.equal(root.get('k'), '1&2');
  assert.equal(root.text, 't<<c>');
  assert.equal(root.children[0].tag, '{urn:x}b');
  assert.throws(() => parseXml('<a><b></a>'), (e) => e.pyType === 'ParseError');
});

test('html: headings, links, lists, tables; script and head are dropped', () => {
  const md = htmlText('<html><head><title>x</title></head><body><h2>Head &amp; more</h2><p>See <a href="https://e.test/a b">link</a></p>'
    + '<ul><li>one</li></ul><script>var a="<p>";</script><table><tr><th>A</th></tr><tr><td>1 | 2</td></tr></table></body></html>');
  assert.equal(md, '## Head & more\n\nSee [link](https://e.test/a%20b)\n- one\n\n| A |\n| --- |\n| 1 \\| 2 |');
});

test('txt: BOM and CRLF are removed, bad bytes become U+FFFD', () => {
  fs.writeFileSync(file('a.txt'), Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69, 0x0d, 0x0a, 0xff, 0x0a]));
  assert.equal(conv.txtToMd(file('a.txt')), 'hi\n�');
});

test('docx: headings, tables with merged cells, header, footer, links, notes, comments', () => {
  const merged = '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Wide</w:t></w:r></w:p></w:tc>'
    + '<w:tc><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  samples.makeDocx(file('a.docx'), [['Heading2', 'Title'], [null, 'Body']], { header: 'Head', footer: 'Foot',
    rawBody: merged, links: [['Wiki', 'https://w.example.test/a (b)']], footnotes: ['Note one'],
    comments: [['Ann', 'Check this']] });
  const md = conv.docxToMd(file('a.docx'));
  assert.equal(md, '> Header: Head\n\n## Title\n\nBody\n\n[Wiki](https://w.example.test/a%20%28b%29)\n\n'
    + '| Wide |  | C |\n| --- | --- | --- |\n\n> Footer: Foot\n\n## Footnotes\n\n1. Note one\n\n## Comments\n\n- Ann: Check this');
  assert.ok(!conv.docxToMd(file('a.docx'), undefined, { comments: false }).includes('## Comments'));
});

test('xlsx: dates, 1904 dates, percent, currency, elapsed time and optional formulas', () => {
  const { Fmt, Formula, DateCell } = samples;
  samples.makeXlsx(file('a.xlsx'), { S: [['k', 'v'], ['d', new DateCell(2026, 1, 15)], ['t', new DateCell(2026, 3, 2, 9, 30)],
    ['p', new Fmt(0.5, 9)], ['c', new Fmt(1234.5, 7)], ['e', new Fmt(1.5, '[h]:mm')], ['f', new Formula(3, 'A1+B1')]] });
  const md = conv.xlsxToMd(file('a.xlsx'));
  for (const want of ['| d | 2026-01-15 |', '| t | 2026-03-02 09:30:00 |', '| p | 50% |', '| c | $1,234.50 |',
    '| e | 36:00:00 |', '| f | 3 |']) assert.ok(md.includes(want), want);
  assert.ok(conv.xlsxToMd(file('a.xlsx'), undefined, { formulas: true }).includes('| f | 3 (=A1+B1) |'));
  samples.makeXlsx(file('b.xlsx'), { S: [['d'], [new DateCell(2026, 5, 1)]] }, { date1904: true });
  assert.ok(conv.xlsxToMd(file('b.xlsx')).includes('| 2026-05-01 |'));
});

test('xlsx: the false 29 February 1900 shifts serials below 60', () => {
  samples.makeXlsx(file('c.xlsx'), { S: [['d'], [new samples.Fmt(59, 14)], [new samples.Fmt(61, 14)]] });
  const md = conv.xlsxToMd(file('c.xlsx'));
  assert.ok(md.includes('| 1900-02-28 |'));
  assert.ok(md.includes('| 1900-03-01 |'));
});

test('pptx: title, bullets and speaker notes under the slide', () => {
  samples.makePptx(file('a.pptx'), [['Title', 'point a'], ['Two']], [['A note'], null]);
  assert.equal(conv.pptxToMd(file('a.pptx')), '## Slide 1: Title\n\n- point a\n\n### Notes\n\nA note\n\n## Slide 2: Two');
});

test('eml: headers, plain body first, attachment list; text attachments only on request', () => {
  samples.makeEml(file('a.eml'), 'Hello', 'a@example.test', 'b@example.test', 'Body text.',
    [['t.csv', Buffer.from('a,b\n1,2\n')], ['p.png', Buffer.from([1, 2, 3])]]);
  const plain = conv.emlToMd(file('a.eml'));
  assert.equal(plain, '# Hello\n\n- **From:** a@example.test\n- **To:** b@example.test\n- **Date:** Mon, 02 Mar 2026 09:30:00 +0000\n\n'
    + 'Body text.\n\n## Attachments\n\n- t.csv (application/octet-stream)\n- p.png (application/octet-stream)');
  const full = conv.emlToMd(file('a.eml'), undefined, { attachments: true });
  assert.ok(full.includes('- t.csv (application/octet-stream, 8 bytes)'));
  assert.ok(full.includes('### Attachment: t.csv\n\n| a | b |\n| --- | --- |\n| 1 | 2 |'));
});

test('eml: a text attachment over 200 KB is listed but not read', () => {
  samples.makeEml(file('big.eml'), 'Big', 'a@example.test', 'b@example.test', 'x',
    [['big.txt', Buffer.alloc(200 * 1024 + 1, 'a')]]);
  const md = conv.emlToMd(file('big.eml'), undefined, { attachments: true });
  assert.ok(md.includes(`- big.txt (application/octet-stream, ${200 * 1024 + 1} bytes, not read: over 200 KB)`));
  assert.ok(!md.includes('### Attachment'));
});

test('eml: an HTML-only message is converted to Markdown; no subject gives a placeholder', () => {
  fs.writeFileSync(file('h.eml'), 'From: a@example.test\nContent-Type: text/html; charset=utf-8\n\n<h1>Hi</h1><p>there</p>\n');
  assert.equal(conv.emlToMd(file('h.eml')), '# (no subject)\n\n- **From:** a@example.test\n\n# Hi\n\nthere');
});

function bombZip(name, entries) {
  writeZip(file(name), entries);
}

test('zip guard: a part with a very high compression ratio is refused', () => {
  bombZip('bomb.docx', { 'word/document.xml': '<w:document/>', 'word/big.bin': Buffer.alloc(3 * 1024 * 1024) });
  assert.throws(() => openSafe(file('bomb.docx')), (e) => e.pyType === 'ZipBombError' && /ratio/.test(e.message));
  assert.doesNotThrow(() => openSafe(file('bomb.docx'), { max_ratio: 100000 }));
});

test('zip guard: the total unzipped size limit and nested archives are checked', () => {
  bombZip('big.docx', { 'a.bin': Buffer.alloc(2048, 'x') });
  assert.throws(() => openSafe(file('big.docx'), { max_unzipped: 1000 }), (e) => /over the limit/.test(e.message));
  const inner = zlib.deflateRawSync(Buffer.from('x')); // not a zip: ignored
  bombZip('n1.docx', { 'word/document.xml': '<a/>', 'word/embed.xlsx': inner });
  assert.doesNotThrow(() => openSafe(file('n1.docx')));
  bombZip('in.zip', { 'x.txt': 'x' });
  const one = fs.readFileSync(file('in.zip'));
  bombZip('mid.zip', { 'in.zip': one });
  bombZip('n2.docx', { 'word/embed.zip': fs.readFileSync(file('mid.zip')) });
  assert.throws(() => openSafe(file('n2.docx')), (e) => /nested archive/.test(e.message));
});

test('zip: a file that is not a zip gives BadZipFile', () => {
  fs.writeFileSync(file('no.docx'), 'plain text');
  assert.throws(() => conv.docxToMd(file('no.docx')), (e) => e.pyType === 'BadZipFile' && e.message === 'File is not a zip file');
});
