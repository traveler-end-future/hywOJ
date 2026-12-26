import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import {
  setPermMask, userLevel, hasPerm, isSuperUser, userRow, getPermInfo,
} from '../src/auth.js';
import { publicUser } from '../src/core/users.js';
import { ALL_PERM_MASK, SUPERADMIN_BIT, PERM_BITS } from '../src/permissions.js';

initDb();

const tag = `permtest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = [];

function makeUser(name, { perm_mask = 0, is_admin = 0 } = {}) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm_mask, is_admin);
  const uid = Number(info.lastInsertRowid);
  created.push(uid);
  return uid;
}

test.after(() => {
  for (const uid of created) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
});

test('撤销全部权限后不保留管理员身份、超管权限与 is_admin 标记', () => {
  const uid = makeUser('revokeall', { perm_mask: ALL_PERM_MASK, is_admin: 1 });
  assert.equal(isSuperUser(userRow(uid)), true);
  assert.equal(userLevel(userRow(uid)), 'super');
  assert.equal(hasPerm(userRow(uid), 'ticket'), true);

  const [good, msg] = setPermMask(uid, 0, 1);
  assert.equal(good, true, msg);
  const row = userRow(uid);
  assert.equal(row.perm_mask, 0);
  assert.equal(row.is_admin, 0);
  assert.equal(isSuperUser(row), false);
  assert.equal(userLevel(row), 'user');
  assert.equal(hasPerm(row, 'ticket'), false);
  assert.equal(hasPerm(row, 'problem'), false);
  assert.equal(publicUser(row).is_admin, false);
  assert.equal(publicUser(row).level, 'user');
  const info = getPermInfo(row);
  assert.deepEqual(info.names, []);
  assert.equal(info.level, 'user');
});

test('普通单项权限管理员被撤销权限后同样回到普通用户', () => {
  const uid = makeUser('revoketicket', { perm_mask: PERM_BITS.ticket, is_admin: 0 });
  assert.equal(userLevel(userRow(uid)), 'admin');
  const [good] = setPermMask(uid, 0, 1);
  assert.equal(good, true);
  const row = userRow(uid);
  assert.equal(userLevel(row), 'user');
  assert.equal(hasPerm(row, 'ticket'), false);
});

test('旧 is_admin 标志单独存在不再授予超管，启动同步会清除该残留标志', () => {
  const uid = makeUser('legacyflag', { perm_mask: 0, is_admin: 1 });
  const row = userRow(uid);
  assert.equal(isSuperUser(row), false);
  assert.equal(userLevel(row), 'user');
  assert.equal(hasPerm(row, 'ticket'), false);

  // 模拟重启时的数据同步：is_admin 应跟随 perm_mask 清零。
  initDb();
  const synced = userRow(uid);
  assert.equal(synced.is_admin, 0);
  assert.equal(synced.perm_mask, 0);
  assert.equal(isSuperUser(synced), false);
});

test('保留超管位时撤销其他权限仍为超管；撤销超管位后降级', () => {
  const uid = makeUser('superbit', { perm_mask: SUPERADMIN_BIT, is_admin: 1 });
  assert.equal(userLevel(userRow(uid)), 'super');
  // 只保留超管位：is_admin 保持 1
  let [good] = setPermMask(uid, SUPERADMIN_BIT, 1);
  assert.equal(good, true);
  assert.equal(userRow(uid).is_admin, 1);
  assert.equal(userLevel(userRow(uid)), 'super');
  // 移除超管位：降级为普通用户
  [good] = setPermMask(uid, 0, 1);
  assert.equal(good, true);
  assert.equal(userRow(uid).is_admin, 0);
  assert.equal(userLevel(userRow(uid)), 'user');
});
