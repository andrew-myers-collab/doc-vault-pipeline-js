'use strict';
// Read and write zip files with node:zlib. Read side includes the zip-bomb guard.
const zlib = require('node:zlib');
const fs = require('node:fs');
const { PyError, pyRepr } = require('./util');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const DEFAULT_LIMITS = {
  max_unzipped: 256 * 1024 * 1024, // Total uncompressed bytes per archive.
  max_ratio: 200, // Uncompressed size / compressed size per entry.
  ratio_min_size: 1024 * 1024, // The ratio check skips entries smaller than this.
  max_entries: 10000, // Entries per archive.
};
// Parts with these extensions are opened as nested archives, one level deep.
const NESTED_EXT = ['.zip', '.docx', '.xlsx', '.pptx', '.docm', '.xlsm', '.pptm', '.jar'];
const isNested = (name) => NESTED_EXT.some((e) => name.toLowerCase().endsWith(e));

class ZipFile {
  constructor(buf) {
    this.buf = buf;
    this.entries = [];
    this._load();
  }

  _load() {
    const buf = this.buf;
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new PyError('BadZipFile', 'File is not a zip file');
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    for (let k = 0; k < count; k++) {
      if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
        throw new PyError('BadZipFile', 'Bad magic number for central directory');
      }
      const nameLen = buf.readUInt16LE(p + 28);
      const extraLen = buf.readUInt16LE(p + 30);
      const commentLen = buf.readUInt16LE(p + 32);
      this.entries.push({
        flags: buf.readUInt16LE(p + 8),
        method: buf.readUInt16LE(p + 10),
        crc: buf.readUInt32LE(p + 16),
        compressSize: buf.readUInt32LE(p + 20),
        size: buf.readUInt32LE(p + 24),
        offset: buf.readUInt32LE(p + 42),
        name: buf.toString('utf8', p + 46, p + 46 + nameLen),
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  namelist() { return this.entries.map((e) => e.name); }

  has(name) { return this.entries.some((e) => e.name === name); }

  // Entry bytes. The declared size is a hard cap on the output.
  read(nameOrEntry) {
    const e = typeof nameOrEntry === 'string'
      ? this.entries.find((x) => x.name === nameOrEntry) : nameOrEntry;
    if (!e) {
      throw new PyError('KeyError', pyRepr(`There is no item named '${nameOrEntry}' in the archive`));
    }
    if (e.flags & 1) throw new PyError('RuntimeError', `File '${e.name}' is encrypted, password required for extraction`);
    const buf = this.buf;
    if (buf.readUInt32LE(e.offset) !== 0x04034b50) throw new PyError('BadZipFile', 'Bad magic number for file header');
    const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const raw = buf.subarray(start, start + e.compressSize);
    let out;
    if (e.method === 0) out = raw;
    else if (e.method === 8) {
      try {
        out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(e.size, 1) });
      } catch (err) {
        throw new PyError('BadZipFile', `Bad CRC-32 for file '${e.name}'`);
      }
    } else throw new PyError('NotImplementedError', `That compression method is not supported`);
    if (crc32(out) !== e.crc) throw new PyError('BadZipFile', `Bad CRC-32 for file '${e.name}'`);
    return out;
  }
}

class ZipBombError extends PyError {
  constructor(message) { super('ZipBombError', message); }
}

function checkRatio(entries, lim, prefix) {
  for (const e of entries) {
    if (e.size >= lim.ratio_min_size) {
      const ratio = e.size / Math.max(e.compressSize, 1);
      if (ratio > lim.max_ratio) {
        throw new ZipBombError(`entry ${prefix}${e.name} has compression ratio ${ratio.toFixed(0)}:1, limit ${lim.max_ratio}:1`);
      }
    }
  }
}

function checkTop(entries, lim) {
  if (entries.length > lim.max_entries) {
    throw new ZipBombError(`archive has ${entries.length} entries, limit ${lim.max_entries}`);
  }
  const total = entries.reduce((s, e) => s + e.size, 0);
  if (total > lim.max_unzipped) {
    throw new ZipBombError(`unzipped size ${total} bytes is over the limit of ${lim.max_unzipped} bytes`);
  }
  checkRatio(entries, lim, '');
}

function checkNested(z, lim) {
  let count = z.entries.length;
  let total = z.entries.reduce((s, e) => s + e.size, 0);
  for (const info of z.entries) {
    if (!isNested(info.name)) continue;
    let inner;
    try {
      inner = new ZipFile(z.read(info));
    } catch (err) {
      if (err.pyType === 'BadZipFile') continue; // Not a real archive. The converter never reads it.
      throw err;
    }
    if (inner.entries.some((i) => isNested(i.name))) {
      throw new ZipBombError(`${info.name} holds a nested archive: nesting is limited to one level`);
    }
    count += inner.entries.length;
    total += inner.entries.reduce((s, e) => s + e.size, 0);
    if (count > lim.max_entries) {
      throw new ZipBombError(`archive has ${count} entries with nested archives, limit ${lim.max_entries}`);
    }
    if (total > lim.max_unzipped) {
      throw new ZipBombError(`unzipped size ${total} bytes with nested archives is over the limit of ${lim.max_unzipped} bytes`);
    }
    checkRatio(inner.entries, lim, info.name + '/');
  }
}

// Open a zip file and refuse zip bombs before any entry is read.
function openSafe(path, limits) {
  const z = new ZipFile(fs.readFileSync(path));
  const lim = Object.assign({}, DEFAULT_LIMITS, limits || {});
  checkTop(z.entries, lim);
  checkNested(z, lim);
  return z;
}

// Write a zip with a fixed time stamp, so the same input gives the same bytes.
function writeZip(path, files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const [name, data] of Object.entries(files)) {
    const raw = Buffer.from(data, typeof data === 'string' ? 'utf8' : undefined);
    const comp = zlib.deflateRawSync(raw);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(comp.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(path, Buffer.concat([...parts, ...central, end]));
}

module.exports = { ZipFile, ZipBombError, openSafe, writeZip, crc32, DEFAULT_LIMITS };
