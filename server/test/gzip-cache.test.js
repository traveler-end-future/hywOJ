import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { gzipCached, gzipCacheKey, clearGzipCache } from '../src/core/httpgzip.js';

test('gzip 缓存键覆盖完整正文：同长度同前缀但结尾不同不会撞键', () => {
  // 模拟数据前移前后 /api/problems 的响应：长度一致、前 4096 字节一致，只有后面的编号不同。
  const prefix = '{"total":19,"problems":[{"id":1,"title":"题目"'.padEnd(4096, 'x');
  const before = Buffer.from(prefix + ',"tail":"P28,P29"}');
  const after = Buffer.from(prefix + ',"tail":"P18,P19"}');
  assert.equal(before.length, after.length);
  assert.notEqual(gzipCacheKey(before), gzipCacheKey(after));
});

test('gzipCached 不会把旧正文的压缩结果返回给新正文', () => {
  clearGzipCache();
  const prefix = '{"items":[' + 'a'.repeat(4096);
  const oldBody = Buffer.from(prefix + ',{"id":28},{"id":29}]}');
  const newBody = Buffer.from(prefix + ',{"id":18},{"id":19}]}');
  const gzOld = gzipCached(oldBody);
  assert.ok(gzOld);
  assert.equal(zlib.gunzipSync(gzOld).toString(), oldBody.toString());
  const gzNew = gzipCached(newBody);
  assert.ok(gzNew);
  assert.notEqual(gzNew, gzOld);
  assert.equal(zlib.gunzipSync(gzNew).toString(), newBody.toString());
  // 命中缓存时同一正文仍返回同一份压缩结果。
  assert.equal(gzipCached(newBody), gzNew);
});
