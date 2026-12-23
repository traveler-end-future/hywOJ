import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { WebSocketServer, WebSocket } from 'ws';
import { BASE, DATA } from '../config.js';
import { db, setting, setSetting } from '../db.js';
import { encodePng, decodePngToRgb24 } from './png.js';

// Node implementation of the winter paintboard. It runs inside the main OJ
// process (no child process, no separate port) and keeps the binary wire
// protocol identical to the previous Rust backend so the SPA needs no changes
// to its paint frames. The board snapshot is served as PNG instead of raw RGB24.

export const BOARD_W = 2500;
export const BOARD_H = 500;
const BOARD_BYTES = BOARD_W * BOARD_H * 3;
const DEFAULT_DATA_DIR = path.join(DATA, 'paintboard');
const DEFAULT_LOGO = path.join(BASE, 'server', 'assets', 'default-logo.png');
const ENABLED_KEY = 'paint_enabled';
const INIT_KEY = 'paint_initialized';
const SIZE_KEY = 'paint_board_size';
const SNAPSHOT_INTERVAL_MS = 10_000;
const SNAPSHOT_RETAIN = 8;
const HEARTBEAT_MS = 10_000;
const MAX_PAYLOAD = 128 * 1024;
const COOLDOWN_MS = 1000; // one second between successful paints per token

// Wire opcodes / status codes (must match the protocol doc and the SPA).
// Compact v2: the 16-byte token is bound to the socket once via 0xFD and never
// repeated in paint packets, which shrinks a paint frame from 31 to 8 bytes.
export const OP_PAINT = 0xfe, OP_PONG = 0xfb, OP_EVENT = 0xfa, OP_RESULT = 0xff, OP_PING = 0xfc, OP_AUTH = 0xfd;
export const ACK_OK = 0xef, ACK_COOLING = 0xee, ACK_INVALID = 0xed, ACK_BADREQ = 0xec, ACK_FORBIDDEN = 0xeb, ACK_ERR = 0xea;

// ---- Mutable state -------------------------------------------------------
let board = Buffer.alloc(BOARD_BYTES, 0xff); // RGB24, default white
let tick = 0;
let pngCache = { tick: -1, buffer: null };
let snapshotTimer = null;
let heartbeatTimer = null;
let dataDir = DEFAULT_DATA_DIR;
let logoPath = DEFAULT_LOGO;
let tokenDb = null;
const sockets = new Set();
// token hex -> { uid, lastPaintAt }
const tokens = new Map();

export function paintEnabled() { return setting(ENABLED_KEY, '0') === '1'; }

export function setPaintEnabled(value) { setSetting(ENABLED_KEY, value ? '1' : '0'); }

function fillBackground() { board.fill(0xff); }

function paintStarterLogo() {
  try {
    if (!fs.existsSync(logoPath)) return;
    const { width, height, rgb } = decodePngToRgb24(fs.readFileSync(logoPath));
    if (!width || !height) return;
    const scale = Math.min(BOARD_W / width, BOARD_H / height);
    const tw = Math.max(1, Math.min(BOARD_W, Math.floor(width * scale)));
    const th = Math.max(1, Math.min(BOARD_H, Math.floor(height * scale)));
    const ox = Math.floor((BOARD_W - tw) / 2);
    const oy = Math.floor((BOARD_H - th) / 2);
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const s = (y * width + x) * 3;
        const d = ((y + oy) * BOARD_W + (x + ox)) * 3;
        board[d] = rgb[s]; board[d + 1] = rgb[s + 1]; board[d + 2] = rgb[s + 2];
      }
    }
  } catch { /* A missing/invalid logo must never block board startup. */ }
}

function snapshotFiles() {
  try {
    return fs.readdirSync(dataDir)
      .filter(n => /^snapshot-\d+\.bin$/.test(n))
      .map(n => ({ n, tick: parseInt(n.slice(9, -4), 10) || 0 }))
      .sort((a, b) => a.tick - b.tick);
  } catch { return []; }
}

function writeSnapshot() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = path.join(dataDir, `snapshot-${tick}.tmp`);
    const dest = path.join(dataDir, `snapshot-${tick}.bin`);
    fs.writeFileSync(tmp, board);
    fs.renameSync(tmp, dest);
    pruneOld();
  } catch { /* Snapshot failure is best-effort, never crashes the OJ. */ }
}

function pruneOld() {
  try {
    const snaps = snapshotFiles();
    for (let i = 0; i < snaps.length - SNAPSHOT_RETAIN; i++) {
      try { fs.unlinkSync(path.join(dataDir, snaps[i].n)); } catch { /* ignore */ }
    }
    const wals = fs.readdirSync(dataDir)
      .filter(n => /^wal-\d+\.bin$/.test(n))
      .map(n => ({ n, ts: parseInt(n.slice(4, -4), 10) || 0 }))
      .sort((a, b) => a.ts - b.ts);
    for (let i = 0; i < wals.length - SNAPSHOT_RETAIN; i++) {
      try { fs.unlinkSync(path.join(dataDir, wals[i].n)); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function loadSnapshot() {
  const snaps = snapshotFiles();
  if (!snaps.length) return false;
  try {
    const data = fs.readFileSync(path.join(dataDir, snaps[snaps.length - 1].n));
    if (data.length === BOARD_BYTES) {
      board = Buffer.from(data);
      tick = snaps[snaps.length - 1].tick;
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

// ---- Token store (reuse the existing tokens.db schema) -------------------
function openTokenDb(dbPath) {
  if (tokenDb) return tokenDb;
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const d = new Database(dbPath);
    d.pragma('journal_mode = WAL');
    d.exec(`CREATE TABLE IF NOT EXISTS tokens(
      uid INTEGER PRIMARY KEY, token TEXT NOT NULL, issued_at_ms INTEGER NOT NULL,
      cooldown_ms INTEGER NOT NULL, ip TEXT, last_paint_at_ms INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tokens_token_unique ON tokens(token);`);
    for (const row of d.prepare('SELECT token, uid, last_paint_at_ms FROM tokens').all()) {
      if (typeof row.token === 'string' && row.token.length === 32) {
        tokens.set(row.token.toLowerCase(), { uid: Number(row.uid), lastPaintAt: Number(row.last_paint_at_ms) || 0 });
      }
    }
    tokenDb = d;
  } catch { /* Token persistence is best-effort. */ }
  return tokenDb;
}

function persistToken(tokenHex, uid, ip) {
  if (!tokenDb) return;
  try {
    tokenDb.prepare(`INSERT INTO tokens(uid, token, issued_at_ms, cooldown_ms, ip, last_paint_at_ms)
      VALUES(?,?,?,?,?,0) ON CONFLICT(uid) DO UPDATE SET token=excluded.token,
      issued_at_ms=excluded.issued_at_ms, last_paint_at_ms=0`).run(uid, tokenHex, Date.now(), 0, ip || null);
  } catch { /* ignore */ }
}

// ---- Lifecycle -----------------------------------------------------------
export async function initPaintboard(opts = {}) {
  dataDir = opts.dataDir || DEFAULT_DATA_DIR;
  logoPath = opts.logoPath ?? DEFAULT_LOGO;
  const dbPath = opts.tokenDbPath || path.join(dataDir, 'tokens.db');
  const restored = loadSnapshot();
  if (!restored) {
    fillBackground();
    paintStarterLogo();
  }
  setSetting(INIT_KEY, '1');
  setSetting(SIZE_KEY, `${BOARD_W}x${BOARD_H}`);
  if (!opts.skipTokenDb) openTokenDb(dbPath);
  startTimers();
}

function startTimers() {
  if (!snapshotTimer) snapshotTimer = setInterval(writeSnapshot, SNAPSHOT_INTERVAL_MS);
  if (!heartbeatTimer) heartbeatTimer = setInterval(() => {
    const frame = Buffer.from([OP_PING]);
    for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(frame); } catch { /* ignore */ }
    }
  }, HEARTBEAT_MS);
  snapshotTimer.unref?.();
  heartbeatTimer.unref?.();
}

export function shutdownPaintboard() {
  if (snapshotTimer) { clearInterval(snapshotTimer); snapshotTimer = null; }
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  writeSnapshot();
  for (const ws of sockets) { try { ws.close(); } catch { /* ignore */ } }
  sockets.clear();
  try { tokenDb?.close(); } catch { /* ignore */ }
  tokenDb = null;
}

// ---- HTTP endpoints ------------------------------------------------------
export function getBoardPng(ifNoneMatch) {
  const etag = `"rev-${tick}"`;
  if (ifNoneMatch && String(ifNoneMatch).split(',').map(s => s.trim()).some(s => s === '*' || s === etag)) {
    return { status: 304, etag };
  }
  if (pngCache.tick !== tick || !pngCache.buffer) {
    pngCache = { tick, buffer: encodePng(board, BOARD_W, BOARD_H) };
  }
  return { status: 200, etag, png: pngCache.buffer };
}

// Verify an access key against the main OJ database (replaces the Rust
// callback to /api/paint/verify). Returns an error code or null on success.
export function verifyAccessKey(uid, accessKey) {
  const key = String(accessKey || '').trim();
  if (!key) return 'MISSING_ACCESS_KEY';
  const row = db.prepare('SELECT uid, revoked FROM paint_access_keys WHERE access_key=?').get(key);
  if (!row || row.revoked || Number(row.uid) !== Number(uid)) return 'INVALID_ACCESS_KEY';
  return null;
}

export function issueToken(uid, ip) {
  const tokenHex = crypto.randomBytes(16).toString('hex');
  for (const [t, info] of tokens) if (info.uid === Number(uid)) tokens.delete(t);
  tokens.set(tokenHex, { uid: Number(uid), lastPaintAt: 0 });
  persistToken(tokenHex, Number(uid), ip);
  return tokenHex;
}

export function hasToken(tokenHex, uid) {
  const info = tokens.get(String(tokenHex || '').toLowerCase());
  return !!info && info.uid === Number(uid);
}

// ---- Paint frame processing (pure-ish: mutates board/tick, returns frames) -
// A single binary WS message may contain several packets back to back.
// `conn` holds per-socket auth state: { tokenHex, uid, admin }. The token is
// bound once by an 0xFD auth frame; paint frames carry only x/y/rgb/id. An
// admin connection is authenticated by its session cookie at WS upgrade and
// may paint without a token or cooldown.
export function newConnState(admin = false) { return { tokenHex: '', uid: 0, admin: !!admin }; }

function applyPixel(x, y, r, g, b) {
  const d = (y * BOARD_W + x) * 3;
  board[d] = r; board[d + 1] = g; board[d + 2] = b;
  tick += 1;
  // Event 0xFA (7 bytes): opcode + packed x/y (3) + r/g/b.
  const packed = ((y << 12) | x) >>> 0;
  const event = Buffer.alloc(7);
  event[0] = OP_EVENT;
  event[1] = packed & 0xff; event[2] = (packed >>> 8) & 0xff; event[3] = (packed >>> 16) & 0xff;
  event[4] = r; event[5] = g; event[6] = b;
  return event;
}

export function processPaintBytes(buf, conn = newConnState()) {
  const acks = [];
  const events = [];
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let off = 0;
  while (off < bytes.length) {
    const op = bytes[off];
    if (op === OP_PONG) { off += 1; continue; }

    // Auth frame 0xFD (21 bytes): opcode + uid(u32 LE) + token(16 raw bytes).
    // Binds the token to this socket so later paint frames need not repeat it.
    if (op === OP_AUTH) {
      if (off + 21 > bytes.length) break;
      const uid = bytes.readUInt32LE(off + 1);
      const tokenHex = bytes.toString('hex', off + 5, off + 21);
      const info = tokens.get(tokenHex);
      if (info && info.uid === (uid >>> 0)) {
        conn.tokenHex = tokenHex;
        conn.uid = uid >>> 0;
      } else {
        conn.tokenHex = '';
        conn.uid = 0;
      }
      off += 21;
      continue;
    }

    // Paint frame 0xFE (8 bytes): opcode + x/y packed into 3 bytes + r/g/b + id.
    // Packed layout: value = (y << 12) | x, little-endian 3 bytes.
    if (op !== OP_PAINT || off + 8 > bytes.length) break;
    const packed = bytes[off + 1] | (bytes[off + 2] << 8) | (bytes[off + 3] << 16);
    const x = packed & 0x0fff;
    const y = (packed >>> 12) & 0x01ff;
    const r = bytes[off + 4], g = bytes[off + 5], b = bytes[off + 6];
    const id = bytes[off + 7];
    off += 8;

    let status = ACK_OK;
    const info = conn.tokenHex ? tokens.get(conn.tokenHex) : null;
    const inRange = x < BOARD_W && y < BOARD_H;
    if (conn.admin) {
      // Admin console: session-authenticated at upgrade, no token/cooldown.
      if (!inRange) status = ACK_BADREQ;
      else events.push(applyPixel(x, y, r, g, b));
    } else if (!info || info.uid !== conn.uid) status = ACK_INVALID;
    else if (!inRange) status = ACK_BADREQ;
    else {
      const now = Date.now();
      if (info.lastPaintAt && now - info.lastPaintAt < COOLDOWN_MS) status = ACK_COOLING;
      else {
        info.lastPaintAt = now;
        events.push(applyPixel(x, y, r, g, b));
      }
    }
    // Result 0xFF (3 bytes): opcode + id(1) + status(1).
    const ack = Buffer.from([OP_RESULT, id, status]);
    acks.push(ack);
  }
  return { acks, events };
}

// Broadcast paint events to every open paint socket. Shared by the normal WS
// paint path and the admin console so remote viewers see identical frames.
export function broadcastPaintEvents(events) {
  if (!events.length) return;
  // Batch multi-pixel messages into one WS frame per peer so receivers parse
  // the whole burst in a single onmessage call.
  const payload = events.length === 1 ? events[0] : Buffer.concat(events);
  for (const peer of sockets) {
    if (peer.readyState === WebSocket.OPEN) { try { peer.send(payload); } catch { /* ignore */ } }
  }
}

// Admin console paints with no token and no cooldown. Each pixel is a 5-tuple
// [x, y, r, g, b]; invalid tuples are skipped. Returns the number written.
export function adminPaintPixels(pixels) {
  if (!Array.isArray(pixels)) return 0;
  const events = [];
  for (const p of pixels) {
    if (!Array.isArray(p) || p.length < 5) continue;
    const x = Number(p[0]), y = Number(p[1]);
    const r = Number(p[2]), g = Number(p[3]), b = Number(p[4]);
    if (![x, y, r, g, b].every(Number.isInteger)) continue;
    if (x < 0 || y < 0 || x >= BOARD_W || y >= BOARD_H) continue;
    if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) continue;
    events.push(applyPixel(x, y, r, g, b));
  }
  broadcastPaintEvents(events);
  return events.length;
}

// Paint an RGBA image whose top-left corner is (ox, oy). Transparent pixels
// are skipped and semi-transparent pixels are alpha-composited over the
// current board, matching the admin console's local-image import. Pixels that
// already match the board are skipped, and broadcasts are chunked so a large
// image does not build one huge WebSocket frame. Returns the pixels changed.
export function paintRgbaImage(rgba, width, height, ox, oy, opts = {}) {
  if (!rgba || rgba.length !== width * height * 4) return 0;
  if (![width, height, ox, oy].every(Number.isInteger)) return 0;
  if (width <= 0 || height <= 0) return 0;
  const chunkSize = Math.max(1, Math.min(20_000, opts.chunkSize || 4000));
  let events = [];
  let painted = 0;
  const flush = () => {
    if (!events.length) return;
    broadcastPaintEvents(events);
    events = [];
  };
  for (let y = 0; y < height; y++) {
    const by = oy + y;
    if (by < 0 || by >= BOARD_H) continue;
    for (let x = 0; x < width; x++) {
      const bx = ox + x;
      if (bx < 0 || bx >= BOARD_W) continue;
      const si = (y * width + x) * 4;
      const a = rgba[si + 3];
      if (!a) continue;
      let r = rgba[si], g = rgba[si + 1], b = rgba[si + 2];
      const di = (by * BOARD_W + bx) * 3;
      if (a !== 255) {
        const inv = 255 - a;
        r = Math.round((r * a + board[di] * inv) / 255);
        g = Math.round((g * a + board[di + 1] * inv) / 255);
        b = Math.round((b * a + board[di + 2] * inv) / 255);
      }
      if (board[di] === r && board[di + 1] === g && board[di + 2] === b) continue;
      events.push(applyPixel(bx, by, r, g, b));
      painted++;
      if (events.length >= chunkSize) flush();
    }
  }
  flush();
  return painted;
}

// Test/introspection helper: read a pixel from the in-memory board.
export function boardPixel(x, y) {
  const d = (y * BOARD_W + x) * 3;
  return [board[d], board[d + 1], board[d + 2]];
}

// ---- WebSocket -----------------------------------------------------------
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });

export function handlePaintboardUpgrade(req, socket, head, url, opts = {}) {
  // An admin connection is authenticated by the session cookie carried in the
  // handshake, so mirror the POST Origin check to block cross-site hijacking.
  const origin = String(req.headers.origin || '');
  if (origin) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    try {
      if (new URL(origin).host.toLowerCase() !== host.toLowerCase()) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
    } catch {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
  }
  if (!paintEnabled()) {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  const admin = !!opts.admin;
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, admin));
}

wss.on('connection', (ws, req, admin) => {
  sockets.add(ws);
  const conn = newConnState(admin);
  ws.on('message', data => {
    try {
      const { acks, events } = processPaintBytes(data, conn);
      broadcastPaintEvents(events);
      // Concatenate results into one WS frame: a 10000-pixel batch would
      // otherwise trigger 10000 separate ws.send calls.
      if (acks.length && ws.readyState === WebSocket.OPEN) {
        try { ws.send(acks.length === 1 ? acks[0] : Buffer.concat(acks)); } catch { /* ignore */ }
      }
    } catch { /* A malformed frame must never crash the process. */ }
  });
  ws.on('close', () => sockets.delete(ws));
  ws.on('error', () => {});
});

// ---- Admin ---------------------------------------------------------------
export function getPaintStatus() {
  let bytes = 0, files = 0;
  try {
    for (const e of fs.readdirSync(dataDir, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      bytes += fs.statSync(path.join(dataDir, e.name)).size;
      files += 1;
    }
  } catch { /* ignore */ }
  return { data_files: files, data_bytes: bytes };
}

export function resetPaintboard() {
  for (const ws of sockets) { try { ws.close(); } catch { /* ignore */ } }
  sockets.clear();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  tokens.clear();
  board = Buffer.alloc(BOARD_BYTES, 0xff);
  tick = 0;
  pngCache = { tick: -1, buffer: null };
  setSetting(INIT_KEY, '0');
  tokenDb = null;
  fillBackground();
  paintStarterLogo();
  setSetting(INIT_KEY, '1');
  setSetting(SIZE_KEY, `${BOARD_W}x${BOARD_H}`);
  openTokenDb(path.join(dataDir, 'tokens.db'));
  writeSnapshot();
}
