import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerProblemRoutes } from '../src/routes/problems.js';
import {
  createProblem, updateProblem, deleteProblem, problemDir,
  isSpecialJudgeProblem, saveChecker, readChecker, checkerExists, deleteChecker, addCase, CHECKER_MAX_BYTES,
} from '../src/core/problems.js';
import { parseTestlibExit } from '../src/core/runner.js';
import { submit } from '../src/core/judge.js';
import { ENABLED, IS_LINUX } from '../src/sandbox.js';
import { parseCaseFiles, extractCheckerSource } from '../src/routes/upload.js';

initDb();

const router = new Router();
registerProblemRoutes(router);
const tag = `spjtest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
  db.prepare('DELETE FROM submissions WHERE username LIKE ?').run(`${tag}_%`);
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${tag}_%`);
});

test('Special Judge 标签识别（兼容空格/大小写/SPJ 写法）', () => {
  assert.equal(isSpecialJudgeProblem({ tags: '贪心, Special Judge' }), true);
  assert.equal(isSpecialJudgeProblem('specialjudge'), true);
  assert.equal(isSpecialJudgeProblem('数学，SPJ'), true);
  assert.equal(isSpecialJudgeProblem({ tags: 'special_judge' }), true);
  assert.equal(isSpecialJudgeProblem({ tags: '贪心, 数学' }), false);
  assert.equal(isSpecialJudgeProblem({}), false);
});

test('testlib 退出码解析：AC/WA/PE/fail/部分分', () => {
  assert.deepEqual(parseTestlibExit(0, 'The answer is correct.'), { status: 'AC', message: 'The answer is correct.' });
  assert.equal(parseTestlibExit(1, 'wrong answer').status, 'WA');
  const pe = parseTestlibExit(2, 'wrong output format');
  assert.equal(pe.status, 'WA');
  assert.equal(pe.format, true);
  assert.equal(parseTestlibExit(4, 'dirt').format, true);
  assert.equal(parseTestlibExit(3, 'FAIL').checkerFail, true);
  const pc = parseTestlibExit(7, 'points 0.5 partially correct');
  assert.deepEqual({ status: pc.status, ratio: pc.ratio, message: pc.message }, { status: 'PC', ratio: 0.5, message: 'partially correct' });
  // quitp(50) 这类百分比写法也兼容
  assert.equal(parseTestlibExit(7, 'points 50 half').ratio, 0.5);
  // testlib 的 stderr 前缀会被剥离
  assert.equal(parseTestlibExit(0, 'ok accepted').message, 'accepted');
  assert.equal(parseTestlibExit(1, 'wrong answer expected 3 found 4').message, 'expected 3 found 4');
  assert.equal(parseTestlibExit(2, 'wrong output format Extra info').format, true);
  // 非标准退出码
  assert.equal(parseTestlibExit(-1, '').status, 'RE');
  assert.equal(parseTestlibExit(139, 'segv').status, 'RE');
});

test('ZIP 压缩包自动寻找 checker.cpp（忽略目录层级与大小写）', () => {
  const entry = (entryName, text, isDirectory = false) => ({
    entryName, isDirectory, data: Buffer.from(text),
  });
  const entries = [
    entry('data/1.in', '1 2'), entry('data/1.out', '3'),
    entry('misc/Checker.CPP', 'int main() { return 0; }', false),
    entry('data/', '', true),
  ];
  const checker = extractCheckerSource(entries);
  assert.equal(checker.found, true);
  assert.match(checker.source, /int main/);
  assert.equal(extractCheckerSource([entry('1.in', '1')]).found, false);
  // GBK(GB18030) 编码的 checker.cpp 自动转成 UTF-8，中文注释不乱码
  const gbk = Buffer.concat([
    Buffer.from('#include "testlib.h"\n// '),
    Buffer.from([0xb6, 0xc1, 0xc8, 0xa1, 0xca, 0xe4, 0xc8, 0xeb]), // 读取输入
    Buffer.from('\nint main() { return 0; }\n'),
  ]);
  const gbkChecker = extractCheckerSource([{ entryName: 'checker.cpp', isDirectory: false, data: gbk }]);
  assert.equal(gbkChecker.found, true);
  assert.match(gbkChecker.source, /\/\/ 读取输入/);
  assert.equal(gbkChecker.source.includes('\uFFFD'), false);
  // UTF-8 中文注释原样保留
  const utf8Checker = extractCheckerSource([entry('checker.cpp', '// 中文注释\nint main(){return 0;}')]);
  assert.match(utf8Checker.source, /中文注释/);
  // checker.cpp 不参与测试点配对
  assert.deepEqual(parseCaseFiles(entries).map(p => p.name), ['1']);
});

test('checker.cpp 读写与 Special Judge 标签门控', () => {
  const owner = makeUser('owner');
  const pid = createProblem(owner, { title: `${tag} spj`, description: 'desc', tags: '贪心' });
  created.push(pid);
  // 未勾选 Special Judge 标签时不允许写入/删除
  assert.throws(
    () => call('PUT', '/api/problems/:pid/checker', owner, { pid: String(pid) }, { source: 'int main(){return 0;}' }),
    e => e.status === 400 && /Special Judge/.test(e.message),
  );
  assert.throws(
    () => call('DELETE', '/api/problems/:pid/checker', owner, { pid: String(pid) }),
    e => e.status === 400 && /Special Judge/.test(e.message),
  );
  let got = call('GET', '/api/problems/:pid/checker', owner, { pid: String(pid) });
  assert.equal(got.json.special_judge, false);
  assert.equal(got.json.exists, false);

  updateProblem(owner, pid, { tags: '贪心, Special Judge' });
  got = call('GET', '/api/problems/:pid/checker', owner, { pid: String(pid) });
  assert.equal(got.json.special_judge, true);
  assert.equal(got.json.exists, false);

  const source = '#include "testlib.h"\nint main(int argc, char* argv[]) { registerTestlibCmd(argc, argv); quitf(_ok, "ok"); }\n';
  const put = call('PUT', '/api/problems/:pid/checker', owner, { pid: String(pid) }, { source });
  assert.equal(put.json.ok, true);
  assert.equal(put.json.exists, true);
  assert.equal(checkerExists(pid), true);
  assert.equal(readChecker(pid), source);
  got = call('GET', '/api/problems/:pid/checker', owner, { pid: String(pid) });
  assert.equal(got.json.exists, true);
  assert.equal(got.json.source, source);

  // 测试点列表接口同样返回 special_judge=true
  got = call('GET', '/api/problems/:pid/cases', owner, { pid: String(pid) });
  assert.equal(got.json.special_judge, true);

  // 移出 Special Judge 标签后不再启用，也不能再写入
  updateProblem(owner, pid, { tags: '贪心' });
  got = call('GET', '/api/problems/:pid/cases', owner, { pid: String(pid) });
  assert.equal(got.json.special_judge, false);
  assert.throws(
    () => call('PUT', '/api/problems/:pid/checker', owner, { pid: String(pid) }, { source }),
    e => e.status === 400 && /Special Judge/.test(e.message),
  );
  // 文件保留，重新勾选后可继续使用
  updateProblem(owner, pid, { tags: 'Special Judge' });
  assert.equal(readChecker(pid), source);

  // 空源码与超长源码校验（core 抛 ValueError，HTTP 层统一转 400）
  assert.throws(() => call('PUT', '/api/problems/:pid/checker', owner, { pid: String(pid) }, { source: '   ' }), /不能为空/);
  assert.throws(() => saveChecker(pid, 'x'.repeat(CHECKER_MAX_BYTES + 1)), /512KB/);
  assert.throws(() => call('PUT', '/api/problems/:pid/checker', owner, { pid: String(pid) }, { source: 'x'.repeat(CHECKER_MAX_BYTES + 1) }), /512KB/);

  const del = call('DELETE', '/api/problems/:pid/checker', owner, { pid: String(pid) });
  assert.equal(del.json.ok, true);
  assert.equal(checkerExists(pid), false);
  assert.equal(readChecker(pid), '');
  // 直接函数删除不抛错
  deleteChecker(pid);
});

// 回归：runJob 本机回退必须把 Special Judge 的 checker 传给 judgeCode，
// 否则会退化成普通逐行比对（提交 #86 在题目 #26 被误判 WA 即由此导致）。
test('评测队列本机执行会启用 Special Judge（回归提交 #86）', { skip: !SANDBOX_OK }, async () => {
  const owner = makeUser('run');
  const pid = createProblem(owner, { title: `${tag} run`, description: 'desc', tags: 'Special Judge' });
  created.push(pid);
  addCase(pid, '1 1\n9\n', '0\n', { time_limit: 1000, memory_limit: 256 * 1024 * 1024, subtask: '1' });
  const checker = [
    '#include "testlib.h"',
    'int main(int argc, char* argv[]) {',
    '  registerTestlibCmd(argc, argv);',
    '  inf.readInt(); inf.readInt(); inf.readToken();',
    '  long long a = ans.readLong();',
    '  long long b = ouf.readLong();',
    '  ouf.readToken();',
    '  if (a == b) quitf(_ok, "cost ok");',
    '  quitf(_wa, "cost mismatch");',
    '}',
  ].join('\n');
  saveChecker(pid, checker);
  // 只输出代价与矩阵，与标准答案文件（仅一行代价）逐字不同，但应被 checker 判 AC。
  const code = '#include <cstdio>\nint main(){int n,m,x;scanf("%d%d%d",&n,&m,&x);printf("0\\n9\\n");return 0;}';
  const sid = submit(owner, { problem_id: pid, language: 'cpp14', code });
  let row = null;
  for (let i = 0; i < 600; i++) {
    row = db.prepare('SELECT status,score,detail FROM submissions WHERE id=?').get(sid);
    if (row.status !== 'PENDING' && row.status !== 'JUDGING') break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(row.status, 'AC');
  assert.equal(row.score, 100);
  assert.match(String(row.detail), /"special_judge":true/);
});
