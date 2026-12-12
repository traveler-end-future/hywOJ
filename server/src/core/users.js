import fs from 'node:fs';
import path from 'node:path';
import { db, now } from '../db.js';
import { hashPassword, verifyPassword, nowStr, isLanIp, ValueError, intOr } from '../util.js';
import { USERS_DIR } from '../config.js';
import { userRow, hasPerm, uidBanned, notify, manageGuard, isPrivateIp } from '../auth.js';
import { setting } from '../db.js';

export const USERNAME_RE = /^[A-Za-z0-9_.\-]{2,24}$/;
export const PASSWORD_RE = /^[\x21-\x7e]{6,64}$/;

export function validateUsername(name) {
  const n = String(name || '').trim();
  if (!n) throw new ValueError('用户名不能为空');
  if (!USERNAME_RE.test(n)) throw new ValueError('用户名只能包含英文字母、数字、下划线、短横线与点，长度 2~24 位，不能含中文或特殊字符');
  return n;
}

export function validatePassword(pw) {
  const p = String(pw || '');
  if (!PASSWORD_RE.test(p)) throw new ValueError('密码长度为 6~64 位可打印 ASCII 字符，不能包含空格或中文');
  return p;
}

export function createUserDir(uid, username) {
  const safe = String(username).replace(/[\\/:*?"<>|]/g, '_');
  const dir = path.join(USERS_DIR, `${uid}_${safe}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function registrationOpen() { return setting('registration', '1') !== '0'; }

export function register(username, password, nickname = '', ip = '') {
  if (!registrationOpen()) throw new ValueError('本站已关闭注册');
  const name = validateUsername(username);
  const pw = validatePassword(password);
  if (db.prepare('SELECT 1 FROM users WHERE username=?').get(name)) throw new ValueError('用户名已存在');
  const [salt, hashed] = hashPassword(pw);
  const info = db.prepare('INSERT INTO users(username,nickname,salt,password_hash,last_ip,last_ip_lan,last_login_at) VALUES(?,?,?,?,?,?,?)')
    .run(name, nickname || name, salt, hashed, String(ip || ''), isPrivateIp(ip) ? 1 : 0, nowStr());
  const uid = Number(info.lastInsertRowid);
  if (uid === 1) db.prepare('UPDATE users SET is_admin=1 WHERE uid=1').run();
  else if (uidBanned(uid)) {
    db.prepare("UPDATE users SET is_banned=1,banned_at=?,self_banned=0 WHERE uid=?").run(nowStr(), uid);
    throw new ValueError('注册失败：管理员已封禁该 UID 区间');
  }
  db.prepare('INSERT OR IGNORE INTO uid_reserved(uid) VALUES(?)').run(uid);
  createUserDir(uid, name);
  return uid;
}

export function login(ident, password, ip = '', ua = '') {
  const s = String(ident || '').trim();
  let u = db.prepare('SELECT * FROM users WHERE username=?').get(s);
  if (!u) {
    const m = String(s).toLowerCase().replace(/^u(?:id)?\s*[:#\-]?\s*/, '').replace(/^#/, '');
    if (/^\d+$/.test(m)) u = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(m));
  }
  if (!u || !verifyPassword(password, u.salt, u.password_hash)) throw new ValueError('用户名或密码错误');
  if (u.is_banned) throw new ValueError('账号已被封禁，无法登录');
  db.prepare('UPDATE users SET last_ip=?,last_ip_lan=?,last_login_at=?,last_ua=? WHERE uid=?')
    .run(String(ip || ''), isPrivateIp(ip) ? 1 : 0, nowStr(), String(ua || '').slice(0, 500), u.uid);
  return userRow(u.uid);
}

export function publicUser(u) {
  if (!u) return null;
  return {
    uid: u.uid, username: u.username, nickname: u.nickname || u.username,
    is_admin: !!u.is_admin, is_senior: !!u.is_senior, is_banned: !!u.is_banned,
    is_muted: !!u.is_muted, credit: u.credit ?? 100, is_cheater: !!u.is_cheater,
    rating: u.rating ?? 1500, rating_max: u.rating_max ?? 1500,
    created_at: u.created_at, home_text: u.home_text || '',
    level: Number(u.uid) === 1 || u.is_admin ? 'super' : u.is_senior ? 'senior' : hasPerm(u, 'problem') || hasPerm(u, 'contest') || hasPerm(u, 'discuss') || hasPerm(u, 'ticket') || hasPerm(u, 'solution') || hasPerm(u, 'rejudge') || hasPerm(u, 'submit') || hasPerm(u, 'backup') || hasPerm(u, 'grant') ? 'admin' : 'user',
    perms: Object.fromEntries(['problem', 'contest', 'discuss', 'ticket', 'solution', 'rejudge', 'submit', 'backup', 'grant'].map(p => [p, hasPerm(u, p)])),
  };
}

export function listUsers({ q = '', page = 1, size = 20 } = {}) {
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(200, Math.max(1, intOr(size, 20)));
  const like = `%${String(q || '').trim()}%`;
  const total = db.prepare('SELECT COUNT(*) n FROM users WHERE username LIKE ? OR nickname LIKE ? OR CAST(uid AS TEXT) LIKE ?').get(like, like, like).n;
  const rows = db.prepare('SELECT * FROM users WHERE username LIKE ? OR nickname LIKE ? OR CAST(uid AS TEXT) LIKE ? ORDER BY uid LIMIT ? OFFSET ?')
    .all(like, like, like, s, (p - 1) * s);
  return { total, page: p, size: s, users: rows.map(publicUser) };
}

export function updateProfile(uid, patch) {
  const u = userRow(uid);
  if (!u) throw new ValueError('用户不存在');
  const nickname = String(patch.nickname ?? u.nickname).trim().slice(0, 50);
  const homeText = String(patch.home_text ?? u.home_text ?? '').slice(0, 5000);
  db.prepare('UPDATE users SET nickname=?,home_text=? WHERE uid=?').run(nickname, homeText, uid);
  return publicUser(userRow(uid));
}

export function changePassword(uid, oldPw, newPw) {
  const u = userRow(uid);
  if (!u || !verifyPassword(oldPw, u.salt, u.password_hash)) throw new ValueError('原密码错误');
  const pw = validatePassword(newPw);
  const [salt, hashed] = hashPassword(pw);
  db.prepare('UPDATE users SET salt=?,password_hash=? WHERE uid=?').run(salt, hashed, uid);
  return true;
}

export function banUser(actorUid, uid, on, reason = '') {
  const [ok, msg] = manageGuard(actorUid, uid, '该用户');
  if (!ok) throw new ValueError(msg);
  db.prepare('UPDATE users SET is_banned=?,banned_at=?,self_banned=0 WHERE uid=?').run(on ? 1 : 0, on ? nowStr() : '', intOr(uid));
  if (on) db.prepare('DELETE FROM sessions WHERE uid=?').run(intOr(uid));
  return true;
}

export function muteUser(actorUid, uid, days, reason = '') {
  const [ok, msg] = manageGuard(actorUid, uid, '该用户');
  if (!ok) throw new ValueError(msg);
  const until = days > 0 ? new Date(Date.now() + days * 86400000).toISOString().slice(0, 19).replace('T', ' ') : '';
  db.prepare('UPDATE users SET is_muted=?,muted_at=?,mute_until=?,mute_reason=? WHERE uid=?')
    .run(days ? 1 : 0, days ? nowStr() : '', until, String(reason || '').slice(0, 500), intOr(uid));
  return true;
}

export function punish(actorUid, uid, reason = '') {
  const [ok, msg] = manageGuard(actorUid, uid, '该用户');
  if (!ok) throw new ValueError(msg);
  const u = userRow(uid);
  if (!u) throw new ValueError('用户不存在');
  const before = Number(u.credit || 100);
  const after = Math.max(0, before - 20);
  db.prepare('UPDATE users SET credit=?,is_cheater=1,cheat_reason=?,cheated_at=?,cheat_count=cheat_count+1 WHERE uid=?')
    .run(after, String(reason || '').slice(0, 500), nowStr(), uid);
  db.prepare('INSERT INTO punishments(uid,by_uid,reason,credit_before,credit_after,credit_delta,action,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(uid, actorUid, String(reason || '').slice(0, 500), before, after, after - before, 'punish', nowStr());
  return true;
}

export function revokePunish(actorUid, uid) {
  const [ok, msg] = manageGuard(actorUid, uid, '该用户');
  if (!ok) throw new ValueError(msg);
  const u = userRow(uid);
  if (!u) throw new ValueError('用户不存在');
  const before = Number(u.credit || 100);
  const after = Math.min(100, before + 20);
  db.prepare('UPDATE users SET credit=?,is_cheater=0,cheat_reason="",cheated_at="" WHERE uid=?').run(after, uid);
  db.prepare('INSERT INTO punishments(uid,by_uid,reason,credit_before,credit_after,credit_delta,action,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(uid, actorUid, '撤销处罚', before, after, after - before, 'revoke', nowStr());
  return true;
}

export function isMuted(u) {
  if (!u || !u.is_muted) return false;
  if (!u.mute_until) return true;
  return new Date(String(u.mute_until).replace(' ', 'T')).getTime() > Date.now();
}

export function notifications(uid, { page = 1, size = 30 } = {}) {
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 30)));
  const total = db.prepare('SELECT COUNT(*) n FROM notifications WHERE uid=?').get(uid).n;
  const rows = db.prepare('SELECT * FROM notifications WHERE uid=? ORDER BY id DESC LIMIT ? OFFSET ?').all(uid, s, (p - 1) * s);
  return { total, items: rows };
}

export function markNotificationsRead(uid, id = 0) {
  if (id) db.prepare('UPDATE notifications SET is_read=1 WHERE uid=? AND id=?').run(uid, intOr(id));
  else db.prepare('UPDATE notifications SET is_read=1 WHERE uid=?').run(uid);
  return true;
}

export { notify };
