import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';
import { createTicket, getTicket, ticketProblemIds } from '../src/core/content.js';
import { approvePublishTicket } from '../src/core/extra.js';
import { PERM_BITS } from '../src/permissions.js';

// 「申请进入主题库」工单关联多题：创建时逐题校验/去重，详情返回题目摘要，
// 通过后所有关联题目一起进入主题库；并兼容旧的单题工单（problem_ids 为空）。
initDb();

const tag = `pubmulti_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdUsers = [];
const createdProblems = [];
const createdTickets = [];

function makeUser(name, mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask)
    VALUES(?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', mask);
  const uid = Number(info.lastInsertRowid);
  createdUsers.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function makePrivateProblem(owner, suffix = '') {
  const pid = createProblem(owner, { title: `${tag}${suffix}`, description: 'd' });
  db.prepare("UPDATE problems SET domain='private' WHERE id=?").run(pid);
  createdProblems.push(pid);
  return pid;
}

const domainOf = pid => db.prepare('SELECT domain,title FROM problems WHERE id=?').get(pid).domain;

test.after(() => {
  for (const tid of createdTickets) {
    try { db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(tid); } catch { /* ignore */ }
    try { db.prepare('DELETE FROM tickets WHERE id=?').run(tid); } catch { /* ignore */ }
  }
  for (const pid of createdProblems) {
    try { db.prepare('DELETE FROM problems WHERE id=?').run(pid); } catch { /* ignore */ }
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of createdUsers) {
    try { db.prepare('DELETE FROM users WHERE uid=?').run(uid); } catch { /* ignore */ }
  }
});

test('多题申请：逗号/换行分隔、去重，保存 problem_ids 并以第一题填 problem_id', () => {
  const owner = makeUser('owner1');
  const a = makePrivateProblem(owner, ' A');
  const b = makePrivateProblem(owner, ' B');
  const c = makePrivateProblem(owner, ' C');
  const tid = createTicket(owner, {
    kind: 'publish', title: '套题批量推送', content: '请把这三题一起放进主题库',
    problem_ids: `${a}, ${b}\n${c}, ${a}`,
  });
  createdTickets.push(tid);
  const row = db.prepare('SELECT * FROM tickets WHERE id=?').get(tid);
  assert.equal(row.problem_id, a);
  assert.deepEqual(ticketProblemIds(row), [a, b, c]);
  assert.equal(row.status, 'open');

  const detail = getTicket(owner, tid);
  assert.equal(detail.problems.length, 3);
  assert.deepEqual(detail.problems.map(p => p.id), [a, b, c]);
  assert.ok(detail.problems.every(p => p.domain === 'private'));
  assert.ok(detail.problems[0].title.includes(tag));
});

test('多题申请：数组形式与已公开/不存在/无权限/已在待审工单的校验', () => {
  const owner = makeUser('owner2');
  const other = makeUser('other2');
  const noPerm = makeUser('noperm'); // 独立的无权限用户，仅用于权限校验
  const admin = makeUser('admin2', PERM_BITS.problem);
  const own = makePrivateProblem(owner, ' own');
  const pub = makePrivateProblem(owner, ' pub');
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pub);
  const others = makePrivateProblem(other, ' other');

  // 数组形式：正常创建
  const arrTid = createTicket(owner, {
    kind: 'publish', title: '数组提交', content: 'x', problem_ids: [own],
  });
  createdTickets.push(arrTid);
  assert.deepEqual(ticketProblemIds(db.prepare('SELECT * FROM tickets WHERE id=?').get(arrTid)), [own]);

  // 含已公开题：提示题目编号（用有 problem 权限的管理员，会走到公开检查）
  assert.throws(() => createTicket(admin, {
    kind: 'publish', title: 't', content: 'c', problem_ids: [pub],
  }), /已经在主题库中/);

  // 含不存在的题
  const missing = 999999999;
  assert.throws(() => createTicket(noPerm, {
    kind: 'publish', title: 't', content: 'c', problem_ids: [missing],
  }), new RegExp(`题目 #${missing} 不存在`));

  // 含别人的题且无 problem 权限
  assert.throws(() => createTicket(noPerm, {
    kind: 'publish', title: 't', content: 'c', problem_ids: [own, others],
  }), /只能为自己的题目申请进入主题库/);

  // 同一题已在待审工单（包含在多题工单的 problem_ids 里）不能再提交
  const other2 = makePrivateProblem(owner, ' other2');
  const multiTid = createTicket(owner, {
    kind: 'publish', title: '多题', content: 'c', problem_ids: [other2, makePrivateProblem(owner, ' e2')],
  });
  createdTickets.push(multiTid);
  assert.throws(() => createTicket(admin, {
    kind: 'publish', title: '重复', content: 'c', problem_ids: [other2],
  }), new RegExp(`已经在工单 #${multiTid} 里等着审核了`));

  // 没有任何题目
  assert.throws(() => createTicket(owner, { kind: 'publish', title: 't', content: 'c', problem_ids: [] }), /题目不存在/);

  // 拥有 problem 权限的管理员可以替别人的题申请（own 已在待审的 arrTid 里，这里换两道新题）
  const admin2 = makeUser('admin3', PERM_BITS.problem);
  const freshOwn = makePrivateProblem(owner, ' fresh');
  const freshOther = makePrivateProblem(other, ' freshOther');
  const adminTid = createTicket(admin2, {
    kind: 'publish', title: '管理员代提交', content: 'c', problem_ids: [others, freshOwn, freshOther],
  });
  createdTickets.push(adminTid);
  assert.deepEqual(ticketProblemIds(db.prepare('SELECT * FROM tickets WHERE id=?').get(adminTid)), [others, freshOwn, freshOther]);
});

test('通过多题公开申请：所有关联题目进入主题库并汇总回复，旧单题工单兼容', () => {
  const owner = makeUser('owner3');
  const admin = makeUser('admin4', PERM_BITS.problem);
  const p1 = makePrivateProblem(owner, ' p1');
  const p2 = makePrivateProblem(owner, ' p2');
  const p3 = makePrivateProblem(owner, ' p3');
  const tid = createTicket(owner, { kind: 'publish', title: '批量', content: 'c', problem_ids: [p1, p2, p3] });
  createdTickets.push(tid);

  // 作者本人无权审批（无 problem 权限且不是 admin 上文的 admin 是别人）
  const otherOwner = makeUser('owner5');
  const [okOther, msgOther] = approvePublishTicket(tid, otherOwner);
  assert.equal(okOther, false);
  assert.match(msgOther, /没有权限操作题目/);

  const [okay, msg] = approvePublishTicket(tid, admin);
  assert.equal(okay, true);
  assert.match(msg, /共 3 道/);
  for (const pid of [p1, p2, p3]) assert.equal(domainOf(pid), 'public');
  const row = db.prepare('SELECT status FROM tickets WHERE id=?').get(tid);
  assert.equal(row.status, 'done');
  const reply = db.prepare('SELECT content FROM ticket_replies WHERE ticket_id=? ORDER BY id DESC LIMIT 1').get(tid);
  assert.match(reply.content, new RegExp(`#${p1}、#${p2}、#${p3}`));

  // 重复审批：已处理完毕
  const [again, msgAgain] = approvePublishTicket(tid, admin);
  assert.equal(again, false);
  assert.match(msgAgain, /已经处理完毕/);

  // 旧单题工单（problem_ids 为空串）仍可审批
  const legacyPid = makePrivateProblem(owner, ' legacy');
  const legacyTid = createTicket(owner, { kind: 'publish', title: '旧式', content: 'c', problem_id: legacyPid });
  createdTickets.push(legacyTid);
  db.prepare("UPDATE tickets SET problem_ids='' WHERE id=?").run(legacyTid);
  const detail = getTicket(owner, legacyTid);
  assert.deepEqual(detail.problems.map(p => p.id), [legacyPid]);
  const [okLegacy, msgLegacy] = approvePublishTicket(legacyTid, owner);
  assert.equal(okLegacy, true);
  assert.equal(domainOf(legacyPid), 'public');
  assert.match(msgLegacy, new RegExp(`#${legacyPid}`));
});

test('多题审批：部分题目无权限时只处理可处理的，工单保持 processing 并回复未处理原因', () => {
  const ownerA = makeUser('owner6');
  const ownerB = makeUser('owner7');
  const admin = makeUser('admin8', PERM_BITS.problem);
  const pa = makePrivateProblem(ownerA, ' pa');
  const pb = makePrivateProblem(ownerB, ' pb');
  // 管理员代两题提交（有 problem 权限）
  const tid = createTicket(admin, { kind: 'publish', title: '部分权限', content: 'c', problem_ids: [pa, pb] });
  createdTickets.push(tid);
  // 让 ownerA 自己审批：只有 pa 的处理权限
  const [okay, msg] = approvePublishTicket(tid, ownerA);
  assert.equal(okay, true);
  assert.equal(domainOf(pa), 'public');
  assert.equal(domainOf(pb), 'private');
  assert.match(msg, /未处理：没有权限操作题目/);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id=?').get(tid).status, 'processing');

  // 管理员再次审批：补处理剩余的 pb（pa 已公开，重复设置无副作用）
  const [okay2, msg2] = approvePublishTicket(tid, admin);
  assert.equal(okay2, true);
  assert.equal(domainOf(pb), 'public');
  assert.equal(db.prepare('SELECT status FROM tickets WHERE id=?').get(tid).status, 'done');
  assert.match(msg2, new RegExp(`#${pa}、#${pb}`));
});

test('取消申请/删除题目不影响其他题', () => {
  const owner = makeUser('owner9');
  const p1 = makePrivateProblem(owner, ' d1');
  const p2 = makePrivateProblem(owner, ' d2');
  const tid = createTicket(owner, { kind: 'publish', title: '删除测试', content: 'c', problem_ids: [p1, p2] });
  createdTickets.push(tid);
  deleteProblem(owner, p1);
  const detail = getTicket(owner, tid);
  assert.equal(detail.problems.length, 2);
  assert.equal(detail.problems[0].title, '');
});
