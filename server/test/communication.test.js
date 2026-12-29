import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerProblemRoutes } from '../src/routes/problems.js';
import {
  createProblem, updateProblem, deleteProblem, problemDir,
  isCommunicationTag, isInteractiveTag, isInteractiveProblem, isSpecialJudgeProblem,
  saveChecker, saveInteractiveLib,
} from '../src/core/problems.js';
import { judgeCode } from '../src/core/runner.js';
import { ENABLED, IS_LINUX } from '../src/sandbox.js';

// 通信题（洛谷式）：复用交互题机制（checker.cpp + interactive_lib.cpp），
// 额外允许选手进程 fork 子进程（通信库通过 fork + pipe + execve(/proc/self/exe) 依次运行各角色）。
initDb();

const router = new Router();
registerProblemRoutes(router);
const tag = `commtest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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

test('通信题标签识别：与交互题共用评测机制，需同时勾选 Special Judge', () => {
  assert.equal(isCommunicationTag({ tags: '通信题, Special Judge' }), true);
  assert.equal(isCommunicationTag('communication'), true);
  assert.equal(isCommunicationTag('Communication Problem'), true);
  assert.equal(isCommunicationTag('交互题'), false);
  assert.equal(isCommunicationTag({}), false);
  // 通信题也视为交互式题型（走交互评测管线）
  assert.equal(isInteractiveTag({ tags: '通信题' }), true);
  assert.equal(isInteractiveTag({ tags: '交互题' }), true);
  assert.equal(isInteractiveTag({ tags: '贪心' }), false);
  assert.equal(isInteractiveProblem({ tags: '通信题' }), false);
  assert.equal(isInteractiveProblem({ tags: '通信题, Special Judge' }), true);
  assert.equal(isSpecialJudgeProblem({ tags: '通信题, Special Judge' }), true);
});

test('通信题交互库门控：勾选通信题后仍需 Special Judge，接口返回 communication 标记', () => {
  const owner = makeUser('owner');
  const pid = createProblem(owner, { title: `${tag} comm`, description: 'd', tags: '通信题' });
  created.push(pid);
  const source = 'int main(){ return 0; }';
  // 未勾选 Special Judge：仍不允许写入 interactive_lib.cpp
  assert.throws(
    () => call('PUT', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }, { source }),
    e => e.status === 400 && /Special Judge/.test(e.message),
  );
  let got = call('GET', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.interactive, true);
  assert.equal(got.json.communication, true);
  assert.equal(got.json.special_judge, false);
  assert.equal(got.json.ready, false);

  // 同时勾选 Special Judge 后可写入
  updateProblem(owner, pid, { tags: '通信题, Special Judge' });
  got = call('PUT', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }, { source });
  assert.equal(got.json.ok, true);
  got = call('GET', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.ready, true);
  assert.equal(got.json.exists, true);
  assert.equal(got.json.source, source);
  got = call('GET', '/api/problems/:pid/cases', owner, { pid: String(pid) });
  assert.equal(got.json.interactive, true);
  assert.equal(got.json.communication, true);
  assert.equal(got.json.special_judge, true);

  // 移除通信题标签后仍可当交互题使用；缺少 Special Judge 时不允许写入/删除
  updateProblem(owner, pid, { tags: '交互题' });
  got = call('GET', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.communication, false);
  assert.equal(got.json.interactive, true);
  assert.throws(
    () => call('PUT', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }, { source }),
    e => e.status === 400 && /Special Judge/.test(e.message),
  );
  assert.throws(
    () => call('DELETE', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) }),
    e => e.status === 400 && /Special Judge/.test(e.message),
  );
  updateProblem(owner, pid, { tags: '交互题, Special Judge' });
  got = call('DELETE', '/api/problems/:pid/interactive-lib', owner, { pid: String(pid) });
  assert.equal(got.json.ok, true);
});

// 通信题端到端：interactive_lib 顶层 grader 先后 fork 两个子进程（先算加法，再把结果翻倍），
// 子进程通过 pipe 通信并经 execve(/proc/self/exe) 重入自身；单个测试点单核顺序执行。
const COMM_CHECKER = `#include <bits/stdc++.h>
using namespace std;
int main(int argc, char* argv[]) {
  ifstream in(argv[1]);
  long long a, b;
  if (!(in >> a >> b)) return 3;
  cout << a << " " << b << endl;
  cout.flush();
  long long r1, r2;
  if (!(cin >> r1 >> r2)) { cerr << "wrong answer: no output"; return 1; }
  if (r1 != a + b) { cerr << "wrong answer first " << r1; return 1; }
  if (r2 != (a + b) * 2) { cerr << "wrong answer second " << r2; return 1; }
  cerr << "ok";
  return 0;
}
`;

const COMM_LIB = `#include <bits/stdc++.h>
#include <unistd.h>
#include <sys/wait.h>
using namespace std;

long long add_core(long long a, long long b);

static long long run_role(long long a, long long b) {
  int to_child[2], from_child[2];
  if (pipe(to_child) != 0 || pipe(from_child) != 0) return -1;
  pid_t pid = fork();
  if (pid < 0) return -1;
  if (pid == 0) {
    dup2(to_child[0], STDIN_FILENO);
    dup2(from_child[1], STDOUT_FILENO);
    close(to_child[0]); close(to_child[1]); close(from_child[0]); close(from_child[1]);
    char* const argv[] = { const_cast<char*>("/proc/self/exe"), nullptr };
    char* const envp[] = { const_cast<char*>("IS_CHILD_PROCESS=1"), nullptr };
    execve("/proc/self/exe", argv, envp);
    _exit(127);
  }
  close(to_child[0]); close(from_child[1]);
  FILE* w = fdopen(to_child[1], "w");
  FILE* r = fdopen(from_child[0], "r");
  if (!w || !r) return -1;
  fprintf(w, "%lld %lld\\n", a, b);
  fflush(w);
  long long out = -1;
  if (fscanf(r, "%lld", &out) != 1) out = -1;
  fclose(w); fclose(r);
  int st = 0;
  waitpid(pid, &st, 0);
  if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) return -1;
  return out;
}

int main() {
  const char* child = getenv("IS_CHILD_PROCESS");
  if (child && string(child) == "1") {
    long long a, b;
    if (!(cin >> a >> b)) return 1;
    cout << add_core(a, b) << endl;
    cout.flush();
    return 0;
  }
  long long a, b;
  if (!(cin >> a >> b)) return 1;
  long long r1 = run_role(a, b);
  if (r1 < 0) return 2;
  long long r2 = run_role(r1, r1);
  if (r2 < 0) return 3;
  cout << r1 << " " << r2 << endl;
  cout.flush();
  return 0;
}
`;

const COMM_SUBMISSION = 'long long add_core(long long a, long long b) { return a + b; }\n';

test('通信题端到端评测：允许选手进程 fork 并依次运行子角色（单测点先后评测）', { skip: !SANDBOX_OK }, async () => {
  const cases = [['3 4\n', '', 2000, 256 * 1024 * 1024, 100, ''], ['100 23\n', '', 2000, 256 * 1024 * 1024, 100, '']];
  const base = { sid: 0, specialJudge: true, checker: COMM_CHECKER, interactive: true, interactiveLib: COMM_LIB };
  // 勾选通信题：放行 fork，两个测试点按先后顺序评测，均 AC。
  const r = await judgeCode(COMM_SUBMISSION, 'cpp14', cases, 'average', { ...base, communication: true });
  assert.equal(r.status, 'AC', JSON.stringify(r).slice(0, 2000));
  assert.equal(r.score, 200);
  const d = JSON.parse(r.detail);
  assert.equal(d.results.length, 2);
  assert.deepEqual(d.results.map(x => x.status), ['AC', 'AC']);
  // 普通交互题不放行 fork：fork 被沙箱 seccomp 拦截，不能 AC。
  const blocked = await judgeCode(COMM_SUBMISSION, 'cpp14', cases, 'average', { ...base, communication: false });
  assert.notEqual(blocked.status, 'AC');
  assert.equal(JSON.parse(blocked.detail).results[0].status, 'RE');
});

test('通信题文件读写（直接函数）', () => {
  const owner = makeUser('files');
  const pid = createProblem(owner, { title: `${tag} files`, description: 'd', tags: '通信题, Special Judge' });
  created.push(pid);
  saveChecker(pid, 'int main(){ return 0; }');
  saveInteractiveLib(pid, 'int main(){ return 0; }');
  assert.equal(fs.existsSync(`${problemDir(pid)}/checker.cpp`), true);
  assert.equal(fs.existsSync(`${problemDir(pid)}/interactive_lib.cpp`), true);
});
