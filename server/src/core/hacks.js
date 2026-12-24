import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { LANGS, MB, USERS_DIR } from '../config.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { hasPerm, isSuperUser } from '../auth.js';
import { contestPhase, contestSettings, isContestManagerView } from './contests.js';
import { runOnInput, normalize } from './runner.js';

// 读取提交源码（与 judge.js 同目录约定：data/users/<uid>_<name>/<sid>/code.<ext>）。
export function readSubmissionCode(row) {
  if (!row) return '';
  const ext = LANGS[row.language]?.ext || 'txt';
  const dirs = fs.existsSync(USERS_DIR) ? fs.readdirSync(USERS_DIR).filter(d => d.startsWith(`${row.uid}_`)) : [];
  for (const d of dirs) {
    const p = path.join(USERS_DIR, d, String(row.id), `code.${ext}`);
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  }
  return '';
}

export function isHackManager(user, ct) {
  return !!(user && (isSuperUser(user) || hasPerm(user, 'contest') || isContestManagerView(user, ct)));
}

// 启用 Hack 后：比赛结束或管理员开放 Hack 阶段才可进行 Hack（管理成员不受此限）。
export function contestHackAvailable(ct, user) {
  if (!ct || !Number(ct.hack_enabled || 0)) return [false, '本场比赛未启用 Hack'];
  if (isHackManager(user, ct) || Number(ct.hack_open || 0) || contestPhase(ct) === 'ended') return [true, ''];
  return [false, '比赛结束（或管理员开放 Hack 阶段）后才可进行 Hack'];
}

// 比赛结束或开放 Hack 阶段后，本赛全部通过提交自动锁定为可 Hack。
export function autoLockFinished(ct) {
  if (!ct || !Number(ct.hack_enabled || 0)) return 0;
  if (contestPhase(ct) !== 'ended' && !Number(ct.hack_open || 0)) return 0;
  const info = db.prepare(`UPDATE submissions SET locked=1
    WHERE contest_id=? AND status='AC' AND COALESCE(locked,0)=0 AND COALESCE(vp,0)=0`).run(ct.id);
  return info.changes || 0;
}

export function lockSubmission(user, sid) {
  const sub = db.prepare('SELECT * FROM submissions WHERE id=?').get(intOr(sid));
  if (!sub) throw new ValueError('提交不存在');
  const cid = intOr(sub.contest_id);
  if (!cid) throw new ValueError('该提交不属于任何比赛');
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  if (!ct) throw new ValueError('比赛不存在');
  if (!Number(ct.hack_enabled || 0)) throw new ValueError('该比赛未启用 Hack');
  const own = Number(sub.uid) === Number(user.uid);
  if (!own && !isHackManager(user, ct)) throw new ValueError('只能锁定自己的提交');
  if (sub.status !== 'AC') throw new ValueError('只能锁定已通过的提交');
  if (Number(sub.locked || 0)) return { message: '该提交已锁定' };
  db.prepare('UPDATE submissions SET locked=1 WHERE id=?').run(sub.id);
  return { message: '已锁定该提交，其他选手现在可以 Hack 它；本场比赛内该题不能再提交' };
}

export function listHackTargets(ct) {
  if (!Number(ct.hack_enabled || 0)) return [];
  autoLockFinished(ct);
  return db.prepare(`SELECT s.id,s.uid,s.username,s.problem_id,s.status,s.created_at,s.locked
    FROM submissions s WHERE s.contest_id=? AND s.status='AC' AND COALESCE(s.locked,0)=1
      AND COALESCE(s.hacked,0)=0 AND COALESCE(s.vp,0)=0
    ORDER BY s.id DESC LIMIT 200`).all(ct.id);
}

export function listHacks(cid, limit = 100) {
  return db.prepare('SELECT * FROM hacks WHERE contest_id=? ORDER BY id DESC LIMIT ?')
    .all(intOr(cid), Math.min(500, Math.max(1, intOr(limit, 100))));
}

export function setHackOpen(cid, on) {
  db.prepare('UPDATE contests SET hack_open=? WHERE id=?').run(on ? 1 : 0, intOr(cid));
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(intOr(cid));
  if (ct && on) autoLockFinished(ct);
  return !!on;
}

// 一次 Hack（参照 Codeforces）：
// 目标提交必须已锁定且未作废；用该题另一条 AC 提交作为标准答案，
// 在 Hack 提供的输入上运行，若目标运行失败或输出不符则成功（目标作废、发起者加分），否则失败扣分。
export async function performHack(ct, hacker, sid, inputData) {
  const [available, why] = contestHackAvailable(ct, hacker);
  if (!available) throw new ValueError(why);
  autoLockFinished(ct);
  const data = String(inputData ?? '');
  if (!data.trim()) throw new ValueError('Hack 输入不能为空');
  if (Buffer.byteLength(data, 'utf8') > 4096) throw new ValueError('Hack 输入不得超过 4KB');
  const target = db.prepare('SELECT * FROM submissions WHERE id=? AND contest_id=?').get(intOr(sid), ct.id);
  if (!target) throw new ValueError('目标提交不存在或不属于本场比赛');
  if (Number(target.uid) === Number(hacker.uid)) throw new ValueError('不能 Hack 自己的提交');
  if (target.status !== 'AC') throw new ValueError('只能 Hack 已通过（AC）的提交');
  if (Number(target.hacked || 0)) throw new ValueError('该提交已被 Hack 成功');
  if (!Number(target.locked || 0)) throw new ValueError('该提交尚未锁定，需由提交者锁题后才能 Hack');
  const tried = db.prepare("SELECT 1 FROM hacks WHERE sid=? AND hacker_uid=? AND verdict!='invalid' LIMIT 1").get(target.id, hacker.uid);
  if (tried) throw new ValueError('你已经对该提交发起过 Hack');

  const problem = db.prepare('SELECT id,time_limit,memory_limit,owner_uid FROM problems WHERE id=?').get(target.problem_id);
  const ownerUid = Number(problem?.owner_uid || 0);
  const candidates = db.prepare(`SELECT * FROM submissions WHERE problem_id=? AND status='AC'
    AND COALESCE(hacked,0)=0 AND id<>? ORDER BY id`).all(target.problem_id, target.id);
  if (!candidates.length) throw new ValueError('该题暂无可作为标准答案的通过提交，无法 Hack');
  const jury = candidates.find(r => Number(r.uid) === ownerUid) || candidates[0];
  const targetCode = readSubmissionCode(target);
  const juryCode = readSubmissionCode(jury);
  if (!targetCode || !juryCode) throw new ValueError('提交源代码缺失，无法 Hack');

  const tl = Math.max(100, intOr(problem?.time_limit, 1000) || 1000);
  const mem = Math.max(1, intOr(problem?.memory_limit, 256 * MB) || 256 * MB);
  const juryResult = await runOnInput(juryCode, jury.language, data, { tl, mem });
  if (juryResult.status !== 'OK' && juryResult.status !== 'AC') {
    throw new ValueError(`标准程序在该输入上运行失败（${juryResult.status}），请改用合法输入`);
  }
  const targetResult = await runOnInput(targetCode, target.language, data, { tl, mem });
  const targetOk = targetResult.status === 'OK' || targetResult.status === 'AC';
  const success = !targetOk || normalize(targetResult.output) !== normalize(juryResult.output);
  const s = contestSettings(ct);
  const verdict = success ? 'success' : 'fail';
  const delta = success ? (s.hack_success_score || 100) : -(s.hack_fail_penalty || 50);
  const created = nowStr();
  db.transaction(() => {
    if (success) db.prepare('UPDATE submissions SET hacked=1 WHERE id=?').run(target.id);
    db.prepare(`INSERT INTO hacks(contest_id,problem_id,sid,hacker_uid,hacker_name,input_data,verdict,jury_status,target_status,delta,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      ct.id, target.problem_id, target.id, hacker.uid, hacker.username, data, verdict,
      juryResult.status, targetResult.status, delta, created,
    );
  })();
  return {
    verdict, delta, jury_status: juryResult.status, target_status: targetResult.status,
    message: success ? 'Hack 成功！目标提交在该输入上未通过，成绩已作废' : 'Hack 失败：目标提交输出正确',
  };
}
