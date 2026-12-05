'use strict';
// Extract links and tags from converted text and build the vault link index.
const fs = require('node:fs');
const path = require('node:path');
const { jsonText, normpath, posix } = require('./util');

const MD_LINK = /!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const WIKI_LINK = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;
const TAG = /(?:^|(?<=\s))#([A-Za-z][\p{L}\p{N}_/-]{0,63})/gmu;
const CODE = /```.*?```|`[^`\n]*`/gs;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]{1,}:/;

// Percent-decode as UTF-8 and replace bad bytes, like Python unquote.
function unquote(s) {
  return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = Buffer.from(run.split('%').slice(1).map((h) => parseInt(h, 16)));
    return new TextDecoder('utf-8').decode(bytes);
  });
}

// Percent-encode like Python quote(s, safe="/").
function quote(s) {
  let out = '';
  for (const b of Buffer.from(s, 'utf8')) {
    const ch = String.fromCharCode(b);
    if (/[A-Za-z0-9_.\-~/]/.test(ch)) out += ch;
    else out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

// Split a URL into scheme, netloc and path (the parts that the index keeps).
function urlSplit(url) {
  let rest = url.replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '');
  let scheme = '';
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(rest);
  if (m) {
    scheme = m[1].toLowerCase();
    rest = rest.slice(m[0].length);
  }
  let netloc = '';
  if (rest.startsWith('//')) {
    const end = rest.slice(2).search(/[/?#]/);
    netloc = end < 0 ? rest.slice(2) : rest.slice(2, 2 + end);
    rest = end < 0 ? '' : rest.slice(2 + end);
  }
  const cut = rest.search(/[?#]/);
  return { scheme, netloc, path: cut < 0 ? rest : rest.slice(0, cut) };
}

// Keep scheme, host, port and path. Drop user info, query and fragment (they can hold secrets).
function cleanExternal(url) {
  const p = urlSplit(url);
  if (p.netloc) return `${p.scheme}://${p.netloc.slice(p.netloc.lastIndexOf('@') + 1)}${p.path}`;
  return `${p.scheme}:${p.path}`;
}

// Return a de-duplicated list of {kind, target}. Kinds: md, wiki, external.
function extractLinks(text) {
  const found = [];
  const seen = new Set();
  const add = (kind, target) => {
    const key = kind + '\u0000' + target;
    if (target && !seen.has(key)) {
      seen.add(key);
      found.push({ kind, target });
    }
  };
  for (const m of text.matchAll(MD_LINK)) {
    const raw = m[1];
    if (SCHEME.test(raw)) add('external', cleanExternal(raw));
    else add('md', unquote(raw.split('#')[0].split('?')[0]));
  }
  for (const m of text.matchAll(WIKI_LINK)) add('wiki', m[1].trim().replace(/\\/g, '/'));
  return found;
}

// Return the sorted, lower-case #tags in the text. Code spans are ignored.
function extractTags(text) {
  const tags = new Set();
  for (const m of text.replace(CODE, '').matchAll(TAG)) tags.add(m[1].replace(/[-/]+$/, '').toLowerCase());
  return [...tags].sort();
}

function resolveLink(src, link, sources, byName) {
  const { kind, target } = link;
  if (kind === 'external') return { kind: 'external', target, resolved: null };
  if (kind === 'md') {
    const p = target.startsWith('/') ? normpath(target.replace(/^\/+/, ''))
      : normpath(posix.join(posix.dirname(src), target));
    for (const cand of [p, p.endsWith('.md') ? p.slice(0, -3) : null]) {
      if (cand !== null && sources.has(cand)) return { kind: 'internal', target, resolved: cand };
    }
    return { kind: 'broken', target, resolved: null, reason: 'not found' };
  }
  // Wiki link: match a source path, or a unique file name or stem.
  if (sources.has(target)) return { kind: 'internal', target, resolved: target };
  const key = posix.basename(target).toLowerCase();
  let cands = byName.get(key) || byName.get(key.endsWith('.md') ? key.slice(0, -3) : '') || [];
  if (target.includes('/')) cands = cands.filter((c) => c.toLowerCase().endsWith(target.toLowerCase()));
  if (cands.length === 1) return { kind: 'internal', target, resolved: cands[0] };
  return { kind: 'broken', target, resolved: null, reason: cands.length ? 'ambiguous' : 'not found' };
}

// entries: {source: {links, tags}}. Return the index object.
function buildIndex(entries) {
  const sources = Object.keys(entries).sort();
  const known = new Set(sources);
  const byName = new Map();
  for (const s of sources) {
    const base = posix.basename(s).toLowerCase();
    const stem = base.slice(0, base.length - posix.extname(base).length);
    for (const key of new Set([base, stem])) {
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(s);
    }
  }
  const docs = {};
  for (const s of sources) docs[s] = { output: s + '.md', tags: entries[s].tags, links: [], backlinks: [] };
  const tags = Object.create(null);
  for (const s of sources) {
    for (const link of entries[s].links) {
      const out = resolveLink(s, link, known, byName);
      docs[s].links.push(out);
      if (out.kind === 'internal' && out.resolved !== s) docs[out.resolved].backlinks.push(s);
    }
    for (const t of entries[s].tags) {
      if (!tags[t]) tags[t] = [];
      tags[t].push(s);
    }
  }
  for (const d of Object.values(docs)) d.backlinks = [...new Set(d.backlinks)].sort();
  const sortedTags = Object.create(null);
  for (const t of Object.keys(tags).sort()) sortedTags[t] = tags[t];
  return { documents: docs, tags: sortedTags };
}

const link = (p) => `[${p}](${quote(p + '.md')})`;

// Write links.json and links.md into the vault root.
function writeIndex(outDir, index) {
  fs.writeFileSync(path.join(outDir, 'links.json'), jsonText(index, 2), 'utf8');
  const docs = index.documents;
  let broken = 0;
  for (const d of Object.values(docs)) broken += d.links.filter((x) => x.kind === 'broken').length;
  const lines = ['# Link index', '',
    `Documents: ${Object.keys(docs).length}. Tags: ${Object.keys(index.tags).length}. Broken links: ${broken}.`, ''];
  if (Object.keys(index.tags).length) {
    lines.push('## Tags', '');
    for (const [t, srcs] of Object.entries(index.tags)) lines.push(`- #${t}: ` + srcs.map(link).join(', '));
    lines.push('');
  }
  lines.push('## Documents', '');
  for (const [src, d] of Object.entries(docs)) {
    const out = d.links.filter((x) => x.kind === 'internal');
    const ext = d.links.filter((x) => x.kind === 'external').map((x) => x.target);
    const bad = d.links.filter((x) => x.kind === 'broken').map((x) => `${x.target} (${x.reason})`);
    lines.push(`### ${src}`, '');
    lines.push('- Tags: ' + (d.tags.map((t) => '#' + t).join(', ') || 'none'));
    lines.push('- Links to: ' + (out.map((x) => link(x.resolved)).join(', ') || 'none'));
    lines.push('- Linked from: ' + (d.backlinks.map(link).join(', ') || 'none'));
    if (ext.length) lines.push('- External: ' + ext.join(', '));
    if (bad.length) lines.push('- Broken: ' + bad.join(', '));
    lines.push('');
  }
  fs.writeFileSync(path.join(outDir, 'links.md'), lines.join('\n'), 'utf8');
}

module.exports = { extractLinks, extractTags, buildIndex, writeIndex, quote, unquote };
