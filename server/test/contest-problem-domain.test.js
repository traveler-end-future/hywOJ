import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerProblemRoutes } from '../src/routes/problems.js';
import { createProblem, deleteProblem, problemView, problemDir, listProblems } from '../src/core/problems.js';
import { createContest, updateContest, deleteContest, signupContest, contestPids } from '../src/core/contests.js';
import { PERM_BITS } from '../src/permissions.js';

// 比赛赛题可见性：
// - 题目加入比赛时，原本非公开（私有 / 链接 / 隐藏）的题目自动变为「比赛赛题」并记录原可见性；
// - 公开题目不受影响；
// - 从比赛移出或删除比赛后恢复原可见性（仍属于其他比赛时保持比赛赛题）；
// - 比赛结束不会自动恢复；
// - 比赛赛题只能从包含它的比赛页面（?contest=比赛编号）查看，出题人 / 题管可直接查看；
// - 比赛结束后不能再报名，赛时仍可正常报名。

initDb();
const router = new Router();
registerProblemRoutes(router);
const tag = `cpd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [], contests: [] };

function fmt(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function makeUser(name, perm = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm, 0);
  const u = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
  created.users.push(u.uid);
  return u;
}

function makeProblem(owner, domain) {
  const pid = createProblem(owner, { title: `${tag} ${domain}`, description: 'desc' });
  db.prepare('UPDATE problems SET domain=? WHERE id=?').run(domain, pid);
  created.problems.push(pid);
  return pid;
}

function makeContest(owner, pids, extra = {}) {
  const now = Date.now();
  const { start_time, end_time, ...rest } = extra;
  const cid = createContest(owner, {
    title: `${tag} contest`, description: 'desc',
    problem_ids: pids.map(String).join(','), rule: 'ioi',
    ...rest,
    start_time: fmt(now + 60000), end_time: fmt(now + 3660000),
  });
  // 创建要求开始时间不早于当前时间；测试需要过去/已结束的比赛时创建后再改时间。
  if (start_time || end_time) {
    db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?')
      .run(start_time || fmt(now + 60000), end_time || fmt(now + 3660000), cid);
  }
  created.contests.push(cid);
  return cid;
}

function rowOf(pid) {
  return db.prepare('SELECT domain,pre_contest_domain FROM problems WHERE id=?').get(pid);
}

function callGet(url, user) {
  const u = new URL(url, 'http://x');
  const m = router.match('GET', u.pathname);
  assert.ok(m, `路由应存在: ${url}`);
  return m.handler({ user, params: m.params, query: Object.fromEntries(u.searchParams), body: {}, req: {}, res: {} });
}

test.after(() => {
  for (const cid of [...created.contests].reverse()) {
    try { deleteContest({ uid: 1, perm_mask: 0 }, cid); } catch { /* ignore */ }
    try { db.prepare('DELETE FROM contests WHERE id=?').run(cid); } catch { /* ignore */ }
  }
  for (const pid of created.problems) {
    try { db.prepare('DELETE FROM problems WHERE id=?').run(pid); } catch { /* ignore */ }
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM users WHERE uid IN (SELECT uid FROM users WHERE username LIKE ?)').run(`${tag}_%`);
});

test('题目加入比赛：非公开题转比赛赛题并记录原可见性，公开题不受影响', () => {
  const owner = makeUser('owner', PERM_BITS.contest);
  const pPriv = makeProblem(owner, 'private');
  const pLink = makeProblem(owner, 'link');
  const pPub = makeProblem(owner, 'public');
  const cid = makeContest(owner, [pPriv, pLink, pPub]);
  assert.deepEqual(rowOf(pPriv), { domain: 'contest', pre_contest_domain: 'private' });
  assert.deepEqual(rowOf(pLink), { domain: 'contest', pre_contest_domain: 'link' });
  assert.deepEqual(rowOf(pPub), { domain: 'public', pre_contest_domain: '' });
  // 移出比赛：恢复原可见性；公开题保持公开
  updateContest(owner, cid, { problem_ids: [pPub].join(',') });
  assert.deepEqual(rowOf(pPriv), { domain: 'private', pre_contest_domain: '' });
  assert.deepEqual(rowOf(pLink), { domain: 'link', pre_contest_domain: '' });
  assert.deepEqual(rowOf(pPub), { domain: 'public', pre_contest_domain: '' });
});

test('多个比赛共用赛题：仍在一个比赛里时保持比赛赛题，全部移出/删除后才恢复', () => {
  const owner = makeUser('multi', PERM_BITS.contest);
  const pid = makeProblem(owner, 'link');
  const c1 = makeContest(owner, [pid]);
  const c2 = makeContest(owner, [pid]);
  assert.equal(rowOf(pid).domain, 'contest');
  assert.equal(rowOf(pid).pre_contest_domain, 'link');
  updateContest(owner, c1, { problem_ids: '' });
  assert.equal(rowOf(pid).domain, 'contest');
  deleteContest(owner, c2);
  created.contests = created.contests.filter(x => x !== c2);
  assert.equal(rowOf(pid).domain, 'link');
  assert.equal(rowOf(pid).pre_contest_domain, '');
});

test('比赛结束不会自动回退比赛赛题可见性', () => {
  const owner = makeUser('endedowner', PERM_BITS.contest);
  const pid = makeProblem(owner, 'private');
  const now = Date.now();
  const cid = makeContest(owner, [pid], { start_time: fmt(now - 7200000), end_time: fmt(now - 3600000) });
  assert.equal(rowOf(pid).domain, 'contest');
  assert.equal(rowOf(pid).pre_contest_domain, 'private');
  // 时间已过，仍是比赛赛题
  db.prepare('UPDATE contests SET end_time=? WHERE id=?').run(fmt(now - 1000), cid);
  assert.equal(rowOf(pid).domain, 'contest');
});

test('比赛赛题只能从对应比赛页面查看（出题人/题管除外），列表不露出', () => {
  const owner = makeUser('viewowner', PERM_BITS.contest);
  const viewer = makeUser('viewer');
  const problemAdmin = makeUser('probadmin', PERM_BITS.problem);
  const pid = makeProblem(owner, 'private');
  const cid = makeContest(owner, [pid]);
  const other = makeContest(owner, [makeProblem(owner, 'private')]);

  assert.throws(() => problemView(viewer, pid), /比赛赛题/);
  assert.throws(() => problemView(viewer, pid, { contestId: other }), /比赛赛题/);
  const viewed = problemView(viewer, pid, { contestId: cid });
  assert.equal(viewed.id, pid);
  // HTTP 路由透传 ?contest
  assert.throws(() => callGet(`/api/problems/${pid}`, viewer), /比赛赛题/);
  assert.equal(callGet(`/api/problems/${pid}?contest=${cid}`, viewer).json.id, pid);
  // 出题人与题管不受比赛页面限制
  assert.equal(problemView(owner, pid).id, pid);
  assert.equal(problemView(problemAdmin, pid).id, pid);
  // 普通列表 / scope=all 不包含比赛赛题
  const list = listProblems(viewer, { scope: 'all', size: 200 });
  assert.equal(list.problems.some(p => Number(p.id) === pid), false);
  // 比赛对象仍能拿到赛题列表
  assert.ok(contestPids(db.prepare('SELECT * FROM contests WHERE id=?').get(cid)).includes(String(pid)));
});

test('赛后不能再报名，赛时仍可报名', () => {
  const owner = makeUser('sgowner', PERM_BITS.contest);
  const u = makeUser('sgu');
  const now = Date.now();
  const cid = makeContest(owner, []);
  // 赛时（进行中）：可以报名
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(fmt(now - 3600000), fmt(now + 3600000), cid);
  assert.equal(signupContest(cid, u)[0], true);
  // 赛后：拒绝报名
  const cid2 = makeContest(owner, []);
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(fmt(now - 7200000), fmt(now - 3600000), cid2);
  const [okay, msg] = signupContest(cid2, u);
  assert.equal(okay, false);
  assert.match(msg, /比赛已结束/);
});
