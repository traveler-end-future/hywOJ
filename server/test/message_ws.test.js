import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { wsHub } from '../src/ws.js';
import { sendMessage, searchUsersForConversation, openConversationByQuery } from '../src/core/messages.js';

test('sendMessage pushes a message event carrying the recipient unread count', t => {
  initDb();
  const stamp = Date.now();
  // 不要写死 UID：显式插入 980000000 段会把 users 的 AUTOINCREMENT 序列顶到那个值，
  // 污染生产库（测试直接读写真实 data/oj.db），导致之后注册的用户拿到奇怪的 UID。
  const insert = db.prepare('INSERT INTO users(username,salt,password_hash) VALUES(?,?,?)');
  const sender = Number(insert.run(`ws_sender_${stamp}`, 'x', 'x').lastInsertRowid);
  const receiver = Number(insert.run(`ws_receiver_${stamp}`, 'x', 'x').lastInsertRowid);

  const original = wsHub.pushToUser;
  const pushed = [];
  wsHub.pushToUser = (uid, type, data) => { pushed.push({ uid, type, data }); return 1; };
  t.after(() => {
    wsHub.pushToUser = original;
    const ids = db.prepare('SELECT id FROM private_conversations WHERE user_a IN (?,?) AND user_b IN (?,?)').all(sender, receiver, sender, receiver).map(r => r.id);
    for (const id of ids) db.prepare('DELETE FROM private_messages WHERE conversation_id=?').run(id);
    db.prepare('DELETE FROM private_conversations WHERE user_a IN (?,?) AND user_b IN (?,?)').run(sender, receiver, sender, receiver);
    db.prepare('DELETE FROM notifications WHERE uid=?').run(receiver);
    db.prepare('DELETE FROM users WHERE uid IN (?,?)').run(sender, receiver);
  });

  sendMessage(sender, receiver, 'hello over ws');

  const msgEvent = pushed.find(p => p.type === 'message');
  assert.ok(msgEvent, 'a message event must be pushed');
  assert.equal(msgEvent.uid, receiver);
  assert.equal(typeof msgEvent.data.unread, 'number');
  assert.ok(msgEvent.data.unread >= 1);

  // 私信不再写入通知中心：既没有 notification 推送，也没有 notification 行。
  const notifEvent = pushed.find(p => p.type === 'notification');
  assert.equal(notifEvent, undefined, 'private messages must not push a notification event');
  const rows = db.prepare("SELECT COUNT(*) n FROM notifications WHERE uid=? AND kind='message'").get(receiver).n;
  assert.equal(rows, 0, 'private messages must not create notification rows');
});

test('searchUsersForConversation matches nickname and ranks by best match', () => {
  initDb();
  const stamp = Date.now();
  const insert = db.prepare('INSERT INTO users(username,nickname,salt,password_hash) VALUES(?,?,?,?)');
  const self = Number(insert.run(`search_self_${stamp}`, '自己', 'x', 'x').lastInsertRowid);
  const a = Number(insert.run(`alpha_${stamp}`, '小明同学', 'x', 'x').lastInsertRowid);
  const b = Number(insert.run(`beta_${stamp}`, '小红', 'x', 'x').lastInsertRowid);
  const c = Number(insert.run(`gamma_${stamp}`, '不相关', 'x', 'x').lastInsertRowid);
  try {
    // A nickname-only substring matches at least one shared character.
    const byNick = searchUsersForConversation(self, '小明', 10);
    assert.ok(byNick.some(u => u.uid === a), 'nickname 小明同学 must match query 小明');
    assert.ok(!byNick.some(u => u.uid === self), 'self is excluded');
    assert.ok(byNick.length <= 10, 'result capped at 10');

    // Exact nickname ranks above partial matches.
    const exact = Number(insert.run(`exact_${stamp}`, '小明', 'x', 'x').lastInsertRowid);
    const ranked = searchUsersForConversation(self, '小明', 10);
    assert.equal(ranked[0].nickname, '小明', 'exact nickname ranks first');
    db.prepare('DELETE FROM users WHERE uid=?').run(exact);

    // No shared character -> no candidates; empty query -> none.
    assert.equal(searchUsersForConversation(self, '不 related zzqq', 10).filter(u => u.uid === self).length, 0);
    assert.deepEqual(searchUsersForConversation(self, '', 10), []);
    assert.deepEqual(searchUsersForConversation(self, '   ', 10), []);

    // UID query resolves exact uid first.
    assert.equal(searchUsersForConversation(self, String(a), 10)[0].uid, a);
  } finally {
    db.prepare('DELETE FROM users WHERE uid IN (?,?,?,?)').run(self, a, b, c);
  }
});

test('openConversationByQuery resolves an exact nickname', () => {
  initDb();
  const stamp = Date.now();
  const insert = db.prepare('INSERT INTO users(username,nickname,salt,password_hash) VALUES(?,?,?,?)');
  const self = Number(insert.run(`open_self_${stamp}`, '', 'x', 'x').lastInsertRowid);
  const peer = Number(insert.run(`open_peer_${stamp}`, '唯一昵称XYZ' + stamp, 'x', 'x').lastInsertRowid);
  try {
    const res = openConversationByQuery(self, '唯一昵称XYZ' + stamp);
    assert.equal(res.uid, peer, 'exact nickname opens that peer');
    assert.ok(res.conversationId > 0, 'conversation created/reused');
  } finally {
    const ids = db.prepare('SELECT id FROM private_conversations WHERE user_a IN (?,?) AND user_b IN (?,?)').all(self, peer, self, peer).map(r => r.id);
    for (const id of ids) db.prepare('DELETE FROM private_messages WHERE conversation_id=?').run(id);
    db.prepare('DELETE FROM private_conversations WHERE user_a IN (?,?) AND user_b IN (?,?)').run(self, peer, self, peer);
    db.prepare('DELETE FROM users WHERE uid IN (?,?)').run(self, peer);
  }
});
