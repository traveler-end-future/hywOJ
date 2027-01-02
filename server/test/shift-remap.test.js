import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { remapColumn } from '../src/core/maintenance.js';

// 数据前移的用户外键重映射回归：表里已有历史遗留的负数占位（例如上次中断留下的 -10）时，
// 再次前移不能因为主键冲突半途中断而把数据留在负数占位（表现为签到/累登数据「重置」）。
initDb();

const TABLE = 'shift_remap_test';
db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (uid INTEGER PRIMARY KEY, note TEXT DEFAULT '')`);
function reset(rows) {
  db.prepare(`DELETE FROM ${TABLE}`).run();
  const ins = db.prepare(`INSERT INTO ${TABLE}(uid,note) VALUES(?,?)`);
  for (const [uid, note] of rows) ins.run(uid, note);
}
function dump() {
  return db.prepare(`SELECT uid,note FROM ${TABLE} ORDER BY uid`).all().map(r => [r.uid, r.note]);
}

test.after(() => { db.exec(`DROP TABLE IF EXISTS ${TABLE}`); });

test('已有负数占位时重映射仍完整生效，不再留下半截负数', () => {
  reset([[-10, 'legacy'], [1, 'a'], [2, 'b'], [10, 'c'], [20, 'd']]);
  const n = remapColumn(TABLE, 'uid', new Map([[1, 1], [2, 2], [10, 3], [20, 4]]));
  assert.equal(n, 8); // 4 条旧值搬迁 + 4 条落位
  assert.deepEqual(dump(), [[-10, 'legacy'], [1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']]);
});

test('目标编号被非映射的孤儿记录占用时整列回滚，不留负数占位', () => {
  reset([[-5, 'legacy'], [1, 'a'], [10, 'c'], [3, 'orphan']]);
  const n = remapColumn(TABLE, 'uid', new Map([[1, 2], [10, 3]]));
  assert.equal(n, 0);
  // 整列维持原样，没有 -1000000001 之类的临时占位残留
  assert.deepEqual(dump(), [[-5, 'legacy'], [1, 'a'], [3, 'orphan'], [10, 'c']]);
});
