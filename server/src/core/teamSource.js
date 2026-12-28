import { db } from '../db.js';
import { intOr, ValueError } from '../util.js';
import { hasPerm, isSuperUser } from '../auth.js';

// 团队来源：资源（题目/比赛/题单）可标注来源团队，用于展示与团队管理权限。
export function teamRoleOf(teamId, uid) {
  const tid = intOr(teamId), u = intOr(uid);
  if (tid <= 0 || u <= 0) return '';
  const t = db.prepare('SELECT owner_uid FROM teams WHERE id=?').get(tid);
  if (!t) return '';
  if (Number(t.owner_uid) === u) return 'owner';
  const m = db.prepare('SELECT role FROM team_members WHERE team_id=? AND uid=?').get(tid, u);
  return m ? String(m.role || 'member') : '';
}

export function canManageTeam(teamId, user) {
  const tid = intOr(teamId);
  if (tid <= 0 || !user) return false;
  if (isSuperUser(user)) return true;
  const role = teamRoleOf(tid, user.uid);
  return role === 'owner' || role === 'admin';
}

export function isTeamMember(teamId, user) {
  const tid = intOr(teamId);
  if (tid <= 0 || !user) return false;
  if (isSuperUser(user)) return true;
  return !!teamRoleOf(tid, user.uid);
}

// 可选作来源的团队：普通用户仅限自己加入/拥有的团队；超管返回全部。
// anyIfPerm 传入资源权限位（如 'problem'）时，拥有该权限的管理员也可选择全部团队。
export function listManageableTeams(user, { anyIfPerm = '' } = {}) {
  if (!user) return [];
  const uid = intOr(user.uid);
  if (uid <= 0) return [];
  if (isSuperUser(user) || (anyIfPerm && hasPerm(user, anyIfPerm))) {
    return db.prepare('SELECT id,name FROM teams ORDER BY id').all();
  }
  return db.prepare(`SELECT DISTINCT t.id, t.name FROM teams t
    LEFT JOIN team_members m ON m.team_id=t.id AND m.uid=?
    WHERE t.owner_uid=? OR m.role IS NOT NULL
    ORDER BY t.id`).all(uid, uid);
}

// 普通用户的团队名列表，用于错误提示（“可选出题人加入的团队”）。
function teamNamesOfUser(uid) {
  const u = intOr(uid);
  if (u <= 0) return [];
  return db.prepare(`SELECT DISTINCT t.name FROM teams t
    LEFT JOIN team_members m ON m.team_id=t.id AND m.uid=?
    WHERE t.owner_uid=? OR m.role IS NOT NULL
    ORDER BY t.id`).all(u, u).map(t => t.name);
}

// 校验来源团队：0 表示清除；已有来源保持原值不受影响。
// 默认（不传 opts）只能选择操作者自己所属的团队。
// opts.perm / opts.ownerUid：资源（如题目）场景下按出题人限制——
//   出题人为普通用户（无对应资源管理权限）时，来源团队必须是出题人自己加入的团队（管理员编辑同样受限）；
//   出题人为管理员时，管理员可选择任意团队，其他协助编辑者仍须属于所选团队。
export function resolveSourceTeam(user, value, currentId = 0, opts = {}) {
  if (value === undefined || value === null || value === '') return intOr(currentId);
  const tid = intOr(value);
  if (tid <= 0) return 0;
  const team = db.prepare('SELECT id,name FROM teams WHERE id=?').get(tid);
  if (!team) throw new ValueError('来源团队不存在');
  const cur = intOr(currentId);
  if (tid === cur) return tid;
  const perm = String(opts.perm || '');
  if (!perm) {
    if (!isTeamMember(tid, user)) throw new ValueError('只能选择自己所在的团队作为来源');
    return tid;
  }
  const ownerUid = intOr(opts.ownerUid) || intOr(user?.uid);
  const owner = db.prepare('SELECT * FROM users WHERE uid=?').get(ownerUid) || { uid: ownerUid, perm_mask: 0 };
  const ownerIsAdmin = isSuperUser(owner) || hasPerm(owner, perm);
  const actorIsAdmin = isSuperUser(user) || hasPerm(user, perm);
  if (!ownerIsAdmin) {
    // 普通用户创建的资源：来源团队只可以是出题人自己加入的团队，无论操作者是谁（包括管理员）。
    if (!isTeamMember(tid, owner)) {
      const names = teamNamesOfUser(ownerUid);
      throw new ValueError(`普通用户创建的题目，来源团队只能选择出题人自己加入的团队${names.length ? `（可选：${names.join('、')}）` : '（该出题人尚未加入任何团队）'}`);
    }
    return tid;
  }
  if (actorIsAdmin || isTeamMember(tid, user)) return tid;
  throw new ValueError('只能选择自己所在的团队作为来源');
}

export function sourceTeamName(id) {
  const tid = intOr(id);
  if (tid <= 0) return '';
  return db.prepare('SELECT name FROM teams WHERE id=?').get(tid)?.name || '';
}
