import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerAdminRoutes } from '../src/routes/admin.js';
import { registerContestRoutes } from '../src/routes/contests.js';
import { userRow, isSuperUser } from '../src/auth.js';
import { PERM_BITS } from '../src/permissions.js';
import { adminSetUserTag, publicUser } from '../src/core/users.js';
import { calcGuzhi, ensureGuzhi, setManualGuzhi } from '../src/core/extra.js';
import { sendMessage } from '../src/core/messages.js';
import { createContest, signupContest } from '../src/core/contests.js';

// 本批功能：管理员改用户标签、超管手改咕值、私信每分钟限发 10 条、比赛报名情况查看。
initDb();
const router = new Router();
registerAdminRoutes(router);
registerContestRoutes(router);

const tag = `utools_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdUsers = [];
const createdContests = [];

function makeUser(name, perm_mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm_mask, 0);
  const uid = Number(info.lastInsertRowid);
  createdUsers.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function call(method, url, user, body = {}) {
  const u = new URL(url, 'http://x');
  const matched = router.match(method, u.pathname);
  if (!matched) throw new Error(`接口不存在: ${method} ${url}`);
  return matched.handler({ user, params: matched.params, query: Object.fromEntries(u.searchParams), body, req: {}, res: {} });
}

function fmt(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

test.after(() => {
  for (const cid of createdContests) {
    db.prepare('DELETE FROM contest_signups WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contest_managers WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  }
  if (createdUsers.length) {
    const ph = createdUsers.map(() => '?').join(',');
    db.prepare(`DELETE FROM private_messages WHERE sender_uid IN (${ph}) OR receiver_uid IN (${ph})`).run(...createdUsers, ...createdUsers);
    db.prepare(`DELETE FROM private_conversations WHERE user_a IN (${ph}) OR user_b IN (${ph})`).run(...createdUsers, ...createdUsers);
    db.prepare(`DELETE FROM notifications WHERE uid IN (${ph})`).run(...createdUsers);
    db.prepare(`DELETE FROM users WHERE uid IN (${ph})`).run(...createdUsers);
  }
});

test('管理员可通过用户管理接口修改/清除用户标签，普通用户无权限', () => {
  const target = makeUser('tagtarget');
  const ticketAdmin = makeUser('tagadmin', PERM_BITS.ticket);
  const plain = makeUser('tagplain');

  // 普通用户无「工单 & 用户管理」权限
  assert.throws(() => call('POST', `/api/admin/users/${target.uid}/tag`, plain, { tag: '大佬' }),
    e => e.status === 403 && /没有权限/.test(e.message));

  // 管理员给普通用户设置专属标签
  let r = call('POST', `/api/admin/users/${target.uid}/tag`, ticketAdmin, { tag: '大佬' });
  assert.equal(r.json.ok, true);
  assert.equal(r.json.user.tag, '大佬');
  assert.equal(userRow(target.uid).tag, '大佬');
  assert.equal(publicUser(userRow(target.uid)).tag, '大佬');

  // 留空清除标签
  r = call('POST', `/api/admin/users/${target.uid}/tag`, ticketAdmin, { tag: '   ' });
  assert.equal(r.json.ok, true);
  assert.equal(r.json.user.tag, '');
  assert.equal(userRow(target.uid).tag, '');

  // 非法标签被拒绝（含空格/超长），且原标签保持不变
  call('POST', `/api/admin/users/${target.uid}/tag`, ticketAdmin, { tag: '合法' });
  assert.throws(() => call('POST', `/api/admin/users/${target.uid}/tag`, ticketAdmin, { tag: 'a b' }),
    e => e.status === 400 && /中文和英文字母/.test(e.message));
  assert.throws(() => call('POST', `/api/admin/users/${target.uid}/tag`, ticketAdmin, { tag: '一二三四五' }),
    e => e.status === 400 && /最多 4 个汉字/.test(e.message));
  assert.equal(userRow(target.uid).tag, '合法');

  // 不存在用户
  assert.throws(() => call('POST', '/api/admin/users/99999999/tag', ticketAdmin, { tag: 'x' }),
    e => e.status === 400 && /用户不存在/.test(e.message));

  // 管理链限制：普通管理员不能修改超管的标签
  const superUser = makeUser('tagsuper', PERM_BITS.superadmin | PERM_BITS.ticket);
  assert.throws(() => call('POST', `/api/admin/users/${superUser.uid}/tag`, ticketAdmin, { tag: 'x' }),
    e => e.status === 400 && /管理链限制/.test(e.message));
  // 直接函数同样走管理链校验
  assert.throws(() => adminSetUserTag(ticketAdmin.uid, superUser.uid, 'x'), /管理链限制/);
});

test('超管可手动设置用户咕值并在自动重算后保持，清空后恢复自动计算', () => {
  const target = makeUser('gztarget');
  const ticketAdmin = makeUser('gzadmin', PERM_BITS.ticket);
  const superUser = makeUser('gzsuper', PERM_BITS.superadmin | PERM_BITS.ticket);

  const natural = calcGuzhi(target.uid, true).total;
  assert.equal(Number(userRow(target.uid).guzhi_override), -1);

  // 非超管（包括普通管理员）不能手动修改咕值
  assert.throws(() => call('POST', `/api/admin/users/${target.uid}/guzhi`, ticketAdmin, { guzhi: 321 }),
    e => e.status === 403 && /只有超级管理员/.test(e.message));
  assert.throws(() => setManualGuzhi(ticketAdmin.uid, target.uid, 321), /只有超级管理员/);

  // 超管手动设置为 321
  let r = call('POST', `/api/admin/users/${target.uid}/guzhi`, superUser, { guzhi: 321 });
  assert.equal(r.json.ok, true);
  assert.equal(r.json.guzhi.total, 321);
  assert.equal(r.json.guzhi.manual, true);
  assert.equal(r.json.guzhi.computed_total, natural);
  assert.equal(userRow(target.uid).guzhi, 321);
  assert.equal(Number(userRow(target.uid).guzhi_override), 321);
  assert.equal(publicUser(userRow(target.uid)).guzhi, 321);
  assert.equal(publicUser(userRow(target.uid)).guzhi_manual, true);

  // 自动重算（如每周重算/咕值排名刷新）不会覆盖手动值；缓存读取也保持手动值
  assert.equal(calcGuzhi(target.uid, true).total, 321);
  assert.equal(ensureGuzhi(target.uid, false).total, 321);
  assert.equal(ensureGuzhi(target.uid, true).total, 321);
  assert.equal(userRow(target.uid).guzhi, 321);
  const detail = JSON.parse(userRow(target.uid).guzhi_detail);
  assert.equal(detail.manual, true);
  assert.equal(detail.computed_total, natural);

  // 非法值被拒绝
  for (const bad of [-1, 501, 1.5, 'abc', 600]) {
    assert.throws(() => call('POST', `/api/admin/users/${target.uid}/guzhi`, superUser, { guzhi: bad }),
      e => e.status === 400 && /0~500/.test(e.message));
  }
  assert.equal(Number(userRow(target.uid).guzhi_override), 321);

  // 留空 / null 恢复自动计算
  r = call('POST', `/api/admin/users/${target.uid}/guzhi`, superUser, { guzhi: null });
  assert.equal(r.json.ok, true);
  assert.equal(r.json.guzhi.total, natural);
  assert.equal(r.json.guzhi.manual, undefined);
  assert.equal(Number(userRow(target.uid).guzhi_override), -1);
  assert.equal(userRow(target.uid).guzhi, natural);
  assert.equal(publicUser(userRow(target.uid)).guzhi_manual, false);

  // 再次设置 0 是合法的手动值
  r = call('POST', `/api/admin/users/${target.uid}/guzhi`, superUser, { guzhi: 0 });
  assert.equal(r.json.guzhi.total, 0);
  assert.equal(r.json.guzhi.manual, true);
  assert.equal(Number(userRow(target.uid).guzhi_override), 0);
  // 不存在的用户
  assert.throws(() => call('POST', '/api/admin/users/99999999/guzhi', superUser, { guzhi: 10 }),
    e => e.status === 400 && /用户不存在/.test(e.message));
});

test('私信同一发送者每分钟最多 10 条，超过后需等待窗口滑出', () => {
  const sender = makeUser('pmsender');
  const sender2 = makeUser('pmsender2');
  const receiver = makeUser('pmreceiver');

  for (let i = 1; i <= 10; i++) {
    const id = sendMessage(sender.uid, receiver.uid, `msg ${i}`);
    assert.ok(id > 0);
  }
  assert.throws(() => sendMessage(sender.uid, receiver.uid, 'msg 11'), /一分钟内最多发送 10 条私信/);
  // 限流按发送者独立计算：其他用户不受影响
  assert.ok(sendMessage(sender2.uid, receiver.uid, 'from other sender') > 0);
  // 11 条未被写入
  assert.equal(db.prepare('SELECT COUNT(*) n FROM private_messages WHERE sender_uid=?').get(sender.uid).n, 10);

  // 把已有私信时间拨到 2 分钟前，窗口滑出后可继续发送
  db.prepare('UPDATE private_messages SET created_at=? WHERE sender_uid=?').run(fmt(Date.now() - 120000), sender.uid);
  assert.ok(sendMessage(sender.uid, receiver.uid, 'after cooldown') > 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM private_messages WHERE sender_uid=?').get(sender.uid).n, 11);
});

test('比赛报名情况接口：管理成员可查看报名名单，普通用户无权限', () => {
  const owner = makeUser('sgowner', PERM_BITS.contest);
  const u1 = makeUser('sg1');
  const u2 = makeUser('sg2');
  const other = makeUser('sgother');
  const now = Date.now();
  const cid = createContest(owner, {
    title: `${tag} signups`, description: 'desc', problem_ids: '',
    start_time: fmt(now + 60000), end_time: fmt(now + 3660000),
    require_signup: true,
  });
  createdContests.push(cid);
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(signupContest(cid, u1)[0], true);
  assert.equal(signupContest(cid, u2)[0], true);

  // 举办者（管理成员）可查看名单、人数与明细
  const r = call('GET', `/api/contests/${cid}/signups`, owner);
  assert.equal(r.json.count, 2);
  assert.equal(r.json.signups.length, 2);
  assert.deepEqual(r.json.signups.map(s => s.uid), [u1.uid, u2.uid]);
  for (const row of r.json.signups) {
    assert.equal(typeof row.username, 'string');
    assert.equal(typeof row.rating, 'number');
    assert.ok(row.created_at);
  }
  // 普通用户未登录/非管理成员均不能查看
  assert.throws(() => call('GET', `/api/contests/${cid}/signups`, other),
    e => e.status === 403 && /只有举办者、比赛管理和管理员/.test(e.message));
  assert.throws(() => call('GET', `/api/contests/${cid}/signups`, null), e => e.status === 401);
  // 被加入比赛管理组的成员也可查看
  db.prepare('INSERT INTO contest_managers(contest_id,uid,created_at) VALUES(?,?,?)').run(cid, other.uid, fmt(now));
  const r2 = call('GET', `/api/contests/${cid}/signups`, other);
  assert.equal(r2.json.count, 2);
});
