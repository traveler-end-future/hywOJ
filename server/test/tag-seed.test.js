import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, db } from '../src/db.js';
import { DATA } from '../src/config.js';

// 默认算法标签只在首次初始化时种入一次；之后在标签管理页删除（或改名），
// 服务重启 / 快照恢复再次调用 initDb() 时不能再把它们补回来。
initDb();

test('默认标签仅首次种入，删除后重复 initDb 不再回补', () => {
  const marker = path.join(DATA, '.tags_seeded');
  assert.ok(fs.existsSync(marker), '首次初始化应写入 .tags_seeded 一次性标记');
  const existed = db.prepare("SELECT * FROM tags WHERE name='动态规划'").get();
  // 先保证标签在库里（若之前被其他测试删过则插入一份用于复现）
  if (!existed) db.prepare("INSERT OR IGNORE INTO tags(name,color,sort_order) VALUES('动态规划','#3498db',0)").run();
  db.prepare("DELETE FROM tags WHERE name='动态规划'").run();
  initDb();
  assert.equal(db.prepare("SELECT 1 FROM tags WHERE name='动态规划'").get(), undefined, '再次 initDb 不应把已删除的默认标签补回来');
  // 其它默认标签不受影响（此处只恢复测试删掉的一行，避免影响同时运行的其他测试）
  if (existed) {
    db.prepare('INSERT OR IGNORE INTO tags(id,name,color,sort_order) VALUES(?,?,?,?)')
      .run(existed.id, existed.name, existed.color, existed.sort_order);
  } else {
    db.prepare("INSERT OR IGNORE INTO tags(name,color,sort_order) VALUES('动态规划','#3498db',0)").run();
  }
});
