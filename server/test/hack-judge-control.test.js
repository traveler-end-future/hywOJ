import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';
import { createContest, deleteContest } from '../src/core/contests.js';
import { submit } from '../src/core/judge.js';
import {
  contestHackAvailable, autoLockFinished, lockSubmission, listHackTargets, listHacks,
  setHackOpen, performHack,
} from '../src/core/hacks.js';
import { Router } from '../src/routes/router.js';
import { registerContestRoutes } from '../src/routes/contests.js';
import { PERM_BITS } from '../src/permissions.js';

initDb();
const tag = `hacktest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [], contests: [], submissions: [] };
const router = new Router();
registerContestRoutes(router);

function fmt(ms) {
  const d = new Date(ms); const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function makeUser(name, perm = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}
function makeProblem(owner) {
  const pid = createProblem(owner, { title: `${tag} prob`, description: 'desc' });
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pid);
  created.problems.push(pid);
  return pid;
}
function makeContest(owner, pids, { ended = false, hack = 1 } = {}) {
  const now = Date.now();
  const cid = createContest(owner, {
    title: `${tag} contest`, description: 'desc',
    start_time: fmt(now + 3600000),
    end_time: fmt(now + 7200000),
    problem_ids: pids.map(String).join(','), rule: 'ioi', hack_enabled: hack,
  });
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?')
    .run(fmt(ended ? now - 7200000 : now - 3600000), fmt(ended ? now - 3600000 : now + 3600000), cid);
  created.contests.push(cid);
  return db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
}
function makeSub(uid, username, pid, cid, status = 'AC') {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(uid, username, pid, cid, 'python3', status, 100, fmt(Date.now()));
  const sid = Number(info.lastInsertRowid);
  created.submissions.push(sid);
  return db.prepare('SELECT * FROM submissions WHERE id=?').get(sid);
}

const owner = makeUser('owner', PERM_BITS.contest);
const hacker = makeUser('hacker');
const target = makeUser('target');
const pid = makeProblem(owner);

test.after(() => {
  for (const sid of created.submissions) db.prepare('DELETE FROM submissions WHERE id=?').run(sid);
  for (const cid of created.contests) {
    db.prepare('DELETE FROM hacks WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contest_signups WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contest_managers WHERE contest_id=?').run(cid);
    try { deleteContest(owner, cid); } catch { /* ignore */ }
    db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  }
  for (const p of created.problems) {
    db.prepare('UPDATE problems SET judge_paused=0 WHERE id=?').run(p);
    try { deleteProblem(owner, p); } catch { /* ignore */ }
    db.prepare('DELETE FROM problems WHERE id=?').run(p);
    try { fs.rmSync(problemDir(p), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of created.users) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
});

test('比赛结束 / 开放 Hack 阶段后自动锁定全部通过提交', () => {
  const endedCt = makeContest(owner, [pid], { ended: true });
  const s1 = makeSub(target.uid, target.username, pid, endedCt.id, 'AC');
  const s2 = makeSub(target.uid, target.username, pid, endedCt.id, 'WA');
  const changes = autoLockFinished(endedCt);
  assert.ok(changes >= 1);
  assert.equal(db.prepare('SELECT locked FROM submissions WHERE id=?').get(s1.id).locked, 1);
  assert.equal(db.prepare('SELECT locked FROM submissions WHERE id=?').get(s2.id).locked, 0);
  const targets = listHackTargets(endedCt);
  assert.ok(targets.some(t => t.id === s1.id));
  // 已 Hack 作废的提交不再出现在目标中
  db.prepare('UPDATE submissions SET hacked=1 WHERE id=?').run(s1.id);
  assert.equal(listHackTargets(endedCt).some(t => t.id === s1.id), false);
});

test('运行中比赛仅本人可锁定 AC 提交，开放 Hack 阶段后自动锁定', () => {
  const running = makeContest(owner, [pid], { hack: 1 });
  const s = makeSub(target.uid, target.username, pid, running.id, 'AC');
  assert.equal(contestHackAvailable(running, target)[0], false);
  assert.equal(contestHackAvailable(running, owner)[0], true); // 管理成员/出题人
  assert.throws(() => lockSubmission(hacker, s.id), /只能锁定自己的提交/);
  const r = lockSubmission(target, s.id);
  assert.match(r.message, /已锁定/);
  assert.equal(db.prepare('SELECT locked FROM submissions WHERE id=?').get(s.id).locked, 1);
  assert.match(lockSubmission(target, s.id).message, /已锁定/);
  // 非 AC 不能锁定
  const s2 = makeSub(target.uid, target.username, pid, running.id, 'WA');
  assert.throws(() => lockSubmission(target, s2.id), /只能锁定已通过/);
  // 开放 Hack 阶段后自动锁定
  const s3 = makeSub(target.uid, target.username, pid, running.id, 'AC');
  setHackOpen(running.id, true);
  assert.equal(db.prepare('SELECT locked FROM submissions WHERE id=?').get(s3.id).locked, 1);
  assert.equal(contestHackAvailable({ ...running, hack_open: 1 }, hacker)[0], true);
});

test('锁题后本场比赛内不能再提交该题；暂停评测的题目拒绝提交', () => {
  const running = makeContest(owner, [pid], { hack: 1 });
  const mine = makeUser('locker');
  const s = makeSub(mine.uid, mine.username, pid, running.id, 'AC');
  lockSubmission(mine, s.id);
  assert.throws(() => submit(mine, {
    problem_id: pid, contest_id: running.id, language: 'python3', code: 'print(123456)',
  }), /已锁题/);

  db.prepare('UPDATE problems SET judge_paused=1 WHERE id=?').run(pid);
  try {
    assert.throws(() => submit(hacker, {
      problem_id: pid, language: 'python3', code: 'print(123456)',
    }), /暂停/);
  } finally {
    db.prepare('UPDATE problems SET judge_paused=0 WHERE id=?').run(pid);
  }
});

test('Hack 参数校验：空输入 / 自己的提交 / 未锁定提交 / 已尝试过', async () => {
  const ct = makeContest(owner, [pid], { ended: true });
  const ownSub = makeSub(hacker.uid, hacker.username, pid, ct.id, 'AC');
  const tgtSub = makeSub(target.uid, target.username, pid, ct.id, 'AC');
  autoLockFinished(ct);
  await assert.rejects(() => performHack(ct, hacker, tgtSub.id, '   '), /不能为空/);
  await assert.rejects(() => performHack(ct, hacker, tgtSub.id, 'x'.repeat(5000)), /4KB/);
  await assert.rejects(() => performHack(ct, hacker, ownSub.id, '1'), /不能 Hack 自己的提交/);
  // 未锁定的提交（运行中比赛：管理成员可发起 Hack，但目标未锁定仍会拒绝）
  const runningCt = makeContest(owner, [pid], { hack: 1 });
  const unlocked = makeSub(target.uid, target.username, pid, runningCt.id, 'AC');
  await assert.rejects(() => performHack(runningCt, owner, unlocked.id, '1'), /尚未锁定/);
  // 已尝试过
  db.prepare('INSERT INTO hacks(contest_id,problem_id,sid,hacker_uid,hacker_name,input_data,verdict,delta,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(ct.id, pid, tgtSub.id, hacker.uid, hacker.username, '1', 'fail', -50, fmt(Date.now()));
  await assert.rejects(() => performHack(ct, hacker, tgtSub.id, '1'), /已经对该提交发起过 Hack/);
  assert.equal(listHacks(ct.id).length >= 1, true);
});

test('比赛路由：hack-open 权限校验与 lock 路由', async () => {
  const running = makeContest(owner, [pid], { hack: 1 });
  const s = makeSub(target.uid, target.username, pid, running.id, 'AC');
  const matched = router.match('POST', `/api/contests/${running.id}/submissions/${s.id}/lock`);
  assert.ok(matched);
  const r = await matched.handler({ user: target, params: matched.params, query: {}, body: {}, req: {}, res: {} });
  assert.match(r.json.message, /已锁定/);
  const open = router.match('POST', `/api/contests/${running.id}/hack-open`);
  assert.ok(open);
  // 非管理成员不能开放
  assert.throws(() => open.handler({ user: hacker, params: open.params, query: {}, body: { open: true }, req: {}, res: {} }), /只有.*管理/);
  const r2 = await open.handler({ user: owner, params: open.params, query: {}, body: { open: true }, req: {}, res: {} });
  assert.equal(r2.json.open, true);
  // lock 路由校验提交归属
  const lock = router.match('POST', `/api/contests/${running.id}/submissions/${s.id}/lock`);
  assert.throws(() => lock.handler({ user: { uid: 9999999 }, params: lock.params, query: {}, body: {}, req: {}, res: {} }), /只能锁定自己的提交/);
});
