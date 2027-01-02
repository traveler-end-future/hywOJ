import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import { Router } from '../src/routes/router.js';
import { registerJudgeRoutes } from '../src/routes/judge.js';
import { createProblem, problemDir } from '../src/core/problems.js';
import {
  saveSubmissionCode, canViewSubmissionCode, redactSubmissionDetail, deleteSubmission,
} from '../src/core/judge.js';
import { publicUser, setPublicCode, setBrown } from '../src/core/users.js';
import { userRow, userTag, userNameClass } from '../src/auth.js';

// 提交可见性：普通用户也能看到测试点信息；通过该题后可看他人代码（提交者「公开代码」默认开启，
// 关闭后只有管理员和本人可见）；进行中的比赛提交不因通过题目放开代码；作弊期间显示「作弊者」标签，解除后恢复原标签。

initDb();
const router = new Router();
registerJudgeRoutes(router);

const tag = `codevis_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const created = { users: [], problems: [], submissions: [], contests: [] };

function makeUser(name, mask = 0, extra = {}) {
  const info = db.prepare('INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin,tag) VALUES(?,?,?,?,?,?,?)')
    .run(`${tag}_${name}`, name, 'salt', 'hash', mask, 0, extra.tag || '');
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return userRow(uid);
}

function makeProblem(owner) {
  const pid = createProblem(owner, { title: `${tag} prob`, description: 'desc' });
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pid);
  created.problems.push(pid);
  return pid;
}

const SAMPLE_DETAIL = JSON.stringify({
  results: [{ case: 1, status: 'WA', score: 0, runtime: 12, memory: 2048, limit_ms: 1000, limit_mem: 131072, expected: 'EXPECTED-SECRET', got: 'GOT-VALUE', stderr: 'STDERR-TEXT' }],
  subtasks: [],
  gen: { mode: 'generated', base_seed: 12345, points: 1 },
});

function makeSub(user, pid, status = 'AC', extra = {}) {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,runtime,created_at,detail)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    user.uid, user.username, pid, extra.contestId || 0, 'python3', status, status === 'AC' ? 100 : 0,
    12, '2027-01-01 10:00:00', extra.detail ?? SAMPLE_DETAIL,
  );
  const sid = Number(info.lastInsertRowid);
  created.submissions.push(sid);
  saveSubmissionCode({ uid: user.uid, username: user.username, id: sid, language: 'python3' }, 'print(123456)\n');
  return db.prepare('SELECT * FROM submissions WHERE id=?').get(sid);
}

function callGet(sid, user) {
  const matched = router.match('GET', `/api/submissions/${sid}`);
  assert.ok(matched, 'GET /api/submissions/:sid 路由应存在');
  return matched.handler({ user, params: { ...matched.params, sid: String(sid) }, query: {}, body: {}, req: {}, res: {} }).json.submission;
}

test.after(() => {
  for (const sid of created.submissions) {
    try { deleteSubmission(sid, { silent: true }); } catch { /* ignore */ }
    db.prepare('DELETE FROM submissions WHERE id=?').run(sid);
  }
  for (const cid of created.contests) db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  for (const pid of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of created.users) {
    db.prepare('DELETE FROM punishments WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

test('公开代码偏好：默认开启；用户可自行关闭/开启，publicUser 同步返回', () => {
  const u = makeUser('pref', 0);
  assert.equal(publicUser(u).public_code, true);
  assert.equal(userTag(u), '');
  const off = setPublicCode(u.uid, false);
  assert.equal(off.public_code, false);
  assert.equal(publicUser(userRow(u.uid)).public_code, false);
  const on = setPublicCode(u.uid, true);
  assert.equal(on.public_code, true);
  // 老数据 public_code 为 NULL 时按默认公开处理
  db.prepare('UPDATE users SET public_code=NULL WHERE uid=?').run(u.uid);
  assert.equal(publicUser(userRow(u.uid)).public_code, true);
});

test('通过题目后可看他人代码；提交者关闭公开代码后只有管理员与本人可见', () => {
  const owner = makeUser('owner', 0);
  const submitter = makeUser('submitter', 0);
  const passer = makeUser('passer', 0);
  const stranger = makeUser('stranger', 0);
  const mgr = makeUser('mgr', PERM_BITS.rejudge);
  const pid = makeProblem(owner);

  // passer 先通过该题（另一次 AC 提交），stranger 未通过
  makeSub(passer, pid, 'AC');
  const row = makeSub(submitter, pid, 'AC');
  const p = db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid);

  assert.equal(canViewSubmissionCode(passer, row, p), true);
  assert.equal(canViewSubmissionCode(stranger, row, p), false);
  assert.equal(canViewSubmissionCode(submitter, row, p), true);
  assert.equal(canViewSubmissionCode(owner, row, p), true);
  assert.equal(canViewSubmissionCode(mgr, row, p), true);

  // 提交者关闭公开代码：通过该题的普通用户也不能看；管理员/本人仍可看
  setPublicCode(submitter.uid, false);
  const uSub = userRow(submitter.uid);
  assert.equal(canViewSubmissionCode(passer, row, db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid)), false);
  assert.equal(canViewSubmissionCode(mgr, row, p), true);
  assert.equal(canViewSubmissionCode(submitter, row, p), true);
  // 管理员接口仍可拿到提交者数据
  assert.equal(publicUser(uSub).public_code, false);

  // 重新开启后恢复可看
  setPublicCode(submitter.uid, true);
  assert.equal(canViewSubmissionCode(passer, row, p), true);
});

test('进行中的比赛提交：通过题目也不放开他人代码；比赛结束后正常放开', () => {
  const owner = makeUser('cowner', 0);
  const submitter = makeUser('csub', 0);
  const passer = makeUser('cpass', 0);
  const pid = makeProblem(owner);
  const future = '2099-01-01 00:00:00';
  const cinfo = db.prepare(`INSERT INTO contests(title,description,start_time,end_time,problem_ids,owner_uid,created_at)
    VALUES(?,?,?,?,?,?,?)`).run(`${tag} contest`, '', '2027-01-01 00:00:00', future, String(pid), owner.uid, '2027-01-01 00:00:00');
  const cid = Number(cinfo.lastInsertRowid);
  created.contests.push(cid);
  makeSub(passer, pid, 'AC');
  const row = makeSub(submitter, pid, 'AC', { contestId: cid });
  const p = db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid);
  assert.equal(canViewSubmissionCode(passer, row, p), false);
  // 比赛结束后放开
  db.prepare('UPDATE contests SET end_time=? WHERE id=?').run('2000-01-01 00:00:00', cid);
  assert.equal(canViewSubmissionCode(passer, row, p), true);
});

test('提交详情路由：普通用户能看到测试点信息但拿不到代码与期望输出；有权限者完整可见', () => {
  const owner = makeUser('rowowner', 0);
  const submitter = makeUser('rowsub', 0);
  const passer = makeUser('rowpass', 0);
  const stranger = makeUser('rowstranger', 0);
  const pid = makeProblem(owner);
  makeSub(passer, pid, 'AC');
  const row = makeSub(submitter, pid, 'WA');

  // 未通过该题的普通用户：有测试点结果，没有代码与敏感字段
  const seen = callGet(row.id, stranger);
  assert.equal(seen.code_visible, false);
  assert.equal(seen.code, undefined);
  assert.equal(seen.detail_obj.results.length, 1);
  assert.equal(seen.detail_obj.results[0].status, 'WA');
  assert.equal(seen.detail_obj.results[0].runtime, 12);
  assert.equal(seen.detail_obj.results[0].expected, undefined);
  assert.equal(seen.detail_obj.results[0].got, undefined);
  assert.equal(seen.detail_obj.results[0].stderr, undefined);
  assert.equal(seen.detail_obj.gen, undefined);
  assert.equal(seen.detail.includes('EXPECTED-SECRET'), false);
  assert.equal(seen.detail.includes('GOT-VALUE'), false);
  // 原提交记录仍可看到管理按钮时不会因 detail 丢失报错

  // 已通过该题的普通用户：提交者默认公开代码，可看代码与完整详情
  const okSeen = callGet(row.id, passer);
  assert.equal(okSeen.code_visible, true);
  assert.match(okSeen.code, /print\(123456\)/);
  assert.equal(okSeen.detail_obj.results[0].expected, 'EXPECTED-SECRET');
  assert.equal(okSeen.detail_obj.gen.base_seed, 12345);

  // 提交者关闭公开代码后：通过该题的用户也拿不到代码与期望输出，但仍有测试点信息
  setPublicCode(submitter.uid, false);
  const hidden = callGet(row.id, passer);
  assert.equal(hidden.code_visible, false);
  assert.equal(hidden.code, undefined);
  assert.equal(hidden.detail_obj.results[0].status, 'WA');
  assert.equal(hidden.detail_obj.results[0].expected, undefined);

  // 提交者本人与管理员始终可见
  const own = callGet(row.id, submitter);
  assert.equal(own.code_visible, true);
  assert.match(own.code, /print\(123456\)/);
  const mgr = makeUser('rowmgr', PERM_BITS.rejudge);
  const managed = callGet(row.id, mgr);
  assert.equal(managed.code_visible, true);
  assert.equal(managed.detail_obj.results[0].expected, 'EXPECTED-SECRET');
});

test('redactSubmissionDetail 仅移除敏感字段', () => {
  const d = redactSubmissionDetail({
    results: [{ case: 1, status: 'AC', score: 100, expected: 'x', got: 'y', stderr: 'z', gen_seed: 9 }, null],
    gen: { base_seed: 1 },
    subtasks: [{ id: 1 }],
  });
  assert.deepEqual(d.results[0], { case: 1, status: 'AC', score: 100 });
  assert.equal(d.results[1], null);
  assert.equal(d.gen, undefined);
  assert.deepEqual(d.subtasks, [{ id: 1 }]);
  assert.equal(redactSubmissionDetail(null), null);
});

test('作弊标签：处罚期间显示「作弊者」，解除后回退为原本的专属标签', () => {
  const actor = makeUser('punisher', PERM_BITS.superadmin);
  const target = makeUser('tagged', 0, { tag: '吉祥物' });
  assert.equal(userTag(target), '吉祥物');
  assert.equal(publicUser(target).tag, '吉祥物');
  assert.equal(publicUser(target).raw_tag, '吉祥物');

  setBrown(actor.uid, target.uid, true, '测试处罚');
  const punished = userRow(target.uid);
  assert.equal(Number(punished.is_cheater), 1);
  assert.equal(userTag(punished), '作弊者');
  assert.equal(userNameClass(punished), 'brown');
  assert.equal(publicUser(punished).tag, '作弊者');
  // 原始标签保留在数据库与 raw_tag 中（后台改标签输入框不会误用「作弊者」）
  assert.equal(punished.tag, '吉祥物');
  assert.equal(publicUser(punished).raw_tag, '吉祥物');

  setBrown(actor.uid, target.uid, false, '撤销测试处罚');
  const restored = userRow(target.uid);
  assert.equal(Number(restored.is_cheater), 0);
  assert.equal(userTag(restored), '吉祥物');
  assert.equal(publicUser(restored).tag, '吉祥物');
  assert.notEqual(userNameClass(restored), 'brown');
});
