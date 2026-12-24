import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, db } from '../src/db.js';
import { USERS_DIR } from '../src/config.js';
import { PERM_BITS } from '../src/permissions.js';
import { createProblem, problemDir } from '../src/core/problems.js';
import {
  saveSubmissionCode, canViewSubmissionCode, resumeStalePending, deleteSubmission,
  submissionView, readSubmissionCode,
} from '../src/core/judge.js';

initDb();
const tag = `submgr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [], submissions: [] };

function makeUser(name, mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', mask, 0);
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
function makeSub(user, pid, status, { code = 'print(1)\n' } = {}) {
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(user.uid, user.username, pid, 0, 'python3', status, 0, '2026-12-24 17:00:00');
  const sid = Number(info.lastInsertRowid);
  created.submissions.push(sid);
  if (code !== null) saveSubmissionCode({ uid: user.uid, username: user.username, id: sid, language: 'python3' }, code);
  return db.prepare('SELECT * FROM submissions WHERE id=?').get(sid);
}

const owner = makeUser('owner', 0);
const other = makeUser('other', 0);
const submitMgr = makeUser('submitmgr', PERM_BITS.submit);
const rejudgeMgr = makeUser('rejudgemgr', PERM_BITS.rejudge);
const pid = makeProblem(owner);

test.after(() => {
  for (const sid of created.submissions) {
    try { deleteSubmission(sid, { silent: true }); } catch { /* ignore */ }
    db.prepare('DELETE FROM submissions WHERE id=?').run(sid);
  }
  for (const p of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(p);
    try { fs.rmSync(problemDir(p), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of created.users) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
});

test('本人、出题人、提交管理/重测管理/题目管理可查看他人代码，普通用户不可', () => {
  const row = makeSub(other, pid, 'AC');
  const p = db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid);
  assert.equal(canViewSubmissionCode(other, row, p), true);
  assert.equal(canViewSubmissionCode(owner, row, p), true);
  assert.equal(canViewSubmissionCode(submitMgr, row, p), true);
  assert.equal(canViewSubmissionCode(rejudgeMgr, row, p), true);
  assert.equal(canViewSubmissionCode(makeUser('problem_mgr', PERM_BITS.problem), row, p), true);
  assert.equal(canViewSubmissionCode(makeUser('normal', 0), row, p), false);
  assert.equal(canViewSubmissionCode(null, row, p), false);
});

test('比赛出题人与管理组成员可以查看该场比赛提交的代码', () => {
  const contestOwner = makeUser('contestowner', 0);
  const contestMgr = makeUser('contestmgr', 0);
  const cinfo = db.prepare(`INSERT INTO contests(title,description,start_time,end_time,problem_ids,owner_uid,created_at)
    VALUES(?,?,?,?,?,?,?)`).run(`${tag} contest`, '', '2026-12-24 00:00:00', '2026-12-25 00:00:00', String(pid), contestOwner.uid, '2026-12-24 00:00:00');
  const cid = Number(cinfo.lastInsertRowid);
  db.prepare('INSERT INTO contest_managers(contest_id,uid,created_at) VALUES(?,?,?)').run(cid, contestMgr.uid, '2026-12-24 17:00:00');
  const info = db.prepare(`INSERT INTO submissions(uid,username,problem_id,contest_id,language,status,score,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(other.uid, other.username, pid, cid, 'python3', 'AC', 0, '2026-12-24 17:00:00');
  const sid = Number(info.lastInsertRowid);
  created.submissions.push(sid);
  const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(sid);
  const p = db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid);
  assert.equal(canViewSubmissionCode(contestOwner, row, p), true);
  assert.equal(canViewSubmissionCode(contestMgr, row, p), true);
  assert.equal(canViewSubmissionCode(makeUser('outsider', 0), row, p), false);
  db.prepare('DELETE FROM contest_managers WHERE contest_id=?').run(cid);
  db.prepare('DELETE FROM contests WHERE id=?').run(cid);
});

test('重启恢复：PENDING/JUDGING 读取已存代码重新入队，缺代码的标记 RE', () => {
  const p = makeProblem(owner);
  const s1 = makeSub(other, p, 'PENDING', { code: 'print(11)\n' });
  const s2 = makeSub(other, p, 'JUDGING', { code: 'print(22)\n' });
  const s3 = makeSub(other, p, 'PENDING', { code: null });
  const jobs = [];
  const n = resumeStalePending({ enqueue: job => jobs.push(job) });
  assert.ok(n >= 2);
  const j1 = jobs.find(j => j.sid === s1.id);
  const j2 = jobs.find(j => j.sid === s2.id);
  assert.ok(j1 && j2);
  assert.equal(j1.code, 'print(11)\n');
  assert.equal(j2.code, 'print(22)\n');
  assert.equal(j1.pid, p);
  assert.equal(j1.language, 'python3');
  assert.equal(db.prepare('SELECT status FROM submissions WHERE id=?').get(s1.id).status, 'PENDING');
  assert.equal(db.prepare('SELECT status FROM submissions WHERE id=?').get(s2.id).status, 'PENDING');
  const r3 = db.prepare('SELECT status,detail FROM submissions WHERE id=?').get(s3.id);
  assert.equal(r3.status, 'RE');
  assert.match(r3.detail, /代码文件缺失/);
});

test('旧版 submissions/<sid>/ 与新目录均可读取提交代码，且新目录优先', () => {
  const s = makeSub(other, pid, 'AC', { code: null });
  const base = path.join(USERS_DIR, `${other.uid}_${other.username}`);
  const legacyDir = path.join(base, 'submissions', String(s.id));
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'code.py'), 'print("legacy")\n');
  assert.equal(readSubmissionCode(s), 'print("legacy")\n');
  assert.equal(submissionView(s, { withCode: true }).code, 'print("legacy")\n');

  const modernDir = path.join(base, String(s.id));
  fs.mkdirSync(modernDir, { recursive: true });
  fs.writeFileSync(path.join(modernDir, 'code.py'), 'print("modern")\n');
  assert.equal(readSubmissionCode(s), 'print("modern")\n');
});
