import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerContestRoutes } from '../src/routes/contests.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';
import { createContest, deleteContest, effectiveScore, strictBest } from '../src/core/contests.js';
import { PERM_BITS } from '../src/permissions.js';

// 回归：排行榜部分分。当前 runner 的 detail 是 {results:[...], max_score, score}，
// 无测试点分值的 average 题（max_score=0）实际得分为 submissions.score（按 AC/PC 占比），
// effectiveScore 必须能读出该分数，否则所有非 AC/CE 的部分分提交在排行榜都显示 0。

initDb();
const router = new Router();
registerContestRoutes(router);

const tag = `standpartial_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [], contests: [], submissions: [] };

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

function makeProblem(owner) {
  const pid = createProblem(owner, { title: `${tag} p`, description: 'desc' });
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pid);
  created.problems.push({ pid, owner });
  return pid;
}

function makeContest(owner, pids, rule, problemScores) {
  const now = Date.now();
  const cid = createContest(owner, {
    title: `${tag} ${rule}`, description: 'desc',
    start_time: fmt(now + 3600000), end_time: fmt(now + 7200000),
    problem_ids: pids.map(String).join(','), rule,
    ...(problemScores ? { problem_scores: problemScores } : {}),
  });
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(fmt(now - 3600000), fmt(now + 3600000), cid);
  created.contests.push({ cid, owner });
  return db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
}

function makeSub(uid, username, pid, cid, { status = 'AC', score = 100, detail = '', vp = 0 } = {}) {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,detail,created_at,vp)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(uid, username, pid, cid, 'python3', status, score, detail, fmt(Date.now()), vp);
  const sid = Number(info.lastInsertRowid);
  created.submissions.push(sid);
  return sid;
}

function call(url, user = null) {
  const [path, qs = ''] = url.split('?');
  const matched = router.match('GET', path);
  assert.ok(matched, `路由应存在: ${url}`);
  const query = Object.fromEntries(new URLSearchParams(qs));
  return matched.handler({ user, params: matched.params, query, body: {}, req: {}, res: {} });
}

// 模拟题目 25 的 detail：25 个测试点，前 10 AC，其余 TLE/SKIP，max_score 0，results[].score 全 0；
// submissions.score = round(100*10/25) = 40。
function averageDetail() {
  const results = [];
  for (let i = 0; i < 25; i++) {
    results.push({
      case: i + 1,
      status: i < 10 ? 'AC' : (i === 10 ? 'TLE' : 'SKIP'),
      score: 0, runtime: 1, memory: 0, limit_ms: 2000, limit_mem: 268435456,
    });
  }
  return JSON.stringify({ results, max_score: 0, score: 40 });
}

test.after(() => {
  for (const sid of created.submissions) db.prepare('DELETE FROM submissions WHERE id=?').run(sid);
  for (const { cid, owner } of created.contests) {
    try { deleteContest(owner, cid); } catch { /* ignore */ }
    db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  }
  for (const { pid, owner } of created.problems) {
    try { deleteProblem(owner, pid); } catch { /* ignore */ }
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${tag}_%`);
});

test('effectiveScore：detail 无分值时回退 submissions.score，average 题按题分缩放', () => {
  const detail = averageDetail();
  // average 题，满分 100：40 分
  assert.equal(effectiveScore({ status: 'TLE', score: 40, detail }, 100), 40);
  // 题分为 60：40% → 24
  assert.equal(effectiveScore({ status: 'TLE', score: 40, detail }, 60), 24);
  // 旧 detail 顶层 score 仍优先
  assert.equal(effectiveScore({ status: 'WA', score: 99, detail: '{"score":30}' }, 100), 30);
  // 旧 detail cases[] 带测试点分
  assert.equal(effectiveScore({ status: 'WA', score: 0, detail: '{"cases":[{"score":10},{"score":20}]}' }, 100), 30);
  // 现行 detail 带 per-case 分值（sum 题）：detail 优先，不再按 0~100 缩放
  const sumDetail = JSON.stringify({ results: [{ case: 1, status: 'AC', score: 30 }, { case: 2, status: 'WA', score: 0 }], max_score: 100 });
  assert.equal(effectiveScore({ status: 'WA', score: 30, detail: sumDetail }, 100), 30);
  assert.equal(effectiveScore({ status: 'WA', score: 30, detail: sumDetail }, 200), 30);
  // AC 直接满分，CE 为 0
  assert.equal(effectiveScore({ status: 'AC', score: 100, detail }, 100), 100);
  assert.equal(effectiveScore({ status: 'CE', score: 0, detail: 'compile error' }, 100), 0);
});

test('排行榜：average 题最后一次提交为 TLE(score=40) 时显示 40，且各规则取值正确', () => {
  const owner = makeUser('owner', PERM_BITS.contest);
  const u = makeUser('solver');
  const pid = makeProblem(owner);
  const detail = averageDetail();

  // ioi：取最后一次提交（#95 场景：CE 在前、TLE 40 在后）
  const ioi = makeContest(owner, [pid], 'ioi');
  makeSub(u.uid, u.username, pid, ioi.id, { status: 'CE', score: 0, detail: 'compile error' });
  makeSub(u.uid, u.username, pid, ioi.id, { status: 'TLE', score: 40, detail });
  const board = call(`/api/contests/${ioi.id}/standings`, u).json;
  assert.equal(board.hidden, false);
  assert.equal(board.rows.length, 1);
  assert.equal(board.rows[0].uid, u.uid);
  assert.equal(board.rows[0].total, 40);
  assert.equal(board.rows[0].cells[String(pid)].score, 40);

  // atcoder / leduo / ioi_strict：取最高分（40）或 strict 退化取最高提交分
  // ioi_strict 赛时对普通用户隐藏榜单，需用管理视图（full=1）查看。
  for (const rule of ['atcoder', 'leduo', 'ioi_strict']) {
    const ct = makeContest(owner, [pid], rule);
    makeSub(u.uid, u.username, pid, ct.id, { status: 'CE', score: 0, detail: 'compile error' });
    makeSub(u.uid, u.username, pid, ct.id, { status: 'TLE', score: 40, detail });
    const qs = rule === 'ioi_strict' ? '?full=1' : '';
    const viewer = rule === 'ioi_strict' ? owner : u;
    const b = call(`/api/contests/${ct.id}/standings${qs}`, viewer).json;
    assert.equal(b.rows.length, 1, `${rule} 应有行`);
    // leduo：第 2 次提交按 0.95 衰减（40 * 0.95 = 38），其余规则取最高 40
    const expect = rule === 'leduo' ? 38 : 40;
    assert.equal(b.rows[0].total, expect, `${rule} 部分分应为 ${expect}`);
  }

  // 题分 60：40% → 24
  const ct60 = makeContest(owner, [pid], 'ioi', '60');
  makeSub(u.uid, u.username, pid, ct60.id, { status: 'TLE', score: 40, detail });
  const b60 = call(`/api/contests/${ct60.id}/standings`, u).json;
  assert.equal(b60.rows[0].total, 24);
});

test('strictBest：兼容旧 cases[] 与现行 results[]，无分值题回退提交得分', () => {
  const detail = averageDetail();
  assert.equal(strictBest([{ status: 'TLE', score: 40, detail }], 100), 40);
  assert.equal(strictBest([
    { status: 'TLE', score: 40, detail },
    { status: 'AC', score: 100, detail },
  ], 100), 100);
  // 旧格式（只有 cases 无 results）：cases[].score 视为得分，满分取题分 100 与分值合计的较大者，
  // 因此得 20 / 100，得 40 / 100，按点取最大（点 1 max(20,10)=20，点 2 40）→ 50（与旧行为一致）。
  const oldCases = JSON.stringify({ cases: [{ score: 20 }, { score: 0 }] });
  const oldCases2 = JSON.stringify({ cases: [{ score: 10 }, { score: 30 }] });
  assert.equal(strictBest([
    { status: 'WA', score: 20, detail: oldCases },
  ], 100), 20);
  assert.equal(strictBest([
    { status: 'WA', score: 20, detail: oldCases },
    { status: 'WA', score: 40, detail: oldCases2 },
  ], 100), 50);
  // 按点取最大：两次均 AC 各点
  const mixed1 = JSON.stringify({ cases: [{ score: 20 }, { score: 50 }], results: [{ case: 1, status: 'AC', score: 20 }, { case: 2, status: 'AC', score: 50 }] });
  const mixed2 = JSON.stringify({ cases: [{ score: 20 }, { score: 50 }], results: [{ case: 2, status: 'AC', score: 50 }, { case: 1, status: 'WA', score: 0 }] });
  assert.equal(strictBest([
    { status: 'WA', score: 20, detail: mixed1 },
    { status: 'WA', score: 50, detail: mixed2 },
  ], 100), 70);
});
