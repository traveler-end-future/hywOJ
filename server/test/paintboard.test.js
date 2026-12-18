import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { encodePng, decodePngToRgb24 } from '../src/core/png.js';
import {
  BOARD_W, BOARD_H, OP_PAINT, OP_AUTH, OP_EVENT, OP_RESULT,
  ACK_OK, ACK_COOLING, ACK_INVALID, ACK_BADREQ,
  initPaintboard, shutdownPaintboard, getBoardPng, processPaintBytes, newConnState,
  issueToken, hasToken, boardPixel, resetPaintboard, adminPaintPixels,
} from '../src/core/paintboard.js';
import { newAccessKey, migrateLegacyAccessKeys } from '../src/core/paint.js';
import { PERM_BITS, ALL_PERM_MASK, hasBit, isSuperUser } from '../src/permissions.js';
import { db } from '../src/db.js';

function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hywoj-paint-test-'));
  return d;
}

// On Windows a just-closed SQLite/snapshot file handle can linger briefly;
// retry the recursive delete so the test stays deterministic.
function removeDir(d) {
  for (let i = 0; i < 20; i++) {
    try { fs.rmSync(d, { recursive: true, force: true }); return; }
    catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
  }
}

// Compact v2 frame builders. The auth frame binds a 16-byte token to the
// connection; paint frames carry only packed x/y, rgb and a 1-byte id.
function authFrame(uid, tokenBytes) {
  const f = Buffer.alloc(21);
  f[0] = OP_AUTH;
  f.writeUInt32LE(uid >>> 0, 1);
  tokenBytes.copy(f, 5);
  return f;
}
function paintFrame(x, y, r, g, b, id) {
  const f = Buffer.alloc(8);
  const packed = (((y << 12) | x) >>> 0);
  f[0] = OP_PAINT;
  f[1] = packed & 0xff; f[2] = (packed >>> 8) & 0xff; f[3] = (packed >>> 16) & 0xff;
  f[4] = r; f[5] = g; f[6] = b;
  f[7] = id & 0xff;
  return f;
}

test('PNG round-trips RGB24 exactly', () => {
  const w = 31, h = 17;
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    rgb[i * 3] = (i * 7) & 0xff;
    rgb[i * 3 + 1] = (i * 13) & 0xff;
    rgb[i * 3 + 2] = (i * 29) & 0xff;
  }
  const png = encodePng(rgb, w, h);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const decoded = decodePngToRgb24(png);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.deepEqual(decoded.rgb, rgb);
});

test('PNG compresses a flat board far below raw RGB24 size', () => {
  const raw = Buffer.alloc(BOARD_W * BOARD_H * 3, 0xff); // 3.75 MB white
  const png = encodePng(raw, BOARD_W, BOARD_H);
  assert.equal(raw.length, 3_750_000);
  assert.ok(png.length < 100_000, `expected tiny PNG, got ${png.length} bytes`);
});

test('auth binds token to connection; 8-byte paint emits 7-byte event and 3-byte ack', () => {
  const dir = tmpDir();
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const uid = 42;
    const token = issueToken(uid, '127.0.0.1');
    const tokenBytes = Buffer.from(token, 'hex');
    assert.equal(hasToken(token, uid), true);
    assert.equal(hasToken(token, uid + 1), false);

    const conn = newConnState();
    // Paint before auth -> invalid, no event, no board change.
    const before = processPaintBytes(paintFrame(100, 50, 255, 0, 128, 7), conn);
    assert.equal(before.acks[0][2], ACK_INVALID);
    assert.equal(before.events.length, 0);
    assert.deepEqual(boardPixel(100, 50), [255, 255, 255]);

    // Authenticate, then paint.
    processPaintBytes(authFrame(uid, tokenBytes), conn);
    assert.equal(conn.tokenHex, token);
    assert.equal(conn.uid, uid);

    const good = processPaintBytes(paintFrame(100, 50, 255, 0, 128, 7), conn);
    assert.equal(good.acks.length, 1);
    assert.equal(good.acks[0][0], OP_RESULT);
    assert.equal(good.acks[0].length, 3);
    assert.equal(good.acks[0][1], 7);
    assert.equal(good.acks[0][2], ACK_OK);
    assert.equal(good.events.length, 1);
    assert.equal(good.events[0][0], OP_EVENT);
    assert.equal(good.events[0].length, 7);
    const packed = good.events[0][1] | (good.events[0][2] << 8) | (good.events[0][3] << 16);
    assert.equal(packed & 0x0fff, 100);
    assert.equal((packed >>> 12) & 0x01ff, 50);
    assert.deepEqual(boardPixel(100, 50), [255, 0, 128]);
  } finally {
    shutdownPaintboard();
    removeDir(dir);
  }
});

test('wrong auth token never grants paint permission', () => {
  const dir = tmpDir();
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const conn = newConnState();
    processPaintBytes(authFrame(99, Buffer.alloc(16, 0xaa)), conn);
    assert.equal(conn.tokenHex, '');
    const bad = processPaintBytes(paintFrame(101, 50, 1, 2, 3, 8), conn);
    assert.equal(bad.acks[0][2], ACK_INVALID);
    assert.equal(bad.events.length, 0);
    assert.deepEqual(boardPixel(101, 50), [255, 255, 255]);
  } finally {
    shutdownPaintboard();
    removeDir(dir);
  }
});

test('cooldown blocks a second paint within one second', () => {
  const dir = tmpDir();
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const token = issueToken(707, '127.0.0.1');
    const conn = newConnState();
    processPaintBytes(authFrame(707, Buffer.from(token, 'hex')), conn);

    const first = processPaintBytes(paintFrame(10, 20, 1, 2, 3, 1), conn);
    assert.equal(first.acks[0][2], ACK_OK);
    assert.equal(first.events.length, 1);
    // Immediate second paint: cooling, no event, pixel unchanged.
    const second = processPaintBytes(paintFrame(11, 21, 9, 9, 9, 2), conn);
    assert.equal(second.acks[0][2], ACK_COOLING);
    assert.equal(second.events.length, 0);
    assert.deepEqual(boardPixel(11, 21), [255, 255, 255]);
  } finally {
    shutdownPaintboard();
    removeDir(dir);
  }
});

test('out-of-range coords rejected; multi-packet frames parse back-to-back', () => {
  const dir = tmpDir();
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    // Two distinct tokens so the cooldown does not mask the second write.
    const t1 = issueToken(11, '127.0.0.1');
    const t2 = issueToken(22, '127.0.0.1');
    const c1 = newConnState();
    const c2 = newConnState();
    processPaintBytes(authFrame(11, Buffer.from(t1, 'hex')), c1);
    processPaintBytes(authFrame(22, Buffer.from(t2, 'hex')), c2);

    // Note: packed x/y uses 12 bits for x, 9 bits for y; BOARD_W exceeds 0x0fff
    // is impossible (2500 < 4096), so out-of-range is exercised via y > 499.
    const oob = processPaintBytes(paintFrame(0, BOARD_H + 5, 1, 2, 3, 9), c1);
    assert.equal(oob.acks[0][2], ACK_BADREQ);
    assert.equal(oob.events.length, 0);

    // Each connection paints once (different tokens => no cooldown conflict).
    const multi = processPaintBytes(Buffer.concat([
      paintFrame(10, 10, 1, 1, 1, 11),
      paintFrame(11, 11, 2, 2, 2, 12),
    ]), c1);
    // First packet paints; second is cooling (same token) but both still ack.
    assert.equal(multi.acks.length, 2);
    assert.equal(multi.acks[0][2], ACK_OK);
    assert.equal(multi.acks[1][2], ACK_COOLING);

    const other = processPaintBytes(paintFrame(12, 12, 3, 3, 3, 13), c2);
    assert.equal(other.acks[0][2], ACK_OK);
  } finally {
    shutdownPaintboard();
    removeDir(dir);
  }
});

test('getBoardPng returns PNG bytes and honours ETag/304', () => {
  const dir = tmpDir();
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const first = getBoardPng();
    assert.equal(first.status, 200);
    assert.match(first.etag, /^"rev-\d+"$/);
    assert.equal(first.png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(first.png.length < 100_000);
    const decoded = decodePngToRgb24(first.png);
    assert.equal(decoded.width, BOARD_W);
    assert.equal(decoded.height, BOARD_H);
    const cached = getBoardPng(first.etag);
    assert.equal(cached.status, 304);
    assert.equal(cached.png, undefined);
    const wildcard = getBoardPng('*');
    assert.equal(wildcard.status, 304);
    const stale = getBoardPng('"rev-999999"');
    assert.equal(stale.status, 200);
  } finally {
    shutdownPaintboard();
    removeDir(dir);
  }
});

test('snapshot survives a restart and preserves painted pixels', () => {
  const dir = tmpDir();
  try {
    const tokenPath = path.join(dir, 'tokens.db');
    initPaintboard({ dataDir: dir, tokenDbPath: tokenPath, skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const token = issueToken(7, '127.0.0.1');
    const conn = newConnState();
    processPaintBytes(authFrame(7, Buffer.from(token, 'hex')), conn);
    processPaintBytes(paintFrame(222, 333, 12, 34, 56, 1), conn);
    assert.deepEqual(boardPixel(222, 333), [12, 34, 56]);
    shutdownPaintboard(); // writes final snapshot

    initPaintboard({ dataDir: dir, tokenDbPath: tokenPath, skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    assert.deepEqual(boardPixel(222, 333), [12, 34, 56], 'painted pixel restored from snapshot');
    shutdownPaintboard();
  } finally {
    removeDir(dir);
  }
});

test('adminPaintPixels writes consecutive pixels with no token or cooldown', () => {
  const dir = tmpDir();
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const written = adminPaintPixels([[10, 10, 1, 2, 3], [11, 10, 4, 5, 6], [BOARD_W, 1, 9, 9, 9], [-1, 0, 9, 9, 9], [5, 5, 300, 0, 0]]);
    assert.equal(written, 2, 'only valid in-range pixels are written');
    assert.deepEqual(boardPixel(10, 10), [1, 2, 3]);
    assert.deepEqual(boardPixel(11, 10), [4, 5, 6], 'second pixel not blocked by cooldown');
    assert.equal(adminPaintPixels([[10, 10, 7, 8, 9]]), 1, 'immediate repaint allowed for admin');
    assert.deepEqual(boardPixel(10, 10), [7, 8, 9]);
  } finally {
    shutdownPaintboard();
    removeDir(dir);
  }
});

test('admin WS connection paints without token or cooldown', () => {
  const dir = tmpDir();
  try {
    initPaintboard({ dataDir: dir, tokenDbPath: path.join(dir, 'tokens.db'), skipTokenDb: true, logoPath: path.join(dir, 'missing.png') });
    const conn = newConnState(true);
    const first = processPaintBytes(paintFrame(20, 30, 1, 2, 3, 1), conn);
    const second = processPaintBytes(paintFrame(21, 30, 4, 5, 6, 2), conn);
    assert.equal(first.acks[0][2], ACK_OK);
    assert.equal(first.events.length, 1);
    assert.equal(second.acks[0][2], ACK_OK, 'second immediate paint bypasses cooldown');
    assert.equal(second.events.length, 1);
    assert.deepEqual(boardPixel(20, 30), [1, 2, 3]);
    assert.deepEqual(boardPixel(21, 30), [4, 5, 6]);
    const oob = processPaintBytes(paintFrame(0, BOARD_H + 5, 1, 2, 3, 3), conn);
    assert.equal(oob.acks[0][2], ACK_BADREQ, 'admin still validates coordinates');
    // A non-admin connection created without a token must stay rejected.
    const plain = newConnState(false);
    assert.equal(processPaintBytes(paintFrame(22, 30, 7, 8, 9, 4), plain).acks[0][2], ACK_INVALID);
  } finally {
    shutdownPaintboard();
    removeDir(dir);
  }
});

test('new access keys are UUID strings', () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  for (let i = 0; i < 5; i++) assert.match(newAccessKey(), uuidRe);
});

test('paint permission bit grants board management without superadmin', () => {
  assert.equal(PERM_BITS.paint, 2048);
  assert.equal(ALL_PERM_MASK & PERM_BITS.paint, PERM_BITS.paint);
  const admin = { uid: 42, perm_mask: PERM_BITS.paint };
  assert.equal(hasBit(admin, 'paint'), true, 'granted admin has paint permission');
  assert.equal(isSuperUser(admin), false, 'paint admin is not implicitly a superadmin');
  assert.equal(hasBit({ uid: 42, perm_mask: 1 }, 'paint'), true, 'superadmin implicitly has paint');
  assert.equal(hasBit({ uid: 42, perm_mask: 0 }, 'paint'), false, 'plain user has no paint permission');
});

test('legacy base64url access keys are revoked and reissued as UUIDs', () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const uname = 'ut_paint_legacy_' + suffix;
  const info = db.prepare('INSERT INTO users(username,salt,password_hash) VALUES(?,?,?)').run(uname, 'x', 'x');
  const uid = Number(info.lastInsertRowid);
  const legacyKey = 'legacy' + suffix + 'base64urlKEY';
  try {
    db.prepare('INSERT INTO paint_access_keys(access_key,uid,owner_uid,kind) VALUES(?,?,?,?)').run(legacyKey, uid, uid, 'user');
    migrateLegacyAccessKeys();
    const old = db.prepare('SELECT revoked FROM paint_access_keys WHERE access_key=?').get(legacyKey);
    assert.equal(old?.revoked, 1, 'legacy key revoked');
    const fresh = db.prepare("SELECT access_key FROM paint_access_keys WHERE uid=? AND kind='user' AND revoked=0 ORDER BY id DESC LIMIT 1").get(uid);
    assert.ok(fresh, 'a fresh key was issued');
    assert.match(fresh.access_key, uuidRe, 'replacement key is a UUID');
    assert.equal(migrateLegacyAccessKeys(), 0, 'migration is idempotent');
  } finally {
    db.prepare('DELETE FROM paint_access_keys WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});
