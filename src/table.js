'use strict';
// Render rows as a Markdown table. The first row is the header.
function mdTable(rows) {
  let r = rows.filter((x) => x.length > 0)
    .map((x) => x.map((c) => String(c).replace(/\|/g, '\\|').replace(/\n/g, ' ')));
  if (!r.length) return '';
  const width = Math.max(...r.map((x) => x.length));
  r = r.map((x) => x.concat(Array(width - x.length).fill('')));
  const out = ['| ' + r[0].join(' | ') + ' |', '|' + ' --- |'.repeat(width)];
  for (const x of r.slice(1)) out.push('| ' + x.join(' | ') + ' |');
  return out.join('\n');
}

module.exports = { mdTable };
