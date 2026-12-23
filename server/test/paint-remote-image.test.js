import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import jpeg from 'jpeg-js';

import { encodePng, decodePngToRgba } from '../src/core/png.js';
import {
  isBlockedAddress, fetchRemoteImage, decodeRemoteImage, computeImageTarget,
  resizeRgba, RemoteImageError,
} from '../src/core/remoteImage.js';
import { initPaintboard, shutdownPaintboard, paintRgbaImage, boardPixel } from '../src/core/paintboard.js';

test('isBlockedAddress rejects private, loopback and reserved addresses', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', 'not-an-ip',
  ]) {
    assert.equal(isBlockedAddress(ip), true, `${ip} should be blocked`);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
    assert.equal(isBlockedAddress(ip), false, `${ip} should be allowed`);
  }
});

test('fetchRemoteImage refuses localhost and private literals without network access', async () => {
  for (const url of [
    'http://127.0.0.1/x.png', 'http://localhost/x.png', 'http://[::1]/x.png',
    'http://169.254.169.254/latest/meta-data',
  ]) {
    await assert.rejects(() => fetchRemoteImage(url, { timeoutMs: 1000 }), err => {
      assert.ok(err instanceof RemoteImageError);
      assert.equal(err.status, 403);
      return true;
    }, url);
  }
  await assert.rejects(() => fetchRemoteImage('file:///etc/passwd', { timeoutMs: 1000 }), err => {
    assert.ok(err instanceof RemoteImageError);
    assert.equal(err.status, 400);
    return true;
  });
});

test('decodeRemoteImage decodes PNG and JPEG into RGBA', () => {
  const w = 2, h = 1;
  const rgb = Buffer.from([10, 20, 30, 40, 50, 60]);
  const png = decodeRemoteImage(encodePng(rgb, w, h));
  assert.equal(png.format, 'png');
  assert.equal(png.width, w);
  assert.equal(png.height, h);
  assert.deepEqual([...png.rgba], [10, 20, 30, 255, 40, 50, 60, 255]);

  const src = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  const encoded = jpeg.encode({ data: src, width: 2, height: 2 }, 100);
  const decoded = decodeRemoteImage(encoded.data);
  assert.equal(decoded.format, 'jpeg');
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 2);
  assert.equal(decoded.rgba.length, 2 * 2 * 4);

  assert.throws(() => decodeRemoteImage(Buffer.from('<svg></svg>')), err => {
    assert.ok(err instanceof RemoteImageError);
    assert.equal(err.status, 415);
    return true;
  });
});

test('decodePngToRgba handles alpha RGBA PNG data', () => {
  // 1x1 RGBA red with 50% alpha, built from the same encoder's RGB path is not
  // possible, so verify through a tiny handcrafted chunk stream.
  const png = makeRgbaPng(1, 1, Buffer.from([200, 100, 50, 128]));
  const out = decodePngToRgba(png);
  assert.deepEqual([...out.rgba], [200, 100, 50, 128]);
});

test('computeImageTarget follows scale, fit, centering and clamping rules', () => {
  assert.deepEqual(computeImageTarget(100, 50), { x: 1200, y: 225, width: 100, height: 50 });
  assert.deepEqual(computeImageTarget(100, 50, { scale: 2 }), { x: 1150, y: 200, width: 200, height: 100 });
  assert.deepEqual(computeImageTarget(100, 50, { width: 200, x: 10, y: 20 }), { x: 10, y: 20, width: 200, height: 100 });
  const huge = computeImageTarget(5000, 1000);
  assert.equal(huge.width, 2500);
  assert.equal(huge.height, 500);
  assert.equal(huge.x, 0);
  assert.equal(huge.y, 0);
  assert.deepEqual(computeImageTarget(100, 50, { x: 9999, y: -5 }), { x: 2400, y: 0, width: 100, height: 50 });
  assert.throws(() => computeImageTarget(10, 10, { scale: 0 }), /scale/);
});

test('resizeRgba scales an image and preserves alpha', () => {
  const src = Buffer.from([255, 0, 0, 255, 0, 0, 255, 0]);
  const out = resizeRgba(src, 2, 1, 4, 1);
  assert.equal(out.length, 4 * 4);
  assert.deepEqual([...out.subarray(0, 4)], [255, 0, 0, 255]);
  // Right half only samples the fully transparent source pixel.
  assert.deepEqual([...out.subarray(12, 16)], [0, 0, 0, 0]);
});

test('paintRgbaImage composites alpha, skips transparent/unchanged pixels', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hywoj-paint-img-test-'));
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const rgba = Buffer.from([
      255, 0, 0, 255,     // x=10,y=20 opaque red
      0, 0, 0, 0,         // x=11,y=20 fully transparent
      0, 0, 255, 128,     // x=10,y=21 50% blue over white
      0, 0, 0, 0,
    ]);
    assert.equal(paintRgbaImage(rgba, 2, 2, 10, 20), 2);
    assert.deepEqual(boardPixel(10, 20), [255, 0, 0]);
    assert.deepEqual(boardPixel(11, 20), [255, 255, 255]);
    const blended = boardPixel(10, 21);
    assert.ok(blended[2] > 200 && blended[0] < 160 && blended[0] === blended[1]);
    // Painting an already-identical opaque pixel changes nothing.
    assert.equal(paintRgbaImage(Buffer.from([255, 0, 0, 255]), 1, 1, 10, 20), 0);
  } finally {
    shutdownPaintboard();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Minimal RGBA PNG builder for the decoder test.
function makeRgbaPng(width, height, rgba) {
  const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  const crc32 = buf => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
