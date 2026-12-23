import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import jpeg from 'jpeg-js';
import { decodePngToRgba } from './png.js';
import { BOARD_W, BOARD_H } from './paintboard.js';

// Server-side fetch/decode helper for importing an image from an external URL
// onto the paintboard. Everything here is deliberately dependency-light (PNG
// via core/png.js, JPEG via jpeg-js) and hardened against SSRF: private /
// loopback addresses are rejected on every DNS answer and every redirect hop.

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;
const MAX_SOURCE_DIMENSION = 12_000;
const MAX_SOURCE_PIXELS = 16_000_000;
const MAX_SCALE = 100;

export class RemoteImageError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function ipv4ToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = ((n << 8) | v) >>> 0;
  }
  return n;
}

function isBlockedV4Int(n) {
  const inRange = (base, bits) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((n & mask) >>> 0) === ((base & mask) >>> 0);
  };
  return (
    inRange(0x00000000, 8) ||      // 0.0.0.0/8
    inRange(0x0a000000, 8) ||      // 10.0.0.0/8
    inRange(0x64400000, 10) ||     // 100.64.0.0/10 (CGNAT)
    inRange(0x7f000000, 8) ||      // 127.0.0.0/8
    inRange(0xa9fe0000, 16) ||     // 169.254.0.0/16 (link-local/metadata)
    inRange(0xac100000, 12) ||     // 172.16.0.0/12
    inRange(0xc0000000, 24) ||     // 192.0.0.0/24
    inRange(0xc0000200, 24) ||     // 192.0.2.0/24 (TEST-NET-1)
    inRange(0xc0586300, 24) ||     // 192.88.99.0/24 (6to4 relay)
    inRange(0xc0a80000, 16) ||     // 192.168.0.0/16
    inRange(0xc6120000, 15) ||     // 198.18.0.0/15 (benchmark)
    inRange(0xc6336400, 24) ||     // 198.51.100.0/24 (TEST-NET-2)
    inRange(0xcb007100, 24) ||     // 203.0.113.0/24 (TEST-NET-3)
    inRange(0xe0000000, 4) ||      // 224.0.0.0/4 (multicast)
    inRange(0xf0000000, 4)         // 240.0.0.0/4 (reserved/broadcast)
  );
}

function parseIpv6(ip) {
  let s = String(ip).toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (s.includes('%')) s = s.slice(0, s.indexOf('%')); // strip zone id
  // Embedded dotted IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = s.lastIndexOf(':');
  if (lastColon >= 0 && s.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(s.slice(lastColon + 1));
    if (v4 === null) return null;
    s = s.slice(0, lastColon + 1) + ((v4 >>> 16) & 0xffff).toString(16) + ':' + (v4 & 0xffff).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const groups = halves.length === 2
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head;
  if (groups.length !== 8) return null;
  const out = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

function isBlockedV6(ip) {
  const g = parseIpv6(ip);
  if (!g) return true;
  // ::/96 (unspecified/loopback/IPv4-compatible)
  if (g.slice(0, 6).every(v => v === 0)) return true;
  // ::ffff:0:0/96 IPv4-mapped: validate embedded IPv4
  if (g.slice(0, 5).every(v => v === 0) && g[5] === 0xffff) {
    const v4 = ((g[6] << 16) | g[7]) >>> 0;
    return isBlockedV4Int(v4);
  }
  // 64:ff9b::/96 NAT64
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every(v => v === 0)) {
    const v4 = ((g[6] << 16) | g[7]) >>> 0;
    return isBlockedV4Int(v4);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2001 && g[1] === 0x0000) return true; // Teredo
  if (g[0] === 0x2002) { // 6to4 embeds IPv4 in groups 1-2
    const v4 = ((g[1] << 16) | g[2]) >>> 0;
    return isBlockedV4Int(v4);
  }
  return false;
}

// True when `ip` is a private, loopback, link-local, multicast or otherwise
// non-public address that a server-side fetch must never connect to.
export function isBlockedAddress(ip) {
  const s = String(ip || '').trim();
  const family = net.isIP(s);
  if (family === 4) {
    const n = ipv4ToInt(s);
    return n === null || isBlockedV4Int(n);
  }
  if (family === 6) return isBlockedV6(s);
  return true;
}

function validateUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); }
  catch { throw new RemoteImageError('图片地址无效', 400); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new RemoteImageError('仅支持 http/https 图片地址', 400);
  }
  if (u.username || u.password) throw new RemoteImageError('图片地址不能包含认证信息', 400);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new RemoteImageError('图片地址缺少主机名', 400);
  if (net.isIP(host) && isBlockedAddress(host)) {
    throw new RemoteImageError('禁止访问内网或保留地址', 403);
  }
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
    throw new RemoteImageError('禁止访问内网或保留地址', 403);
  }
  return u;
}

function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }).then(addrs => {
    if (!addrs.length) return callback(new RemoteImageError('图片主机无法解析', 400));
    if (addrs.some(a => isBlockedAddress(a.address))) {
      return callback(new RemoteImageError('禁止访问内网或保留地址', 403));
    }
    if (options && options.all) {
      return callback(null, addrs.map(a => ({ address: a.address, family: a.family })));
    }
    const picked = addrs[0];
    callback(null, picked.address, picked.family);
  }).catch(() => callback(new RemoteImageError('图片主机无法解析', 400)));
}

function requestOnce(url, signal) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (fn, value) => { if (settled) return; settled = true; fn(value); };
    const req = mod.request(url, {
      method: 'GET',
      lookup: safeLookup,
      headers: {
        'User-Agent': 'hywOJ-paint-image/1.0',
        Accept: 'image/png,image/jpeg,image/*;q=0.5',
        'Accept-Encoding': 'identity',
      },
    }, res => {
      const status = res.statusCode || 0;
      const location = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        res.resume();
        return done(resolve, { redirect: location });
      }
      if (status !== 200) {
        res.resume();
        return done(reject, new RemoteImageError(`图片服务器返回 HTTP ${status}`, 502));
      }
      const ct = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const ctOk = !ct || /^(image\/(png|jpe?g)|application\/octet-stream|binary\/octet-stream)$/.test(ct);
      if (!ctOk) {
        res.destroy();
        return done(reject, new RemoteImageError('仅支持 PNG / JPEG 图片', 415));
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
        res.destroy();
        return done(reject, new RemoteImageError('图片过大（最多 20MB）', 413));
      }
      const chunks = [];
      let total = 0;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > MAX_IMAGE_BYTES) {
          res.destroy();
          done(reject, new RemoteImageError('图片过大（最多 20MB）', 413));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => done(resolve, { buffer: Buffer.concat(chunks), contentType: ct }));
      res.on('aborted', () => done(reject, new RemoteImageError('读取图片数据失败', 502)));
      res.on('error', () => done(reject, new RemoteImageError('读取图片数据失败', 502)));
    });
    const onAbort = () => req.destroy(new RemoteImageError('获取远程图片超时', 504));
    if (signal) {
      if (signal.aborted) return done(reject, new RemoteImageError('获取远程图片超时', 504));
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('error', err => {
      if (err instanceof RemoteImageError) return done(reject, err);
      const msg = /timeout|timed out/i.test(String(err?.message || ''))
        ? '获取远程图片超时' : '无法连接图片服务器';
      done(reject, new RemoteImageError(msg, /timeout|timed out/i.test(String(err?.message || '')) ? 504 : 502));
    });
    req.end();
  });
}

// Download an image URL with redirect following, size/timeout limits and SSRF
// protection. Returns { buffer, contentType, finalUrl }.
export async function fetchRemoteImage(rawUrl, opts = {}) {
  const timeoutMs = opts.timeoutMs || FETCH_TIMEOUT_MS;
  const maxBytes = opts.maxBytes || MAX_IMAGE_BYTES;
  if (maxBytes > MAX_IMAGE_BYTES) throw new RemoteImageError('图片过大（最多 20MB）', 413);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    let url = validateUrl(rawUrl);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let result;
      try {
        result = await requestOnce(url, controller.signal);
      } catch (e) {
        if (e instanceof RemoteImageError) throw e;
        throw new RemoteImageError('获取远程图片失败', 502);
      }
      if (!result.redirect) {
        if (result.buffer.length > maxBytes) throw new RemoteImageError('图片过大（最多 20MB）', 413);
        return { buffer: result.buffer, contentType: result.contentType, finalUrl: url.toString() };
      }
      if (hop === MAX_REDIRECTS) throw new RemoteImageError('图片地址重定向次数过多', 502);
      let next;
      try { next = new URL(result.redirect, url).toString(); }
      catch { throw new RemoteImageError('图片重定向地址无效', 502); }
      url = validateUrl(next);
    }
    throw new RemoteImageError('获取远程图片失败', 502);
  } finally {
    clearTimeout(timer);
  }
}

function checkDimensions(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RemoteImageError('图片尺寸无效', 400);
  }
  if (width > MAX_SOURCE_DIMENSION || height > MAX_SOURCE_DIMENSION) {
    throw new RemoteImageError(`图片尺寸过大（每边最多 ${MAX_SOURCE_DIMENSION} 像素）`, 413);
  }
  if (width * height > MAX_SOURCE_PIXELS) {
    throw new RemoteImageError('图片像素过多（最多 1600 万像素）', 413);
  }
}

// Decode a PNG or JPEG buffer into RGBA. Returns { width, height, rgba, format }.
export function decodeRemoteImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    throw new RemoteImageError('图片数据无效', 400);
  }
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
  if (isPng) {
    if (buffer.length < 24) throw new RemoteImageError('PNG 图片数据不完整', 400);
    checkDimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20));
    try {
      const { width, height, rgba } = decodePngToRgba(buffer);
      return { width, height, rgba, format: 'png' };
    } catch (e) {
      throw new RemoteImageError('PNG 解码失败：' + (e?.message || '未知错误'), 422);
    }
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let decoded;
    try {
      decoded = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 160 });
    } catch {
      throw new RemoteImageError('JPEG 解码失败', 422);
    }
    const { width, height, data } = decoded || {};
    checkDimensions(width, height);
    return { width, height, rgba: Buffer.from(data.buffer, data.byteOffset, data.byteLength), format: 'jpeg' };
  }
  throw new RemoteImageError('仅支持 PNG / JPEG 图片', 415);
}

// Work out where the decoded image lands on the board. `scale` is a multiplier
// (1 = original size); `width`/`height` may be given instead to fit one side.
// Oversized results are proportionally shrunk to fit the board, x/y default to
// centering and are clamped into the canvas just like the admin console import.
export function computeImageTarget(srcW, srcH, opts = {}) {
  let width, height;
  if (Number.isFinite(opts.width) && Number(opts.width) > 0) {
    const w = Math.round(Number(opts.width));
    width = w;
    height = Math.max(1, Math.round(srcH * w / srcW));
  } else if (Number.isFinite(opts.height) && Number(opts.height) > 0) {
    const h = Math.round(Number(opts.height));
    height = h;
    width = Math.max(1, Math.round(srcW * h / srcH));
  } else {
    const rawScale = opts.scale === undefined ? 1 : Number(opts.scale);
    if (!Number.isFinite(rawScale) || rawScale <= 0) {
      throw new RemoteImageError('scale 必须是大于 0 的数字', 400);
    }
    const scale = Math.min(rawScale, MAX_SCALE);
    width = Math.max(1, Math.round(srcW * scale));
    height = Math.max(1, Math.round(srcH * scale));
  }
  const fit = Math.min(1, BOARD_W / width, BOARD_H / height);
  width = Math.max(1, Math.floor(width * fit));
  height = Math.max(1, Math.floor(height * fit));
  const xNum = Number(opts.x), yNum = Number(opts.y);
  let x = opts.x !== undefined && opts.x !== '' && Number.isFinite(xNum)
    ? Math.round(xNum) : Math.floor((BOARD_W - width) / 2);
  let y = opts.y !== undefined && opts.y !== '' && Number.isFinite(yNum)
    ? Math.round(yNum) : Math.floor((BOARD_H - height) / 2);
  x = Math.max(0, Math.min(BOARD_W - width, x));
  y = Math.max(0, Math.min(BOARD_H - height, y));
  return { x, y, width, height };
}

// Bilinear resize of RGBA to the target dimensions. Interpolation happens in
// premultiplied space so transparent edges do not bleed dark halos.
export function resizeRgba(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return src;
  const out = Buffer.allocUnsafe(dw * dh * 4);
  const sample = (x, y) => {
    const i = (y * sw + x) * 4;
    const a = src[i + 3];
    return [src[i] * a, src[i + 1] * a, src[i + 2] * a, a];
  };
  let oi = 0;
  for (let y = 0; y < dh; y++) {
    const fy = Math.max(0, Math.min(sh - 1, (y + 0.5) * sh / dh - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) * sw / dw - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), wx = fx - x0;
      const p00 = sample(x0, y0), p10 = sample(x1, y0), p01 = sample(x0, y1), p11 = sample(x1, y1);
      let a = 0, r = 0, g = 0, b = 0;
      for (let c = 0; c < 4; c++) {
        const top = p00[c] * (1 - wx) + p10[c] * wx;
        const bottom = p01[c] * (1 - wx) + p11[c] * wx;
        const v = top * (1 - wy) + bottom * wy;
        if (c === 3) a = v; else if (c === 0) r = v; else if (c === 1) g = v; else b = v;
      }
      if (a > 0) {
        out[oi++] = Math.min(255, Math.round(r / a));
        out[oi++] = Math.min(255, Math.round(g / a));
        out[oi++] = Math.min(255, Math.round(b / a));
        out[oi++] = Math.min(255, Math.round(a));
      } else {
        out[oi++] = 0; out[oi++] = 0; out[oi++] = 0; out[oi++] = 0;
      }
    }
  }
  return out;
}
