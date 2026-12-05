'use strict';
// Split long Markdown into chunks on line boundaries.
const { PyError, cps, cpLen } = require('./util');

function splitText(text, maxChars) {
  if (cpLen(text) <= maxChars) return [text];
  if (maxChars === 0) throw new PyError('ValueError', 'range() arg 3 must not be zero');
  const chunks = [];
  let cur = [];
  let size = 0;
  for (const line of text.split('\n')) {
    const chars = cps(line);
    const pieces = [];
    if (maxChars > 0) for (let i = 0; i < chars.length; i += maxChars) pieces.push(chars.slice(i, i + maxChars).join(''));
    if (pieces.length === 0) pieces.push('');
    for (const piece of pieces) {
      const len = cpLen(piece);
      if (cur.length && size + len + 1 > maxChars) {
        chunks.push(cur.join('\n'));
        cur = [];
        size = 0;
      }
      cur.push(piece);
      size += len + 1;
    }
  }
  if (cur.length) chunks.push(cur.join('\n'));
  return chunks;
}

module.exports = { splitText };
