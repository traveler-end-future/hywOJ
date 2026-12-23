import zlib from 'node:zlib';

// Minimal, dependency-free PNG encoder/decoder for the paintboard.
// The board is RGB24 and the starter logo is a plain 8-bit RGB PNG, so a full
// PNG implementation (interlace, palettes, 16-bit) is unnecessary here.

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// CRC-32 lookup table (IEEE polynomial 0xEDB88320), built once at import.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

// Encode a raw RGB24 buffer as a PNG. Each scanline is prefixed with filter
// type 0 (None); zlib handles the actual compression. The board is large flat
// colour areas, so this shrinks 3.75 MB to a few KB in practice.
export function encodePng(rgb, width, height, level = 6) {
  if (!Buffer.isBuffer(rgb) || rgb.length !== width * height * 3) {
    throw new Error('RGB24 buffer size mismatch');
  }
  const stride = width * 3;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // colour type: truecolour RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Decode a non-interlaced 8-bit RGB/RGBA PNG into RGB24. Used only for the
// bundled starter logo; throws on unsupported colour types.
export function decodePngToRgb24(png) {
  if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('Not a PNG file');
  }
  let off = 8;
  let width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0;
  const idat = [];
  while (off + 12 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (off + 12 + len > png.length) throw new Error('Truncated PNG chunk');
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (depth=${bitDepth}, color=${colorType}, interlace=${interlace})`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idat));
  if (inflated.length < (stride + 1) * height) throw new Error('Truncated PNG image data');
  const out = Buffer.allocUnsafe(width * height * 3);
  let prev = Buffer.alloc(stride);
  let cur = Buffer.allocUnsafe(stride);
  let src = 0, dst = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[src++];
    for (let i = 0; i < stride; i++) {
      const x = inflated[src + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: v = x + paeth(a, b, c); break;
        default: throw new Error(`Bad PNG filter ${filter}`);
      }
      cur[i] = v & 0xff;
    }
    src += stride;
    for (let x = 0; x < width; x++) {
      const s = x * bpp;
      out[dst++] = cur[s];
      out[dst++] = cur[s + 1];
      out[dst++] = cur[s + 2];
    }
    const swap = prev; prev = cur; cur = swap;
  }
  return { width, height, rgb: out };
}

// Decode a non-interlaced PNG (8-bit RGB/RGBA, plus palette/gray variants that
// external image hosts commonly serve) into RGBA. Kept separate from
// decodePngToRgb24 so the starter-logo path stays small and strict.
export function decodePngToRgba(png) {
  if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('不是有效的 PNG 图片');
  }
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  while (off + 12 <= png.length) {
    const len = png.readUInt32BE(off);
    if (off + 12 + len > png.length) throw new Error('PNG 数据不完整');
    const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      if (data.length < 13) throw new Error('PNG 头部损坏');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (!width || !height) throw new Error('PNG 尺寸无效');
  if (interlace !== 0) throw new Error('暂不支持隔行扫描 PNG');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的 PNG 颜色类型 (${colorType})`);
  if (![1, 2, 4, 8, 16].includes(bitDepth)) throw new Error(`不支持的 PNG 位深 (${bitDepth})`);
  if (colorType === 3 && !palette) throw new Error('PNG 缺少调色板');
  const bitsPerPixel = channels * bitDepth;
  const bytesPerRow = Math.ceil(width * bitsPerPixel / 8);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const expected = (bytesPerRow + 1) * height;
  let inflated;
  try {
    inflated = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expected + 1024 });
  } catch {
    throw new Error('PNG 解压失败');
  }
  if (inflated.length < expected) throw new Error('PNG 图像数据不完整');
  const rgba = Buffer.allocUnsafe(width * height * 4);
  let prev = Buffer.alloc(bytesPerRow);
  let cur = Buffer.allocUnsafe(bytesPerRow);
  let src = 0, dst = 0;
  const maxSample = (1 << Math.min(bitDepth, 16)) - 1;
  const readSample = (row, index) => {
    if (bitDepth === 8) return row[index];
    if (bitDepth === 16) return row.readUInt16BE(index * 2);
    const bitPos = index * bitDepth;
    const byte = row[bitPos >> 3];
    const shift = 8 - bitDepth - (bitPos & 7);
    return (byte >> shift) & ((1 << bitDepth) - 1);
  };
  const to8 = v => bitDepth === 8 ? v : bitDepth === 16 ? (v >> 8) :
    Math.round(v * 255 / maxSample);
  let trnsGray = -1, trnsR = -1, trnsG = -1, trnsB = -1, trnsAlpha = null;
  if (trns) {
    if (colorType === 0 && trns.length >= 2) trnsGray = trns.readUInt16BE(0);
    else if (colorType === 2 && trns.length >= 6) {
      trnsR = trns.readUInt16BE(0); trnsG = trns.readUInt16BE(2); trnsB = trns.readUInt16BE(4);
    } else if (colorType === 3) trnsAlpha = trns;
  }
  for (let y = 0; y < height; y++) {
    const filter = inflated[src++];
    for (let i = 0; i < bytesPerRow; i++) {
      const x = inflated[src + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: v = x + paeth(a, b, c); break;
        default: throw new Error(`PNG 滤波器无效 (${filter})`);
      }
      cur[i] = v & 0xff;
    }
    src += bytesPerRow;
    for (let px = 0; px < width; px++) {
      let r = 0, g = 0, b = 0, a = 255;
      if (colorType === 3) {
        const idx = readSample(cur, px);
        r = palette[idx * 3] ?? 0;
        g = palette[idx * 3 + 1] ?? 0;
        b = palette[idx * 3 + 2] ?? 0;
        if (trnsAlpha && idx < trnsAlpha.length) a = trnsAlpha[idx];
      } else if (colorType === 0) {
        const raw = readSample(cur, px);
        r = g = b = to8(raw);
        if (trnsGray >= 0 && raw === trnsGray) a = 0;
      } else if (colorType === 4) {
        const raw = readSample(cur, px * 2);
        r = g = b = to8(raw);
        a = to8(readSample(cur, px * 2 + 1));
      } else if (colorType === 2) {
        const rr = readSample(cur, px * 3), gg = readSample(cur, px * 3 + 1), bb = readSample(cur, px * 3 + 2);
        r = to8(rr); g = to8(gg); b = to8(bb);
        if (trnsR >= 0 && rr === trnsR && gg === trnsG && bb === trnsB) a = 0;
      } else {
        const rr = readSample(cur, px * 4), gg = readSample(cur, px * 4 + 1),
          bb = readSample(cur, px * 4 + 2), aa = readSample(cur, px * 4 + 3);
        r = to8(rr); g = to8(gg); b = to8(bb); a = to8(aa);
      }
      rgba[dst++] = r; rgba[dst++] = g; rgba[dst++] = b; rgba[dst++] = a;
    }
    const swap = prev; prev = cur; cur = swap;
  }
  return { width, height, rgba };
}
