import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import { createTeam, listTeamProblems, listTeamLists, listTeamContests, teamCounts, applyTeamContestPublic } from '../src/core/teams.js';
import { listManageableTeams } from '../src/core/teamSource.js';
import { createProblem, updateProblem, deleteProblem, problemView, canEditProblem, problemDir } from '../src/core/problems.js';
import { createContest, updateContest, deleteContest } from '../src/core/contests.js';
import { createProblemList, getProblemList } from '../src/core/content.js';
import { updateProblemList } from '../src/core/extra.js';

// 题目、比赛、题单的来源可以是团队：选择所属团队作为来源，页面/团队页展示，
// 来源团队的团长/管理员获得管理权限，并自动出现在团队对应列表。
initDb();
const tag = `tsrc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const created = { users: [], teams: [], problems: [], contests: [], lists: [], tickets: [] };

function makeUser(name, perm = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

test.after(() => {
  for (const id of created.tickets) {
    db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(id);
    db.prepare('DELETE FROM tickets WHERE id=?').run(id);
  }
  for (const id of created.lists) {
    db.prepare('DELETE FROM problem_list_items WHERE list_id=?').run(id);
    db.prepare('DELETE FROM problem_lists WHERE id=?').run(id);
  }
  for (const id of created.contests) db.prepare('DELETE FROM contests WHERE id=?').run(id);
  for (const id of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(id);
    try { fs.rmSync(problemDir(id), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const id of created.teams) {
    db.prepare('DELETE FROM team_members WHERE team_id=?').run(id);
    db.prepare('DELETE FROM team_problems WHERE team_id=?').run(id);
    db.prepare('DELETE FROM team_lists WHERE team_id=?').run(id);
    db.prepare('DELETE FROM team_contests WHERE team_id=?').run(id);
    db.prepare('DELETE FROM teams WHERE id=?').run(id);
  }
  for (const uid of created.users) {
    db.prepare('DELETE FROM notifications WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

const leader = makeUser('leader');
const teamAdmin = makeUser('teamadmin');
const member = makeUser('member', PERM_BITS.problem);
const outsider = makeUser('outsider');

const teamId = createTeam(leader, { name: `${tag}队`, description: 'source test team', join_mode: 'closed' });
created.teams.push(teamId);
const teamName = db.prepare('SELECT name FROM teams WHERE id=?').get(teamId).name;
db.prepare("INSERT INTO team_members(team_id,uid,role) VALUES(?,?,'admin')").run(teamId, teamAdmin.uid);
db.prepare("INSERT INTO team_members(team_id,uid,role) VALUES(?,?,'member')").run(teamId, member.uid);
const otherTeamId = createTeam(outsider, { name: `${tag}外队`, description: '', join_mode: 'closed' });
created.teams.push(otherTeamId);

test('来源团队可选范围：当前用户所属/管理的团队', () => {
  const names = listManageableTeams(member).map(t => t.name);
  assert.ok(names.includes(teamName));
  assert.equal(listManageableTeams(outsider).some(t => t.name === teamName), false);
  assert.throws(
    () => createContest(member, {
      title: `${tag} bad source`, description: '', start_time: '2027-01-01 10:00:00', end_time: '2027-01-01 12:00:00',
      problem_ids: '', source_team_id: otherTeamId,
    }),
    /只能选择自己所在的团队作为来源/,
  );
});

test('题目来源可以是团队；来源团队管理员可管理并出现在团队题库', () => {
  const pid = createProblem(member, {
    title: `${tag} problem`, description: 'desc', source_team_id: teamId, time_limit: 1000,
  });
  created.problems.push(pid);
  const row = db.prepare('SELECT source_team_id FROM problems WHERE id=?').get(pid);
  assert.equal(row.source_team_id, teamId);
  const view = problemView(member, pid);
  assert.equal(view.source_team_id, teamId);
  assert.equal(view.source_team_name, teamName);

  // 来源团队的团队管理员（即使没有题目管理权限）可以编辑该题
  assert.equal(canEditProblem(teamAdmin, pid, member.uid)[0], true);
  updateProblem(teamAdmin, pid, { title: `${tag} problem edited` });
  assert.equal(db.prepare('SELECT title FROM problems WHERE id=?').get(pid).title, `${tag} problem edited`);
  // 非团队成员既看不到题也无法管理
  assert.equal(canEditProblem(outsider, pid, member.uid)[0], false);
  assert.throws(() => updateProblem(outsider, pid, { title: 'nope' }), /只有出题人或题目管理员/);

  // 团队题库自动包含来源团队的题目，并标记 source_only
  const items = listTeamProblems(teamId, teamAdmin);
  const item = items.find(p => Number(p.id) === pid);
  assert.ok(item);
  assert.equal(item.source_only, 1);
  assert.ok(teamCounts(teamId).problems >= 1);

  // 可以清除来源团队
  updateProblem(member, pid, { source_team_id: 0 });
  assert.equal(db.prepare('SELECT source_team_id FROM problems WHERE id=?').get(pid).source_team_id, 0);
  assert.equal(problemView(member, pid).source_team_name, '');
});

test('比赛来源可以是团队；团队管理员可管理、申请公开并出现在团队比赛', () => {
  const cid = createContest(member, {
    title: `${tag} contest`, description: '', start_time: '2027-01-01 10:00:00', end_time: '2027-01-01 12:00:00',
    problem_ids: '', source_team_id: teamId,
  });
  created.contests.push(cid);
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.source_team_id, teamId);

  // 来源团队管理员可以修改比赛
  updateContest(teamAdmin, cid, { title: `${tag} contest edited` });
  assert.equal(db.prepare('SELECT title FROM contests WHERE id=?').get(cid).title, `${tag} contest edited`);
  assert.throws(() => updateContest(outsider, cid, { title: 'nope' }), /比赛不可见|不可见/);

  // 团队比赛列表自动包含来源团队的比赛
  const list = listTeamContests(teamId, teamAdmin);
  const item = list.find(c => Number(c.id) === cid);
  assert.ok(item);
  assert.equal(item.source_only, 1);
  assert.ok(teamCounts(teamId).contests >= 1);

  // 来源团队管理员可以申请公开（无需再手动加入 team_contests）
  const tid = applyTeamContestPublic(teamId, cid, teamAdmin);
  created.tickets.push(tid);
  const ticket = db.prepare('SELECT kind,contest_id,status FROM tickets WHERE id=?').get(tid);
  assert.equal(ticket.kind, 'contest');
  assert.equal(ticket.contest_id, cid);
  assert.equal(ticket.status, 'open');
});

test('题单来源可以是团队；来源团队管理员可管理并出现在团队题单', () => {
  const lid = createProblemList(member, {
    title: `${tag} list`, description: 'list desc', domain: 'private', source_team_id: teamId,
  });
  created.lists.push(lid);
  const view = getProblemList(teamAdmin, lid);
  assert.equal(view.list.source_team_id, teamId);
  assert.equal(view.list.source_team_name, teamName);
  assert.equal(view.can_manage, true);
  assert.throws(() => getProblemList(outsider, lid), /题单不可见/);

  updateProblemList(teamAdmin, lid, { title: `${tag} list edited` });
  assert.equal(db.prepare('SELECT title FROM problem_lists WHERE id=?').get(lid).title, `${tag} list edited`);

  const items = listTeamLists(teamId, teamAdmin);
  const item = items.find(l => Number(l.id) === lid);
  assert.ok(item);
  assert.equal(item.source_only, 1);
  assert.ok(teamCounts(teamId).lists >= 1);
});

test('普通用户创建的题目：来源团队只能选出题人自己加入的团队，管理员编辑同样受限', () => {
  const padmin = makeUser('padmin', PERM_BITS.problem);
  const plain = makeUser('plain');

  // 未加入任何团队时不能把来源设为别人的团队
  assert.throws(
    () => createProblem(plain, { title: `${tag} plain bad`, description: 'd', source_team_id: teamId }),
    /来源团队只能选择出题人自己加入的团队/,
  );
  // 自己拥有的团队可以作为来源
  const ownTeamId = createTeam(plain, { name: `${tag}个人队`, description: '', join_mode: 'closed' });
  created.teams.push(ownTeamId);
  const pid = createProblem(plain, { title: `${tag} plain ok`, description: 'd', source_team_id: ownTeamId });
  created.problems.push(pid);
  assert.equal(db.prepare('SELECT source_team_id FROM problems WHERE id=?').get(pid).source_team_id, ownTeamId);

  // 加入 teamId 后可改选 teamId；仍不能选未加入的 otherTeamId
  db.prepare("INSERT INTO team_members(team_id,uid,role) VALUES(?,?,'member')").run(teamId, plain.uid);
  updateProblem(plain, pid, { source_team_id: teamId });
  assert.equal(db.prepare('SELECT source_team_id FROM problems WHERE id=?').get(pid).source_team_id, teamId);
  assert.throws(() => updateProblem(plain, pid, { source_team_id: otherTeamId }), /来源团队只能选择出题人自己加入的团队/);

  // 管理员（problem 权限）编辑普通用户创建的题目，也不能选到出题人未加入的团队
  assert.throws(() => updateProblem(padmin, pid, { source_team_id: otherTeamId }), /来源团队只能选择出题人自己加入的团队/);
  // 管理员选择出题人已加入的团队可以
  updateProblem(padmin, pid, { source_team_id: ownTeamId });
  assert.equal(db.prepare('SELECT source_team_id FROM problems WHERE id=?').get(pid).source_team_id, ownTeamId);

  // 管理员自己创建的题目可以选择任意团队（即使管理员未加入）
  const adminPid = createProblem(padmin, { title: `${tag} admin any`, description: 'd', source_team_id: otherTeamId });
  created.problems.push(adminPid);
  assert.equal(db.prepare('SELECT source_team_id FROM problems WHERE id=?').get(adminPid).source_team_id, otherTeamId);

  // 可选团队列表：普通用户仅自己加入的团队；题目管理员（scope=problem）可选全部团队
  assert.equal(listManageableTeams(plain).some(t => Number(t.id) === Number(otherTeamId)), false);
  assert.ok(listManageableTeams(padmin, { anyIfPerm: 'problem' }).some(t => Number(t.id) === Number(otherTeamId)));
});
