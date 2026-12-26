import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { checkCodeSafety, compileArgs } from '../src/core/runner.js';
import { submit, normalizeJob } from '../src/core/judge.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';

initDb();
const tag = `o2test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdUsers = [];
const createdProblems = [];

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  const uid = Number(info.lastInsertRowid);
  createdUsers.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function makePublicProblem(owner) {
  const pid = createProblem(owner, {
    title: `${tag} problem`, description: 'd', time_limit: 1000, memory_limit: 256 * 1024 * 1024,
  });
  db.prepare("UPDATE problems SET domain='public' WHERE id=?").run(pid);
  createdProblems.push({ pid, owner });
  return pid;
}

test.after(() => {
  for (const { pid, owner } of createdProblems) {
    try { deleteProblem(owner, pid); } catch { /* ignore */ }
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM submissions WHERE username LIKE ?').run(`${tag}_%`);
  for (const uid of createdUsers) {
    try { db.prepare('DELETE FROM notifications WHERE uid=?').run(uid); } catch { /* ignore */ }
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

test('C++/++C 代码安全检查：禁止 #pragma、内联汇编与手动优化属性，不误伤字符串/注释/include', () => {
  for (const lang of ['cpp14', 'plusc']) {
    assert.deepEqual(checkCodeSafety('#include <bits/stdc++.h>\nint main(){ return 0; }', lang), [true, '']);
    // 字符串与注释里的关键词、#include <asm/...> 路径都不应误伤。
    assert.deepEqual(checkCodeSafety('#include <asm/io.h>\nconst char* s = "#pragma asm __asm__"; // asm\nint main(){ return 0; }', lang), [true, '']);
    // C++14 数字分隔符不应被当成字符字面量吞掉行尾检查。
    assert.equal(checkCodeSafety('int main(){ int x = 1\'000; asm volatile("nop"); return x; }', lang)[0], false);
    for (const bad of [
      '#pragma GCC optimize("O3")\nint main(){ return 0; }',
      '#  pragma O2\nint main(){ return 0; }',
      '_Pragma("GCC optimize(\\"O3\\")")\nint main(){ return 0; }',
      'int main(){ asm volatile("nop"); return 0; }',
      'int main(){ __asm__("nop"); return 0; }',
      'int main(){ __as\\\nm("nop"); return 0; }',
      '__attribute__((optimize("O3"))) int f(){ return 0; }',
      '__attribute__((target("avx2"))) int f(){ return 0; }',
    ]) {
      const [ok, reason] = checkCodeSafety(bad, lang);
      assert.equal(ok, false, `${lang} 应拒绝：${bad}`);
      assert.ok(reason.length > 0);
    }
  }
  // Python 不受 C++ 规则影响，仍禁止 import os。
  assert.deepEqual(checkCodeSafety('#pragma\nprint(1)', 'python3'), [true, '']);
  assert.equal(checkCodeSafety('import os\nprint(1)', 'python3')[0], false);
});

test('O2 默认不启用，勾选后 C++/++C 才加 -O2；++C 评测环境传 -DONLINE_JUDGE=hywoi', () => {
  const cppDefault = compileArgs('cpp14', 'main.cpp', 'main', { onlineJudge: true });
  assert.ok(cppDefault.includes('-std=c++14'));
  assert.ok(!cppDefault.includes('-O2'));
  const cppO2 = compileArgs('cpp14', 'main.cpp', 'main', { o2: true, onlineJudge: true });
  assert.ok(cppO2.includes('-O2'));
  assert.ok(!cppO2.includes('-DONLINE_JUDGE=hywoi'));

  const cqqDefault = compileArgs('plusc', 'main.cqq', 'main', { onlineJudge: true });
  assert.ok(!cqqDefault.includes('-O2'));
  assert.ok(cqqDefault.includes('-DONLINE_JUDGE=hywoi'));
  const cqqO2 = compileArgs('plusc', 'main.cqq', 'main', { o2: true, onlineJudge: true });
  assert.ok(cqqO2.includes('-O2') && cqqO2.includes('-DONLINE_JUDGE=hywoi'));
  // 生成器/内部编译（无 onlineJudge）不受评测限制。
  assert.ok(!compileArgs('plusc', 'gen.cqq', 'gen', {}).includes('-DONLINE_JUDGE=hywoi'));
  assert.equal(compileArgs('python3', 'main.py', 'main', { o2: true }), null);
});

test('提交记录保存 O2 选项：仅 C++/++C 生效，Python 忽略；队列任务保留 o2', () => {
  const owner = makeUser('owner');
  const pid = makePublicProblem(owner);

  const cppUser = makeUser('cpp');
  const sid1 = submit(cppUser, { problem_id: pid, language: 'cpp14', code: 'int main(){ return 0; }\n// o2 on', o2: true });
  assert.equal(db.prepare('SELECT o2 FROM submissions WHERE id=?').get(sid1).o2, 1);

  const plusUser = makeUser('plus');
  const sid2 = submit(plusUser, { problem_id: pid, language: 'plusc', code: 'int main(){ return 0; }\n// plus o2', o2: '1' });
  assert.equal(db.prepare('SELECT o2 FROM submissions WHERE id=?').get(sid2).o2, 1);

  const pyUser = makeUser('py');
  const sid3 = submit(pyUser, { problem_id: pid, language: 'python3', code: 'print(123)\n# py o2', o2: true });
  assert.equal(db.prepare('SELECT o2 FROM submissions WHERE id=?').get(sid3).o2, 0);

  const defUser = makeUser('def');
  const sid4 = submit(defUser, { problem_id: pid, language: 'cpp14', code: 'int main(){ return 1; }\n// default' });
  assert.equal(db.prepare('SELECT o2 FROM submissions WHERE id=?').get(sid4).o2, 0);

  assert.equal(normalizeJob({ o2: true }).o2, true);
  assert.equal(normalizeJob({}).o2, false);
});
