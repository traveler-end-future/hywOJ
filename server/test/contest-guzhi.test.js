import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { createProblem, problemDir } from '../src/core/problems.js';
import { createContest, updateContest, contestSettings, settleEndedGuzhiContests } from '../src/core/contests.js';
import { calcGuzhi } from '../src/core/extra.js';
import { PERM_BITS } from '../src/permissions.js';

initDb();
const tag = `cguzhi_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [], contests: [], submissions: [] };

function fmt(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function makeUser(name, perm = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin) VALUES(?,?,?,?,?,?)`)
    .run(`${tag}_${name}`, name, 'salt', 'hash', perm, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}
function makeSubmission(user, pid, cid, status, detail, createdAt) {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,detail,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(user.uid, user.username, pid, cid, 'cpp14', status, 0, detail, createdAt);
  const sid = Number(info.lastInsertRowid);
  created.submissions.push(sid);
  return sid;
}

const owner = makeUser('owner', PERM_BITS.contest);
const u1 = makeUser('u1');
const u2 = makeUser('u2');
const pid = createProblem(owner, { title: `${tag} prob`, description: 'desc' });
created.problems.push(pid);

const now = Date.now();
const startTime = fmt(new Date(now - 3600 * 1000));
const endTime = fmt(new Date(now - 60 * 1000));
const inside = fmt(new Date(now - 600 * 1000));

const c1 = createContest(owner, {
  title: `${tag} counted`, description: '',
  start_time: fmt(new Date(now + 3600 * 1000)), end_time: fmt(new Date(now + 7200 * 1000)),
  problem_ids: String(pid), problem_scores: '100', rule: 'ioi', rated: false, guzhi_counted: true,
});
db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(startTime, endTime, c1);
created.contests.push(c1);

// u1 满分 AC（第 1 名）；u2 部分分 50（第 2 名）
makeSubmission(u1, pid, c1, 'AC', '{}', inside);
makeSubmission(u2, pid, c1, 'WA', JSON.stringify({ score: 50 }), inside);

test.after(() => {
  for (const cid of created.contests) {
    db.prepare('DELETE FROM contest_guzhi_results WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contest_cheats WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM submissions WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  }
  for (const sid of created.submissions) db.prepare('DELETE FROM submissions WHERE id=?').run(sid);
  for (const p of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(p);
    try { fs.rmSync(problemDir(p), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of created.users) {
    db.prepare('DELETE FROM rating_history WHERE uid=?').run(uid);
    db.prepare('DELETE FROM contest_guzhi_results WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

test('计入咕值的比赛结算：按得分比例与名次百分位综合计算', () => {
  const settled = settleEndedGuzhiContests({ force: true });
  assert.ok(settled >= 1);
  const rows = db.prepare('SELECT * FROM contest_guzhi_results WHERE contest_id=? ORDER BY rank').all(c1);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].uid, u1.uid);
  assert.equal(rows[0].rank, 1);
  assert.equal(rows[0].score, 100);
  assert.equal(rows[0].total, 100);
  assert.equal(rows[0].participants, 2);
  assert.equal(rows[1].uid, u2.uid);
  assert.equal(rows[1].rank, 2);
  assert.equal(rows[1].score, 50);

  // 第 1 名满分：50*(0.5*1 + 0.5*1) = 50
  const g1 = calcGuzhi(u1.uid, false);
  assert.equal(g1.items.contest, 50);
  // 第 2 名一半分：50*(0.5*0.5 + 0.5*0.5) = 25
  const g2 = calcGuzhi(u2.uid, false);
  assert.equal(g2.items.contest, 25);
});

test('只有勾选计入咕值的比赛生效，且与 Rating 相互独立；取消勾选后不再计入', () => {
  const now2 = Date.now();
  const c2 = createContest(owner, {
    title: `${tag} rated-only`, description: '',
    start_time: fmt(new Date(now2 + 3600 * 1000)), end_time: fmt(new Date(now2 + 7200 * 1000)),
    problem_ids: String(pid), problem_scores: '100', rule: 'ioi', rated: true, guzhi_counted: false,
  });
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?')
    .run(fmt(new Date(now2 - 3600 * 1000)), fmt(new Date(now2 - 60 * 1000)), c2);
  created.contests.push(c2);
  // 这场比赛不计入咕值，即使写入 rating_history 也不影响咕值-比赛情况项
  db.prepare(`INSERT INTO rating_history(uid,username,contest_id,contest_title,rank,old_rating,new_rating,delta,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(u1.uid, u1.username, c2, 'rated-only', 1, 1500, 1560, 60, fmt(new Date(now2)));
  settleEndedGuzhiContests({ force: true });
  assert.equal(calcGuzhi(u1.uid, false).items.contest, 50);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contest_guzhi_results WHERE contest_id=?').get(c2).n, 0);

  // 取消勾选后该场比赛的咕值贡献清零
  updateContest(owner, c1, { guzhi_counted: false });
  assert.equal(contestSettings(db.prepare('SELECT * FROM contests WHERE id=?').get(c1)).guzhi_counted, false);
  assert.equal(calcGuzhi(u1.uid, false).items.contest, 0);

  // 重新勾选后会自动重新结算
  updateContest(owner, c1, { guzhi_counted: true });
  assert.equal(contestSettings(db.prepare('SELECT * FROM contests WHERE id=?').get(c1)).guzhi_counted, true);
  assert.equal(calcGuzhi(u1.uid, false).items.contest, 50);
});
