import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerProblemRoutes } from '../src/routes/problems.js';
import {
  createProblem, deleteProblem, addCase, addCases, getCaseView, updateCase,
  loadCaseCfg, loadSubtaskCfg, saveSubtaskCfg, batchSetCaseScore, resetDefaultCaseScores,
  defaultCaseScores, effectiveCaseScores, assignDefaultScores, parseScoreValue,
  problemDir, MAX_CASE_SCORE,
} from '../src/core/problems.js';
import { runWithSubtasks } from '../src/core/subtasks.js';
import { generateCases } from '../src/core/generator.js';
import { buildProgressDetail } from '../src/core/judge.js';
import { effectiveScore, strictBest } from '../src/core/contests.js';

// 测试点分值：默认 (100/点数) 均分且余数 r 均摊到最后 r 个正式测试点；
// 允许自设整数分值；样例恒为 0 分；捆绑子任务按分值总和计算；旧数据全 0 时按默认规则回退。

initDb();
const router = new Router();
registerProblemRoutes(router);

const tag = `scores_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [] };

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  const u = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
  created.users.push(u.uid);
  return u;
}

function makeProblem(owner, dataMode = 'static') {
  const pid = createProblem(owner, {
    title: `${tag} p`, description: 'desc', data_mode: dataMode,
    time_limit: 1000, memory_limit: 64 * 1048576, domain: 'private',
  });
  created.problems.push(pid);
  return pid;
}

function callRoute(method, url, user, params, body = {}) {
  const matched = router.match(method, url);
  assert.ok(matched, `路由应存在: ${method} ${url}`);
  const merged = { ...matched.params, ...(params || {}) };
  return matched.handler({ user, params: merged, query: {}, body, req: {}, res: {} });
}

test.after(() => {
  for (const pid of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    db.prepare('DELETE FROM testcases WHERE problem_id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM users WHERE uid IN (SELECT uid FROM users WHERE username LIKE ?)').run(`${tag}_%`);
});

// ---------- 纯逻辑 ----------

test('默认分值分配：floor(100/N)，余数 r 均摊到最后 r 个点', () => {
  assert.deepEqual(defaultCaseScores(0), []);
  assert.deepEqual(defaultCaseScores(1), [100]);
  assert.deepEqual(defaultCaseScores(3), [33, 33, 34]);
  assert.deepEqual(defaultCaseScores(4), [25, 25, 25, 25]);
  assert.deepEqual(defaultCaseScores(6), [16, 16, 17, 17, 17, 17]);
  assert.deepEqual(defaultCaseScores(7), [14, 14, 14, 14, 14, 15, 15]);
  assert.deepEqual(defaultCaseScores(8), [12, 12, 12, 12, 13, 13, 13, 13]);
  assert.deepEqual(defaultCaseScores(11), [9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 10]);
  const s25 = defaultCaseScores(25);
  assert.equal(s25.length, 25);
  assert.ok(s25.every(v => v === 4));
  assert.equal(s25.reduce((a, b) => a + b, 0), 100);
  const s26 = defaultCaseScores(26);
  assert.equal(s26.length, 26);
  // 100/26=3 余 22：前 4 个 3 分，后 22 个 4 分
  assert.deepEqual(s26.slice(0, 4), [3, 3, 3, 3]);
  assert.deepEqual(s26.slice(4), new Array(22).fill(4));
  assert.equal(s26.reduce((a, b) => a + b, 0), 100);
  // 点数超过 100：前 N-100 个 0 分，最后 100 个各 1 分
  const s201 = defaultCaseScores(201);
  assert.equal(s201.length, 201);
  assert.equal(s201.reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(s201.slice(0, 101), new Array(101).fill(0));
  assert.deepEqual(s201.slice(101), new Array(100).fill(1));
});

test('分值校验：必须是非负整数，空视为未设置', () => {
  assert.equal(parseScoreValue(undefined), null);
  assert.equal(parseScoreValue(null), null);
  assert.equal(parseScoreValue(''), null);
  assert.equal(parseScoreValue(0), 0);
  assert.equal(parseScoreValue('10'), 10);
  assert.equal(parseScoreValue(MAX_CASE_SCORE), MAX_CASE_SCORE);
  for (const bad of [1.5, '1.5', -1, '-1', 'abc', true, MAX_CASE_SCORE + 1, NaN, Infinity]) {
    assert.throws(() => parseScoreValue(bad), /整数/, `应拒绝 ${String(bad)}`);
  }
});

test('有效分值：全 0（旧数据）回退默认分配，否则按保存值', () => {
  const allZero = [{ is_sample: 1, score: 0 }, { is_sample: 0, score: 0 }, { is_sample: 0, score: 0 }, { is_sample: 0, score: 0 }];
  assert.deepEqual(effectiveCaseScores(allZero), [33, 33, 34]);
  const custom = [{ is_sample: 1, score: 0 }, { is_sample: 0, score: 60 }, { is_sample: 0, score: 0 }, { is_sample: 0, score: 15 }];
  assert.deepEqual(effectiveCaseScores(custom), [60, 0, 15]);
  const cfg = [{ is_sample: 1, score: 0 }, { is_sample: 0, score: 1 }, { is_sample: 0, score: 1 }, { is_sample: 0, score: 2 }];
  assignDefaultScores(cfg);
  assert.deepEqual(cfg.map(c => c.score), [0, 33, 33, 34]);
});

// ---------- 存储与接口 ----------

test('新增正式测试点：未指定分值按当前点数重新默认分配，指定分值按整数保存', () => {
  const owner = makeUser('owner1');
  const pid = makeProblem(owner);
  // 新增样例：0 分且不占正式点名额
  const smp = addCase(pid, '1', '1', { is_sample: true, score: 50 });
  assert.equal(loadCaseCfg(pid).cfg[smp].score, 0);
  // 新增第 1 个正式点：100 分
  // 连续新增 3 个正式点：1 个→100，2 个→50,50，3 个→33,33,34
  const a = addCase(pid, '1', '1');
  assert.deepEqual(loadCaseCfg(pid).cfg.filter(t => !t.is_sample).map(t => t.score), [100]);
  const b = addCase(pid, '2', '2');
  assert.deepEqual(loadCaseCfg(pid).cfg.filter(t => !t.is_sample).map(t => t.score), [50, 50]);
  const c = addCase(pid, '3', '3');
  assert.deepEqual(loadCaseCfg(pid).cfg.filter(t => !t.is_sample).map(t => t.score), [33, 33, 34]);
  assert.equal(loadCaseCfg(pid).cfg[smp].score, 0);
  // 指定分值：只设置新点，其它点保持不变
  const d = addCase(pid, '4', '4', { score: 20 });
  assert.equal(loadCaseCfg(pid).cfg[d].score, 20);
  assert.deepEqual(loadCaseCfg(pid).cfg.filter(t => !t.is_sample).map(t => t.score), [33, 33, 34, 20]);
  // 非法分值直接拒绝且不新增
  assert.throws(() => addCase(pid, '5', '5', { score: 1.5 }), /整数/);
  assert.throws(() => addCase(pid, '5', '5', { score: -3 }), /整数/);
  assert.equal(loadCaseCfg(pid).cfg.length, 5);
  // getCaseView 展示 persisted 分值
  assert.deepEqual(getCaseView(pid).filter(x => !x.is_sample).map(x => x.score), [33, 33, 34, 20]);
  // 全 0 旧数据在视图中也展示默认分值
  const { p } = loadCaseCfg(pid);
  const raw = loadCaseCfg(pid).cfg;
  raw.forEach(t => { if (!t.is_sample) t.score = 0; });
  fs.writeFileSync(p, JSON.stringify(raw));
  assert.deepEqual(getCaseView(pid).filter(x => !x.is_sample).map(x => x.score), [25, 25, 25, 25]);
  assert.equal(loadCaseCfg(pid).cfg.filter(t => !t.is_sample).every(t => t.score === 0), true, '展示回退不改写磁盘');
});

test('编辑测试点分值：整数校验、样例强制 0、转为样例清零并移出子任务', () => {
  const owner = makeUser('owner2');
  const pid = makeProblem(owner);
  const a = addCase(pid, '1', '1', { subtask: '1' });
  updateCase(pid, a, { score: 35 });
  assert.equal(loadCaseCfg(pid).cfg[a].score, 35);
  updateCase(pid, a, { score: 0 });
  assert.equal(loadCaseCfg(pid).cfg[a].score, 0);
  for (const bad of [-1, 2.5, '1.5', 'abc', true, MAX_CASE_SCORE + 1]) {
    assert.throws(() => updateCase(pid, a, { score: bad }), /整数/);
  }
  assert.equal(loadCaseCfg(pid).cfg[a].score, 0);
  // 设为样例：强制 0 分并移除子任务
  updateCase(pid, a, { score: 99 });
  updateCase(pid, a, { is_sample: true });
  assert.equal(loadCaseCfg(pid).cfg[a].is_sample, 1);
  assert.equal(loadCaseCfg(pid).cfg[a].score, 0);
  assert.equal(loadCaseCfg(pid).cfg[a].subtask, undefined);
  // 样例点设置分值仍保持 0
  updateCase(pid, a, { score: 40 });
  assert.equal(loadCaseCfg(pid).cfg[a].score, 0);
  // 接口校验非法分值 400
  assert.throws(
    () => callRoute('PUT', '/api/problems/:pid/cases/:seq', owner, { pid: String(pid), seq: String(a) }, { score: '1.5' }),
    e => /整数/.test(e.message),
  );
});

test('批量设置分值 / 按默认重置分值：接口与校验', () => {
  const owner = makeUser('owner3');
  const pid = makeProblem(owner);
  const smp = addCase(pid, '1', '1', { is_sample: true });
  const a = addCase(pid, '1', '1');
  const b = addCase(pid, '2', '2');
  const c = addCase(pid, '3', '3');
  let res = callRoute('POST', '/api/problems/:pid/cases/batch-score', owner, { pid: String(pid) }, { seqs: [a, b], score: 40 });
  assert.deepEqual(res.json, { updated: 2, score: 40 });
  assert.deepEqual(loadCaseCfg(pid).cfg.filter(t => !t.is_sample).map(t => t.score), [40, 40, 34]);
  // 含样例点：样例跳过，其余更新
  res = callRoute('POST', '/api/problems/:pid/cases/batch-score', owner, { pid: String(pid) }, { seqs: [smp, c], score: 7 });
  assert.deepEqual(res.json, { updated: 1, score: 7 });
  assert.equal(loadCaseCfg(pid).cfg[smp].score, 0);
  // 非法参数
  assert.throws(() => batchSetCaseScore(pid, [], 5), /至少选择一个/);
  assert.throws(() => batchSetCaseScore(pid, [999], 5), /不存在/);
  assert.throws(() => batchSetCaseScore(pid, [smp], 5), /样例/);
  assert.throws(() => batchSetCaseScore(pid, [a], 1.5), /整数/);
  assert.throws(() => batchSetCaseScore(pid, [a], -2), /整数/);
  assert.throws(() => batchSetCaseScore(pid, [a], ''), /整数/);
  assert.throws(() => batchSetCaseScore(pid, ['x'], 5), /序号不合法/);
  // 重置默认分值
  res = callRoute('POST', '/api/problems/:pid/cases/reset-scores', owner, { pid: String(pid) }, {});
  assert.deepEqual(res.json, { count: 3, total: 100 });
  assert.deepEqual(loadCaseCfg(pid).cfg.filter(t => !t.is_sample).map(t => t.score), [33, 33, 34]);
  const r2 = resetDefaultCaseScores(pid);
  assert.equal(r2.total, 100);
});

test('生成式模式：批量添加后按总点数默认均分，生成器测试点元数据带默认分值', async () => {
  const owner = makeUser('owner4');
  const pid = makeProblem(owner, 'generated');
  addCase(pid, '', '');
  const seqs = addCases(pid, 3);
  assert.deepEqual(seqs, [1, 2, 3]);
  assert.deepEqual(loadCaseCfg(pid).cfg.map(t => t.score), [25, 25, 25, 25]);
  // 共 4 个正式点（addCase 1 个 + addCases 3 个），默认 25×4
  const { p, cfg } = loadCaseCfg(pid);
  cfg.forEach(t => { t.score = 0; });
  fs.writeFileSync(p, JSON.stringify(cfg));
  assert.deepEqual(effectiveCaseScores(cfg), [25, 25, 25, 25]);
  // 未配置生成器时生成会报错
  await assert.rejects(() => generateCases(pid, 1, {}), /生成器/);
});

// ---------- 评测计分 ----------

test('评测进度结构 max_score 与测试点分值来自自设分值；全 0 旧数据按默认回退', () => {
  const owner = makeUser('owner5');
  const pid = makeProblem(owner);
  const a = addCase(pid, '1', '1', { score: 60 });
  const b = addCase(pid, '2', '2', { score: 40 });
  const d = buildProgressDetail({ cases: [[null, null, 1000, 64, 60, ''], [null, null, 1000, 64, 40, '']], subtasks: [] });
  assert.equal(d.max_score, 100);
  assert.deepEqual(d.cases.map(c => c.score), [60, 40]);
  assert.equal(a, 0); assert.equal(b, 1);
  // 全 0 旧数据：getCaseView 回退默认分值
  const { p, cfg } = loadCaseCfg(pid);
  cfg.forEach(t => { t.score = 0; });
  fs.writeFileSync(p, JSON.stringify(cfg));
  const view = getCaseView(pid);
  assert.deepEqual(view.map(c => c.score), [50, 50]);
});

test('捆绑子任务：得分按测试点分值总和计算（不是按点数平均）', async () => {
  const cases = [
    ['a', 'a', 1000, 256, 10],           // 未分组
    ['b', 'b', 1000, 256, 30, '1'],      // 子任务 1：30 分
    ['c', 'c', 1000, 256, 0, '1'],       // 失败
    ['d', 'd', 1000, 256, 70, '1'],      // 跳过
    ['e', 'e', 1000, 256, 50, '2'],      // 子任务 2：依赖 1，整体跳过
  ];
  const runCase = async i => ({
    case: i + 1,
    ...(i === 0 ? { status: 'AC', score: 10 } : i === 1 ? { status: 'AC', score: 30 } : i === 2 ? { status: 'WA', score: 0 } : { status: 'AC', score: 40 }),
  });
  const { results, subtasks } = await runWithSubtasks(cases, [
    { id: '1', bundled: true, depends_on: [] },
    { id: '2', bundled: false, depends_on: ['1'] },
  ], runCase, { workers: 2 });
  // 子任务 1：点 2 AC 得 30，点 3 WA 得 0，点 4 跳过 0 → 得分 30 / 满分 100
  const s1 = subtasks.find(s => s.id === '1');
  assert.equal(s1.passed, false);
  assert.equal(s1.skipped, 1);
  assert.deepEqual(s1.failed, [3]);
  assert.equal(s1.score, 30);
  assert.equal(s1.max_score, 100);
  // 子任务 2：依赖未通过整体跳过 → 0 / 50
  const s2 = subtasks.find(s => s.id === '2');
  assert.equal(s2.passed, false);
  assert.equal(s2.score, 0);
  assert.equal(s2.max_score, 50);
  assert.equal(results[4].status, 'SKIP');
  // 子任务得分按分值总和计算
  const total = results.filter(Boolean).reduce((s, r) => s + ((r.status === 'AC' || r.status === 'PC') ? (Number(r.score) || 0) : 0), 0);
  assert.equal(total, 40);
});

test('子任务分值总和用于 PC 部分分', async () => {
  const cases = [
    ['a', 'a', 1000, 256, 60, '3'],
    ['b', 'b', 1000, 256, 40, '3'],
  ];
  const runCase = async i => (i === 0
    ? { case: 1, status: 'PC', score: 30, ratio: 0.5 }
    : { case: 2, status: 'WA', score: 0 });
  const { subtasks } = await runWithSubtasks(cases, [{ id: '3', bundled: false, depends_on: [] }], runCase, { workers: 2 });
  assert.equal(subtasks[0].score, 30);
  assert.equal(subtasks[0].max_score, 100);
  assert.equal(subtasks[0].passed, false);
});

// ---------- 排行榜 ----------

test('排行榜计分：自设分值总和不为 100 时不按 0~100 满分制缩放', () => {
  const d200 = JSON.stringify({
    results: [{ case: 1, status: 'AC', score: 80 }, { case: 2, status: 'WA', score: 0 }],
    max_score: 200, score: 80,
    cases: [{ case: 1, score: 80 }, { case: 2, score: 120 }],
  });
  // 满分 200 的题，得 80 分就是 80（不再按 % 缩放成 40）
  assert.equal(effectiveScore({ status: 'WA', score: 80, detail: d200 }, 200), 80);
  // 题分 100 时也为 80（超过 100 的分数不能被当作 0~100 满分制）
  assert.equal(effectiveScore({ status: 'WA', score: 80, detail: d200 }, 100), 80);
  // 超过题分的分数截到题分
  const d130 = JSON.stringify({
    results: [{ case: 1, status: 'AC', score: 130 }], max_score: 130, score: 130,
    cases: [{ case: 1, score: 130 }],
  });
  assert.equal(effectiveScore({ status: 'WA', score: 130, detail: d130 }, 100), 100);
  // 旧 average 题（max_score=0，无 cases）仍按 0~100 缩放
  const old = JSON.stringify({ results: [{ case: 1, status: 'AC', score: 0 }], max_score: 0, score: 50 });
  assert.equal(effectiveScore({ status: 'TLE', score: 50, detail: old }, 60), 30);
});

test('strictBest：支持自设分值（detail.cases 分值总和为满分），AC 记该点满分', () => {
  const mk = (cases, results, score) => ({ status: 'WA', score, detail: JSON.stringify({ cases, results, max_score: cases.reduce((s, c) => s + c.score, 0) }) });
  // 第 1 次 AC 点 2（70 分），第 2 次 AC 点 1（30 分）→ 合并后 100（满分 30+70）
  const s1 = mk([{ score: 30 }, { score: 70 }], [{ case: 1, status: 'WA', score: 0 }, { case: 2, status: 'AC', score: 70 }], 70);
  const s2 = mk([{ score: 30 }, { score: 70 }], [{ case: 1, status: 'AC', score: 30 }, { case: 2, status: 'WA', score: 0 }], 30);
  assert.equal(strictBest([s1, s2], 100), 100);
  // 单次 AC：按自设满分合计（120），不再按 full/点数 均分
  const s3 = { status: 'AC', score: 100, detail: JSON.stringify({ cases: [{ score: 20 }, { score: 100 }], results: [{ case: 1, status: 'AC', score: 20 }, { case: 2, status: 'AC', score: 100 }], max_score: 120 }) };
  assert.equal(strictBest([s3], 100), 120);
  // 无分值提交退化为最高提交分
  assert.equal(strictBest([{ status: 'TLE', score: 40, detail: JSON.stringify({ results: [{ case: 1, status: 'WA', score: 0 }], max_score: 0, score: 40 }) }], 100), 40);
});

test('子任务配置与测试点分值互不影响：保存并读取', () => {
  const owner = makeUser('owner6');
  const pid = makeProblem(owner);
  const s1 = addCase(pid, '1', '1', { subtask: '1', score: 30 });
  const s2 = addCase(pid, '2', '2', { subtask: '1', score: 70 });
  saveSubtaskCfg(pid, [{ id: '1', bundled: true, depends_on: [] }]);
  assert.deepEqual(loadSubtaskCfg(pid), [{ id: '1', bundled: true, depends_on: [] }]);
  assert.deepEqual(loadCaseCfg(pid).cfg.map(t => t.score), [30, 70]);
  assert.equal(s1, 0); assert.equal(s2, 1);
});
