import net from 'node:net';
import { db } from '../db.js';
import { ValueError, nowStr } from '../util.js';

// 全站每 IP 请求频率限制：滑动窗口 60 秒，默认每分钟最多 20 条请求（所有类型合并计数）。
// 静态资源、绘板、人机验证、上传分片，以及评测进度 / 比赛页的自动刷新接口除外。
// 管理员可在管理面板「安全」页为指定 IP 单独设置每分钟上限（0 = 该 IP 不限制）。
export const RATE_WINDOW_MS = 60 * 1000;
export const MAX_RATE_LIMIT = 1000000;

// 可用环境变量 HYWOJ_RATE_PER_MINUTE 覆盖全局默认值（0 = 默认不限制）；不合法时回退 20。
export const DEFAULT_RATE_PER_MINUTE = (() => {
  const raw = process.env.HYWOJ_RATE_PER_MINUTE;
  if (raw === undefined || raw === '') return 20;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= MAX_RATE_LIMIT ? n : 20;
})();

// 不参与限流计数的请求前缀（WebSocket 升级走 upgrade 事件，本来就不经过 HTTP 计数）。
const EXEMPT_PREFIX = [
  '/assets/', '/static/', '/katex/', '/codemirror/', // 静态资源（页面加载必需）
  '/paint-api/', // 冬日绘板（画布读取 / Token / 像素推送）
  '/cap-api/', '/api/cap/', // 人机验证转发与状态
  '/upload/', // 上传分片
];
const EXEMPT_EXACT = new Set(['/favicon.ico', '/favicon.svg', '/robots.txt', '/health', '/healthz']);
// 实时刷新类只读接口：提交详情页评测进度轮询、比赛页 15 秒自动刷新。
const EXEMPT_POLL = [
  /^\/api\/submissions\/\d+$/,
  /^\/api\/contests\/\d+$/,
  /^\/api\/contests\/\d+\/standings$/,
];

export function rateLimitExempt(method, pathname) {
  const p = String(pathname || '');
  if (EXEMPT_EXACT.has(p) || EXEMPT_PREFIX.some(prefix => p.startsWith(prefix))) return true;
  const m = String(method || 'GET').toUpperCase();
  return m === 'GET' && EXEMPT_POLL.some(re => re.test(p));
}

// ip -> 窗口内已放行的请求时间戳（升序）
const hits = new Map();
let ops = 0;

function clean(now) {
  const cutoff = now - RATE_WINDOW_MS;
  for (const [key, arr] of hits) {
    const fresh = arr.filter(t => t > cutoff);
    if (fresh.length) hits.set(key, fresh);
    else hits.delete(key);
  }
  // 极端情况下（大量不同 IP）直接清空，避免计数器无限占用内存。
  if (hits.size > 50000) hits.clear();
}

function consume(ip, limit, now) {
  let arr = hits.get(ip);
  if (!arr) { arr = []; hits.set(ip, arr); }
  const cutoff = now - RATE_WINDOW_MS;
  let drop = 0;
  while (drop < arr.length && arr[drop] <= cutoff) drop++;
  if (drop) arr.splice(0, drop);
  if (arr.length >= limit) {
    const retryMs = Math.max(1, arr[0] + RATE_WINDOW_MS - now);
    return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
  }
  arr.push(now);
  return { allowed: true, remaining: limit - arr.length, retryAfterSec: 0 };
}

export function customLimitForIp(ip) {
  try {
    const row = db.prepare('SELECT limit_per_min FROM ip_rate_limits WHERE ip=?').get(String(ip || ''));
    return row ? (Number(row.limit_per_min) || 0) : null;
  } catch { return null; }
}

export function limitForIp(ip) {
  const custom = customLimitForIp(ip);
  return custom === null ? DEFAULT_RATE_PER_MINUTE : custom;
}

// 记录/判定一次请求。now 可注入便于测试。
// 返回 { allowed, limit, remaining, retryAfterSec, exempt }。
export function checkIpRate(ip, method, pathname, now = Date.now()) {
  if (rateLimitExempt(method, pathname)) {
    return { allowed: true, limit: 0, remaining: 0, retryAfterSec: 0, exempt: true };
  }
  const key = String(ip || '').trim() || 'unknown';
  const limit = limitForIp(key);
  if (++ops >= 512) { ops = 0; clean(now); }
  if (limit <= 0) {
    hits.delete(key);
    return { allowed: true, limit: 0, remaining: 99, retryAfterSec: 0, exempt: false };
  }
  const r = consume(key, limit, now);
  return { ...r, limit, exempt: false };
}

export function clearRateHits(ip) {
  if (ip === undefined) hits.clear();
  else hits.delete(String(ip || ''));
}

// ---------- 指定 IP 上限的持久化与校验 ----------

export function normalizeRateIp(value) {
  let s = String(value ?? '').trim();
  if (!s) throw new ValueError('IP 不能为空');
  if (s.startsWith('::ffff:')) s = s.slice(7);
  if (!net.isIP(s)) throw new ValueError('IP 格式不正确');
  return s;
}

export function parseRateLimit(value) {
  if (value === true || value === false) {
    throw new ValueError('每分钟上限必须为 0 ~ 1000000 的整数（0 表示无限制）');
  }
  const s = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!/^\d+$/.test(s)) {
    throw new ValueError('每分钟上限必须为 0 ~ 1000000 的整数（0 表示无限制）');
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n > MAX_RATE_LIMIT) {
    throw new ValueError('每分钟上限必须为 0 ~ 1000000 的整数（0 表示无限制）');
  }
  return n;
}

export function listIpRateLimits() {
  return db.prepare('SELECT ip, limit_per_min, note, by_uid, updated_at FROM ip_rate_limits ORDER BY updated_at DESC, ip ASC').all();
}

export function setIpRateLimit(input, byUid = 0) {
  const body = input || {};
  const ip = normalizeRateIp(body.ip);
  const limit = parseRateLimit(body.limit_per_min ?? body.limit);
  const note = String(body.note ?? '').trim().slice(0, 200);
  db.prepare(`INSERT INTO ip_rate_limits(ip, limit_per_min, note, by_uid, updated_at)
    VALUES(?,?,?,?,?)
    ON CONFLICT(ip) DO UPDATE SET limit_per_min=excluded.limit_per_min, note=excluded.note,
      by_uid=excluded.by_uid, updated_at=excluded.updated_at`)
    .run(ip, limit, note, Number(byUid) || 0, nowStr());
  clearRateHits(ip);
  return { ip, limit_per_min: limit, note };
}

export function removeIpRateLimit(ip) {
  const norm = normalizeRateIp(ip);
  const info = db.prepare('DELETE FROM ip_rate_limits WHERE ip=?').run(norm);
  clearRateHits(norm);
  return info.changes > 0;
}
