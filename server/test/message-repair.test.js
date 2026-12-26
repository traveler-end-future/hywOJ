import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import {
  repairPrivateConversations, conversations, messagesWith,
} from '../src/core/messages.js';

test('repairPrivateConversations restores orphaned messages and merges invalid-participant rows', t => {
  initDb();
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const insUser = db.prepare('INSERT INTO users(username,salt,password_hash) VALUES(?,?,?)');
  const a = Number(insUser.run(`pm_repair_a_${stamp}`, 'x', 'x').lastInsertRowid);
  const b = Number(insUser.run(`pm_repair_b_${stamp}`, 'x', 'x').lastInsertRowid);
  const c = Number(insUser.run(`pm_repair_c_${stamp}`, 'x', 'x').lastInsertRowid);
  const orphanCid = 900000000 + Math.floor(Math.random() * 1000000);
  let badId = 0;
  let goodId = 0;
  t.after(() => {
    db.prepare('DELETE FROM private_messages WHERE sender_uid IN (?,?,?) OR receiver_uid IN (?,?,?)').run(a, b, c, a, b, c);
    db.prepare('DELETE FROM private_conversations WHERE user_a IN (?,?,?) OR user_b IN (?,?,?)').run(a, b, c, a, b, c);
    db.prepare('DELETE FROM users WHERE uid IN (?,?,?)').run(a, b, c);
  });

  // 1) 会话行完全丢失：消息仍在但 conversation_id 找不到会话。
  const insMsg = db.prepare('INSERT INTO private_messages(conversation_id,sender_uid,receiver_uid,content,is_read,created_at) VALUES(?,?,?,?,0,?)');
  insMsg.run(orphanCid, b, a, 'orphan history', '2026-01-01 08:00:00');

  // 2) 会话行参与者为负数（历史前移残留），同时该用户对已有正常会话：应合并过去。
  goodId = Number(db.prepare('INSERT INTO private_conversations(user_a,user_b,created_at,updated_at,last_message,last_sender_uid) VALUES(?,?,?,?,?,?)')
    .run(a, c, '2026-01-02 10:00:00', '2026-01-02 10:00:00', 'good latest', a).lastInsertRowid);
  badId = Number(db.prepare('INSERT INTO private_conversations(user_a,user_b,created_at,updated_at,last_message,last_sender_uid) VALUES(?,?,?,?,?,?)')
    .run(a, -c, '2026-01-01 09:00:00', '2026-01-01 09:00:00', 'bad old', c).lastInsertRowid);
  insMsg.run(badId, c, a, 'bad old', '2026-01-01 09:00:00');
  insMsg.run(goodId, a, c, 'good latest', '2026-01-02 10:00:00');

  const res = repairPrivateConversations();
  assert.ok(res.repaired >= 2, `expected >=2 repaired messages, got ${res.repaired}`);

  const aConvs = conversations(a);
  assert.ok(aConvs.some(cv => Number(cv.peer_uid) === b), 'orphan conversation must be recreated and listed');
  assert.ok(aConvs.some(cv => Number(cv.peer_uid) === c), 'merged conversation must be listed');

  const withB = messagesWith(a, b);
  assert.equal(withB.total, 1);
  assert.equal(withB.messages[0].content, 'orphan history');

  const withC = messagesWith(a, c);
  assert.equal(withC.total, 2, 'both old invalid-row message and valid message must be visible');
  assert.deepEqual(withC.messages.map(m => m.content), ['bad old', 'good latest']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM private_conversations WHERE id=?').get(badId).n, 0, 'invalid conversation row should be removed after moving messages');
  assert.equal(db.prepare('SELECT created_at FROM private_conversations WHERE id=?').get(goodId).created_at, '2026-01-01 09:00:00', 'merged conversation should retain the earliest timestamp');
});
