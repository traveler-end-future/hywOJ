import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerProblemRoutes } from '../src/routes/problems.js';
import {
  createProblem, updateProblem, deleteProblem, problemDir,
  isInteractiveTag, isInteractiveProblem, isSpecialJudgeProblem,
  saveInteractiveLib, readInteractiveLib, interactiveLibExists, deleteInteractiveLib,
  INTERACTIVE_LIB_MAX_BYTES,
} from '../src/core/problems.js';
import { extractCheckerSource, extractInteractiveLibSource, parseCaseFiles } from '../src/routes/upload.js';
import { judgeCode } from '../src/core/runner.js';
import { ENABLED, IS_LINUX } from '../src/sandbox.js';

initDb();

const router = new Router();
registerProblemRoutes(router);
const tag = `intertest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = [];
const SANDBOX_OK = !IS_LINUX || ENABLED;

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
}

function call(method, url, user, params = {}, body = {}) {
  const matched = router.match(method, url);
  if (!matched) throw new Error(`接口不存在: ${method} ${url}`);
  return matched.handler({ user, params, query: {}, body, req: {}, res: {} });
}

test.after(() => {
  for (const pid of created) {
    try {
      const row = db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid);
      if (row) deleteProblem({ uid: row.owner_uid }, pid);
    } catch { /* ignore */ }
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${tag}_%`);
});

test('交互题标签识别：勾选「交互题」且同时具备「Special Judge」才视为完整交互题', () => {
  assert.equal(isInteractiveTag({ tags: '交互题' }), true);
  assert.equal(isInteractiveTag('数学, 交互题'), true);
  assert.equal(isInteractiveTag({ tags: 'interactive' }), true);
  assert.equal(isInteractiveTag({ tags: '贪心' }), false);
  assert.equal(isInteractiveTag({}), false);
  // 只有交互题标签、缺少 Special Judge 时不算完整交互题
  assert.equal(isInteractiveTag({ tags: '交互题' }), true);
  assert.equal(isSpecialJudgeProblem({ tags: '交互题' }), false);
  assert.equal(isInteractiveProblem({ tags: '交互题' }), false);
  assert.equal(isInteractiveProblem({ tags: '交互题, Special Judge' }), true);
  assert.equal(isInteractiveProblem({ tags: 'Special Judge' }), false);
});

test('interactive_lib.cpp 读写与「交互题 + Special Judge」双标签门控', () => {
  const owner = makeUser('owner');
  const pid = createProblem(owner, { title: `${tag} interactive`, description: 'desc', tags: '贪心' });
  created.push(pid);

  let got = call('GET', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.interactive, false);
  assert.equal(got.json.special_judge, false);
  assert.equal(got.json.ready, false);
  assert.equal(got.json.exists, false);
  assert.throws(() => call('PUT', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }, { source: 'int x;' }),
    e => e.status === 400 && /交互题/.test(e.message));
  assert.throws(() => call('DELETE', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }),
    e => e.status === 400 && /交互题/.test(e.message));

  // 只勾选「交互题」标签、未勾选或不勾 Special Judge：仍然不允许写入交互库
  updateProblem(owner, pid, { tags: '交互题' });
  got = call('GET', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.interactive, true);
  assert.equal(got.json.special_judge, false);
  assert.equal(got.json.ready, false);
  assert.throws(() => call('PUT', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }, { source: 'int x;' }),
    e => e.status === 400 && /Special Judge/.test(e.message));

  // 同时勾选两个标签后可写入
  updateProblem(owner, pid, { tags: '交互题, Special Judge' });
  got = call('GET', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.ready, true);
  const source = '#include <bits/stdc++.h>\nint ask(int x){ return x; }\n';
  const put = call('PUT', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }, { source });
  assert.equal(put.json.ok, true);
  assert.equal(put.json.exists, true);
  assert.equal(interactiveLibExists(pid), true);
  assert.equal(readInteractiveLib(pid), source);
  got = call('GET', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.exists, true);
  assert.equal(got.json.source, source);

  // 测试点接口返回 interactive 与 special_judge 标记
  got = call('GET', '/api/problems/:pid/cases', owner, { pid: String(pid) });
  assert.equal(got.json.interactive, true);
  assert.equal(got.json.special_judge, true);

  // 空源码 / 超长源码校验
  assert.throws(() => saveInteractiveLib(pid, '   '), /不能为空/);
  assert.throws(() => saveInteractiveLib(pid, 'x'.repeat(INTERACTIVE_LIB_MAX_BYTES + 1)), /512KB/);
  assert.throws(() => call('PUT', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }, { source: 'x'.repeat(INTERACTIVE_LIB_MAX_BYTES + 1) }), /512KB/);

  // 删除后文件消失
  const del = call('DELETE', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(del.json.ok, true);
  assert.equal(interactiveLibExists(pid), false);
  assert.equal(readInteractiveLib(pid), '');
  deleteInteractiveLib(pid);
});

test('ZIP 压缩包自动寻找 interactive_lib.cpp（不当作 checker 或测试点）', () => {
  const entry = (entryName, text, isDirectory = false) => ({
    entryName, isDirectory, data: Buffer.from(text),
  });
  const entries = [
    entry('data/1.in', '1 2'), entry('data/1.out', '3'),
    entry('lib/interactive_lib.cpp', 'int ask(int x){ return x; }'),
    entry('checker.cpp', 'int main(){ return 0; }'),
  ];
  const lib = extractInteractiveLibSource(entries);
  assert.equal(lib.found, true);
  assert.match(lib.source, /ask/);
  const checker = extractCheckerSource(entries);
  assert.equal(checker.found, true);
  assert.match(checker.source, /int main/);
  assert.equal(extractInteractiveLibSource([entry('1.in', '1')]).found, false);
  assert.equal(extractCheckerSource([entry('interactive_lib.cpp', 'x')]).found, false);
  assert.equal(extractInteractiveLibSource([entry('INTERACTIVE_LIB.CC', 'lib')]).found, true);
  assert.deepEqual(parseCaseFiles(entries).map(p => p.name), ['1']);
});

test('交互题评测缺少标签或文件时给出明确错误', { skip: !SANDBOX_OK }, async () => {
  const cases = [['1', '', 1000, 256 * 1024 * 1024, 100, '']];
  const code = 'int main(){ return 0; }';
  // 勾选了交互题标签但没有 Special Judge 标签 / checker
  let r = await judgeCode(code, 'cpp14', cases, 'average', { sid: 0, interactive: true, specialJudge: false, checker: '', interactiveLib: 'int ask(int x){return x;}' });
  assert.equal(r.status, 'RE');
  assert.match(r.detail, /Special Judge/);
  // 有 Special Judge 与交互题，但缺少 interactive_lib.cpp
  r = await judgeCode(code, 'cpp14', cases, 'average', { sid: 0, interactive: true, specialJudge: true, checker: 'int main(){}', interactiveLib: '' });
  assert.equal(r.status, 'RE');
  assert.match(r.detail, /interactive_lib\.cpp/);
  // 缺少 checker.cpp
  r = await judgeCode(code, 'cpp14', cases, 'average', { sid: 0, interactive: true, specialJudge: true, checker: '', interactiveLib: 'int ask(int x){return x;}' });
  assert.equal(r.status, 'RE');
  assert.match(r.detail, /checker\.cpp/);
});
