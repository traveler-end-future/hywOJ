import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { importTables } from '../src/core/maintenance.js';

// 快照导入必须按每张表自己的主键列重置 AUTOINCREMENT 计数器。
// users 的主键是 uid（不是 id），之前写死 MAX(id) 会抛错被吞掉，
// 导入后 sqlite_sequence.users 仍是旧库的值，导致新注册用户拿到错误 UID。
test('快照导入后 users 自增序列按 uid 对齐（不再沿用旧库的值）', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hywoj-seq-'));
  const srcPath = path.join(dir, 'src.db');
  const src = new Database(srcPath);
  src.exec(`
    CREATE TABLE users(uid INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, salt TEXT);
    CREATE TABLE problems(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY, val TEXT);
  `);
  src.prepare('INSERT INTO users(uid,username,salt) VALUES(?,?,?)').run(980002963, 'chenyuan3', 'x');
  src.prepare('INSERT INTO users(uid,username,salt) VALUES(?,?,?)').run(980002964, 'kkksc03', 'x');
  src.prepare('INSERT INTO problems(id,title) VALUES(?,?)').run(50, 'P50');
  src.prepare("INSERT INTO settings(key,val) VALUES('k','v')").run();
  src.close();

  const dst = new Database(path.join(dir, 'dst.db'));
  dst.exec(`
    CREATE TABLE users(uid INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, salt TEXT);
    CREATE TABLE problems(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY, val TEXT);
  `);
  dst.prepare('INSERT INTO users(username,salt) VALUES(?,?)').run('old1', 'x');
  dst.prepare('INSERT INTO users(username,salt) VALUES(?,?)').run('old2', 'x');
  dst.prepare('INSERT INTO problems(title) VALUES(?)').run('old');
  t.after(() => { dst.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  importTables(srcPath, dst);

  assert.deepEqual(dst.prepare('SELECT uid FROM users ORDER BY uid').all().map(r => r.uid), [980002963, 980002964]);
  assert.equal(dst.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get().seq, 980002964);
  assert.equal(dst.prepare("SELECT seq FROM sqlite_sequence WHERE name='problems'").get().seq, 50);
  assert.equal(dst.prepare("SELECT val FROM settings WHERE key='k'").get().val, 'v');
});
