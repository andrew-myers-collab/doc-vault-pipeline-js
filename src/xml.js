'use strict';
// A small XML reader. It builds a tree like Python ElementTree: tags and
// attribute names are "{namespace}local", and `text` is the text before the first child.
const { PyError } = require('./util');

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

class XmlNode {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.text = '';
  }

  get(name, fallback) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : fallback;
  }

  // Direct child by tag; a path such as "a/b" walks down.
  find(path) {
    let node = this;
    for (const tag of path.split(/\/(?=\{)/)) {
      node = node.children.find((c) => c.tag === tag);
      if (!node) return null;
    }
    return node;
  }

  findall(tag) {
    return this.children.filter((c) => c.tag === tag);
  }

  // This node and all descendants in document order.
  * iter(tag) {
    if (!tag || this.tag === tag) yield this;
    for (const c of this.children) yield* c.iter(tag);
  }
}

function decode(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z_][\w.-]*);/g, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!(cp > 0 && cp <= 0x10ffff)) throw new PyError('ParseError', 'reference to invalid character number');
      return String.fromCodePoint(cp);
    }
    if (e in ENTITIES) return ENTITIES[e];
    throw new PyError('ParseError', `undefined entity &${e};`);
  });
}

const START = /<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseXml(input) {
  let src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  src = src.replace(/\r\n?/g, '\n');
  const stack = [];
  let root = null;
  let i = 0;
  const n = src.length;
  const fail = (msg) => { throw new PyError('ParseError', msg); };
  const resolve = (name, ns, isAttr) => {
    const k = name.indexOf(':');
    if (k < 0) return !isAttr && ns[''] ? `{${ns['']}}${name}` : name;
    const prefix = name.slice(0, k);
    const uri = prefix === 'xml' ? XML_NS : ns[prefix];
    if (uri === undefined) fail(`unbound prefix: ${name}`);
    return `{${uri}}${name.slice(k + 1)}`;
  };
  while (i < n) {
    if (src[i] !== '<') {
      let next = src.indexOf('<', i);
      if (next < 0) next = n;
      const top = stack[stack.length - 1];
      if (top && top.node.children.length === 0) top.node.text += decode(src.slice(i, next));
      i = next;
      continue;
    }
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end < 0) fail('unclosed comment');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i);
      if (end < 0) fail('unclosed CDATA section');
      const top = stack[stack.length - 1];
      if (top && top.node.children.length === 0) top.node.text += src.slice(i + 9, end);
      i = end + 3;
    } else if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i);
      if (end < 0) fail('unclosed processing instruction');
      i = end + 2;
    } else if (src.startsWith('<!', i)) {
      let depth = 0;
      let j = i + 2;
      for (; j < n; j++) {
        if (src[j] === '[') depth++;
        else if (src[j] === ']') depth--;
        else if (src[j] === '>' && depth <= 0) break;
      }
      if (j >= n) fail('unclosed declaration');
      i = j + 1;
    } else if (src.startsWith('</', i)) {
      const end = src.indexOf('>', i);
      if (end < 0) fail('unclosed token');
      const name = src.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.raw !== name) fail('mismatched tag');
      i = end + 1;
    } else {
      START.lastIndex = i;
      const m = START.exec(src);
      if (!m) fail('not well-formed (invalid token)');
      const parent = stack[stack.length - 1];
      const ns = Object.assign({}, parent ? parent.ns : {});
      const rawAttrs = [];
      let a;
      ATTR.lastIndex = 0;
      while ((a = ATTR.exec(m[2])) !== null) {
        const value = decode((a[2] !== undefined ? a[2] : a[3]).replace(/[\n\t]/g, ' '));
        if (a[1] === 'xmlns') ns[''] = value;
        else if (a[1].startsWith('xmlns:')) ns[a[1].slice(6)] = value;
        else rawAttrs.push([a[1], value]);
      }
      const node = new XmlNode(resolve(m[1], ns, false));
      for (const [k, v] of rawAttrs) node.attrs[resolve(k, ns, true)] = v;
      if (parent) parent.node.children.push(node);
      else if (root) fail('junk after document element');
      else root = node;
      if (!m[3]) stack.push({ node, raw: m[1], ns });
      i = START.lastIndex;
    }
  }
  if (stack.length) fail('no element found');
  if (!root) fail('no element found');
  return root;
}

module.exports = { parseXml, XmlNode };
