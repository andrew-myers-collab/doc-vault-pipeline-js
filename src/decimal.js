'use strict';
// Exact decimal arithmetic for number formats. A value is {neg, coef (BigInt), scale}.
const DEC = /^\s*([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?\s*$/;

function parseDecimal(raw) {
  const m = DEC.exec(raw);
  if (!m) return null;
  const frac = m[3] !== undefined ? m[3] : (m[4] || '');
  const digits = (m[2] || '') + frac;
  return { neg: m[1] === '-', coef: BigInt(digits || '0'), scale: frac.length - (m[5] ? parseInt(m[5], 10) : 0) };
}

const pow10 = (n) => 10n ** BigInt(n);

// Round to `places` decimals, half away from zero (Python ROUND_HALF_UP).
function quantize(d, places) {
  let coef = d.coef;
  if (d.scale <= places) coef *= pow10(places - d.scale);
  else {
    const div = pow10(d.scale - places);
    const q = coef / div;
    coef = (coef % div) * 2n >= div ? q + 1n : q;
  }
  return { neg: d.neg, coef, scale: places };
}

// Fixed notation of the magnitude, for example 1234.50.
function fixed(d, grouping) {
  const s = d.coef.toString().padStart(d.scale + 1, '0');
  let int = d.scale ? s.slice(0, -d.scale) : s;
  if (grouping) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return d.scale ? `${int}.${s.slice(-d.scale)}` : int;
}

const isNegative = (d) => d.neg && d.coef !== 0n;

function formatNumber(raw, kind) {
  const d = parseDecimal(raw);
  if (!d) return raw;
  if (kind === 'elapsed') {
    const q = quantize({ neg: d.neg, coef: d.coef * 86400n, scale: d.scale }, 0);
    const secs = q.coef;
    const h = secs / 3600n;
    const rest = secs % 3600n;
    const pad = (x) => x.toString().padStart(2, '0');
    return `${isNegative(q) ? '-' : ''}${h}:${pad(rest / 60n)}:${pad(rest % 60n)}`;
  }
  if (kind === 'currency') {
    const q = quantize(d, 2);
    return `${isNegative(q) ? '-' : ''}$${fixed(q, true)}`;
  }
  const places = parseInt(kind.split(':')[1], 10);
  const q = quantize({ neg: d.neg, coef: d.coef * 100n, scale: d.scale }, places);
  return `${isNegative(q) ? '-' : ''}${fixed(q, false)}%`;
}

module.exports = { formatNumber };
