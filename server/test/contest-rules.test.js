import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import {
  createContest, updateContest, deleteContest, requestContestPublic, approveContestTicket,
  contestIsPublic, listContests, getContest,
} from '../src/core/contests.js';

// 比赛规则：任意比赛时长不超过 1 年；计入 Rating / 咕值必须为公开比赛；
// 普通用户创建的比赛需经过公开审核，通过后修改比赛信息不会重置公开状态、无需再次审核。

initDb();
const tag = `crules_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], contests: [], tickets: [] };

function makeUser(name, perm = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm, 0);
  const u = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
  created.users.push(u.uid);
  return u;
}

test.after(() => {
  for (const id of created.tickets) {
    db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(id);
    db.prepare('DELETE FROM tickets WHERE id=?').run(id);
  }
  for (const id of created.contests) db.prepare('DELETE FROM contests WHERE id=?').run(id);
  for (const uid of created.users) {
    db.prepare('DELETE FROM notifications WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

function times(start, end) {
  return { title: `${tag} contest`, description: '', start_time: start, end_time: end };
}

test('任意比赛不得超过 1 年，创建与修改均生效', () => {
  const admin = makeUser('admin', PERM_BITS.contest);
  const user = makeUser('user');

  // 恰好 1 年允许
  const exact = createContest(admin, { ...times('2027-03-01 00:00:00', '2028-03-01 00:00:00'), domain: 'public' });
  created.contests.push(exact);
  const exactUser = createContest(user, { ...times('2027-03-01 00:00:00', '2028-03-01 00:00:00'), flexible: false, invite_only: false });
  created.contests.push(exactUser);

  // 超过 1 年：普通用户、管理员、邀请赛/灵活参赛设置均拒绝
  assert.throws(() => createContest(user, times('2027-03-01 00:00:00', '2028-03-01 00:00:01')), /比赛时长不能超过 1 年/);
  assert.throws(() => createContest(admin, { ...times('2027-03-01 00:00:00', '2028-03-01 00:00:01'), domain: 'public' }), /比赛时长不能超过 1 年/);
  assert.throws(() => createContest(admin, {
    ...times('2027-03-01 00:00:00', '2029-03-01 00:00:00'), domain: 'private', invite_only: true,
  }), /比赛时长不能超过 1 年/);
  assert.throws(() => createContest(admin, {
    ...times('2027-03-01 00:00:00', '2029-03-01 00:00:00'), domain: 'private', flexible: true, flexible_minutes: 30,
  }), /比赛时长不能超过 1 年/);

  // 修改同样受限，无论谁修改
  assert.throws(() => updateContest(admin, exact, { end_time: '2028-03-01 00:00:01' }), /比赛时长不能超过 1 年/);
  assert.throws(() => updateContest(user, exactUser, { end_time: '2028-03-01 00:00:01' }), /比赛时长不能超过 1 年/);
  assert.throws(() => updateContest(admin, exact, { start_time: '2025-03-01 00:00:00' }), /比赛时长不能超过 1 年/);
  // 结束时间必须晚于开始时间
  assert.throws(() => createContest(user, times('2027-03-01 00:00:00', '2027-03-01 00:00:00')), /结束时间必须晚于开始时间/);
});

test('普通用户创建的比赛默认未公开，需通过公开审核；后续修改无需再次审核', () => {
  const user = makeUser('owner');
  const admin = makeUser('cadmin', PERM_BITS.contest);
  const other = makeUser('other');

  // 普通用户即使传 domain=public 也不能直接创建公开比赛
  const cid = createContest(user, {
    ...times('2027-01-10 08:00:00', '2027-01-10 12:00:00'), domain: 'public',
  });
  created.contests.push(cid);
  let ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.domain, 'private');
  assert.equal(contestIsPublic(ct), false);
  assert.equal(listContests(null, { size: 100 }).contests.some(c => c.id === cid), false);

  // 未公开时不能开启 Rating / 咕值（创建与修改）
  assert.throws(() => updateContest(user, cid, { rated: true }), /只有公开比赛可以计入 Rating 或咕值/);
  assert.throws(() => updateContest(user, cid, { guzhi_counted: true }), /只有公开比赛可以计入 Rating 或咕值/);
  assert.throws(() => createContest(user, { ...times('2027-01-11 08:00:00', '2027-01-11 12:00:00'), rated: true }), /只有公开比赛可以计入 Rating 或咕值/);
  // 普通用户不能自行修改可见性
  updateContest(user, cid, { domain: 'public' });
  assert.equal(db.prepare('SELECT domain FROM contests WHERE id=?').get(cid).domain, 'private');

  // 非管理成员不能申请公开
  assert.throws(() => requestContestPublic(other, cid), /不可见/);

  const tid = requestContestPublic(user, cid);
  created.tickets.push(tid);
  ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.audit_status, 'pending');
  assert.throws(() => requestContestPublic(user, cid), /已提交过公开申请|审核中/);
  assert.throws(() => approveContestTicket(tid, other, true), /只有比赛管理员/);

  approveContestTicket(tid, admin, true, 'ok');
  ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.domain, 'public');
  assert.equal(ct.audit_status, 'approved');
  assert.equal(contestIsPublic(ct), true);
  assert.equal(listContests(null, { size: 100 }).contests.some(c => c.id === cid), true);
  assert.equal(listContests(admin, { publicOnly: true, size: 100 }).contests.some(c => c.id === cid), true);
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(tid);
  assert.equal(t.status, 'done');

  // 通过审核后，举办者修改比赛信息不会重置公开状态、无需重新审核，并可开启 Rating / 咕值
  updateContest(user, cid, {
    title: `${tag} renamed`, end_time: '2027-01-10 13:00:00', problem_ids: '', rated: true, guzhi_counted: true,
  });
  ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.domain, 'public');
  assert.equal(ct.audit_status, 'approved');
  assert.equal(ct.title, `${tag} renamed`);
  assert.equal(ct.rated, 1);
  assert.equal(ct.guzhi_counted, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tickets WHERE kind='contest' AND contest_id=?").get(cid).n, 1);

  // 管理员把已公开比赛改回非公开前，必须取消 Rating / 咕值
  assert.throws(() => updateContest(admin, cid, { domain: 'private' }), /只有公开比赛可以计入 Rating 或咕值/);
  updateContest(admin, cid, { domain: 'private', rated: false, guzhi_counted: false });
  ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.domain, 'private');
  assert.equal(ct.rated, 0);
  assert.equal(ct.guzhi_counted, 0);
  assert.equal(contestIsPublic(ct), false);
});

test('管理员直接创建公开比赛视为已审核；公开审核可驳回后重新申请', () => {
  const admin = makeUser('sadmin', PERM_BITS.contest);
  const user = makeUser('applicant');

  const pub = createContest(admin, {
    ...times('2027-02-01 08:00:00', '2027-02-01 12:00:00'), domain: 'public', rated: true, guzhi_counted: true,
  });
  created.contests.push(pub);
  const ctPub = db.prepare('SELECT * FROM contests WHERE id=?').get(pub);
  assert.equal(ctPub.audit_status, 'approved');
  assert.equal(contestIsPublic(ctPub), true);
  assert.equal(ctPub.rated, 1);
  assert.equal(ctPub.guzhi_counted, 1);

  // 驳回后仍为未公开，可修改后重新申请
  const cid = createContest(user, times('2027-02-02 08:00:00', '2027-02-02 12:00:00'));
  created.contests.push(cid);
  const tid1 = requestContestPublic(user, cid);
  created.tickets.push(tid1);
  approveContestTicket(tid1, admin, false, '赛题不完整');
  let ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.domain, 'private');
  assert.equal(ct.audit_status, 'rejected');
  assert.equal(contestIsPublic(ct), false);
  assert.equal(getContest(user, cid).audit_note, '赛题不完整');
  assert.throws(() => getContest(null, cid), /比赛不可见/);

  const tid2 = requestContestPublic(user, cid);
  created.tickets.push(tid2);
  assert.notEqual(tid2, tid1);
  approveContestTicket(tid2, admin, true);
  ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.domain, 'public');
  assert.equal(ct.audit_status, 'approved');
  assert.equal(contestIsPublic(ct), true);
  assert.equal(listContests(null, { size: 100 }).contests.some(c => c.id === cid), true);
});


test('比赛开始时间不得早于创建时间', () => {
  const admin = makeUser('tadmin', PERM_BITS.contest);
  const user = makeUser('tuser');
  // 创建时开始时间早于现在（创建时间）直接拒绝
  assert.throws(() => createContest(admin, { ...times('2026-01-01 00:00:00', '2026-01-01 12:00:00'), domain: 'public' }), /比赛开始时间不得早于创建时间/);
  assert.throws(() => createContest(user, times('2026-01-01 00:00:00', '2026-01-01 12:00:00')), /比赛开始时间不得早于创建时间/);
  // 开始时间在未来可正常创建
  const cid = createContest(user, times('2027-05-01 08:00:00', '2027-05-01 12:00:00'));
  created.contests.push(cid);
  // 修改开始时间到创建时间之前被拒绝
  assert.throws(() => updateContest(user, cid, { start_time: '2026-01-01 00:00:00', end_time: '2026-01-01 12:00:00' }), /比赛开始时间不得早于创建时间/);
  // 不修改开始时间时仍可正常保存
  updateContest(user, cid, { title: `${tag} renamed-ok` });
  // 历史数据：开始时间本就早于创建时间（如迁移数据），保留原开始时间仍可编辑，但改动开始时间到创建之前会被拒绝
  db.prepare('UPDATE contests SET created_at=? WHERE id=?').run('2027-06-01 00:00:00', cid);
  updateContest(user, cid, { title: `${tag} legacy-ok` });
  assert.throws(() => updateContest(user, cid, { start_time: '2027-05-01 07:00:00' }), /比赛开始时间不得早于创建时间/);
});
