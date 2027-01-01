import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { createProblem, problemDir } from '../src/core/problems.js';
import {
  rejudge, saveSubmissionCode, pauseJudge, stopAllJudges, cancelJudge, judgeQueueStatus,
} from '../src/core/judge.js';
import { cancelSet } from '../src/core/runner.js';

// 回归：曾经「全站重测 → 中途强制停止/取消」会把 sid 留在 cancelSet 里，
// 导致之后 rejudge 入队的新任务在 runJob 开头被误判为已取消而直接 return，
// 状态永远停在 PENDING（队列为空、running 为 0），再重测也还是 PENDING。
initDb();

const tag = `rejudgestop_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdUsers = [];
const createdProblems = [];
const createdSubs = [];

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  const uid = Number(info.lastInsertRowid);
  createdUsers.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function makeProblem(owner) {
  const pid = createProblem(owner, { title: `${tag} prob`, description: 'd' });
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pid);
  createdProblems.push(pid);
  return pid;
}

// 安全性检查直接判 CE（含 #pragma），评测任务瞬间结束，无需真正编译/运行。
const BAD_CPP = '#pragma GCC optimize("O3")\nint main(){return 0;}\n';

function makeSub(user, pid, status = 'AC') {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(user.uid, user.username, pid, 0, 'cpp14', status, 0, '2027-01-01 10:00:00');
  const sid = Number(info.lastInsertRowid);
  createdSubs.push(sid);
  saveSubmissionCode({ uid: user.uid, username: user.username, id: sid, language: 'cpp14' }, BAD_CPP);
  return sid;
}

const statusOf = sid => db.prepare('SELECT status FROM submissions WHERE id=?').get(sid).status;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function waitSettled(sid, ms = 4000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const st = statusOf(sid);
    if (st !== 'PENDING' && st !== 'JUDGING') return st;
    await wait(50);
  }
  return statusOf(sid);
}

test.after(() => {
  try { stopAllJudges(); } catch { /* ignore */ }
  pauseJudge(false);
  for (const sid of createdSubs) { try { db.prepare('DELETE FROM submissions WHERE id=?').run(sid); } catch { /* ignore */ } }
  for (const pid of createdProblems) {
    try { db.prepare('DELETE FROM problems WHERE id=?').run(pid); } catch { /* ignore */ }
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of createdUsers) { try { db.prepare('DELETE FROM users WHERE uid=?').run(uid); } catch { /* ignore */ } }
});

test('强制停止后再重测：提交不会永远停在 PENDING，评测会正常完成', async () => {
  const owner = makeUser('owner');
  const pid = makeProblem(owner);
  const s1 = makeSub(owner, pid);
  const s2 = makeSub(owner, pid);
  pauseJudge(true);
  try {
    rejudge(s1);
    rejudge(s2);
    assert.equal(judgeQueueStatus().queued, 2);
    stopAllJudges();
    assert.equal(statusOf(s1), 'CANCELLED');
    assert.equal(statusOf(s2), 'CANCELLED');
    // 队列任务被清出后不应再残留取消标记
    assert.equal(cancelSet.has(s1), false);
    assert.equal(cancelSet.has(s2), false);
  } finally {
    pauseJudge(false);
  }
  assert.equal(rejudge(s1), true);
  const st = await waitSettled(s1);
  assert.equal(st, 'CE');
  assert.equal(judgeQueueStatus().queued, 0);
  assert.equal(judgeQueueStatus().running, 0);
});

test('单条取消后再重测：提交正常完成评测而非卡在 PENDING', async () => {
  const owner = makeUser('owner2');
  const pid = makeProblem(owner);
  const sid = makeSub(owner, pid);
  pauseJudge(true);
  try {
    rejudge(sid);
    cancelJudge(sid);
    assert.equal(statusOf(sid), 'CANCELLED');
    assert.equal(cancelSet.has(sid), false);
  } finally {
    pauseJudge(false);
  }
  assert.equal(rejudge(sid), true);
  const st = await waitSettled(sid);
  assert.equal(st, 'CE');
});

test('即使 cancelSet 中人为残留 sid，重测也会清除标记并正常完成', async () => {
  const owner = makeUser('owner3');
  const pid = makeProblem(owner);
  const sid = makeSub(owner, pid);
  cancelSet.add(sid); // 模拟历史遗留或异常路径留下的取消标记
  assert.equal(rejudge(sid), true);
  assert.equal(cancelSet.has(sid), false);
  const st = await waitSettled(sid);
  assert.equal(st, 'CE');
});
