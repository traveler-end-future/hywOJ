import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import { Router } from '../src/routes/router.js';
import { registerAdminRoutes } from '../src/routes/admin.js';
import {
  DEFAULT_RATE_PER_MINUTE, RATE_WINDOW_MS, MAX_RATE_LIMIT,
  rateLimitExempt, checkIpRate, limitForIp, clearRateHits,
  normalizeRateIp, parseRateLimit, listIpRateLimits, setIpRateLimit, removeIpRateLimit,
} from '../src/core/ipRateLimit.js';

// 全站每 IP 请求频率限制：默认每分钟 20 条（所有类型合并计数，滑动窗口），
// 绘板/静态资源/人机验证/评测与比赛页轮询等特殊路径豁免；安全页可为指定 IP 设置上限（0 = 无限制）。

initDb();
const router = new Router();
registerAdminRoutes(router);

const tag = `ratetest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], ips: ['198.51.100.11', '198.51.100.12', '198.51.100.13', '198.51.100.14', '203.0.113.9'] };

function makeUser(name, perm = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function callRoute(method, url, user, params, body = {}) {
  const matched = router.match(method, url);
  assert.ok(matched, `路由应存在: ${method} ${url}`);
  const merged = { ...matched.params, ...(params || {}) };
  return matched.handler({ user, params: merged, query: {}, body, req: {}, res: {} });
}

test.after(() => {
  for (const ip of created.ips) {
    db.prepare('DELETE FROM ip_rate_limits WHERE ip=?').run(ip);
    clearRateHits(ip);
  }
  for (const uid of created.users) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
});

test('默认每 IP 每分钟最多 20 条请求，滑动窗口过期后恢复', () => {
  assert.equal(DEFAULT_RATE_PER_MINUTE, 20);
  assert.equal(RATE_WINDOW_MS, 60 * 1000);
  const ip = '198.51.100.11';
  const t0 = 1_700_000_000_000;
  for (let i = 0; i < 20; i++) {
    const r = checkIpRate(ip, 'GET', '/api/problems', t0 + i * 100);
    assert.equal(r.allowed, true, `第 ${i + 1} 条应放行`);
    assert.equal(r.limit, 20);
  }
  const denied = checkIpRate(ip, 'GET', '/api/problems', t0 + 2000);
  assert.equal(denied.allowed, false);
  assert.equal(denied.limit, 20);
  // 最早一条在 t0，距离滑出窗口还有 58 秒
  assert.equal(denied.retryAfterSec, 58);
  // 第 1 条尚未满 60 秒前仍拒绝
  assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + 59_999).allowed, false);
  // t0 + 60s 时第 1 条滑出窗口 → 放行 1 条（被拒的请求不占额度）
  assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + 60_000).allowed, true);
  assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + 60_000).allowed, false);
  clearRateHits(ip);
});

test('GET / POST 等所有类型共用同一额度；特殊路径豁免', () => {
  const ip = '198.51.100.12';
  const t0 = 1_700_000_100_000;
  // 豁免路径
  for (const [m, p] of [
    ['GET', '/paint-api/api/paintboard/getboard'],
    ['POST', '/paint-api/api/auth/gettoken'],
    ['GET', '/assets/index-abc.js'],
    ['GET', '/static/cap/widget.js'],
    ['GET', '/katex/katex.min.css'],
    ['GET', '/codemirror/codemirror.js'],
    ['POST', '/api/cap/verify'],
    ['POST', '/cap-api/site/challenge'],
    ['POST', '/upload/chunk'],
    ['GET', '/favicon.svg'],
    ['GET', '/healthz'],
    ['GET', '/api/submissions/123'],
    ['GET', '/api/contests/7'],
    ['GET', '/api/contests/7/standings'],
  ]) {
    assert.equal(rateLimitExempt(m, p), true, `${m} ${p} 应豁免`);
  }
  // 不豁免的路径
  for (const [m, p] of [
    ['GET', '/api/problems'],
    ['GET', '/api/me'],
    ['POST', '/api/problems'],
    ['POST', '/api/submit'],
    ['POST', '/api/submissions/123'],
    ['PUT', '/api/contests/7'],
    ['GET', '/api/submissions'],
    ['GET', '/'],
  ]) {
    assert.equal(rateLimitExempt(m, p), false, `${m} ${p} 不应豁免`);
  }
  // 10 个 GET + 10 个 POST 混合到 20 条：第 21 条被拒
  for (let i = 0; i < 10; i++) {
    assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + i).allowed, true);
    assert.equal(checkIpRate(ip, 'POST', '/api/submit', t0 + 100 + i).allowed, true);
  }
  const denied = checkIpRate(ip, 'GET', '/api/me', t0 + 200);
  assert.equal(denied.allowed, false);
  // 超限后，豁免的轮询/绘板请求仍正常放行，且不占额度
  assert.equal(checkIpRate(ip, 'GET', '/paint-api/api/paintboard/getboard', t0 + 201).allowed, true);
  assert.equal(checkIpRate(ip, 'GET', '/api/submissions/123', t0 + 202).allowed, true);
  assert.equal(checkIpRate(ip, 'GET', '/assets/x.js', t0 + 203).allowed, true);
  clearRateHits(ip);
});

test('指定 IP 上限：放大、设为 0 无限制、移除后恢复默认', () => {
  const ip = '198.51.100.13';
  const t0 = 1_700_000_200_000;
  // 学校机房：放大上限
  const saved = setIpRateLimit({ ip, limit: '500', note: '学校机房' });
  assert.deepEqual(saved, { ip, limit_per_min: 500, note: '学校机房' });
  assert.equal(limitForIp(ip), 500);
  for (let i = 0; i < 30; i++) {
    assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + i * 10).allowed, true, `放大后第 ${i + 1} 条应放行`);
  }
  clearRateHits(ip);

  // 收紧上限
  setIpRateLimit({ ip, limit_per_min: 3 });
  assert.equal(limitForIp(ip), 3);
  for (let i = 0; i < 3; i++) assert.equal(checkIpRate(ip, 'POST', '/api/problems', t0 + 1000 + i).allowed, true);
  const denied = checkIpRate(ip, 'POST', '/api/problems', t0 + 1005);
  assert.equal(denied.allowed, false);
  assert.equal(denied.limit, 3);

  // 修改上限会清空该 IP 已有计数；0 = 无限制
  setIpRateLimit({ ip, limit_per_min: 0 });
  assert.equal(limitForIp(ip), 0);
  for (let i = 0; i < 100; i++) {
    assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + 2000 + i).allowed, true, '无限制 IP 应全部放行');
  }

  // 移除自定义上限后恢复默认 20
  assert.equal(removeIpRateLimit(ip), true);
  assert.equal(limitForIp(ip), DEFAULT_RATE_PER_MINUTE);
  for (let i = 0; i < 20; i++) assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + 5000 + i).allowed, true);
  assert.equal(checkIpRate(ip, 'GET', '/api/problems', t0 + 5100).allowed, false);
  clearRateHits(ip);
});

test('IP 与每分钟上限校验', () => {
  assert.equal(normalizeRateIp(' 1.2.3.4 '), '1.2.3.4');
  assert.equal(normalizeRateIp('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(normalizeRateIp('2001:db8::1'), '2001:db8::1');
  for (const bad of ['', '  ', 'abc', '1.2.3', '999.1.1.1', null, undefined]) {
    assert.throws(() => normalizeRateIp(bad), /IP/, `应拒绝 ${String(bad)}`);
  }
  assert.equal(parseRateLimit('0'), 0);
  assert.equal(parseRateLimit('20'), 20);
  assert.equal(parseRateLimit(30), 30);
  assert.equal(parseRateLimit('0012'), 12);
  assert.equal(parseRateLimit(MAX_RATE_LIMIT), MAX_RATE_LIMIT);
  for (const bad of ['-1', '1.5', 1.5, 'abc', true, false, '', '  ', null, undefined, MAX_RATE_LIMIT + 1, Infinity]) {
    assert.throws(() => parseRateLimit(bad), /整数/, `应拒绝 ${String(bad)}`);
  }
});

test('管理接口：需要 ticket 权限，读取默认值 / 保存 / 删除', () => {
  const admin = makeUser('admin', PERM_BITS.ticket);
  const user = makeUser('user', 0);

  // 权限校验
  assert.throws(() => callRoute('GET', '/api/admin/rate-limits', user), e => e.status === 403);
  assert.throws(() => callRoute('PUT', '/api/admin/rate-limits', user, {}, { ip: '203.0.113.9', limit: '5' }), e => e.status === 403);
  assert.throws(() => callRoute('DELETE', '/api/admin/rate-limits/:ip', user, { ip: '203.0.113.9' }), e => e.status === 403);

  // 读取
  const listRes = callRoute('GET', '/api/admin/rate-limits', admin);
  assert.equal(listRes.json.default_limit, DEFAULT_RATE_PER_MINUTE);
  assert.ok(Array.isArray(listRes.json.limits));

  // 保存（前端表单字段为 limit）
  const saveRes = callRoute('PUT', '/api/admin/rate-limits', admin, {}, { ip: '203.0.113.9', limit: '35', note: '学校机房' });
  assert.equal(saveRes.json.limit.ip, '203.0.113.9');
  assert.equal(saveRes.json.limit.limit_per_min, 35);
  assert.ok(saveRes.json.limits.some(x => x.ip === '203.0.113.9' && x.limit_per_min === 35 && x.note === '学校机房'));
  assert.equal(limitForIp('203.0.113.9'), 35);

  // 也接受 limit_per_min 字段名；0 保存为无限制
  const zeroRes = callRoute('PUT', '/api/admin/rate-limits', admin, {}, { ip: '203.0.113.9', limit_per_min: '0', note: '' });
  assert.equal(zeroRes.json.limit.limit_per_min, 0);
  assert.equal(limitForIp('203.0.113.9'), 0);
  assert.ok(listIpRateLimits().some(x => x.ip === '203.0.113.9' && x.limit_per_min === 0));

  // 非法参数
  assert.throws(() => callRoute('PUT', '/api/admin/rate-limits', admin, {}, { ip: 'not-an-ip', limit: '5' }), /IP/);
  assert.throws(() => callRoute('PUT', '/api/admin/rate-limits', admin, {}, { ip: '203.0.113.9', limit: '1.5' }), /整数/);
  assert.throws(() => callRoute('PUT', '/api/admin/rate-limits', admin, {}, { ip: '203.0.113.9', limit: '-1' }), /整数/);

  // 删除
  const delRes = callRoute('DELETE', '/api/admin/rate-limits/:ip', admin, { ip: '203.0.113.9' });
  assert.equal(delRes.json.removed, true);
  assert.equal(listIpRateLimits().some(x => x.ip === '203.0.113.9'), false);
  assert.equal(limitForIp('203.0.113.9'), DEFAULT_RATE_PER_MINUTE);
});
