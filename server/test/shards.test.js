import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { userRow, permMask } from '../src/auth.js';
import { PERM_BITS } from '../src/permissions.js';
import {
  issueShard, recordShard, changeUserPerms, getShard, listShards,
  validateReason, normalizeUids, DEFAULT_ADMIN_MASK,
} from '../src/core/shards.js';
import { approvePermTicket } from '../src/core/extra.js';
import { setContestCheat } from '../src/core/contests.js';

initDb();

const tag = `shardtest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdUsers = [];
const createdShards = new Set();
const createdTickets = [];
const createdContests = [];

function makeUser(name, { perm_mask = 0 } = {}) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm_mask, 0);
  const uid = Number(info.lastInsertRowid);
  createdUsers.push(uid);
  return uid;
}

function trackShard(s) {
  if (s?.id) createdShards.add(Number(s.id));
  return s;
}

function trackShardByTitle(title) {
  for (const r of db.prepare('SELECT id FROM shards WHERE title=?').all(title)) createdShards.add(Number(r.id));
}

test.after(() => {
  for (const id of createdShards) {
    db.prepare('DELETE FROM shard_items WHERE shard_id=?').run(id);
    db.prepare('DELETE FROM shards WHERE id=?').run(id);
  }
  for (const tid of createdTickets) {
    db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(tid);
    db.prepare('DELETE FROM tickets WHERE id=?').run(tid);
  }
  for (const cid of createdContests) {
    db.prepare('DELETE FROM contest_cheats WHERE contest_id=?').run(cid);
    db.prepare('DELETE FROM contests WHERE id=?').run(cid);
  }
  for (const uid of createdUsers) {
    for (const table of ['punishments', 'notifications', 'tickets', 'ticket_replies', 'contest_cheats', 'sessions']) {
      try { db.prepare(`DELETE FROM ${table} WHERE uid=?`).run(uid); } catch { /* table may not have uid */ }
    }
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

test('原因必填，UID 解析支持多人与区间', () => {
  assert.throws(() => validateReason(''), /必须填写原因/);
  assert.equal(validateReason('  同因刷屏  '), '同因刷屏');
  assert.deepEqual(normalizeUids('12, 18 20-22、18'), [12, 18, 20, 21, 22]);
  assert.throws(() => recordShard({ type: 'ban', action: 'add', reason: '', items: [{ uid: 2 }] }), /必须填写原因/);
  assert.throws(() => issueShard(1, { type: 'ban', action: 'add', uids: [2], reason: '' }), /必须填写原因/);
});

test('同因多人合并为同一张陶片，封禁/解封联动生效', () => {
  const u1 = makeUser('ban1');
  const u2 = makeUser('ban2');
  const s = trackShard(issueShard(1, {
    type: 'ban', action: 'add', uids: [u1, u2], reason: '同因刷屏', title: '同因刷屏',
  }));
  assert.equal(s.type, 'ban');
  assert.equal(s.action, 'add');
  assert.equal(s.reason, '同因刷屏');
  assert.equal(s.items.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shard_items WHERE shard_id=?').get(s.id).n, 2);
  assert.equal(userRow(u1).is_banned, 1);
  assert.equal(userRow(u2).is_banned, 1);

  const got = getShard(s.id);
  assert.equal(got.items.length, 2);
  const list = listShards({ type: 'ban', page: 1, size: 50 });
  assert.ok(list.rows.some(r => r.id === s.id));
  assert.ok(list.counts.ban >= 1);

  const s2 = trackShard(issueShard(1, {
    type: 'ban', action: 'remove', uids: [u1, u2], reason: '申诉通过',
  }));
  assert.equal(s2.action, 'remove');
  assert.equal(userRow(u1).is_banned, 0);
  assert.equal(userRow(u2).is_banned, 0);
});

test('禁言支持限时、永久与解除', () => {
  const u = makeUser('mute');
  const s1 = trackShard(issueShard(1, {
    type: 'mute', action: 'add', uids: [u], days: 7, reason: '禁言 7 天',
  }));
  assert.equal(s1.type, 'mute');
  assert.equal(s1.days, 7);
  assert.equal(userRow(u).is_muted, 1);
  assert.ok(userRow(u).mute_until);

  const s2 = trackShard(issueShard(1, {
    type: 'mute', action: 'add', uids: [u], days: 0, reason: '永久禁言',
  }));
  assert.equal(s2.days, 0);
  assert.equal(userRow(u).is_muted, 1);
  assert.equal(userRow(u).mute_until, '');
  assert.match(s2.items[0].label, /永久禁言/);

  const s3 = trackShard(issueShard(1, {
    type: 'mute', action: 'remove', uids: [u], reason: '解除禁言',
  }));
  assert.equal(s3.action, 'remove');
  assert.equal(userRow(u).is_muted, 0);
  assert.equal(userRow(u).mute_until, '');
});

test('棕名与撤销棕名写入处罚历史并生成陶片', () => {
  const u = makeUser('brown');
  const s1 = trackShard(issueShard(1, {
    type: 'brown', action: 'add', uids: [u], reason: '抄袭题解',
  }));
  assert.equal(s1.type, 'brown');
  assert.equal(userRow(u).is_cheater, 1);
  assert.equal(userRow(u).credit, 80);
  const p1 = db.prepare('SELECT * FROM punishments WHERE uid=? ORDER BY id DESC LIMIT 1').get(u);
  assert.equal(p1.action, 'punish');
  assert.equal(p1.reason, '抄袭题解');

  const s2 = trackShard(issueShard(1, {
    type: 'brown', action: 'remove', uids: [u], reason: '撤销处罚',
  }));
  assert.equal(s2.action, 'remove');
  assert.equal(userRow(u).is_cheater, 0);
  assert.equal(userRow(u).credit, 100);
  const p2 = db.prepare('SELECT * FROM punishments WHERE uid=? ORDER BY id DESC LIMIT 1').get(u);
  assert.equal(p2.action, 'revoke');
});

test('添加权限、撤销权限、管理轮换与设为管理默认权限', () => {
  const u = makeUser('perm');
  const s1 = trackShard(issueShard(1, {
    type: 'perm_add', action: 'add', uids: [u], perms: ['problem', 'contest'], reason: '任命管理',
  }));
  assert.equal(s1.type, 'perm_add');
  assert.ok(permMask(userRow(u)) & PERM_BITS.problem);
  assert.ok(permMask(userRow(u)) & PERM_BITS.contest);
  assert.match(s1.items[0].label, /题目管理/);
  assert.match(s1.items[0].label, /比赛管理/);

  const s2 = trackShard(issueShard(1, {
    type: 'perm_revoke', action: 'remove', uids: [u], perms: ['contest'], reason: '撤销比赛管理',
  }));
  assert.equal(s2.type, 'perm_revoke');
  assert.ok(permMask(userRow(u)) & PERM_BITS.problem);
  assert.equal(permMask(userRow(u)) & PERM_BITS.contest, 0);

  const s3 = trackShard(issueShard(1, {
    type: 'admin_rotate', action: 'add', uids: [u], perms: ['discuss'], reason: '轮换添加讨论管理',
  }));
  assert.equal(s3.type, 'admin_rotate');
  assert.equal(s3.action, 'add');
  assert.ok(permMask(userRow(u)) & PERM_BITS.discuss);

  const s4 = trackShard(issueShard(1, {
    type: 'admin_rotate', action: 'remove', uids: [u], perms: ['discuss'], reason: '轮换卸任讨论管理',
  }));
  assert.equal(s4.action, 'remove');
  assert.equal(permMask(userRow(u)) & PERM_BITS.discuss, 0);

  const s5 = trackShard(issueShard(1, {
    type: 'perm_add', action: 'add', uids: [u], reason: '设为管理',
  }));
  const mask = permMask(userRow(u));
  assert.equal(mask & DEFAULT_ADMIN_MASK, DEFAULT_ADMIN_MASK);
  assert.equal(mask & PERM_BITS.grant, 0);
  assert.equal(mask & PERM_BITS.backup, 0);
  assert.equal(mask & PERM_BITS.senior, 0);
  assert.equal(mask & PERM_BITS.superadmin, 0);
  assert.equal(s5.type, 'perm_add');
});

test('权限变更自动记录陶片，未变化不要求原因', () => {
  const u = makeUser('auto');
  const before = permMask(userRow(u));
  const s1 = trackShard(changeUserPerms(1, u, before | PERM_BITS.docs, '添加文档管理'));
  assert.equal(s1.type, 'perm_add');
  assert.equal(s1.action, 'add');
  assert.match(s1.items[0].label, /文档管理/);

  const s2 = trackShard(changeUserPerms(1, u, before, '撤销文档管理'));
  assert.equal(s2.type, 'perm_revoke');
  assert.equal(s2.action, 'remove');
  assert.match(s2.items[0].label, /文档管理/);

  const u2 = makeUser('rotate', { perm_mask: PERM_BITS.problem });
  const s3 = trackShard(changeUserPerms(1, u2, PERM_BITS.contest, '轮换权限'));
  assert.equal(s3.type, 'admin_rotate');
  assert.equal(s3.action, 'rotate');
  assert.match(s3.items[0].label, /添加：比赛管理/);
  assert.match(s3.items[0].label, /撤销：题目管理/);

  assert.throws(() => changeUserPerms(1, u2, PERM_BITS.problem, ''), /必须填写原因/);
  assert.equal(changeUserPerms(1, u2, permMask(userRow(u2)), ''), null);
});

test('权限校验：工单管理员可处罚普通用户但不能分配权限；非超管不能授予超管专属位', () => {
  const ticketAdmin = makeUser('ticketadmin', { perm_mask: PERM_BITS.ticket });
  const grantAdmin = makeUser('grantadmin', { perm_mask: PERM_BITS.grant });
  const target = makeUser('target');
  const target2 = makeUser('target2');
  const target3 = makeUser('target3');

  const s1 = trackShard(issueShard(ticketAdmin, {
    type: 'ban', action: 'add', uids: [target], reason: '违规封禁',
  }));
  assert.equal(s1.type, 'ban');
  assert.equal(userRow(target).is_banned, 1);
  assert.throws(() => issueShard(ticketAdmin, {
    type: 'perm_add', action: 'add', uids: [target], reason: '越权授权',
  }), /分配权限/);

  const s2 = trackShard(issueShard(grantAdmin, {
    type: 'perm_add', action: 'add', uids: [target2], perms: ['problem'], reason: '授权题目管理',
  }));
  assert.equal(s2.type, 'perm_add');
  assert.ok(permMask(userRow(target2)) & PERM_BITS.problem);
  assert.throws(() => issueShard(grantAdmin, {
    type: 'perm_add', action: 'add', uids: [target2], perms: ['backup'], reason: '越权授予备份',
  }), /至少选择一项权限/);

  const s3 = trackShard(issueShard(grantAdmin, {
    type: 'perm_add', action: 'add', uids: [target3], perms: ['problem', 'backup'], reason: '过滤超管专属位',
  }));
  assert.ok(permMask(userRow(target3)) & PERM_BITS.problem);
  assert.equal(permMask(userRow(target3)) & PERM_BITS.backup, 0);
  assert.match(s3.items[0].label, /题目管理/);
  assert.doesNotMatch(s3.items[0].label, /备份权限/);
});

test('权限工单审批必须填写原因，并生成权限/禁言陶片', () => {
  const u = makeUser('ticketuser');
  const info = db.prepare(`INSERT INTO tickets(uid,username,kind,title,content,status,perm_items,mute_days)
    VALUES(?,?,?,?,?,?,?,?)`).run(u, `${tag}_ticketuser`, 'permission', '申请权限', '申请题目管理', 'open',
    JSON.stringify([{ target: 'problem', action: 'grant' }]), 0);
  const tid = Number(info.lastInsertRowid);
  createdTickets.push(tid);

  const [bad, badMsg] = approvePermTicket(tid, userRow(1), '');
  assert.equal(bad, false);
  assert.match(badMsg, /必须填写审批原因/);

  const [ok, msg] = approvePermTicket(tid, userRow(1), '工单审批通过');
  assert.equal(ok, true, msg);
  assert.ok(permMask(userRow(u)) & PERM_BITS.problem);
  trackShardByTitle(`工单 #${tid} 权限变更`);
  const shard = db.prepare('SELECT * FROM shards WHERE title=?').get(`工单 #${tid} 权限变更`);
  assert.ok(shard);
  assert.equal(shard.type, 'perm_add');
  assert.equal(shard.reason, '工单审批通过');

  const u2 = makeUser('muteticket');
  const info2 = db.prepare(`INSERT INTO tickets(uid,username,kind,title,content,status,perm_items,mute_days)
    VALUES(?,?,?,?,?,?,?,?)`).run(u2, `${tag}_muteticket`, 'permission', '申请永久禁言', '自请永禁', 'open',
    JSON.stringify([{ target: 'mute', action: 'grant' }]), 0);
  const tid2 = Number(info2.lastInsertRowid);
  createdTickets.push(tid2);
  const [ok2, msg2] = approvePermTicket(tid2, userRow(1), '确认自请永久禁言');
  assert.equal(ok2, true, msg2);
  assert.equal(userRow(u2).is_muted, 1);
  assert.equal(userRow(u2).mute_until, '');
  trackShardByTitle(`工单 #${tid2} 禁言处理`);
  const shard2 = db.prepare('SELECT * FROM shards WHERE title=?').get(`工单 #${tid2} 禁言处理`);
  assert.ok(shard2);
  assert.equal(shard2.type, 'mute');
  assert.equal(shard2.days, 0);
});

test('比赛作弊判定必须填写原因并生成棕名陶片', async () => {
  const u = makeUser('cheat');
  const info = db.prepare(`INSERT INTO contests(owner_uid,title,start_time,end_time,problem_ids)
    VALUES(?,?,?,?,?)`).run(1, `${tag} contest`, '2026-01-01 00:00:00', '2026-01-02 00:00:00', '');
  const cid = Number(info.lastInsertRowid);
  createdContests.push(cid);

  const [bad, badMsg] = await setContestCheat(cid, u, userRow(1), '');
  assert.equal(bad, false);
  assert.match(badMsg, /必须填写作弊判定原因/);

  const [ok, msg] = await setContestCheat(cid, u, userRow(1), '比赛期间交流代码');
  assert.equal(ok, true, msg);
  assert.equal(userRow(u).is_cheater, 1);
  assert.ok(db.prepare('SELECT 1 FROM contest_cheats WHERE contest_id=? AND uid=?').get(cid, u));
  trackShardByTitle(`比赛 #${cid} 作弊判定`);
  const shard = db.prepare('SELECT * FROM shards WHERE title=?').get(`比赛 #${cid} 作弊判定`);
  assert.ok(shard);
  assert.equal(shard.type, 'brown');
  assert.equal(shard.reason, '比赛期间交流代码');
});
