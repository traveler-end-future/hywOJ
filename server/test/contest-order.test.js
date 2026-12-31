import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import { createContest, listContests, formatTime } from '../src/core/contests.js';

// 比赛列表排序：进行中最前（结束早的在前）、待开始居中（开始早的在前）、
// 已结束最后（结束晚的在前）；分页前完成排序，分组展示顺序一致。

initDb();
const tag = `corder_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { contests: [], users: [] };

function makeAdmin() {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_admin`, 'admin', 'salt', 'hash', PERM_BITS.contest, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

test.after(() => {
  for (const id of created.contests) db.prepare('DELETE FROM contests WHERE id=?').run(id);
  for (const uid of created.users) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
});

test('比赛列表按 进行中→待开始→已结束 排序，组内按结束/开始时间排序', () => {
  const admin = makeAdmin();
  const H = 3600 * 1000;
  const D = 24 * H;
  const at = ms => formatTime(new Date(Date.now() + ms));
  const future = at(300 * D);
  const mk = (startMs, endMs) => {
    const id = createContest(admin, {
      title: `${tag} ${Math.random().toString(36).slice(2, 6)}`, description: '',
      start_time: future, end_time: formatTime(new Date(Date.now() + 301 * D)),
      problem_ids: '', domain: 'public',
    });
    created.contests.push(id);
    db.prepare('UPDATE contests SET start_time=?, end_time=? WHERE id=?').run(at(startMs), at(endMs), id);
    return id;
  };

  const run1 = mk(-1 * H, 2 * H);   // 进行中，结束较早
  const run2 = mk(-2 * H, 5 * H);   // 进行中，结束较晚
  const bef1 = mk(10 * H, 20 * H);  // 待开始，开始较早
  const bef2 = mk(30 * H, 40 * H);  // 待开始，开始较晚
  const end1 = mk(-10 * D, -5 * D); // 已结束，结束较早
  const end2 = mk(-20 * D, -1 * D); // 已结束，结束较晚

  const list = p => listContests(admin, { size: 100, page: p }).contests
    .filter(c => created.contests.includes(c.id)).map(c => c.id);
  assert.deepEqual(list(), [run1, run2, bef1, bef2, end2, end1]);

  // 分页时各页也保持整体顺序（分页切片前已完成排序）
  const order = [run1, run2, bef1, bef2, end2, end1];
  const paged = [];
  for (let p = 1; p <= 3; p++) {
    const pageIds = listContests(admin, { size: 2, page: p }).contests
      .filter(c => created.contests.includes(c.id)).map(c => c.id);
    paged.push(...pageIds);
  }
  // 每页只取自己的切片，这里仅校验相对顺序与整体一致
  assert.deepEqual(paged, order);
});
