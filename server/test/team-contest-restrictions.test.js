import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import { userRow } from '../src/auth.js';
import { createTeam, applyTeamContestPublic } from '../src/core/teams.js';
import { createContest, updateContest, setContestCheat, approveContestTicket } from '../src/core/contests.js';
import { listTickets, getTicket, replyTicket, setTicketStatus, createTicket } from '../src/core/content.js';

initDb();
const tag = `tcr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const created = { users: [], teams: [], contests: [], tickets: [] };

function makeUser(name, perm = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

test.after(() => {
  for (const tid of created.tickets) {
    db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(tid);
    db.prepare('DELETE FROM tickets WHERE id=?').run(tid);
  }
  for (const cid of created.contests) {
    db.prepare('DELETE FROM contest_cheats WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contest_signups WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  }
  for (const id of created.teams) {
    db.prepare('DELETE FROM team_members WHERE team_id=?').run(id);
    db.prepare('DELETE FROM team_contests WHERE team_id=?').run(id);
    db.prepare('DELETE FROM teams WHERE id=?').run(id);
  }
  for (const uid of created.users) {
    db.prepare('DELETE FROM notifications WHERE uid=?').run(uid);
    db.prepare('DELETE FROM ticket_replies WHERE uid=?').run(uid);
    db.prepare('DELETE FROM tickets WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

const owner = makeUser('owner');
const ticketAdmin = makeUser('ticketadmin', PERM_BITS.ticket);
const contestAdmin = makeUser('contestadmin', PERM_BITS.contest);
const outsider = makeUser('outsider');

const teamId = createTeam(owner, { name: `${tag}队`, description: '', join_mode: 'closed' });
created.teams.push(teamId);

function newTeamContest(extra = {}) {
  const cid = createContest(owner, {
    title: `${tag} 团队赛`, description: '', start_time: '2027-03-01 10:00:00', end_time: '2027-03-01 12:00:00',
    problem_ids: '', source_team_id: teamId, ...extra,
  });
  created.contests.push(cid);
  return cid;
}

test('团队比赛创建与修改时都不能计入 Rating / 咕值', () => {
  assert.throws(() => newTeamContest({ rated: true }), /团队比赛不能计入 Rating 或咕值/);
  assert.throws(() => newTeamContest({ guzhi_counted: true }), /团队比赛不能计入 Rating 或咕值/);
  const cid = newTeamContest();
  assert.equal(db.prepare('SELECT source_team_id,rated,guzhi_counted FROM contests WHERE id=?').get(cid).rated, 0);
  assert.throws(() => updateContest(owner, cid, { rated: true }), /团队比赛不能计入 Rating 或咕值/);
  assert.throws(() => updateContest(owner, cid, { guzhi_counted: true }), /团队比赛不能计入 Rating 或咕值/);
  // 非团队的个人公开比赛仍然可以开启 Rating
  const personal = createContest(contestAdmin, {
    title: `${tag} 个人赛`, description: '', start_time: '2027-03-02 10:00:00', end_time: '2027-03-02 12:00:00',
    problem_ids: '', domain: 'public', rated: true,
  });
  created.contests.push(personal);
  assert.equal(db.prepare('SELECT rated FROM contests WHERE id=?').get(personal).rated, 1);
});

test('团队比赛通过公开审核后仍然不能开启 Rating / 咕值', () => {
  const cid = newTeamContest();
  const tid = applyTeamContestPublic(teamId, cid, owner);
  created.tickets.push(tid);
  approveContestTicket(tid, contestAdmin, true, '');
  const ct = db.prepare('SELECT domain,audit_status,source_team_id FROM contests WHERE id=?').get(cid);
  assert.equal(ct.domain, 'public');
  assert.equal(ct.audit_status, 'approved');
  assert.equal(ct.source_team_id, teamId);
  assert.throws(() => updateContest(owner, cid, { rated: true }), /团队比赛不能计入 Rating 或咕值/);
  assert.throws(() => updateContest(owner, cid, { guzhi_counted: true }), /团队比赛不能计入 Rating 或咕值/);
});

test('团队比赛不能标记作弊', async () => {
  const cid = newTeamContest();
  const target = makeUser('cheater');
  const [okay, msg] = await setContestCheat(cid, target.uid, contestAdmin, '比赛期间交流代码');
  assert.equal(okay, false);
  assert.match(msg, /团队比赛不能标记作弊/);
  assert.equal(db.prepare('SELECT 1 FROM contest_cheats WHERE contest_id=? AND uid=?').get(cid, target.uid), undefined);
  assert.equal(userRow(target.uid).is_cheater, 0);
});

test('比赛公开工单只对比赛管理权限管理员或超管可见可处理', () => {
  const cid = newTeamContest();
  const tid = applyTeamContestPublic(teamId, cid, owner);
  created.tickets.push(tid);

  // 比赛管理员可见可处理
  assert.ok(listTickets(contestAdmin).tickets.some(t => t.id === tid));
  assert.equal(getTicket(contestAdmin, tid).ticket.id, tid);
  assert.ok(listTickets(userRow(1)).tickets.some(t => t.id === tid));

  // 只有工单权限的管理员看不到比赛工单，也无法读取/回复/改状态
  assert.equal(listTickets(ticketAdmin).tickets.some(t => t.id === tid), false);
  assert.throws(() => getTicket(ticketAdmin, tid), /没有权限查看该工单/);
  assert.throws(() => replyTicket(ticketAdmin, tid, '越权回复'), /没有权限/);
  assert.throws(() => setTicketStatus(ticketAdmin, tid, 'done', '越权处理'), /只有工单管理员可以操作/);

  // 普通用户只能看到自己的工单，看不到他人的比赛工单
  assert.equal(listTickets(outsider).tickets.some(t => t.id === tid), false);
  assert.throws(() => getTicket(outsider, tid), /没有权限查看该工单/);

  // 比赛管理员可以回复；同时普通工单不会泄漏给只有比赛权限的管理员
  replyTicket(contestAdmin, tid, '已收到公开申请');
  assert.equal(getTicket(contestAdmin, tid).ticket.status, 'processing');

  const otherTid = createTicket(owner, { kind: 'other', title: `${tag} 普通工单`, content: '普通问题' });
  created.tickets.push(otherTid);
  assert.equal(listTickets(contestAdmin).tickets.some(t => t.id === otherTid), false);
  assert.throws(() => getTicket(contestAdmin, otherTid), /没有权限查看该工单/);
  assert.ok(listTickets(ticketAdmin).tickets.some(t => t.id === otherTid));
  assert.equal(getTicket(ticketAdmin, otherTid).ticket.id, otherTid);
});
