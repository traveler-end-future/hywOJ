import fs from 'node:fs';
import fsp from 'node:fs/promises';
import zlib from 'node:zlib';
import { Writable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// 流式 ZIP（deflate）写入器：逐文件读取并压缩写入磁盘，不在内存里堆积整包数据。
// 用于数据快照导出：data/ 可达 1.4GB，AdmZip 全内存打包会吃光小内存服务器的 RAM。
// 采用 ZIP32 + data descriptor（bit 3），限制单文件与整包偏移 < 4GB。

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

class CrcCounter extends Transform {
  constructor() {
    super();
    this._crc = 0xffffffff;
    this.size = 0;
  }
  _transform(chunk, _enc, cb) {
    let c = this._crc;
    for (let i = 0; i < chunk.length; i++) c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
    this._crc = c;
    this.size += chunk.length;
    cb(null, chunk);
  }
  digest() { return (this._crc ^ 0xffffffff) >>> 0; }
}

class FdWriter extends Writable {
  constructor(fh, state) {
    super({ highWaterMark: 1024 * 1024 });
    this.fh = fh;
    this.state = state;
  }
  _write(chunk, _enc, cb) {
    (async () => {
      let off = 0;
      while (off < chunk.length) {
        const { bytesWritten } = await this.fh.write(chunk, off, chunk.length - off, this.state.pos);
        if (!bytesWritten) throw new Error('写入压缩包失败');
        off += bytesWritten;
        this.state.pos += bytesWritten;
      }
    })().then(() => cb(), cb);
  }
}

function dosDateTime(d) {
  const date = d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date();
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const day = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, day };
}

function safeEntryName(name) {
  const s = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = s.split('/').filter(p => p && p !== '.');
  if (!parts.length || parts.some(p => p === '..') || s.includes('\0')) throw new Error('压缩包条目名非法：' + name);
  return parts.join('/');
}

async function writeBuf(fh, state, buf) {
  let off = 0;
  while (off < buf.length) {
    const { bytesWritten } = await fh.write(buf, off, buf.length - off, state.pos);
    if (!bytesWritten) throw new Error('写入压缩包失败');
    off += bytesWritten;
    state.pos += bytesWritten;
  }
}

/**
 * 把 entries（[{ name, path, mtime?, size? }]）流式打包成 ZIP。
 * 内存占用与单文件大小无关（1MB 高水位），并逐文件让出事件循环。
 * @returns {Promise<{ files: number, size: number, compressed: number }>}
 */
export async function writeZip(outPath, entries, { level = 1, onProgress } = {}) {
  const list = (entries || []).map(e => ({ ...e, name: safeEntryName(e.name) }));
  if (!list.length) throw new Error('没有可打包的文件');
  const tmpPath = outPath + '.part';
  const fh = await fsp.open(tmpPath, 'w');
  const state = { pos: 0 };
  const central = [];
  let totalBytes = 0;
  for (const e of list) {
    if (e.size === undefined) {
      const st = await fsp.stat(e.path).catch(() => null);
      if (st && st.isFile()) totalBytes += st.size;
    } else totalBytes += e.size;
  }
  let doneBytes = 0;
  try {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      let st;
      try { st = await fsp.stat(e.path); } catch { continue; }
      if (!st.isFile()) continue;
      const nameBuf = Buffer.from(e.name, 'utf8');
      const { time, day } = dosDateTime(e.mtime || st.mtime);
      const flags = 0x0808; // bit 3 data descriptor + bit 11 UTF-8
      const localOffset = state.pos;
      if (localOffset > 0xffffffff) throw new Error('压缩包超过 4GB，暂不支持（ZIP64）');
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(flags, 6);
      header.writeUInt16LE(8, 8); // deflate
      header.writeUInt16LE(time, 10);
      header.writeUInt16LE(day, 12);
      header.writeUInt32LE(0, 14); // crc32 (in data descriptor)
      header.writeUInt32LE(0, 18); // compressed size
      header.writeUInt32LE(0, 22); // uncompressed size
      header.writeUInt16LE(nameBuf.length, 26);
      header.writeUInt16LE(0, 28);
      await writeBuf(fh, state, header);
      await writeBuf(fh, state, nameBuf);

      const crcCounter = new CrcCounter();
      const deflate = zlib.createDeflateRaw({ level });
      const writer = new FdWriter(fh, state);
      await pipeline(fs.createReadStream(e.path, { highWaterMark: 1024 * 1024 }), crcCounter, deflate, writer);
      const crc = crcCounter.digest();
      const usize = crcCounter.size;
      const csize = state.pos - (localOffset + 30 + nameBuf.length);
      if (usize > 0xffffffff || csize > 0xffffffff) throw new Error('单个文件超过 4GB，暂不支持（ZIP64）');
      const desc = Buffer.alloc(16);
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(crc, 4);
      desc.writeUInt32LE(csize, 8);
      desc.writeUInt32LE(usize, 12);
      await writeBuf(fh, state, desc);
      central.push({ nameBuf, flags, time, day, crc, csize, usize, localOffset });
      doneBytes += st.size;
      onProgress?.({ index: i + 1, files: list.length, name: e.name, doneBytes, totalBytes });
      await new Promise(resolve => setImmediate(resolve));
    }
    if (!central.length) throw new Error('没有可打包的文件');
    if (state.pos > 0xffffffff) throw new Error('压缩包超过 4GB，暂不支持（ZIP64）');
    const cdOffset = state.pos;
    for (const c of central) {
      if (c.localOffset > 0xffffffff) throw new Error('压缩包超过 4GB，暂不支持（ZIP64）');
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(0x031e, 4); // made by Unix, 3.0
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(c.flags, 8);
      cd.writeUInt16LE(8, 10);
      cd.writeUInt16LE(c.time, 12);
      cd.writeUInt16LE(c.day, 14);
      cd.writeUInt32LE(c.crc, 16);
      cd.writeUInt32LE(c.csize, 20);
      cd.writeUInt32LE(c.usize, 24);
      cd.writeUInt16LE(c.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30);
      cd.writeUInt16LE(0, 32);
      cd.writeUInt16LE(0, 34);
      cd.writeUInt16LE(0, 36);
      cd.writeUInt32LE(0o100644 * 0x10000 >>> 0, 38);
      cd.writeUInt32LE(c.localOffset, 42);
      await writeBuf(fh, state, cd);
      await writeBuf(fh, state, c.nameBuf);
    }
    const cdSize = state.pos - cdOffset;
    if (central.length > 0xffff || cdOffset > 0xffffffff || cdSize > 0xffffffff) {
      throw new Error('压缩包条目或目录超过 ZIP32 限制');
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    eocd.writeUInt16LE(0, 20);
    await writeBuf(fh, state, eocd);
    await fh.sync();
    await fh.close();
    await fsp.rename(tmpPath, outPath);
    let totalCompressed = 0;
    for (const c of central) totalCompressed += c.csize;
    return { files: central.length, size: state.pos, compressed: totalCompressed };
  } catch (e) {
    try { await fh.close(); } catch { /* ignore */ }
    try { await fsp.unlink(tmpPath); } catch { /* ignore */ }
    throw e;
  }
}

export default writeZip;
