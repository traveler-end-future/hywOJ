import { db } from '../db.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { LANGS } from '../config.js';
import { hasPerm, hasAnyPerm, isSuperUser, userRow, notify } from '../auth.js';
import { assertNoSensitive } from './sensitive.js';
import { canViewProblem } from './problems.js';
import { resolveSourceTeam, canManageTeam } from './teamSource.js';

// ---------- Contest language restriction ----------
// Empty list means unrestricted; only known language keys are kept, order preserved.
export function normalizeAllowedLangs(v) {
  const raw = Array.isArray(v) ? v : String(v || '').split(/[\s,，;]+/);
  const out = [];
  for (const item of raw) {
    const key = String(item || '').trim();
    if (key && LANGS[key] && !out.includes(key)) out.push(key);
  }
  return out;
}

export function contestAllowedLangs(ct) {
  return normalizeAllowedLangs(ct && ct.allowed_langs);
}

export function contestLangAllowed(ct, lang) {
  const list = contestAllowedLangs(ct);
  return !list.length || list.includes(String(lang || ''));
}

export function contestAllowedLangText(ct) {
  return contestAllowedLangs(ct).map(k => LANGS[k]?.name || k).join('、');
}

export const CONTEST_RULES = [
  ['ioi', 'IOI', '实时出分、实时排行榜；每题取历史最高分，按总分排名。'],
  ['oi', 'OI', '赛时不出分、不显示榜单，赛后统一公布；每题以最后一次提交为准。'],
  ['icpc', 'ICPC', '通过/未通过，按过题数降序、罚时升序排名，支持封榜。'],
  ['leduo', '乐多', '多次提交按比例递减得分，取折算后最高分。'],
  ['atcoder', 'AtCoder', '实时出分；同分按罚时（最后通过时刻＋错误罚时）升序。'],
  ['codeforces', 'Codeforces', '分值随时间和错误提交递减并设保底比例，支持 Hack。'],
  ['ioi_strict', 'IOI（严格）', '按每个测试点在历次提交中的最大得分之和计分，赛时关闭榜单。'],
];
export const RULE_KEYS = CONTEST_RULES.map(r => r[0]);
export const RULE_LABELS = Object.fromEntries(CONTEST_RULES.map(r => [r[0], r[1]]));

export function normalizeRule(v) { const s = String(v || '').trim().toLowerCase(); return RULE_KEYS.includes(s) ? s : 'ioi'; }
export function parseDt(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  const d = new Date(t.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}
export function formatTime(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
export function normalizeTime(s) { const d = parseDt(s); if (!d) return String(s || '').trim(); return formatTime(d); }
export function minutesBetween(a, b) { const x = parseDt(a), y = parseDt(b); return x && y ? Math.max(0, Math.floor((y - x) / 60000)) : 0; }
export const MAX_CONTEST_DURATION_YEARS = 1;
export const CONTEST_DOMAINS = ['public', 'link', 'private'];
export function normalizeContestDomain(v) {
  const s = String(v || '').trim().toLowerCase();
  return CONTEST_DOMAINS.includes(s) ? s : 'public';
}
export function canPublishContest(user) {
  return !!(user && (isSuperUser(user) || hasPerm(user, 'contest')));
}
export function contestIsPublic(ct) {
  return !!ct && (ct.domain || 'public') === 'public' && String(ct.audit_status || '') === 'approved';
}
function addOneYear(d) {
  const limit = new Date(d.getTime());
  const month = limit.getMonth();
  limit.setFullYear(limit.getFullYear() + MAX_CONTEST_DURATION_YEARS);
  // 2 月 29 日加一年落到 3 月 1 日时回退到 2 月 28 日。
  if (limit.getMonth() !== month) limit.setDate(0);
  return limit;
}
// 任意比赛不得超过 1 年（无论赛制、报名类型或创建者），且结束时间必须晚于开始时间；
// 传入 createdAt 时同时要求开始时间不得早于创建时间。
export function validateContestTime(startRaw, endRaw, createdAt = '') {
  const start = normalizeTime(startRaw);
  const end = normalizeTime(endRaw);
  const sd = parseDt(start), ed = parseDt(end);
  if (!start || !end || !sd || !ed) throw new ValueError('请填写有效的开始与结束时间');
  if (ed <= sd) throw new ValueError('结束时间必须晚于开始时间');
  if (ed > addOneYear(sd)) throw new ValueError('比赛时长不能超过 1 年');
  if (createdAt) {
    const cd = parseDt(createdAt);
    if (cd && sd < cd) throw new ValueError('比赛开始时间不得早于创建时间');
  }
  return [start, end];
}
export function contestPendingTicket(cid) {
  return db.prepare(`SELECT id,status,created_at FROM tickets
    WHERE kind='contest' AND contest_id=? AND status IN ('open','processing')
    ORDER BY id DESC LIMIT 1`).get(intOr(cid)) || null;
}
export function requestContestPublic(user, cid) {
  const ct = getContest(user, cid);
  if (!isContestManagerView(user, ct)) throw new ValueError('只有举办者或比赛管理员可以申请公开比赛');
  if (contestIsPublic(ct)) throw new ValueError('该比赛已经是公开比赛');
  if (String(ct.audit_status || '') === 'pending') {
    const pending = contestPendingTicket(ct.id);
    throw new ValueError(pending ? `已提交过公开申请（工单 #${pending.id}），请等待管理员处理` : '该比赛的公开申请正在审核中，请耐心等待');
  }
  const pending = contestPendingTicket(ct.id);
  if (pending) throw new ValueError(`已提交过公开申请（工单 #${pending.id}），请等待管理员处理`);
  const title = `比赛公开审核 #${ct.id}《${ct.title || ('比赛 #' + ct.id)}》`;
  const content = `申请将比赛 #${ct.id}《${ct.title}》设为公开比赛。\n\n- 比赛链接：?[contest](${ct.id})\n- 当前可见性：${ct.domain || 'public'}\n- 申请人：${user.username}\n\n审核通过后该比赛将进入公开比赛列表，后续修改无需再次审核。`;
  let tid = 0;
  db.transaction(() => {
    db.prepare("UPDATE contests SET audit_status='pending', audit_uid=0, audit_note='', audited_at='' WHERE id=?").run(ct.id);
    const info = db.prepare(`INSERT INTO tickets(uid,username,kind,contest_id,title,content,status,created_at,updated_at)
      VALUES(?,?, 'contest',?,?,?,'open',?,?)`).run(user.uid, user.username, ct.id, title, content, nowStr(), nowStr());
    tid = Number(info.lastInsertRowid);
    notify(1, 'ticket', '新工单', title, `/ticket/${tid}`, user.uid, user.username);
  })();
  return tid;
}
export function approveContestTicket(tid, actor, approve = true, note = '') {
  if (!actor || !(isSuperUser(actor) || hasPerm(actor, 'contest'))) throw new ValueError('只有比赛管理员可以审核比赛公开申请');
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(intOr(tid));
  if (!t || t.kind !== 'contest') throw new ValueError('工单不存在或不是比赛公开审核工单');
  if (!['open', 'processing'].includes(t.status)) throw new ValueError('该工单已经处理完毕');
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(intOr(t.contest_id));
  if (!ct) throw new ValueError('相关比赛不存在');
  const text = String(note || '').trim().slice(0, 500);
  const msg = approve
    ? '审核通过，比赛已设为公开；后续修改无需再次审核。'
    : `公开审核未通过${text ? `：${text}` : ''}`;
  db.transaction(() => {
    if (approve) {
      db.prepare(`UPDATE contests SET domain='public', audit_status='approved', audit_uid=?, audit_note=?, audited_at=? WHERE id=?`)
        .run(intOr(actor.uid), text, nowStr(), ct.id);
    } else {
      db.prepare(`UPDATE contests SET audit_status='rejected', audit_uid=?, audit_note=?, audited_at=? WHERE id=?`)
        .run(intOr(actor.uid), text, nowStr(), ct.id);
    }
    db.prepare('INSERT INTO ticket_replies(ticket_id,uid,username,is_admin,content,created_at) VALUES(?,?,?,1,?,?)')
      .run(t.id, actor.uid, actor.username, msg, nowStr());
    db.prepare('UPDATE tickets SET status=?,updated_at=? WHERE id=?').run(approve ? 'done' : 'rejected', nowStr(), t.id);
    notify(ct.owner_uid, 'system', approve ? `比赛《${ct.title}》已通过公开审核` : `比赛《${ct.title}》公开审核未通过`,
      approve ? '比赛已设为公开，后续修改无需再次审核。' : (text || '未填写理由'), `/contest/${ct.id}`, actor.uid, actor.username);
  })();
  return true;
}
// ---------- Contest managers: owners, contest-perm admins, and per-contest managers ----------
export function isContestManager(cid, uid) {
  cid = intOr(cid); uid = intOr(uid);
  if (cid <= 0 || uid <= 0) return false;
  return !!db.prepare('SELECT 1 FROM contest_managers WHERE contest_id=? AND uid=?').get(cid, uid);
}

// Management view for a contest: super/contest-perm admins, owner, and contest managers.
// 注意：全局管理员拥有管理视图权限，但不属于本场管理组，仍可报名参赛。
export function isContestManagerView(user, ct) {
  if (!user) return false;
  if (isSuperUser(user) || hasPerm(user, 'contest')) return true;
  if (ct && Number(user.uid) === Number(ct.owner_uid)) return true;
  if (ct && ct.source_team_id && canManageTeam(ct.source_team_id, user)) return true;
  return ct ? isContestManager(ct.id, user.uid) : false;
}

// 是否属于本场管理成员（举办者或管理组名单成员）：只有这类用户不能报名参赛。
export function isContestManagementMember(ct, uid) {
  if (!ct) return false;
  const u = intOr(uid);
  if (u <= 0) return false;
  if (Number(ct.owner_uid) === u || isContestManager(ct.id, u)) return true;
  return !!(ct.source_team_id && canManageTeam(ct.source_team_id, { uid: u }));
}

// ---------- Signup / invite-only contest ----------
// Invite codes are 4 random lowercase letters.
export function genInviteCode(length = 4) {
  const chars = 'abcdefghijklmnopqrstuvwxyz';
  let out = '';
  for (let i = 0; i < length; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export function ensureInviteCode(cid) {
  cid = intOr(cid);
  if (cid <= 0) return '';
  const ct = db.prepare('SELECT invite_only,invite_code FROM contests WHERE id=?').get(cid);
  if (!ct) return '';
  const code = String(ct.invite_code || '').trim();
  if (code) return code;
  const next = genInviteCode();
  db.prepare('UPDATE contests SET invite_code=? WHERE id=?').run(next, cid);
  return next;
}

export function regenerateInviteCode(cid) {
  cid = intOr(cid);
  if (cid <= 0) return '';
  const code = genInviteCode();
  db.prepare('UPDATE contests SET invite_code=?,invite_only=1 WHERE id=?').run(code, cid);
  return code;
}

// Whether the contest requires signup before submitting (invite-only and flexible always do).
export function contestSignupRequired(ct) {
  if (intOr(ct.invite_only) || intOr(ct.flexible)) return true;
  return !!intOr(ct.require_signup);
}

// ---------- Flexible participation (灵活参赛) ----------
// 与赛制、报名/邀请赛设置相互独立：选手在比赛开始后点击参加（写入 contest_signups），
// 从参加时刻起连续 flexible_minutes 分钟可提交；若距比赛 end_time 不足限定时长，
// 则只能做到比赛结束（deadline = min(参加时间 + 限定时长, end_time)），不能延长。
export function contestFlexible(ct) {
  return !!intOr(ct && ct.flexible);
}

export function contestFlexibleMinutes(ct) {
  return Math.max(0, intOr(ct && ct.flexible_minutes));
}

// 返回 { joined_at, deadline, ms_left }；非灵活参赛或尚未参加返回 null。
export function contestFlexWindow(ct, uid) {
  if (!ct || !contestFlexible(ct)) return null;
  const row = db.prepare('SELECT created_at FROM contest_signups WHERE contest_id=? AND uid=?')
    .get(intOr(ct.id), intOr(uid));
  if (!row) return null;
  const joined = parseDt(row.created_at);
  if (!joined) return null;
  const end = parseDt(ct.end_time);
  const limitMs = joined.getTime() + contestFlexibleMinutes(ct) * 60000;
  const deadlineMs = end ? Math.min(limitMs, end.getTime()) : limitMs;
  return {
    joined_at: row.created_at,
    deadline: formatTime(new Date(deadlineMs)),
    ms_left: Math.max(0, deadlineMs - Date.now()),
  };
}

function validateFlexibleMinutes(start, end, raw) {
  const a = parseDt(start), b = parseDt(end);
  if (!a || !b || b.getTime() <= a.getTime()) {
    return { ok: false, message: '灵活参赛要求比赛结束时间晚于开始时间' };
  }
  const max = Math.max(1, Math.ceil((b.getTime() - a.getTime()) / 60000));
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    return { ok: false, message: `灵活参赛限定时长需为 1 ~ ${max} 分钟` };
  }
  return { ok: true, minutes: n };
}

export function isSignedUp(cid, uid) {
  return !!db.prepare('SELECT 1 FROM contest_signups WHERE contest_id=? AND uid=?').get(intOr(cid), intOr(uid));
}

// Returns [ok, message].
export function signupContest(cid, user, code = '') {
  cid = intOr(cid);
  if (cid <= 0 || !user) return [false, '比赛不存在'];
  const uid = intOr(user.uid);
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  if (!ct) return [false, '比赛不存在'];
  if (isContestManagementMember(ct, uid)) return [false, '你是本场比赛的管理成员，不能报名参赛'];
  if (isSignedUp(cid, uid)) return [false, intOr(ct.flexible) ? '你已经参加本场比赛了' : '你已经报名本场比赛了'];
  if (intOr(ct.flexible)) {
    const n = parseDt(nowStr());
    const st = parseDt(ct.start_time), en = parseDt(ct.end_time);
    if (n && st && en) {
      if (n < st) return [false, '比赛尚未开始，灵活参赛不支持提前报名'];
      if (n > en) return [false, '比赛已结束，无法参加'];
    }
  }
  if (!intOr(ct.flexible)) {
    const n = parseDt(nowStr());
    const en = parseDt(ct.end_time);
    if (n && en && n > en) return [false, '比赛已结束，无法报名'];
  }
  if (intOr(ct.invite_only)) {
    let want = String(ct.invite_code || '').trim().toLowerCase();
    const got = String(code || '').trim().toLowerCase();
    if (!want) want = ensureInviteCode(cid);
    if (got !== want) return [false, '邀请码不正确，无法报名本场邀请赛'];
  }
  const joinedAt = nowStr();
  db.prepare('INSERT OR IGNORE INTO contest_signups(contest_id,uid,created_at) VALUES(?,?,?)').run(cid, uid, joinedAt);
  if (intOr(ct.flexible)) {
    const win = contestFlexWindow({ ...ct, id: cid }, uid);
    return [true, `参加成功，你的参赛截止时间为 ${win?.deadline || ct.end_time}`];
  }
  return [true, '报名成功，比赛开始后即可参赛'];
}

export function cancelSignup(cid, uid) {
  cid = intOr(cid); uid = intOr(uid);
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  if (!ct) return [false, '比赛不存在'];
  if (intOr(ct.flexible)) return [false, '灵活参赛不支持取消，参赛计时已经开始'];
  if (contestPhase(ct) !== 'before') return [false, '比赛已经开始，不能取消报名'];
  db.prepare('DELETE FROM contest_signups WHERE contest_id=? AND uid=?').run(cid, uid);
  return [true, '已取消报名'];
}

export function signupCount(cid) {
  return db.prepare('SELECT COUNT(*) n FROM contest_signups WHERE contest_id=?').get(intOr(cid)).n;
}

export function listSignups(cid, limit = 500) {
  return db.prepare(`SELECT s.uid,s.created_at,u.username,u.rating FROM contest_signups s
    LEFT JOIN users u ON u.uid=s.uid WHERE s.contest_id=? ORDER BY s.id LIMIT ?`).all(intOr(cid), intOr(limit));
}

// ---------- Contest management group ----------
export function listContestManagers(cid) {
  return db.prepare(`SELECT m.uid,m.created_at,u.username,u.rating FROM contest_managers m
    LEFT JOIN users u ON u.uid=m.uid WHERE m.contest_id=? ORDER BY m.id`).all(intOr(cid));
}

// key: username or numeric UID. Returns [ok, message].
export function addContestManager(cid, key, byUid = 0) {
  cid = intOr(cid); key = String(key || '').trim();
  if (cid <= 0) return [false, '比赛不存在'];
  if (!key) return [false, '请填写用户名或 UID'];
  const ct = db.prepare('SELECT owner_uid,title FROM contests WHERE id=?').get(cid);
  if (!ct) return [false, '比赛不存在'];
  const u = /^\d+$/.test(key)
    ? db.prepare('SELECT uid,username FROM users WHERE uid=?').get(intOr(key))
    : db.prepare('SELECT uid,username FROM users WHERE username=?').get(key);
  if (!u) return [false, `用户 ${key} 不存在`];
  if (Number(u.uid) === Number(ct.owner_uid)) return [false, '举办者本来就是管理成员，无需重复添加'];
  if (isContestManager(cid, u.uid)) return [false, `${u.username} 已经是本场管理了`];
  db.transaction(() => {
    db.prepare('INSERT INTO contest_managers(contest_id,uid,by_uid,created_at) VALUES(?,?,?,?)').run(cid, u.uid, intOr(byUid), nowStr());
    // A manager cannot also be a contestant: drop any existing signup.
    db.prepare('DELETE FROM contest_signups WHERE contest_id=? AND uid=?').run(cid, u.uid);
  })();
  notify(u.uid, 'contest', `你被加入比赛《${ct.title || ''}》的管理组`,
    '管理组可以查看选手提交与排行榜、按赛题重测、并把作弊者的成绩改为 -1（自动棕名）。管理组成员不能报名参赛。',
    `/contest/${cid}`, intOr(byUid), '管理员');
  return [true, `已把 ${u.username} 加入管理组`];
}

export function removeContestManager(cid, uid, byUid = 0) {
  cid = intOr(cid); uid = intOr(uid);
  const info = db.prepare('DELETE FROM contest_managers WHERE contest_id=? AND uid=?').run(cid, uid);
  if (!info.changes) return [false, '该用户不在管理组里'];
  notify(uid, 'contest', `你已被移出比赛 #${cid} 的管理组`, '', `/contest/${cid}`, intOr(byUid), '管理员');
  return [true, '已移出管理组'];
}

// ---------- Cheat marking: force score to -1 and auto-punish (brown name) ----------
export function contestCheatUids(cid) {
  return new Set(db.prepare('SELECT uid FROM contest_cheats WHERE contest_id=?').all(intOr(cid)).map(r => Number(r.uid)));
}

export function clearContestCheat(cid, uid) {
  db.prepare('DELETE FROM contest_cheats WHERE contest_id=? AND uid=?').run(intOr(cid), intOr(uid));
  try { db.prepare("UPDATE contests SET guzhi_settled_at='' WHERE id=?").run(intOr(cid)); } catch { /* ignore */ }
  return [true, '已撤销本场的 -1 成绩'];
}

// Returns [ok, message]. only -1 is supported; repeated marking is idempotent.
export async function setContestCheat(cid, uid, actor, reasonInput = '') {
  cid = intOr(cid); uid = intOr(uid);
  if (cid <= 0 || uid <= 0) return [false, '参数不合法'];
  const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(cid);
  if (!ct) return [false, '比赛不存在'];
  if (intOr(ct.source_team_id) > 0) return [false, '团队比赛不能标记作弊'];
  if (uid === Number(ct.owner_uid)) return [false, '不能给举办者自己记作弊'];
  const u = userRow(uid);
  if (!u) return [false, '用户不存在'];
  if (isSuperUser(u) || hasAnyPerm(u) || Number(u.is_admin)) return [false, '管理员账号不可被标记作弊'];
  if (db.prepare('SELECT 1 FROM contest_cheats WHERE contest_id=? AND uid=?').get(cid, uid)) return [false, `${u.username} 在本场已经是 -1 了`];
  const reason = String(reasonInput ?? '').trim().slice(0, 500);
  if (!reason) return [false, '必须填写作弊判定原因，原因会公示在陶片上'];
  const actorUid = intOr(actor && actor.uid);
  let byUid = actorUid;
  // A per-contest manager may have no global admin perms; normal punish would be
  // blocked by the management chain, so record the punishment as a system action.
  if (byUid && !(isSuperUser(actor) || hasAnyPerm(actor))) byUid = 0;
  const { punishAsSystem } = await import('./users.js');
  const { recordShard } = await import('./shards.js');
  let ok = false;
  db.transaction(() => {
    ok = punishAsSystem(uid, reason, byUid);
    if (!ok) return;
    db.prepare('INSERT OR IGNORE INTO contest_cheats(contest_id,uid,score,reason,by_uid,created_at) VALUES(?,?,?,?,?,?)')
      .run(cid, uid, -1, reason, byUid, nowStr());
    recordShard({
      type: 'brown', action: 'add', title: `比赛 #${cid} 作弊判定`, reason,
      byUid: actorUid, items: [{ uid, label: `比赛 #${cid} 作弊，总分记为 -1` }],
    });
  })();
  if (!ok) return [false, '标记作弊失败：用户不可处罚'];
  try { db.prepare("UPDATE contests SET guzhi_settled_at='' WHERE id=?").run(cid); } catch { /* ignore */ }
  notify(uid, 'contest', `你在比赛 #${cid} 被判定作弊，成绩记为 -1`,
    `原因：${reason}。账号已按站规标记为作弊者（棕名）。`, `/contest/${cid}`);
  return [true, `已把 ${u.username} 的本场总分改为 -1，并自动棕名（原因：${reason}）`];
}

export function contestPids(ct) { return String(ct.problem_ids || '').split(',').map(s => s.trim()).filter(Boolean); }

// ---------- 比赛赛题可见性联动 ----------
// 题目加入比赛时：原本为仅链接 / 隐藏 / 其他非公开可见性的题目自动改为「比赛赛题（contest）」，
// 并记录原可见性；公开题目不受影响。从比赛移出（或比赛被删除）且不再属于任何比赛时恢复原可见性。
// 比赛结束不会自动回退（与赛题生命周期无关）。
function splitPidList(raw) {
  return String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
}

function contestUsesProblem(pid) {
  const key = String(intOr(pid));
  for (const c of db.prepare('SELECT problem_ids FROM contests').all()) {
    if (splitPidList(c.problem_ids).includes(key)) return true;
  }
  return false;
}

export function reconcileContestProblemDomains(pids) {
  const uniq = [...new Set((pids || []).map(n => intOr(n)).filter(n => n > 0))];
  if (!uniq.length) return;
  const sel = db.prepare('SELECT id,domain,pre_contest_domain FROM problems WHERE id=?');
  const setContest = db.prepare("UPDATE problems SET pre_contest_domain=?,domain='contest' WHERE id=?");
  const setRestore = db.prepare('UPDATE problems SET domain=?,pre_contest_domain=? WHERE id=?');
  db.transaction(() => {
    for (const pid of uniq) {
      const p = sel.get(pid);
      if (!p) continue;
      if (contestUsesProblem(pid)) {
        if (p.domain === 'public' || p.domain === 'contest') continue;
        const origin = p.pre_contest_domain || p.domain || 'private';
        setContest.run(origin, pid);
      } else if (p.domain === 'contest') {
        const origin = ['private', 'link', 'hidden'].includes(p.pre_contest_domain) ? p.pre_contest_domain : 'private';
        setRestore.run(origin, '', pid);
      }
    }
  })();
}
// 赛题列表：按比赛里的题号顺序返回可见题目（题目名称/难度/标签），
// 前端题目列表与重测/编辑下拉都按题名展示，不再直接显示题目编号。
export function contestProblems(user, ct) {
  const out = [];
  for (const pid of contestPids(ct)) {
    const p = db.prepare('SELECT id,title,difficulty,tags,domain,owner_uid,time_limit,memory_limit FROM problems WHERE id=?').get(intOr(pid));
    if (!p || !canViewProblem(user, p, { contestId: ct.id })) continue;
    out.push(p);
  }
  return out;
}
export function contestScores(ct) {
  const pids = contestPids(ct); const raw = String(ct.problem_scores || '').split(',');
  const out = {};
  pids.forEach((pid, i) => { const n = parseInt(raw[i], 10); out[pid] = Number.isFinite(n) ? Math.max(0, Math.min(100000, n)) : 100; });
  return out;
}
// 公开比赛对象的白名单字段：绝不包含邀请码等管理侧秘密。
// 邀请码只通过 /api/contests/:cid/managers（管理成员）返回。
const CONTEST_PUBLIC_FIELDS = [
  'id', 'owner_uid', 'title', 'description', 'start_time', 'end_time', 'problem_ids',
  'created_at', 'domain', 'rule', 'problem_scores', 'freeze_time', 'penalty_min',
  'leduo_decay', 'leduo_floor', 'cf_submit_penalty', 'cf_time_penalty', 'cf_min_ratio',
  'hack_enabled', 'hack_success_score', 'hack_fail_penalty', 'hack_open',
  'rated', 'rating_done', 'judge_paused', 'invite_only', 'require_signup', 'allowed_langs',
  'flexible', 'flexible_minutes', 'guzhi_counted', 'audit_status', 'audited_at',
  'source_team_id', 'source_team_name',
];

export function publicContest(ct) {
  if (!ct) return ct;
  const out = {};
  for (const k of CONTEST_PUBLIC_FIELDS) if (ct[k] !== undefined) out[k] = ct[k];
  // listContests 会附带 owner_name / phase 等展示字段，按需保留。
  if (ct.owner_name !== undefined) out.owner_name = ct.owner_name;
  if (ct.phase !== undefined) out.phase = ct.phase;
  return out;
}

export function contestSettings(ct) {
  const clampF = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  return {
    id: ct.id, title: ct.title, start_time: ct.start_time, end_time: ct.end_time,
    rule: normalizeRule(ct.rule), pids: contestPids(ct), scores: contestScores(ct),
    freeze_time: normalizeTime(ct.freeze_time), penalty_min: Math.max(0, Math.min(600, intOr(ct.penalty_min, 20))),
    leduo_decay: clampF(ct.leduo_decay, 0.95, 0.01, 1), leduo_floor: clampF(ct.leduo_floor, 0.7, 0, 1),
    cf_submit_penalty: Math.max(0, Math.min(10000, intOr(ct.cf_submit_penalty, 50))),
    cf_time_penalty: Math.max(1, Math.min(100000, intOr(ct.cf_time_penalty, 250))),
    cf_min_ratio: clampF(ct.cf_min_ratio, 0.3, 0, 1),
    hack_enabled: !!ct.hack_enabled, hack_success_score: intOr(ct.hack_success_score, 100),
    hack_fail_penalty: intOr(ct.hack_fail_penalty, 50), hack_open: !!ct.hack_open,
    rated: !!ct.rated, rating_done: !!ct.rating_done,
    guzhi_counted: !!ct.guzhi_counted,
    allowed_langs: contestAllowedLangs(ct),
    flexible: contestFlexible(ct), flexible_minutes: contestFlexibleMinutes(ct),
  };
}

export function contestPhase(ct, now = nowStr()) {
  const s = contestSettings(ct); const n = parseDt(now);
  if (!n) return 'ended';
  if (n < parseDt(s.start_time)) return 'before';
  if (n > parseDt(s.end_time)) return 'ended';
  return 'running';
}

export function contestBoardMode(ct, user, now = nowStr()) {
  const s = contestSettings(ct); const phase = contestPhase(ct, now);
  const mgr = isContestManagerView(user, ct);
  if (s.rule === 'oi' || s.rule === 'ioi_strict') return phase === 'ended' || mgr ? ['full', ''] : ['hidden', '赛制规则：赛时不公开榜单'];
  if (phase === 'ended') return ['full', ''];
  if (mgr) return ['full', ''];
  if (s.freeze_time && now >= s.freeze_time) return ['frozen', '榜单已封榜'];
  return ['full', ''];
}

export function effectiveScore(sub, full) {
  if (sub.status === 'AC') return full;
  if (sub.status === 'CE') return 0;
  let score = 0;
  let fromDetail = false;
  let legacyFullScale = false;
  let realPerCase = false;
  try {
    const d = JSON.parse(sub.detail || '{}');
    const maxScore = Number(d.max_score);
    // 旧 detail 只有 cases[]（阶段前格式）；现行 detail 有 results[]。
    // 自设分值（测试点分值总和可不为 100）后，detail.score 若超过 100 绝不能再当作 0~100 满分制缩放。
    const savedTotal = (d.cases || []).reduce((s, c) => s + (Number(c && c.score) || 0), 0);
    if (Array.isArray(d.cases) && savedTotal > 0) realPerCase = true;
    if (Number.isFinite(d.score)) {
      score = Number(d.score);
      fromDetail = true;
      // 只有明确的旧版满分制（0~100 且非自定义分值）才按题分 full 缩放。
      legacyFullScale = maxScore > 0 ? false : (score <= 100 && !realPerCase);
    } else if (Array.isArray(d.cases) && !Array.isArray(d.results)) {
      // 旧 cases[] 格式无 results：cases[].score 视为各点得分
      score = savedTotal;
      fromDetail = score > 0;
      legacyFullScale = score > 0 && score <= 100;
    } else if (Array.isArray(d.results)) {
      score = d.results.reduce((s, c) => s + (Number(c.score) || 0), 0);
      fromDetail = score > 0;
      if (Array.isArray(d.cases)) legacyFullScale = score > 0 && score <= 100 && maxScore === 0;
    }
  } catch { /* ignore */ }
  // 兜底：评测结果早已写入 submissions.score（含 average 计分），detail 无分值时直接采用。
  if (!fromDetail) score = Number(sub.score) || 0;
  // 只有满分制（0~100）的分数才按题分 full 缩放；sum 题 / 自设分值的分数就是题面分，直接截到 full。
  if (legacyFullScale && score > 0 && score <= 100 && full !== 100) score = Math.round(score * full / 100);
  return Math.max(0, Math.min(full, Math.round(score)));
}

// 无测试点级分值的提交（average 无分值题 / 仅有 results[] 的现行 detail）：
// 同一历史提交无法按测试点拆开累计，strict 规则退化为取各提交满分制得分中的最高值。
function hasPerCaseScores(sub) {
  let d = {};
  try { d = JSON.parse(sub.detail || '{}'); } catch { /* ignore */ }
  const cases = Array.isArray(d.cases) ? d.cases : (Array.isArray(d.results) ? d.results : []);
  return cases.some(c => Number(c && c.score) > 0);
}

export function strictBest(subs, full) {
  const perCase = new Map();
  let bestNoCase = 0;
  let anyCases = false;
  // 题目满分由 detail.cases 的各点分值之和确定（自设分值可不为 100）；没有则回退题分 full。
  // 旧 detail 只有 cases[] 没有 results[] 时，无法区分满分与得分，按题分 full 计。
  let maxTotal = 0;
  for (const sub of subs) {
    try {
      const d0 = JSON.parse(sub.detail || '{}');
      if (Array.isArray(d0.cases) && Array.isArray(d0.results)) {
        const s = d0.cases.reduce((acc, c) => acc + (Number(c && c.score) || 0), 0);
        if (s > 0) { maxTotal = s; break; }
      }
    } catch { /* ignore */ }
  }
  if (!maxTotal) maxTotal = full;
  for (const sub of subs) {
    if (!hasPerCaseScores(sub)) {
      bestNoCase = Math.max(bestNoCase, effectiveScore(sub, full));
      continue;
    }
    anyCases = true;
    let d = {};
    try { d = JSON.parse(sub.detail || '{}'); } catch { /* ignore */ }
    const cases = Array.isArray(d.cases) ? d.cases : d.results;
    const caseCap = i => (Array.isArray(d.cases) && d.cases[i] && Number(d.cases[i].score) > 0 ? Number(d.cases[i].score) : 0);
    cases.forEach((c, i) => {
      let v;
      if (Array.isArray(d.cases) && !Array.isArray(d.results)) {
        // 旧 cases[]：无 results，只能按点取各点 score 的最大值
        v = Number(c && c.score) || 0;
      } else if (sub.status === 'AC') {
        // 自设分值 AC：该点记满分（无 details.cases 分值则按均分）
        v = caseCap(i) || maxTotal / Math.max(1, cases.length);
      } else {
        v = Number(c && c.score) || 0;
      }
      perCase.set(i, Math.max(perCase.get(i) || 0, v));
    });
  }
  let sum = 0;
  const oldOnly = subs.some(s => {
    try {
      const d0 = JSON.parse(s.detail || '{}');
      return Array.isArray(d0.cases) && !Array.isArray(d0.results);
    } catch { return false; }
  });
  if (anyCases) for (const v of perCase.values()) sum += v;
  if (anyCases) {
    const cap = oldOnly ? full : maxTotal;
    return Math.min(cap, Math.round(Math.max(sum, bestNoCase)));
  }
  return Math.min(maxTotal, Math.round(bestNoCase));
}

export function standings(ct, user, { forceFull = false, vpMode = false, vpUid = 0 } = {}) {
  const s = contestSettings(ct);
  const now = nowStr();
  const ownVpUid = vpMode ? (Number(vpUid) || 0) : 0;
  let [mode, note] = forceFull ? ['full', ''] : contestBoardMode(ct, user, now);
  const hidden = mode === 'hidden';
  const starts = {};
  const allRows = ownVpUid
    ? (() => {
        const ids = db.prepare('SELECT id FROM vp_sessions WHERE contest_id=? AND uid=?').all(ct.id, ownVpUid).map(r => Number(r.id));
        if (!ids.length) return [];
        return db.prepare(`SELECT * FROM submissions WHERE contest_id=? AND COALESCE(vp,0) IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(ct.id, ...ids);
      })()
    : db.prepare('SELECT * FROM submissions WHERE contest_id=? AND COALESCE(vp,0)>0 ORDER BY id').all(ct.id)
      .concat(db.prepare('SELECT * FROM submissions WHERE contest_id=? AND COALESCE(vp,0)=0 ORDER BY id').all(ct.id));
  let rows = allRows; const pending = new Set();
  if (vpMode) {
    const sessRows = ownVpUid
      ? db.prepare('SELECT * FROM vp_sessions WHERE contest_id=? AND uid=?').all(ct.id, ownVpUid)
      : db.prepare('SELECT * FROM vp_sessions WHERE contest_id=?').all(ct.id);
    const sess = new Map(sessRows.map(r => [Number(r.id), r]));
    for (const r of allRows) { const ss = sess.get(Number(r.vp) || 0); if (ss && !starts[r.uid]) starts[r.uid] = ss.start_at; }
    if (ownVpUid) {
      // 普通用户的 VP 榜单只含自己的 VP 提交，并沿用同一隐藏/封榜规则。
      if (mode === 'frozen') rows = rows.filter(r => String(r.created_at || '') <= s.freeze_time);
    } else {
      mode = 'full'; note = '';
    }
  } else {
    rows = allRows.filter(r => !r.vp);
    if (mode === 'frozen') {
      rows = rows.filter(r => String(r.created_at || '') <= s.freeze_time);
      for (const r of allRows) if (String(r.created_at || '') > s.freeze_time && !r.vp) pending.add(`${r.uid}:${r.problem_id}`);
    }
    if (intOr(ct.flexible)) {
      // 灵活参赛：计时起点为选手参加（报名）时刻，只统计个人截止前的提交。
      for (const sr of db.prepare('SELECT uid,created_at FROM contest_signups WHERE contest_id=?').all(ct.id)) {
        starts[sr.uid] = sr.created_at;
      }
      const flexMs = contestFlexibleMinutes(ct) * 60000;
      const endMs = parseDt(ct.end_time)?.getTime() || 0;
      rows = rows.filter(r => {
        const st = parseDt(starts[r.uid]);
        if (!st) return false;
        const deadlineMs = endMs ? Math.min(st.getTime() + flexMs, endMs) : st.getTime() + flexMs;
        const sub = parseDt(r.created_at);
        return !sub || sub.getTime() <= deadlineMs;
      });
    }
  }
  const hackDelta = {};
  if (!vpMode) for (const h of db.prepare("SELECT hacker_uid,delta FROM hacks WHERE contest_id=? AND verdict IN ('success','fail')").all(ct.id)) {
    hackDelta[h.hacker_uid] = (hackDelta[h.hacker_uid] || 0) + (Number(h.delta) || 0);
  }
  const byUser = {}; const names = {};
  for (const r of allRows) names[r.uid] = names[r.uid] || r.username;
  for (const u of db.prepare('SELECT uid,username FROM users').all()) names[u.uid] = names[u.uid] || u.username;
  for (const r of rows) {
    const pid = String(r.problem_id);
    if (!(pid in s.scores) || r.hacked) continue;
    byUser[r.uid] = byUser[r.uid] || {};
    (byUser[r.uid][pid] = byUser[r.uid][pid] || []).push(r);
  }
  // Cheaters marked -1 by the contest management group: forced last place.
  const cheatUids = vpMode ? new Set() : contestCheatUids(ct.id);
  const uids = new Set([...Object.keys(byUser), ...Object.keys(hackDelta), ...cheatUids]);
  const out = [];
  for (const uid of uids) {
    if (cheatUids.has(Number(uid))) {
      out.push({ uid: Number(uid), username: names[uid] || `UID ${uid}`, cells: {}, total: -1, solved: 0, penalty: 0, hack: 0, rank: 0, cheat: true, _key: null });
      continue;
    }
    const cells = {}; let total = 0, solved = 0, penalty = 0;
    const t0 = starts[uid] || s.start_time;
    for (const pid of s.pids) {
      const subs = byUser[uid]?.[pid] || []; const full = s.scores[pid]; const n = subs.length;
      const acSubs = subs.filter(r => r.status === 'AC');
      const wrongAll = subs.filter(r => !['AC', 'CE'].includes(r.status)).length;
      const cell = { score: 0, text: '—', cls: 'cell-none', tries: n, solved: false, pending: pending.has(`${uid}:${pid}`) };
      if (s.rule === 'icpc') {
        let firstAc = null, wrong = 0;
        for (const r of subs) { if (r.status === 'AC') { firstAc = r; break; } if (r.status !== 'CE') wrong++; }
        if (firstAc) {
          const rel = minutesBetween(t0, firstAc.created_at);
          penalty += rel + s.penalty_min * wrong; solved++;
          Object.assign(cell, { score: 1, text: '+' + (wrong || ''), cls: 'cell-ac', solved: true });
        } else if (n) Object.assign(cell, { text: '-' + n, cls: 'cell-wa' });
      } else if (s.rule === 'oi') {
        if (n) { const v = effectiveScore(subs[n - 1], full); total += v; Object.assign(cell, { score: v, text: String(v), cls: v >= full ? 'cell-ac' : v > 0 ? 'cell-part' : 'cell-wa' }); }
      } else if (s.rule === 'ioi_strict') {
        const v = strictBest(subs, full); total += v;
        Object.assign(cell, { score: v, text: String(v), cls: v >= full ? 'cell-ac' : v > 0 ? 'cell-part' : n ? 'cell-wa' : 'cell-none' });
      } else if (s.rule === 'leduo') {
        let best = 0;
        subs.forEach((r, k) => { const v = effectiveScore(r, full); const f = Math.max(Math.pow(s.leduo_decay, k), s.leduo_floor); best = Math.max(best, Math.round(v * f)); });
        total += best;
        Object.assign(cell, { score: best, text: String(best), cls: best >= full ? 'cell-ac' : best > 0 ? 'cell-part' : n ? 'cell-wa' : 'cell-none' });
      } else if (s.rule === 'atcoder') {
        const best = subs.reduce((m, r) => Math.max(m, effectiveScore(r, full)), 0); total += best;
        Object.assign(cell, { score: best, text: String(best), cls: best >= full ? 'cell-ac' : best > 0 ? 'cell-part' : n ? 'cell-wa' : 'cell-none' });
        if (acSubs.length) penalty = Math.max(penalty, minutesBetween(t0, acSubs[acSubs.length - 1].created_at) + s.penalty_min * wrongAll);
      } else if (s.rule === 'codeforces') {
        if (acSubs.length) {
          const rel = minutesBetween(t0, acSubs[acSubs.length - 1].created_at);
          const raw = full - s.cf_submit_penalty * wrongAll - full * rel / s.cf_time_penalty;
          const v = Math.min(full, Math.max(Math.round(s.cf_min_ratio * full), Math.ceil(raw)));
          total += v; penalty = Math.max(penalty, rel);
          Object.assign(cell, { score: v, text: String(v), cls: v >= full ? 'cell-ac' : 'cell-part' });
        } else if (n) Object.assign(cell, { text: '-' + n, cls: 'cell-wa' });
      } else {
        const best = subs.reduce((m, r) => Math.max(m, effectiveScore(r, full)), 0); total += best;
        Object.assign(cell, { score: best, text: String(best), cls: best >= full ? 'cell-ac' : best > 0 ? 'cell-part' : n ? 'cell-wa' : 'cell-none' });
      }
      cells[pid] = cell;
    }
    const hd = hackDelta[uid] || 0;
    let shownTotal, key;
    if (s.rule === 'icpc') { shownTotal = solved; key = [-solved, penalty, -hd]; }
    else { shownTotal = Math.round(total + hd); key = ['atcoder', 'codeforces'].includes(s.rule) ? [-shownTotal, penalty] : [-shownTotal]; }
    out.push({ uid: Number(uid), username: names[uid] || `UID ${uid}`, cells, total: shownTotal, solved, penalty, hack: hd, _key: key });
  }
  // 数值逐项比较，不能用 JSON 字符串字典序（-100 > -200 会倒转名次）；作弊者固定排到最后。
  out.sort((a, b) => {
    if (a.cheat || b.cheat) {
      if (a.cheat && b.cheat) return a.uid - b.uid;
      return a.cheat ? 1 : -1;
    }
    const ka = a._key || [], kb = b._key || [];
    const len = Math.max(ka.length, kb.length);
    for (let i = 0; i < len; i++) {
      const d = (Number(ka[i]) || 0) - (Number(kb[i]) || 0);
      if (d) return d;
    }
    return a.uid - b.uid;
  });
  const sameRankKey = (a, b) => {
    if (a.cheat || b.cheat) return !!(a.cheat && b.cheat);
    const ka = a._key || [], kb = b._key || [];
    if (ka.length !== kb.length) return false;
    return ka.every((v, i) => Number(v) === Number(kb[i]));
  };
  let prev = null, rank = 0;
  for (let i = 0; i < out.length; i++) {
    const cur = out[i];
    if (!prev || !sameRankKey(prev, cur)) { rank = i + 1; prev = cur; }
    cur.rank = rank;
  }
  for (const row of out) delete row._key;
  if (hidden) return { rule: s.rule, pids: s.pids, letters: Object.fromEntries(s.pids.map((p, i) => [p, i < 26 ? String.fromCharCode(65 + i) : String(i + 1)])), scores: s.scores, rows: [], mode, hidden, note, frozen: false, phase: contestPhase(ct, now), settings: s, hack_enabled: s.hack_enabled };
  return { rule: s.rule, pids: s.pids, letters: Object.fromEntries(s.pids.map((p, i) => [p, i < 26 ? String.fromCharCode(65 + i) : String(i + 1)])), scores: s.scores, rows: out, mode, hidden, note, frozen: mode === 'frozen', phase: contestPhase(ct, now), settings: s, hack_enabled: s.hack_enabled };
}

// 比赛列表排序：进行中最前（结束早的在前）、待开始居中（开始早的在前）、已结束最后（结束晚的在前）。
const CONTEST_PHASE_ORDER = { running: 0, before: 1, ended: 2 };
function contestSortTime(ct, field) {
  const d = parseDt(ct[field]);
  return d ? d.getTime() : 0;
}
export function sortContestsForList(rows, now = nowStr()) {
  const phaseOf = new Map(rows.map(c => [c, contestPhase(c, now)]));
  return rows.slice().sort((a, b) => {
    const pa = phaseOf.get(a), pb = phaseOf.get(b);
    const oa = CONTEST_PHASE_ORDER[pa] ?? 3, ob = CONTEST_PHASE_ORDER[pb] ?? 3;
    if (oa !== ob) return oa - ob;
    if (pa === 'running') {
      const d = contestSortTime(a, 'end_time') - contestSortTime(b, 'end_time');
      if (d) return d;
    } else if (pa === 'before') {
      const d = contestSortTime(a, 'start_time') - contestSortTime(b, 'start_time');
      if (d) return d;
    } else if (pa === 'ended') {
      const d = contestSortTime(b, 'end_time') - contestSortTime(a, 'end_time');
      if (d) return d;
    }
    return intOr(b.id) - intOr(a.id);
  });
}

export function listContests(user, { page = 1, size = 20, publicOnly = false, domain = '' } = {}) {
  const p = Math.max(1, Math.floor(intOr(page, 1))); const s = Math.min(100, Math.max(1, intOr(size, 20)));
  let rows = db.prepare(`SELECT c.*, u.username AS owner_name, st.name AS source_team_name
    FROM contests c LEFT JOIN users u ON u.uid=c.owner_uid
    LEFT JOIN teams st ON st.id=c.source_team_id
    ORDER BY c.start_time DESC,c.id DESC`).all();
  // 首页预览等场景只返回公开比赛，即使请求者拥有比赛管理权限也不展示非公开比赛。
  if (publicOnly) rows = rows.filter(c => contestIsPublic(c));
  else if (!canPublishContest(user)) rows = rows.filter(c => contestIsPublic(c) || (user && Number(c.owner_uid) === Number(user.uid)));
  // 管理列表可按可见性域筛选（全部 / 公开 / 仅链接 / 隐藏），仅比赛管理员生效。
  const wantDomain = String(domain || '');
  if (!publicOnly && canPublishContest(user) && ['public', 'link', 'private'].includes(wantDomain)) {
    rows = rows.filter(c => (c.domain || 'public') === wantDomain);
  }
  const now = nowStr();
  rows = sortContestsForList(rows, now);
  return { total: rows.length, page: p, size: s, contests: rows.slice((p - 1) * s, p * s).map(c => publicContest({ ...c, phase: contestPhase(c, now) })) };
}

export function getContest(user, cid) {
  const ct = db.prepare(`SELECT c.*, st.name AS source_team_name FROM contests c
    LEFT JOIN teams st ON st.id=c.source_team_id WHERE c.id=?`).get(intOr(cid));
  if (!ct) throw new ValueError('比赛不存在');
  const visible = contestIsPublic(ct) || isContestManagerView(user, ct);
  if (!visible) throw new ValueError('比赛不可见');
  return ct;
}

export function createContest(user, data) {
  const pids = Array.isArray(data.problem_ids) ? data.problem_ids.join(',') : String(data.problem_ids || '').replace(/\s+/g, '');
  const createdAt = nowStr();
  // 创建时比赛开始时间不得早于创建时间（即不得创建已开始/已结束的比赛）。
  const [start, end] = validateContestTime(data.start_time, data.end_time, createdAt);
  assertNoSensitive(user, data.title || '', data.description || '');
  // 只有拥有比赛管理权限的管理员可以直接创建公开比赛；普通用户创建的比赛默认未公开，需申请并通过公开审核。
  const canPublish = canPublishContest(user);
  const domain = canPublish ? normalizeContestDomain(data.domain) : 'private';
  const audited = canPublish && domain === 'public';
  const auditStatus = audited ? 'approved' : '';
  const rated = data.rated ? 1 : 0;
  const guzhiCounted = data.guzhi_counted ? 1 : 0;
  const sourceTeamId = resolveSourceTeam(user, data.source_team_id, 0);
  if (sourceTeamId > 0 && (rated || guzhiCounted)) {
    throw new ValueError('团队比赛不能计入 Rating 或咕值');
  }
  if ((rated || guzhiCounted) && !contestIsPublic({ domain, audit_status: auditStatus })) {
    throw new ValueError('只有公开比赛可以计入 Rating 或咕值，请等待比赛通过公开审核后再开启');
  }
  const inviteOnly = data.invite_only ? 1 : 0;
  const flexible = data.flexible ? 1 : 0;
  let flexibleMinutes = 0;
  if (flexible) {
    const check = validateFlexibleMinutes(start, end, data.flexible_minutes);
    if (!check.ok) throw new ValueError(check.message);
    flexibleMinutes = check.minutes;
  }
  // Invite-only / flexible contests always require signup (participation); invite-only gets a 4-letter code up front.
  const requireSignup = inviteOnly || flexible || (data.require_signup ? 1 : 0);
  const inviteCode = inviteOnly ? genInviteCode() : '';
  const info = db.prepare(`INSERT INTO contests(owner_uid,title,description,start_time,end_time,problem_ids,created_at,domain,rule,problem_scores,freeze_time,penalty_min,rated,guzhi_counted,hack_enabled,hack_success_score,hack_fail_penalty,invite_only,invite_code,require_signup,allowed_langs,flexible,flexible_minutes,audit_status,audit_uid,audit_note,audited_at,source_team_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    user.uid, String(data.title || '').trim().slice(0, 200), String(data.description || ''), start, end, pids, createdAt,
    domain, normalizeRule(data.rule),
    String(data.problem_scores || ''), normalizeTime(data.freeze_time || ''), intOr(data.penalty_min, 20),
    rated, guzhiCounted, data.hack_enabled ? 1 : 0, intOr(data.hack_success_score, 100), intOr(data.hack_fail_penalty, 50),
    inviteOnly, inviteCode, requireSignup, normalizeAllowedLangs(data.allowed_langs).join(','), flexible, flexibleMinutes,
    auditStatus, audited ? intOr(user.uid) : 0, '', audited ? nowStr() : '', sourceTeamId);
  const cid = Number(info.lastInsertRowid);
  reconcileContestProblemDomains(splitPidList(pids));
  return cid;
}

export function updateContest(user, cid, patch) {
  const ct = getContest(user, cid);
  const oldPids = contestPids(ct);
  const canPublish = canPublishContest(user);
  const manager = canPublish || Number(user.uid) === Number(ct.owner_uid) || (ct.source_team_id && canManageTeam(ct.source_team_id, user));
  if (!manager) throw new ValueError('只有出题人或比赛管理员可以修改');
  assertNoSensitive(user, patch.title, patch.description);
  // 时长限制对所有比赛、所有修改者生效。
  const startFinal = patch.start_time !== undefined ? normalizeTime(patch.start_time) : ct.start_time;
  const endFinal = patch.end_time !== undefined ? normalizeTime(patch.end_time) : ct.end_time;
  const [checkedStart, checkedEnd] = validateContestTime(startFinal, endFinal);
  // 开始时间不得改动到比赛创建时间之前；历史数据中原有的早于创建时间的开始时间保留原值仍可编辑其他字段。
  const origStart = normalizeTime(ct.start_time);
  if (String(checkedStart).slice(0, 16) !== String(origStart).slice(0, 16)) {
    validateContestTime(checkedStart, checkedEnd, ct.created_at);
  }
  // 可见性与公开审核：只有比赛管理员可以直接修改；普通举办者修改比赛不会改变/重置公开审核状态。
  let finalDomain = normalizeContestDomain(ct.domain);
  let finalAudit = String(ct.audit_status || '');
  const sets = [], vals = [];
  let finalSourceTeamId = intOr(ct.source_team_id);
  if (patch.source_team_id !== undefined) {
    finalSourceTeamId = resolveSourceTeam(user, patch.source_team_id, ct.source_team_id);
    sets.push('source_team_id=?'); vals.push(finalSourceTeamId);
  }
  if (canPublish && patch.domain !== undefined) {
    const nextDomain = normalizeContestDomain(patch.domain);
    if (nextDomain !== finalDomain) {
      finalDomain = nextDomain;
      sets.push('domain=?'); vals.push(finalDomain);
    }
    if (nextDomain === 'public' && finalAudit !== 'approved') {
      finalAudit = 'approved';
      sets.push('audit_status=?'); vals.push('approved');
      sets.push('audit_uid=?'); vals.push(intOr(user.uid));
      sets.push('audit_note=?'); vals.push('');
      sets.push('audited_at=?'); vals.push(nowStr());
    }
  }
  const fields = ['title', 'description', 'start_time', 'end_time', 'problem_ids', 'rule', 'problem_scores', 'rated', 'guzhi_counted', 'freeze_time', 'penalty_min', 'hack_enabled', 'hack_success_score', 'hack_fail_penalty', 'judge_paused', 'hack_open', 'invite_only', 'require_signup', 'allowed_langs'];
  for (const k of fields) if (patch[k] !== undefined) {
    sets.push(`${k}=?`);
    vals.push(['start_time', 'end_time', 'freeze_time'].includes(k)
      ? (k === 'start_time' ? checkedStart : k === 'end_time' ? checkedEnd : normalizeTime(patch[k]))
      : ['penalty_min', 'hack_success_score', 'hack_fail_penalty'].includes(k) ? intOr(patch[k])
        : ['rated', 'guzhi_counted', 'hack_enabled', 'judge_paused', 'hack_open', 'invite_only', 'require_signup'].includes(k) ? (patch[k] ? 1 : 0)
          : k === 'rule' ? normalizeRule(patch[k]) : k === 'allowed_langs' ? normalizeAllowedLangs(patch[k]).join(',')
            : Array.isArray(patch[k]) ? patch[k].join(',') : String(patch[k]));
  }
  const finalRated = patch.rated !== undefined ? (patch.rated ? 1 : 0) : intOr(ct.rated);
  const finalGuzhi = patch.guzhi_counted !== undefined ? (patch.guzhi_counted ? 1 : 0) : intOr(ct.guzhi_counted);
  // 团队比赛（source_team_id > 0）永久不能计入 Rating / 咕值，即使之后通过公开审核也不例外。
  if (finalSourceTeamId > 0 && (finalRated || finalGuzhi)) {
    throw new ValueError('团队比赛不能计入 Rating 或咕值');
  }
  if ((finalRated || finalGuzhi) && !contestIsPublic({ domain: finalDomain, audit_status: finalAudit })) {
    throw new ValueError('只有公开比赛可以计入 Rating 或咕值，请先取消勾选或申请公开审核');
  }
  // 灵活参赛：按最终的时间与开关校验限定时长；开启时强制要求参加（与赛制独立）。
  const flexFinal = patch.flexible !== undefined ? (patch.flexible ? 1 : 0) : intOr(ct.flexible);
  const flexMinutesRaw = patch.flexible_minutes !== undefined ? patch.flexible_minutes : ct.flexible_minutes;
  let flexMinutesFinal = 0;
  if (flexFinal) {
    const check = validateFlexibleMinutes(checkedStart, checkedEnd, flexMinutesRaw);
    if (!check.ok) throw new ValueError(check.message);
    flexMinutesFinal = check.minutes;
  }
  if (patch.flexible !== undefined || patch.flexible_minutes !== undefined) {
    sets.push('flexible=?'); vals.push(flexFinal);
    sets.push('flexible_minutes=?'); vals.push(flexFinal ? flexMinutesFinal : 0);
  }
  if (flexFinal && !sets.includes('require_signup=?')) {
    sets.push('require_signup=?'); vals.push(1);
  }
  // Turning on invite-only implies signup is required and guarantees a code exists.
  if (patch.invite_only) {
    if (!sets.includes('require_signup=?')) { sets.push('require_signup=?'); vals.push(1); }
    if (!sets.includes('invite_code=?')) { sets.push('invite_code=?'); vals.push(ensureInviteCode(cid)); }
  }
  if (sets.length) db.prepare(`UPDATE contests SET ${sets.join(',')} WHERE id=?`).run(...vals, cid);
  if (patch.problem_ids !== undefined) {
    const saved = db.prepare('SELECT problem_ids FROM contests WHERE id=?').get(cid);
    reconcileContestProblemDomains([...oldPids, ...splitPidList(saved?.problem_ids)]);
  }
  // 任何比赛设置/赛题变更都可能影响已结算的咕值结果；清空缓存，待下次咕值计算或强制重算时重新结算。
  if (sets.length) {
    try {
      db.prepare('DELETE FROM contest_guzhi_results WHERE contest_id=?').run(cid);
      db.prepare("UPDATE contests SET guzhi_settled_at='' WHERE id=?").run(cid);
    } catch { /* ignore */ }
  }
  return true;
}

export function deleteContest(user, cid) {
  const ct = getContest(user, cid);
  if (!(canPublishContest(user) || Number(user.uid) === Number(ct.owner_uid) || (ct.source_team_id && canManageTeam(ct.source_team_id, user)))) throw new ValueError('没有权限');
  const oldPids = contestPids(ct);
  db.prepare('DELETE FROM contest_guzhi_results WHERE contest_id=?').run(cid);
  db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  reconcileContestProblemDomains(oldPids);
  return true;
}

export function activeVp(cid, uid) {
  const r = db.prepare("SELECT * FROM vp_sessions WHERE contest_id=? AND uid=? AND status='running' ORDER BY id DESC LIMIT 1").get(cid, uid);
  return r || null;
}

export function startVp(ct, user) {
  if (activeVp(ct.id, user.uid)) throw new ValueError('你已有进行中的 VP');
  const st = nowStr();
  const end = new Date(Date.now() + (parseDt(ct.end_time) - parseDt(ct.start_time))).toISOString().slice(0, 19).replace('T', ' ');
  const info = db.prepare('INSERT INTO vp_sessions(contest_id,uid,username,start_at,end_at,status,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(ct.id, user.uid, user.username, st, end, 'running', st);
  return Number(info.lastInsertRowid);
}

export function stopVp(cid, uid) { db.prepare("UPDATE vp_sessions SET status='stopped' WHERE contest_id=? AND uid=? AND status='running'").run(cid, uid); return true; }

export function ratingTitle(r) {
  if (r >= 3000) return '传奇';
  if (r >= 2400) return 'Grandmaster';
  if (r >= 2100) return 'Master';
  if (r >= 1800) return 'Candidate Master';
  if (r >= 1500) return 'Expert';
  if (r >= 1200) return 'Apprentice';
  return 'Newbie';
}

export function ratingColor(r) {
  if (r >= 3000) return '#ff0000';
  if (r >= 2400) return '#ff2a2a';
  if (r >= 2100) return '#aa33ff';
  if (r >= 1800) return '#7700ff';
  if (r >= 1500) return '#0088ff';
  if (r >= 1200) return '#00aaff';
  return '#808080';
}

export function ratingRanking(limit = 100) {
  return db.prepare('SELECT uid,username,nickname,rating,rating_max FROM users WHERE uid<>1 ORDER BY rating DESC LIMIT ?').all(limit)
    .map((u, i) => ({ ...u, rank: i + 1, title: ratingTitle(u.rating), color: ratingColor(u.rating) }));
}

export function calcRating(ct) {
  if (!contestIsPublic(ct)) return 0;
  const s = contestSettings(ct);
  if (!s.rated || s.rating_done) return 0;
  const board = standings(ct, null, { forceFull: true });
  const users = board.rows.map(r => ({ ...r, old: Number(userRow(r.uid)?.rating || 1500) }));
  if (users.length < 2) return 0;
  const n = users.length;
  users.forEach((u, i) => {
    const seed = Math.pow(2, u.old / 400);
    let sum = 0;
    users.forEach((v, j) => { if (i !== j) sum += 1 / (1 + Math.pow(2, v.old / 400) / seed); });
    const expected = sum / Math.max(1, n - 1);
    const actual = (n - i) / n;
    const delta = Math.round(40 * (actual - expected));
    const nr = Math.max(100, u.old + delta);
    db.prepare('UPDATE users SET rating=?,rating_max=MAX(rating_max,?) WHERE uid=?').run(nr, nr, u.uid);
    db.prepare('INSERT INTO rating_history(uid,username,contest_id,contest_title,rank,old_rating,new_rating,delta,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(u.uid, u.username, ct.id, ct.title, u.rank, u.old, nr, nr - u.old, nowStr());
  });
  db.prepare('UPDATE contests SET rating_done=1 WHERE id=?').run(ct.id);
  return n;
}

// ---------- 计入咕值的比赛结算 ----------
// 只有勾选「计入咕值」且已结束的比赛才影响咕值-比赛情况项；结算结果缓存到 contest_guzhi_results，
// 单场得分同时考虑「得分/满分比例」与「名次百分位」。
export function settleContestGuzhi(ct) {
  if (!ct || !Number(ct.guzhi_counted)) return 0;
  if (!contestIsPublic(ct)) return 0;
  if (contestPhase(ct) !== 'ended') return 0;
  const s = contestSettings(ct);
  const board = standings(ct, null, { forceFull: true });
  const pids = s.pids || [];
  const maxTotal = s.rule === 'icpc'
    ? pids.length
    : pids.reduce((a, pid) => a + Math.max(0, Number(s.scores[pid]) || 0), 0);
  const rows = (board.rows || []).filter(r => !r.cheat);
  const endedAt = normalizeTime(ct.end_time) || nowStr();
  db.transaction(() => {
    db.prepare('DELETE FROM contest_guzhi_results WHERE contest_id=?').run(ct.id);
    const ins = db.prepare(`INSERT INTO contest_guzhi_results(contest_id,uid,rank,score,total,participants,created_at)
      VALUES(?,?,?,?,?,?,?)`);
    for (const r of rows) {
      ins.run(ct.id, intOr(r.uid), intOr(r.rank), Math.max(0, Number(r.total) || 0), maxTotal, rows.length, endedAt);
    }
    db.prepare('UPDATE contests SET guzhi_settled_at=? WHERE id=?').run(nowStr(), ct.id);
  })();
  return rows.length;
}

const GUZHI_SETTLE_TTL_MS = 30 * 60 * 1000;
export function settleEndedGuzhiContests({ force = false } = {}) {
  const rows = db.prepare(`SELECT * FROM contests WHERE guzhi_counted=1 AND end_time<=?
    AND COALESCE(domain,'public')='public' AND COALESCE(audit_status,'')='approved' ORDER BY id`).all(nowStr());
  let settled = 0;
  for (const ct of rows) {
    if (!force && ct.guzhi_settled_at) {
      const ts = parseDt(ct.guzhi_settled_at)?.getTime() || 0;
      if (ts && Date.now() - ts < GUZHI_SETTLE_TTL_MS) continue;
    }
    try { settleContestGuzhi(ct); settled++; } catch { /* 单场结算失败不影响其余比赛 */ }
  }
  return settled;
}

export function autoSettleRatings() {
  const rows = db.prepare(`SELECT * FROM contests WHERE rated=1 AND rating_done=0 AND end_time<=?
    AND COALESCE(domain,'public')='public' AND COALESCE(audit_status,'')='approved'`).all(nowStr());
  let n = 0;
  for (const ct of rows) n += calcRating(ct);
  return n;
}
