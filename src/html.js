'use strict';
// HTML to Markdown, for .html files and email bodies.
const { mdTable } = require('./table');

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®',
  trade: '™', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', euro: '€', pound: '£', yen: '¥', cent: '¢',
  laquo: '«', raquo: '»', bull: '•', middot: '·', deg: '°',
  plusmn: '±', times: '×', divide: '÷',
};
// Names that HTML accepts without the closing semicolon.
const LEGACY = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg', 'pound', 'yen', 'cent',
  'laquo', 'raquo', 'middot', 'deg', 'plusmn', 'times', 'divide']);

function unescapeHtml(s) {
  return s.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*)(;?)/g, (m, e, semi) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '�';
      return String.fromCodePoint(cp);
    }
    if (e in NAMED && (semi || LEGACY.has(e))) return NAMED[e];
    return m;
  });
}

const SKIP = new Set(['script', 'style', 'head']);
const TAG_OPEN = /<([A-Za-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/y;
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g;

function parseAttrs(text) {
  const attrs = {};
  let m;
  ATTR.lastIndex = 0;
  while ((m = ATTR.exec(text)) !== null) {
    const v = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
    attrs[m[1].toLowerCase()] = v === undefined ? null : unescapeHtml(v);
  }
  return attrs;
}

class Converter {
  constructor() {
    this.out = [];
    this.skip = 0;
    this.rows = null;
    this.row = null;
    this.cell = null;
    this.href = null;
  }

  put(text) {
    if (this.cell !== null) this.cell.push(text);
    else if (this.rows === null) this.out.push(text);
  }

  start(tag, attrs) {
    if (SKIP.has(tag)) this.skip++;
    else if (tag === 'a' && !this.skip) {
      const href = attrs.href;
      if (href) {
        this.href = href.trim().replace(/ /g, '%20');
        this.put('[');
      }
    } else if (/^h[1-6]$/.test(tag)) this.out.push('\n\n' + '#'.repeat(Number(tag[1])) + ' ');
    else if (tag === 'p' || tag === 'div') this.out.push('\n\n');
    else if (tag === 'br') this.out.push('\n');
    else if (tag === 'li') this.out.push('\n- ');
    else if (tag === 'table') this.rows = [];
    else if (tag === 'tr' && this.rows !== null) this.row = [];
    else if ((tag === 'td' || tag === 'th') && this.row !== null) this.cell = [];
  }

  end(tag) {
    if (SKIP.has(tag)) this.skip--;
    else if (tag === 'a' && this.href) {
      this.put(`](${this.href})`);
      this.href = null;
    } else if ((tag === 'td' || tag === 'th') && this.cell !== null) {
      this.row.push(this.cell.join('').split(/\s+/).filter(Boolean).join(' '));
      this.cell = null;
    } else if (tag === 'tr' && this.row !== null) {
      this.rows.push(this.row);
      this.row = null;
    } else if (tag === 'table' && this.rows !== null) {
      this.out.push('\n\n' + mdTable(this.rows) + '\n\n');
      this.rows = null;
    }
  }

  data(text) {
    if (!this.skip) this.put(text);
  }
}

// Walk the text like a forgiving HTML parser. An unfinished tag at the end is dropped.
function htmlText(input) {
  const c = new Converter();
  const n = input.length;
  let i = 0;
  let raw = null; // Name of a script or style element whose content is plain text.
  while (i < n) {
    if (raw) {
      const m = new RegExp(`</${raw}\\s*>`, 'i').exec(input.slice(i));
      const j = m ? i + m.index : n;
      c.data(input.slice(i, j));
      if (!m) { i = n; break; }
      c.end(raw);
      raw = null;
      i = j + m[0].length;
      continue;
    }
    const lt = input.indexOf('<', i);
    if (lt < 0) { c.data(unescapeHtml(input.slice(i))); break; }
    if (lt > i) c.data(unescapeHtml(input.slice(i, lt)));
    i = lt;
    if (input.startsWith('<!--', i)) {
      const e = input.indexOf('-->', i + 4);
      if (e < 0) break;
      i = e + 3;
    } else if (input.startsWith('<!', i) || input.startsWith('<?', i)) {
      const e = input.indexOf('>', i);
      if (e < 0) break;
      i = e + 1;
    } else if (/^<\/[A-Za-z]/.test(input.slice(i, i + 3))) {
      const e = input.indexOf('>', i);
      if (e < 0) break;
      const m = /^<\/([A-Za-z][^\s/>]*)/.exec(input.slice(i, e + 1));
      c.end(m[1].toLowerCase());
      i = e + 1;
    } else if (/^<[A-Za-z]/.test(input.slice(i, i + 2))) {
      TAG_OPEN.lastIndex = i;
      const m = TAG_OPEN.exec(input);
      if (!m) break;
      const tag = m[1].toLowerCase();
      const selfClosing = m[2].endsWith('/');
      c.start(tag, parseAttrs(selfClosing ? m[2].slice(0, -1) : m[2]));
      if (selfClosing) c.end(tag);
      else if (tag === 'script' || tag === 'style') raw = tag;
      i = TAG_OPEN.lastIndex;
    } else if (i + 1 < n) {
      c.data('<');
      i += 1;
    } else break;
  }
  let text = c.out.join('');
  text = text.replace(/[ \t]+\n/g, '\n');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { htmlText };
