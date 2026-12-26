import { db } from '../db.js';
import { intOr, ValueError } from '../util.js';
import { isSuperUser } from '../auth.js';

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

// 可选作来源的团队：当前用户所属的团队（超管返回全部）。
export function listManageableTeams(user) {
  if (!user) return [];
  const uid = intOr(user.uid);
  if (uid <= 0) return [];
  if (isSuperUser(user)) return db.prepare('SELECT id,name FROM teams ORDER BY id').all();
  return db.prepare(`SELECT DISTINCT t.id, t.name FROM teams t
    LEFT JOIN team_members m ON m.team_id=t.id AND m.uid=?
    WHERE t.owner_uid=? OR m.role IS NOT NULL
    ORDER BY t.id`).all(uid, uid);
}

// 校验来源团队：0 表示清除；只能选择自己所属的团队（已有来源保持原值不受影响）。
export function resolveSourceTeam(user, value, currentId = 0) {
  if (value === undefined || value === null || value === '') return intOr(currentId);
  const tid = intOr(value);
  if (tid <= 0) return 0;
  const team = db.prepare('SELECT id,name FROM teams WHERE id=?').get(tid);
  if (!team) throw new ValueError('来源团队不存在');
  if (tid !== intOr(currentId) && !isTeamMember(tid, user)) {
    throw new ValueError('只能选择自己所在的团队作为来源');
  }
  return tid;
}

export function sourceTeamName(id) {
  const tid = intOr(id);
  if (tid <= 0) return '';
  return db.prepare('SELECT name FROM teams WHERE id=?').get(tid)?.name || '';
}
