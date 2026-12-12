import { db } from '../db.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { notify } from '../auth.js';

function normPair(a, b) { return Number(a) < Number(b) ? [Number(a), Number(b)] : [Number(b), Number(a)]; }

export function isBlocked(uid, otherUid) {
  return !!db.prepare('SELECT 1 FROM user_blocks WHERE uid=? AND blocked_uid=?').get(uid, otherUid);
}

export function blockUser(uid, otherUid) {
  const a = intOr(uid); const b = intOr(otherUid);
  if (!a || !b || a === b) throw new ValueError('无效用户');
  if (!db.prepare('SELECT 1 FROM users WHERE uid=?').get(b)) throw new ValueError('用户不存在');
  db.prepare('INSERT OR IGNORE INTO user_blocks(uid,blocked_uid,created_at) VALUES(?,?,?)').run(a, b, nowStr());
  return true;
}

export function unblockUser(uid, otherUid) {
  db.prepare('DELETE FROM user_blocks WHERE uid=? AND blocked_uid=?').run(intOr(uid), intOr(otherUid));
  return true;
}

export function listBlocks(uid) {
  return db.prepare('SELECT b.blocked_uid,u.username,u.nickname FROM user_blocks b LEFT JOIN users u ON u.uid=b.blocked_uid WHERE b.uid=? ORDER BY b.id DESC').all(uid);
}

function ensureConversation(a, b) {
  const [x, y] = normPair(a, b);
  let c = db.prepare('SELECT * FROM private_conversations WHERE user_a=? AND user_b=?').get(x, y);
  if (!c) {
    const info = db.prepare('INSERT INTO private_conversations(user_a,user_b,created_at,updated_at) VALUES(?,?,?,?)').run(x, y, nowStr(), nowStr());
    c = db.prepare('SELECT * FROM private_conversations WHERE id=?').get(info.lastInsertRowid);
  }
  return c;
}

export function sendMessage(fromUid, toUid, content, fromName = '') {
  const a = intOr(fromUid); const b = intOr(toUid);
  const text = String(content || '').trim().slice(0, 10000);
  if (!a || !b || a === b) throw new ValueError('无效收件人');
  if (!db.prepare('SELECT 1 FROM users WHERE uid=?').get(b)) throw new ValueError('用户不存在');
  if (isBlocked(b, a)) throw new ValueError('对方已把你拉黑，消息未发送');
  const c = ensureConversation(a, b);
  const info = db.prepare('INSERT INTO private_messages(conversation_id,sender_uid,receiver_uid,content,is_read,created_at) VALUES(?,?,?,?,0,?)')
    .run(c.id, a, b, text, nowStr());
  db.prepare('UPDATE private_conversations SET last_message=?,last_sender_uid=?,updated_at=? WHERE id=?')
    .run(text.slice(0, 200), a, nowStr(), c.id);
  notify(b, 'message', `私信来自 ${fromName || `UID ${a}`}`, text.slice(0, 200), `/messages/${a}`, a, fromName);
  return Number(info.lastInsertRowid);
}

export function conversations(uid) {
  const rows = db.prepare(`SELECT c.*, CASE WHEN c.user_a=? THEN c.user_b ELSE c.user_a END peer_uid,
    u.username peer_name,u.nickname peer_nick
    FROM private_conversations c JOIN users u ON u.uid=CASE WHEN c.user_a=? THEN c.user_b ELSE c.user_a END
    WHERE c.user_a=? OR c.user_b=? ORDER BY c.updated_at DESC`).all(uid, uid, uid, uid);
  return rows.map(r => ({
    ...r,
    unread: db.prepare('SELECT COUNT(*) n FROM private_messages WHERE conversation_id=? AND receiver_uid=? AND is_read=0').get(r.id, uid).n,
  }));
}

export function messagesWith(uid, peerUid, { page = 1, size = 50 } = {}) {
  const [x, y] = normPair(uid, peerUid);
  const c = db.prepare('SELECT * FROM private_conversations WHERE user_a=? AND user_b=?').get(x, y);
  if (!c) return { total: 0, messages: [] };
  db.prepare('UPDATE private_messages SET is_read=1 WHERE conversation_id=? AND receiver_uid=?').run(c.id, uid);
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(200, Math.max(1, intOr(size, 50)));
  const total = db.prepare('SELECT COUNT(*) n FROM private_messages WHERE conversation_id=?').get(c.id).n;
  const messages = db.prepare('SELECT * FROM private_messages WHERE conversation_id=? ORDER BY id DESC LIMIT ? OFFSET ?').all(c.id, s, (p - 1) * s).reverse();
  return { total, messages };
}

export function unreadCount(uid) {
  return db.prepare('SELECT COUNT(*) n FROM private_messages WHERE receiver_uid=? AND is_read=0').get(uid).n;
}

export function markConversationRead(uid, peerUid) {
  const [x, y] = normPair(uid, peerUid);
  const c = db.prepare('SELECT * FROM private_conversations WHERE user_a=? AND user_b=?').get(x, y);
  if (c) db.prepare('UPDATE private_messages SET is_read=1 WHERE conversation_id=? AND receiver_uid=?').run(c.id, uid);
  return true;
}
