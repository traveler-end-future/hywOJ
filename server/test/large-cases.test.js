import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, db } from '../src/db.js';
import { USERS_DIR } from '../src/config.js';
import { submit } from '../src/core/judge.js';
import { createProblem, deleteProblem, addCase, caseDataBytes, problemDir } from '../src/core/problems.js';
import { caseInputSize } from '../src/core/binaryJudge.js';

// 大数据测试点：测试点输入输出必须按需（逐点）读取，不能评测开始时把整题数据读进内存，
// 否则大题目（线上数百 MB）会直接 OOM 导致服务重启循环、全站 502。
initDb();

const tag = `large_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = [];
const createdUsers = [];

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  const uid = Number(info.lastInsertRowid);
  createdUsers.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

test.after(() => {
  for (const pid of created) {
    try {
      const row = db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid);
      if (row) deleteProblem({ uid: row.owner_uid }, pid);
    } catch { /* ignore */ }
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM submissions WHERE username LIKE ?').run(`${tag}_%`);
  for (const uid of createdUsers) {
    db.prepare('DELETE FROM notifications WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
    try {
      for (const d of fs.existsSync(USERS_DIR) ? fs.readdirSync(USERS_DIR) : []) {
        if (d.startsWith(`${uid}_`)) fs.rmSync(path.join(USERS_DIR, d), { recursive: true, force: true });
      }
    } catch { /* ignore */ }
  }
});

test('caseDataBytes 统计正式测试点输入输出总字节（不含样例）', () => {
  const owner = makeUser('owner');
  const pid = createProblem(owner, { title: `${tag} bytes`, description: 'desc' });
  created.push(pid);
  addCase(pid, 'abc', '12', { is_sample: true });
  addCase(pid, 'a'.repeat(1000), 'b'.repeat(500), { subtask: '1' });
  addCase(pid, 'c'.repeat(3000), 'd'.repeat(2000), { subtask: '1' });
  assert.equal(caseDataBytes(pid), 1000 + 500 + 3000 + 2000);
});

test('caseInputSize 优先使用测试点提供的 inputBytes（避免读入整个输入文件）', () => {
  const c = [undefined, undefined, 1000, 256 * 1024 * 1024, 10, ''];
  Object.defineProperty(c, 'inputBytes', { value: 123456, enumerable: false });
  assert.equal(caseInputSize(c), 123456);
  assert.equal(caseInputSize(['hello', '', 1000, 256 * 1024 * 1024, 10, '']), 5);
});

test('大测试点题目本机评测正常（测试点按需读取，不预载整题内容）', async () => {
  const owner = makeUser('owner2');
  const pid = createProblem(owner, { title: `${tag} big`, description: 'desc' });
  created.push(pid);
  // 6MB 测试点输入（构造出以前会被一次性读入内存的数据）；程序只读前 6 个字符后忽略剩余。
  const bigInput = '5\n' + 'x'.repeat(6 * 1024 * 1024);
  addCase(pid, bigInput, '5', { time_limit: 2000, memory_limit: 256 * 1024 * 1024, subtask: '1' });
  addCase(pid, '7\n', '7', { time_limit: 2000, memory_limit: 256 * 1024 * 1024, subtask: '1' });
  const code = '#include <cstdio>\nint main(){int n;scanf("%d",&n);printf("%d",n);return 0;}';
  const sid = submit(owner, { problem_id: pid, language: 'cpp14', code });
  let row = null;
  for (let i = 0; i < 600; i++) {
    row = db.prepare('SELECT status,score,detail FROM submissions WHERE id=?').get(sid);
    if (row.status !== 'PENDING' && row.status !== 'JUDGING') break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(row && row.status !== 'PENDING' && row.status !== 'JUDGING', `评测未完成：${JSON.stringify(row)}`);
  assert.equal(row.status, 'AC');
  assert.equal(row.score, 100);
});
