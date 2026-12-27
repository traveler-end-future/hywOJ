import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerContestRoutes } from '../src/routes/contests.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';
import {
  createContest, deleteContest, updateContest, contestSettings, publicContest, standings,
  signupContest, cancelSignup, isSignedUp, contestFlexWindow, contestSignupRequired,
} from '../src/core/contests.js';
import { submit } from '../src/core/judge.js';
import { PERM_BITS } from '../src/permissions.js';

// 灵活参赛：比赛开始后点击参加才开始计时，从参加时刻起连续限定时长；
// deadline = min(参加时间 + 限定时长, 比赛结束时间)，不会延长到比赛结束之后。
initDb();
const router = new Router();
registerContestRoutes(router);

const tag = `flextest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
  const pid = createProblem(owner, { title: `${tag} problem`, description: 'desc' });
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pid);
  created.problems.push(pid);
  return pid;
}

function makeContest(owner, pids, data = {}) {
  const now = Date.now();
  // 创建时开始时间必须在创建时间之后（新规则）；创建后再改回测试所需的时间。
  const wantStart = data.start_time || fmt(now - 3600000);
  const wantEnd = data.end_time || fmt(now + 3600000);
  const createData = { ...data, start_time: fmt(now + 60000), end_time: fmt(now + 3660000) };
  delete createData.start_time;
  delete createData.end_time;
  const cid = createContest(owner, {
    title: `${tag} contest`, description: 'desc',
    problem_ids: pids.map(String).join(','), rule: 'ioi',
    ...createData,
    start_time: fmt(now + 60000), end_time: fmt(now + 3660000),
  });
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(wantStart, wantEnd, cid);
  created.contests.push(cid);
  return db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
}

function makeSub(uid, username, pid, cid, createdAt, status = 'AC') {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,detail,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(uid, username, pid, cid, 'python3', status, 100, '', createdAt);
  const sid = Number(info.lastInsertRowid);
  created.submissions.push(sid);
  return sid;
}

function callGet(url, user) {
  const path = url.split('?')[0];
  const matched = router.match('GET', path);
  assert.ok(matched, `路由应存在: ${url}`);
  return matched.handler({ user, params: matched.params, query: {}, body: {}, req: {}, res: {} });
}

test.after(() => {
  for (const sid of created.submissions) db.prepare('DELETE FROM submissions WHERE id=?').run(sid);
  for (const cid of created.contests) {
    db.prepare('DELETE FROM contest_signups WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contest_cheats WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contest_managers WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  }
  for (const pid of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM submissions WHERE username LIKE ?').run(`${tag}_%`);
  db.prepare('DELETE FROM users WHERE uid IN (SELECT uid FROM users WHERE username LIKE ?)').run(`${tag}_%`);
});

test('灵活参赛设置可创建、读取、修改与关闭，非法限定时长被拒绝', () => {
  const owner = makeUser('setowner', PERM_BITS.contest);
  const pid = makeProblem(owner);
  const now = Date.now();
  const cid = createContest(owner, {
    title: `${tag} set`, start_time: fmt(now + 60000), end_time: fmt(now + 3660000),
    problem_ids: String(pid), flexible: true, flexible_minutes: 30,
  });
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(fmt(now - 3600000), fmt(now + 3600000), cid);
  created.contests.push(cid);
  let ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.flexible, 1);
  assert.equal(ct.flexible_minutes, 30);
  assert.equal(ct.require_signup, 1);
  assert.equal(contestSignupRequired(ct), true);
  const s = contestSettings(ct);
  assert.equal(s.flexible, true);
  assert.equal(s.flexible_minutes, 30);
  assert.equal(publicContest(ct).flexible, 1);
  assert.equal(publicContest(ct).flexible_minutes, 30);

  updateContest(owner, cid, { flexible_minutes: 45 });
  ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.flexible_minutes, 45);

  for (const bad of [0, 121, 'abc', null]) {
    assert.throws(() => updateContest(owner, cid, { flexible_minutes: bad }), /灵活参赛限定时长需为 1 ~ 120 分钟/);
  }
  assert.throws(() => createContest(owner, {
    title: `${tag} bad`, start_time: fmt(now + 60000), end_time: fmt(now + 7260000),
    problem_ids: String(pid), flexible: true, flexible_minutes: 121,
  }), /1 ~ 120 分钟/);
  assert.throws(() => createContest(owner, {
    title: `${tag} bad2`, start_time: fmt(now + 60000), end_time: fmt(now + 7260000),
    problem_ids: String(pid), flexible: true,
  }), /1 ~ 120 分钟/);

  updateContest(owner, cid, { flexible: false });
  ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  assert.equal(ct.flexible, 0);
  assert.equal(ct.flexible_minutes, 0);
});

test('灵活参赛开始前不可报名；开始后参加即开始计时，晚参加则随比赛结束截断', () => {
  const owner = makeUser('joinowner', PERM_BITS.contest);
  const u = makeUser('joinuser');
  const pid = makeProblem(owner);
  const now = Date.now();

  const later = makeContest(owner, [pid], {
    start_time: fmt(now + 3600000), end_time: fmt(now + 7200000), flexible: true, flexible_minutes: 30,
  });
  assert.deepEqual(signupContest(later.id, u), [false, '比赛尚未开始，灵活参赛不支持提前报名']);
  assert.equal(isSignedUp(later.id, u.uid), false);

  // 距比赛结束仅余 10 分钟 < 限定时长 30 分钟：只能做到比赛结束。
  const ending = makeContest(owner, [pid], {
    start_time: fmt(now - 3600000), end_time: fmt(now + 10 * 60000), flexible: true, flexible_minutes: 30,
  });
  const [okay, msg] = signupContest(ending.id, u);
  assert.equal(okay, true);
  assert.match(msg, /参加成功/);
  assert.equal(isSignedUp(ending.id, u.uid), true);
  const win = contestFlexWindow(ending, u.uid);
  assert.equal(win.deadline, ending.end_time);
  assert.ok(msg.includes(ending.end_time));

  // 参加后不能取消。
  assert.deepEqual(cancelSignup(ending.id, u.uid), [false, '灵活参赛不支持取消，参赛计时已经开始']);
  assert.equal(isSignedUp(ending.id, u.uid), true);

  // 正常时长：deadline = 参加时刻 + 限定时长（早于比赛结束）。
  const normal = makeContest(owner, [pid], {
    start_time: fmt(now - 3600000), end_time: fmt(now + 1800000), flexible: true, flexible_minutes: 20,
  });
  const v = makeUser('joinuser2');
  const [okay2] = signupContest(normal.id, v);
  assert.equal(okay2, true);
  const joined = db.prepare('SELECT created_at FROM contest_signups WHERE contest_id=? AND uid=?').get(normal.id, v.uid).created_at;
  const expectDl = fmt(new Date(joined.replace(' ', 'T')).getTime() + 20 * 60000);
  const win2 = contestFlexWindow(normal, v.uid);
  assert.equal(win2.joined_at, joined);
  assert.equal(win2.deadline, expectDl);
  assert.ok(win2.deadline < normal.end_time);

  // 接口返回灵活参赛报名信息。
  const detail = callGet(`/api/contests/${normal.id}`, v).json;
  assert.equal(detail.signup.flexible, true);
  assert.equal(detail.signup.flexible_minutes, 20);
  assert.equal(detail.signup.signed, true);
  assert.equal(detail.signup.deadline, expectDl);
  assert.equal(detail.settings.flexible, true);
});

test('灵活参赛提交校验：未参加与个人截止后都会被拒绝', () => {
  const owner = makeUser('subowner', PERM_BITS.contest);
  const a = makeUser('subunreg');
  const b = makeUser('subexpired');
  const pid = makeProblem(owner);
  const ct = makeContest(owner, [pid], { flexible: true, flexible_minutes: 60 });
  const base = { problem_id: pid, contest_id: ct.id, language: 'python3', code: 'print(123)\n# flex' };

  assert.throws(() => submit(a, base), /灵活参赛，请先在比赛页面点击“参加比赛”/);

  const [okay] = signupContest(ct.id, b);
  assert.equal(okay, true);
  // 把参加时刻改到 90 分钟前：个人截止 = 30 分钟前。
  db.prepare('UPDATE contest_signups SET created_at=? WHERE contest_id=? AND uid=?')
    .run(fmt(Date.now() - 90 * 60000), ct.id, b.uid);
  const win = contestFlexWindow(ct, b.uid);
  assert.ok(win.ms_left === 0);
  assert.throws(() => submit(b, base), /你的灵活参赛时间已结束（截止 /);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM submissions WHERE uid=? AND problem_id=?').get(b.uid, pid).n, 0);
});

test('灵活参赛排行榜按参加时刻计算罚时，并只统计个人截止前的提交', () => {
  const owner = makeUser('rankowner', PERM_BITS.contest);
  const a = makeUser('ranka');
  const b = makeUser('rankb');
  const c = makeUser('rankc');
  const pid = makeProblem(owner);
  const now = Date.now();
  const ct = makeContest(owner, [pid], {
    rule: 'icpc', flexible: true, flexible_minutes: 30,
  });

  // A：20 分钟前参加，10 分钟前 AC -> 相对罚时 10（而非从比赛开始算的 110）。
  assert.equal(signupContest(ct.id, a)[0], true);
  db.prepare('UPDATE contest_signups SET created_at=? WHERE contest_id=? AND uid=?')
    .run(fmt(now - 20 * 60000), ct.id, a.uid);
  makeSub(a.uid, a.username, pid, ct.id, fmt(now - 10 * 60000));

  // B：60 分钟前参加，限时 30 分钟 -> 个人截止在 30 分钟前，之后的 AC 不计入。
  assert.equal(signupContest(ct.id, b)[0], true);
  db.prepare('UPDATE contest_signups SET created_at=? WHERE contest_id=? AND uid=?')
    .run(fmt(now - 60 * 60000), ct.id, b.uid);
  makeSub(b.uid, b.username, pid, ct.id, fmt(now - 10 * 60000));

  // C：未参加但有提交，不计入。
  makeSub(c.uid, c.username, pid, ct.id, fmt(now - 5 * 60000));

  const board = standings(ct, owner, { forceFull: true });
  const rowA = board.rows.find(r => r.uid === a.uid);
  assert.ok(rowA, 'A 应出现在榜单');
  assert.equal(rowA.solved, 1);
  assert.equal(rowA.penalty, 10);
  assert.equal(board.rows.some(r => r.uid === b.uid), false, 'B 超时提交不应计入');
  assert.equal(board.rows.some(r => r.uid === c.uid), false, '未参加者提交不应计入');
});
