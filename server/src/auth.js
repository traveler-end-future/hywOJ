import { db } from './db.js';
import { randomToken, parseCookies, isLanIp, nowStr as nowLocal } from './util.js';
import { SESSION_COOKIE_MAX_AGE } from './config.js';

export const PERMISSIONS = [
  ['problem', '题目管理'], ['contest', '比赛管理'], ['discuss', '讨论管理'],
  ['ticket', '工单&用户管理'], ['solution', '题解审核'], ['rejudge', '重测管理'],
  ['submit', '提交管理'], ['backup', '备份权限'], ['grant', '分配权限'],
];
export const SUPER_ONLY_PERMS = ['backup', 'grant'];

export function userRow(uid) {
  const n = Number(uid) || 0;
  if (n <= 0) return null;
  return db.prepare('SELECT * FROM users WHERE uid=?').get(n) || null;
}

export function getUserByName(name) {
  return db.prepare('SELECT * FROM users WHERE username=?').get(String(name || '')) || null;
}

export function hasPerm(user, perm) {
  if (!user) return false;
  if (user.is_admin || Number(user.uid) === 1) return true;
  if (perm === 'user') return !!(user.perm_ticket || user.perm_user);
  if (perm === 'rejudge') {
    if (user.is_senior && (user.perm_problem || user.perm_contest || user.perm_rejudge)) return true;
    return !!user.perm_rejudge;
  }
  return !!user[`perm_${perm}`];
}

export function isSenior(user) { return !!(user && user.is_senior); }

export function hasAnyPerm(user) { return PERMISSIONS.some(([p]) => hasPerm(user, p)); }

export function userLevel(user) {
  if (!user) return 'user';
  if (Number(user.uid) === 1 || user.is_admin) return 'super';
  if (user.is_senior) return 'senior';
  return hasAnyPerm(user) ? 'admin' : 'user';
}

export function permCount(user) {
  if (!user) return 0;
  return PERMISSIONS.filter(([p]) => hasPerm(user, p)).length;
}

export function manageRank(user) {
  if (!user) return [-1, 0];
  const uid = Number(user.uid) || 0;
  if (uid === 1 || user.is_admin) return [99, 9];
  return [permCount(user), user.is_senior ? 1 : 0];
}

export function manageRankOf(uid) {
  const u = userRow(uid);
  return u ? manageRank(u) : null;
}

export function rankGreater(a, b) {
  if (!a || !b) return false;
  if (a[0] !== b[0]) return a[0] > b[0];
  return a[1] > b[1];
}

export function canManage(actor, targetUid) {
  if (!actor) return false;
  const auid = Number(actor.uid) || 0; const tuid = Number(targetUid) || 0;
  if (auid <= 0 || tuid <= 0 || auid === tuid || tuid === 1) return false;
  const tr = manageRankOf(tuid);
  return tr ? rankGreater(manageRank(actor), tr) : false;
}

export function manageGuard(actorUid, targetUid, what = '该用户') {
  const a = Number(actorUid) || 0;
  if (!a || a === 1) return [true, ''];
  const actor = userRow(a);
  if (!actor) return [false, '操作者账号不存在'];
  if (canManage(actor, targetUid)) return [true, ''];
  return [false, `管理链限制：你只能管理比自己级别低的人，无法操作${what}（UID ${targetUid}）`];
}

export function currentUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies.oj_token || '';
  if (!token) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.uid=s.uid WHERE s.token=?`).get(token);
  if (!row) return null;
  const exp = row.expires_at;
  if (exp && new Date(String(exp).replace(' ', 'T')).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token=?').run(token);
    return null;
  }
  return row;
}

export function createSession(uid) {
  const token = randomToken();
  const created = nowLocal();
  const expires = new Date(Date.now() + SESSION_COOKIE_MAX_AGE * 1000);
  const expStr = expires.getFullYear() + '-' + String(expires.getMonth() + 1).padStart(2, '0') + '-' +
    String(expires.getDate()).padStart(2, '0') + ' ' + String(expires.getHours()).padStart(2, '0') + ':' +
    String(expires.getMinutes()).padStart(2, '0') + ':' + String(expires.getSeconds()).padStart(2, '0');
  db.prepare('INSERT INTO sessions(token,uid,created_at,expires_at) VALUES(?,?,?,?)').run(token, uid, created, expStr);
  return token;
}

export function deleteSession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(token);
}

export function cookieHeader(token, clear = false, secure = false) {
  if (clear) return 'oj_token=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; SameSite=Lax';
  return `oj_token=${token}; Max-Age=${SESSION_COOKIE_MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || String(req.headers['x-real-ip'] || '').trim() || req.socket.remoteAddress || '';
}

export function ipBanned(ip) {
  return !!db.prepare('SELECT 1 FROM ip_bans WHERE ip=?').get(String(ip || ''));
}

export function uidBanned(uid) {
  const n = Number(uid) || 0;
  return !!db.prepare('SELECT 1 FROM uid_bans WHERE start_uid<=? AND end_uid>=? LIMIT 1').get(n, n);
}

export function isPrivateIp(ip) {
  const s = String(ip || '').trim().replace(/^::ffff:/, '');
  if (!s) return false;
  if (isLanIp(s)) return true;
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(s) || /^(fd|fe[89ab])/i.test(s);
}

export function notify(uid, kind, title, body = '', link = '', actorUid = 0, actorName = '') {
  const n = Number(uid) || 0;
  if (n <= 0 || (actorUid && Number(actorUid) === n)) return 0;
  const info = db.prepare('INSERT INTO notifications(uid,kind,title,body,link,actor_uid,actor_name,is_read,created_at) VALUES(?,?,?,?,?,?,?,0,?)')
    .run(n, kind, title, body, link, actorUid || 0, actorName || '', nowLocal());
  return Number(info.lastInsertRowid);
}
