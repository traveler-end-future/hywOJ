import crypto from 'node:crypto';
import zlib from 'node:zlib';

// 压缩响应缓存：键必须覆盖完整正文。之前只取「长度 + 前 4KB 指纹」，
// 数据前移/小改动后响应长度相同且前 4KB 未变时（如题目列表 P28/P29 → P18/P19），
// 会命中旧缓存并把改动前的压缩正文返回给浏览器，表现为页面一直显示旧编号。
const gzipCache = new Map();
const GZIP_CACHE_MAX = 300;

export function clearGzipCache() { gzipCache.clear(); }

export function gzipCacheKey(buf) {
  const hash = crypto.createHash('sha256').update(buf).digest('base64url');
  return `${buf.length}:${hash}`;
}

// 返回压缩后的 Buffer；小于 1KB 或压缩收益不足时返回 null（按明文发送）。
export function gzipCached(buf) {
  if (!buf || buf.length < 1024) return null;
  const key = gzipCacheKey(buf);
  if (gzipCache.has(key)) return gzipCache.get(key);
  const out = zlib.gzipSync(buf, { level: 6 });
  if (gzipCache.size >= GZIP_CACHE_MAX) gzipCache.clear();
  if (out.length >= buf.length * 0.95) { gzipCache.set(key, null); return null; }
  gzipCache.set(key, out);
  return out;
}
