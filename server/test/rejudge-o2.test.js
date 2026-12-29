import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerJudgeRoutes } from '../src/routes/judge.js';
import { registerExtraRoutes } from '../src/routes/extra.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';
import { PERM_BITS } from '../src/permissions.js';
import {
  rejudge, parseO2Option, saveSubmissionCode, pauseJudge, stopAllJudges, judgeQueueStatus,
} from '../src/core/judge.js';
import { startRejudgeJob, jobSnapshot } from '../src/core/maintenance.js';

// 批量重测的 O2 选项：允许在批量重测时指定是否启用 O2，同时更新目标提交记录的 o2 标记；
// 不传 O2 选项时保持各记录原有设置（单条重测等既有入口行为不变）。
initDb();

const tag = `rejudgeo2_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdUsers = [];
const createdProblems = [];
const createdSubs = [];

function makeUser(name, mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', mask, 0);
  const uid = Number(info.lastInsertRowid);
  createdUsers.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function makeProblem(owner, suffix = '') {
  const pid = createProblem(owner, { title: `${tag}${suffix}`, description: 'd' });
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pid);
  createdProblems.push(pid);
  return pid;
}

// 使用会被安全检查直接判 CE 的代码，评测任务无需真正编译即可结束。
const BAD_CPP = '#pragma GCC optimize("O3")\nint main(){return 0;}\n';
const BAD_PY = 'import os\nprint(1)\n';

function makeSub(user, pid, { lang = 'cpp14', o2 = 0, status = 'AC', code } = {}) {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,o2,status,score,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(user.uid, user.username, pid, 0, lang, o2, status, 0, '2026-12-29 10:00:00');
  const sid = Number(info.lastInsertRowid);
  createdSubs.push(sid);
  saveSubmissionCode({ uid: user.uid, username: user.username, id: sid, language: lang }, code ?? (lang === 'python3' ? BAD_PY : BAD_CPP));
  return sid;
}

const o2Of = sid => db.prepare('SELECT o2 FROM submissions WHERE id=?').get(sid).o2;
const queuedJob = sid => judgeQueueStatus().queue_items.find(j => j.sid === sid);

test.after(() => {
  try { stopAllJudges(); } catch { /* ignore */ }
  pauseJudge(false);
  for (const sid of createdSubs) {
    try { db.prepare('DELETE FROM submissions WHERE id=?').run(sid); } catch { /* ignore */ }
  }
  for (const pid of createdProblems) {
    try { db.prepare('DELETE FROM problems WHERE id=?').run(pid); } catch { /* ignore */ }
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of createdUsers) {
    try { db.prepare('DELETE FROM users WHERE uid=?').run(uid); } catch { /* ignore */ }
  }
});

test('parseO2Option：未传/空保留，其余解析为布尔', () => {
  assert.equal(parseO2Option(undefined), null);
  assert.equal(parseO2Option(null), null);
  assert.equal(parseO2Option(''), null);
  assert.equal(parseO2Option(true), true);
  assert.equal(parseO2Option(1), true);
  assert.equal(parseO2Option('1'), true);
  assert.equal(parseO2Option(false), false);
  assert.equal(parseO2Option(0), false);
  assert.equal(parseO2Option('0'), false);
});

test('rejudge 指定 o2 时更新记录并同步到评测任务；省略时保留原设置；非 C++ 忽略 O2', () => {
  const owner = makeUser('owner');
  const pid = makeProblem(owner, ' rejudge');
  pauseJudge(true);
  try {
    // C++ 记录原为关闭：指定启用 → 记录更新为 1，队列任务带 O2。
    const cppOff = makeSub(owner, pid, { lang: 'cpp14', o2: 0 });
    assert.equal(rejudge(cppOff, { o2: true }), true);
    assert.equal(o2Of(cppOff), 1);
    assert.equal(queuedJob(cppOff)?.o2, true);
    assert.equal(queuedJob(cppOff)?.rejudge, true);

    // ++C 记录原为启用：指定关闭 → 记录更新为 0，队列任务不带 O2。
    const cqqOn = makeSub(owner, pid, { lang: 'plusc', o2: 1 });
    assert.equal(rejudge(cqqOn, { o2: false }), true);
    assert.equal(o2Of(cqqOn), 0);
    assert.equal(queuedJob(cqqOn)?.o2, false);

    // 省略 o2：保持记录当前 O2 设置。
    const keepOn = makeSub(owner, pid, { lang: 'cpp14', o2: 1 });
    assert.equal(rejudge(keepOn), true);
    assert.equal(o2Of(keepOn), 1);
    assert.equal(queuedJob(keepOn)?.o2, true);
    const keepOff = makeSub(owner, pid, { lang: 'cpp14', o2: 0 });
    assert.equal(rejudge(keepOff), true);
    assert.equal(o2Of(keepOff), 0);
    assert.equal(queuedJob(keepOff)?.o2, false);

    // Python 不支持 O2：即使指定启用也不写入记录，任务也不启用。
    const py = makeSub(owner, pid, { lang: 'python3', o2: 0 });
    assert.equal(rejudge(py, { o2: true }), true);
    assert.equal(o2Of(py), 0);
    assert.equal(queuedJob(py)?.o2, false);
  } finally {
    pauseJudge(false);
  }
});

test('startRejudgeJob 按题目批量重测时可统一启用 O2 并更新目标记录', () => {
  const owner = makeUser('owner2');
  const pid = makeProblem(owner, ' batch');
  const s1 = makeSub(owner, pid, { lang: 'cpp14', o2: 0 });
  const s2 = makeSub(owner, pid, { lang: 'plusc', o2: 0 });
  const py = makeSub(owner, pid, { lang: 'python3', o2: 0 });
  pauseJudge(true);
  try {
    const [okay, res] = startRejudgeJob('problem', pid, 'test batch', '', '', 0, true);
    assert.equal(okay, true);
    assert.equal(res.count, 3);
    assert.equal(o2Of(s1), 1);
    assert.equal(o2Of(s2), 1);
    assert.equal(o2Of(py), 0);
    assert.equal(queuedJob(s1)?.o2, true);
    assert.equal(queuedJob(s2)?.o2, true);
    assert.equal(queuedJob(py)?.o2, false);
    assert.equal(jobSnapshot(res.job).state, 'done');
    // 之后不传 O2 选项的批量重测保持记录设置不变。
    const [okay2, res2] = startRejudgeJob('problem', pid, 'test batch keep', '', '', 0, null);
    assert.equal(okay2, true);
    assert.equal(res2.count, 3);
    assert.equal(o2Of(s1), 1);
    assert.equal(o2Of(s2), 1);
    assert.equal(o2Of(py), 0);
  } finally {
    pauseJudge(false);
  }
});

test('批量重测接口 /api/admin/rejudge/batch 支持 o2 选项并更新记录', () => {
  const owner = makeUser('owner3');
  const pid = makeProblem(owner, ' route');
  const mgr = makeUser('mgr', PERM_BITS.rejudge);
  const s1 = makeSub(owner, pid, { lang: 'cpp14', o2: 0 });
  const s2 = makeSub(owner, pid, { lang: 'python3', o2: 0 });
  const router = new Router();
  registerJudgeRoutes(router);
  const matched = router.match('POST', '/api/admin/rejudge/batch');
  assert.ok(matched);
  pauseJudge(true);
  try {
    const res = matched.handler({
      user: mgr, params: {}, query: {}, body: { ids: [s1, s2], o2: true }, req: {}, res: {},
    });
    assert.equal(res.json.count, 2);
    assert.equal(o2Of(s1), 1);
    assert.equal(o2Of(s2), 0);
  } finally {
    pauseJudge(false);
  }
});

test('批量重测任务接口 /api/admin/rejudge-jobs 支持 o2 选项并更新目标记录', () => {
  const owner = makeUser('owner4');
  const pid = makeProblem(owner, ' jobs');
  const mgr = makeUser('mgr2', PERM_BITS.rejudge);
  const s1 = makeSub(owner, pid, { lang: 'cpp14', o2: 0 });
  const s2 = makeSub(owner, pid, { lang: 'cpp14', o2: 0 });
  const router = new Router();
  registerExtraRoutes(router);
  const matched = router.match('POST', '/api/admin/rejudge-jobs');
  assert.ok(matched);
  pauseJudge(true);
  try {
    const res = matched.handler({
      user: mgr, params: {}, query: {},
      body: { kind: 'problem', target: String(pid), label: 'test', status_filter: '', o2: true },
      req: {}, res: {},
    });
    assert.equal(res.json.count, 2);
    assert.equal(o2Of(s1), 1);
    assert.equal(o2Of(s2), 1);
  } finally {
    pauseJudge(false);
  }
});
