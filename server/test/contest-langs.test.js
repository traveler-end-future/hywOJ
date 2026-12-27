import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerContestRoutes } from '../src/routes/contests.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';
import {
  createContest, deleteContest, updateContest, standings, contestSettings,
  normalizeAllowedLangs, contestLangAllowed, listContests,
} from '../src/core/contests.js';
import { PERM_BITS } from '../src/permissions.js';
import { submit } from '../src/core/judge.js';

initDb();
const router = new Router();
registerContestRoutes(router);

const tag = `langtest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
  created.problems.push({ pid, owner });
  return pid;
}

function makeContest(owner, pids, extra = {}) {
  const now = Date.now();
  const cid = createContest(owner, {
    title: `${tag} contest`, description: 'desc',
    start_time: fmt(now + 3600000), end_time: fmt(now + 7200000),
    problem_ids: pids.map(String).join(','), rule: 'ioi',
    ...extra,
  });
  db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(fmt(now - 3600000), fmt(now + 3600000), cid);
  created.contests.push({ cid, owner });
  return db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
}

function makeSub(uid, username, pid, cid, { status = 'AC', score = 100, detail = '' } = {}) {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,detail,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(uid, username, pid, cid, 'python3', status, score, detail, fmt(Date.now()));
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
  db.prepare('DELETE FROM submissions WHERE username LIKE ?').run(`${tag}_%`);
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${tag}_%`);
});

test('IOI 排行榜按总分降序排列，同分并列名次', () => {
  const owner = makeUser('rankowner', PERM_BITS.contest);
  const a = makeUser('ranka');
  const b = makeUser('rankb');
  const c = makeUser('rankc');
  const p1 = makeProblem(owner);
  const p2 = makeProblem(owner);
  const ct = makeContest(owner, [p1, p2]);
  makeSub(a.uid, a.username, p1, ct.id);            // 100
  makeSub(b.uid, b.username, p1, ct.id);            // 200
  makeSub(b.uid, b.username, p2, ct.id);
  makeSub(c.uid, c.username, p1, ct.id);            // 100（与 a 并列）
  const board = standings(ct, owner, { forceFull: true });
  assert.deepEqual(board.rows.map(r => [r.uid, r.total, r.rank]), [
    [b.uid, 200, 1],
    [a.uid, 100, 2],
    [c.uid, 100, 2],
  ]);
});

test('限定提交语言可创建、读取与清空，非法值被忽略', () => {
  const owner = makeUser('langowner', PERM_BITS.contest);
  const pid = makeProblem(owner);
  const ct = makeContest(owner, [pid], { allowed_langs: ['cpp14', 'bogus', 'cpp14', 'python3'] });
  assert.equal(ct.allowed_langs, 'cpp14,python3');
  assert.deepEqual(contestSettings(ct).allowed_langs, ['cpp14', 'python3']);

  const detail = call(`/api/contests/${ct.id}`, owner).json;
  assert.deepEqual(detail.settings.allowed_langs, ['cpp14', 'python3']);

  updateContest(owner, ct.id, { allowed_langs: ['python3'] });
  assert.deepEqual(contestSettings(db.prepare('SELECT * FROM contests WHERE id=?').get(ct.id)).allowed_langs, ['python3']);

  updateContest(owner, ct.id, { allowed_langs: [] });
  assert.equal(db.prepare('SELECT allowed_langs FROM contests WHERE id=?').get(ct.id).allowed_langs, '');
  assert.deepEqual(normalizeAllowedLangs(''), []);
  assert.equal(contestLangAllowed({ allowed_langs: '' }, 'plusc'), true);
});

test('提交被比赛限定语言拦截', () => {
  const owner = makeUser('blockowner', PERM_BITS.contest);
  const victim = makeUser('blockuser');
  const pid = makeProblem(owner);
  const ct = makeContest(owner, [pid], { allowed_langs: ['cpp14'] });

  assert.throws(
    () => submit(victim, { problem_id: pid, contest_id: ct.id, language: 'python3', code: 'print(123)\n# lang' }),
    /仅允许提交以下语言：C\+\+14/,
  );
  const count = db.prepare('SELECT COUNT(*) n FROM submissions WHERE uid=? AND problem_id=?').get(victim.uid, pid).n;
  assert.equal(count, 0, '被拒绝的提交不应写入提交表');
  assert.equal(contestLangAllowed(ct, 'cpp14'), true);
  assert.equal(contestLangAllowed(ct, 'python3'), false);
});

test('首页比赛预览只返回公开比赛，比赛管理员请求也不包含非公开比赛', () => {
  const owner = makeUser('previewowner', PERM_BITS.contest);
  const manager = makeUser('previewmanager');
  db.prepare('UPDATE users SET perm_mask=? WHERE uid=?').run(PERM_BITS.contest, manager.uid);
  const mgr = db.prepare('SELECT * FROM users WHERE uid=?').get(manager.uid);
  const pub = makeContest(owner, []);
  const priv = makeContest(owner, []);
  db.prepare("UPDATE contests SET domain='private' WHERE id=?").run(priv.id);

  // 客户端预览接口即使带管理员会话也仅给公开比赛。
  const preview = call('/api/contests?preview=1', mgr).json;
  assert.equal(preview.contests.some(c => c.id === pub.id), true);
  assert.equal(preview.contests.some(c => c.id === priv.id), false);
  // 比赛列表页的管理员视角仍可看到非公开比赛。
  const full = call('/api/contests', mgr).json;
  assert.equal(full.contests.some(c => c.id === priv.id), true);
  // 直接调用核心函数同样遵守 publicOnly。
  assert.equal(listContests(mgr, { publicOnly: true, size: 100 }).contests.some(c => c.id === priv.id), false);
});
