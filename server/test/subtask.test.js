import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerProblemRoutes } from '../src/routes/problems.js';
import {
  createProblem, addCase, getCaseView, updateCase, loadSubtaskCfg, saveSubtaskCfg,
  subtaskIdsOf, clearSubtaskCfg, batchSetCaseSubtask, problemDir,
} from '../src/core/problems.js';
import {
  parseSubtaskId, isValidSubtaskId, normalizeSubtaskDefs, sanitizeSubtaskConfig,
  buildSubtaskPlan, runWithSubtasks,
} from '../src/core/subtasks.js';
import { normalizeJob } from '../src/core/judge.js';

// 子任务：测试点可设子任务编号，子任务可设捆绑与依赖；
// 捆绑子任务遇首个非 AC 跳过剩余点，依赖子任务未通过时整个子任务跳过。

initDb();
const router = new Router();
registerProblemRoutes(router);

const tag = `subtest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [] };

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  const u = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
  created.users.push(u.uid);
  return u;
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
test('子任务编号校验：纯数字（正整数，最多 16 位）', () => {
  assert.equal(isValidSubtaskId('1'), true);
  assert.equal(isValidSubtaskId('1234567890123456'), true);
  assert.equal(isValidSubtaskId('A_1-b'), false);
  assert.equal(isValidSubtaskId('A'), false);
  assert.equal(isValidSubtaskId('0'), false);
  assert.equal(isValidSubtaskId('01'), false);
  assert.equal(isValidSubtaskId(''), false);
  assert.equal(isValidSubtaskId('has space'), false);
  assert.equal(isValidSubtaskId('1'.repeat(17)), false);
  assert.equal(isValidSubtaskId('中文'), false);
  assert.equal(parseSubtaskId(' 2 '), '2');
  assert.equal(parseSubtaskId(''), '');
  assert.equal(parseSubtaskId(null), '');
  assert.throws(() => parseSubtaskId('bad id'), /子任务编号/);
  assert.throws(() => parseSubtaskId('A1'), /子任务编号/);
  assert.throws(() => parseSubtaskId('0'), /子任务编号/);
  assert.throws(() => parseSubtaskId('01'), /子任务编号/);
  assert.throws(() => parseSubtaskId('1'.repeat(17)), /子任务编号/);
});

test('子任务配置校验：默认值、非法引用、自身依赖、循环依赖', () => {
  const ids = ['1', '2', '3'];
  assert.deepEqual(sanitizeSubtaskConfig([], ids), [
    { id: '1', bundled: false, depends_on: [] },
    { id: '2', bundled: false, depends_on: [] },
    { id: '3', bundled: false, depends_on: [] },
  ]);
  const saved = sanitizeSubtaskConfig([
    { id: '1', bundled: true, depends_on: ['2', '2', '3'] },
    { id: '2', bundled: 1, depends_on: [] },
  ], ids);
  assert.deepEqual(saved, [
    { id: '1', bundled: true, depends_on: ['2', '3'] },
    { id: '2', bundled: true, depends_on: [] },
    { id: '3', bundled: false, depends_on: [] },
  ]);
  assert.throws(() => sanitizeSubtaskConfig([{ id: '9', bundled: true, depends_on: [] }], ids), /没有对应/);
  assert.throws(() => sanitizeSubtaskConfig([{ id: '1', depends_on: ['9'] }], ids), /不存在的子任务/);
  assert.throws(() => sanitizeSubtaskConfig([{ id: '1', depends_on: ['1'] }], ids), /不能依赖自身/);
  assert.throws(() => sanitizeSubtaskConfig([{ id: '1', depends_on: ['2'] }, { id: '2', depends_on: ['1'] }], ids), /形成环/);
  assert.throws(() => sanitizeSubtaskConfig([{ id: '1' }, { id: '1' }], ids), /重复/);
  assert.throws(() => sanitizeSubtaskConfig('oops', ids), /格式错误/);
});

test('normalizeSubtaskDefs：宽松过滤失效子任务与依赖', () => {
  const defs = [
    { id: '1', bundled: true, depends_on: ['2', '9', '1'] },
    { id: '9', bundled: true, depends_on: ['1'] },
    { id: '2', bundled: 0, depends_on: [] },
  ];
  assert.deepEqual(normalizeSubtaskDefs(defs, ['1', '2']), [
    { id: '1', bundled: true, depends_on: ['2'] },
    { id: '2', bundled: false, depends_on: [] },
  ]);
  assert.deepEqual(normalizeSubtaskDefs(null, []), []);
});

test('构建评测计划：分组、普通点与依赖过滤', () => {
  const cases = [
    ['in0', 'out0', 1000, 256 * 1024 * 1024, 0],
    ['in1', 'out1', 1000, 256 * 1024 * 1024, 0, '1'],
    ['in2', 'out2', 1000, 256 * 1024 * 1024, 0, '2'],
    ['in3', 'out3', 1000, 256 * 1024 * 1024, 0, '1'],
    ['in4', 'out4', 1000, 256 * 1024 * 1024, 0, 'bad id'],
  ];
  const plan = buildSubtaskPlan(cases, [{ id: '1', bundled: true, depends_on: ['2'] }, { id: '2', bundled: false, depends_on: [] }, { id: '3', bundled: true, depends_on: [] }]);
  assert.equal(plan.active, true);
  assert.deepEqual(plan.normalIndices, [0, 4]);
  assert.deepEqual(plan.groups.map(g => g.id), ['1', '2']);
  assert.deepEqual(plan.groups[0], { id: '1', bundled: true, depends_on: ['2'], indices: [1, 3] });
  assert.deepEqual(plan.groups[1], { id: '2', bundled: false, depends_on: [], indices: [2] });
  const empty = buildSubtaskPlan(cases.slice(0, 1), []);
  assert.equal(empty.active, false);
  assert.deepEqual(empty.normalIndices, [0]);
});

const AC = { status: 'AC', score: 10, runtime: 5 };
const WA = { status: 'WA', score: 0, runtime: 5 };

test('捆绑子任务：遇到首个非 AC 后跳过剩余测试点，并标记 SKIP 与原因', async () => {
  const cases = [
    ['a', 'a', 1000, 256 * 1024 * 1024, 0],
    ['b', 'b', 1000, 256 * 1024 * 1024, 0, '1'],
    ['c', 'c', 1000, 256 * 1024 * 1024, 0, '1'],
    ['d', 'd', 1000, 256 * 1024 * 1024, 0, '1'],
    ['e', 'e', 1000, 256 * 1024 * 1024, 0, '1'],
  ];
  const calls = [];
  const runCase = async i => {
    calls.push(i);
    return { case: i + 1, ...(i === 2 ? WA : AC), subtask: undefined };
  };
  const { results, subtasks } = await runWithSubtasks(cases, [{ id: '1', bundled: true, depends_on: [] }], runCase, { workers: 2 });
  assert.deepEqual([...calls].sort((x, y) => x - y), [0, 1, 2]);
  assert.equal(results[0].status, 'AC');
  assert.equal(results[1].status, 'AC');
  assert.equal(results[2].status, 'WA');
  assert.equal(results[3].status, 'SKIP');
  assert.equal(results[4].status, 'SKIP');
  assert.equal(results[3].case, 4);
  assert.equal(results[3].score, 0);
  assert.equal(results[3].subtask, '1');
  assert.equal(results[3].skipped, true);
  assert.match(results[3].detail, /测试点 3/);
  assert.equal(results[4].detail, results[3].detail);
  assert.equal(results[1].subtask, '1');
  // 子任务得分 = 各测试点实际得分之和（点 2 AC 10 分，点 3 WA 0 分，点 4/5 SKIP 0 分）
  assert.deepEqual(subtasks, [{
    id: '1', bundled: true, depends_on: [], cases: [2, 3, 4, 5], passed: false, skipped: 2, failed: [3], score: 10, max_score: 0,
  }]);
});

test('非捆绑子任务：失败不跳过同组其余测试点', async () => {
  const cases = [
    ['a', 'a', 1000, 256 * 1024 * 1024, 0, '5'],
    ['b', 'b', 1000, 256 * 1024 * 1024, 0, '5'],
    ['c', 'c', 1000, 256 * 1024 * 1024, 0, '5'],
  ];
  const calls = [];
  const runCase = async i => {
    calls.push(i);
    return { case: i + 1, ...(i === 1 ? WA : AC) };
  };
  const { results, subtasks } = await runWithSubtasks(cases, [{ id: '5', bundled: false, depends_on: [] }], runCase, { workers: 3 });
  assert.deepEqual([...calls].sort((x, y) => x - y), [0, 1, 2]);
  assert.deepEqual(results.map(r => r.status), ['AC', 'WA', 'AC']);
  assert.equal(subtasks[0].passed, false);
  assert.equal(subtasks[0].skipped, 0);
  assert.deepEqual(subtasks[0].failed, [2]);
});

test('依赖子任务未通过：整个子任务跳过，且不实际运行任何点', async () => {
  const cases = [
    ['a', 'a', 1000, 256 * 1024 * 1024, 0, '1'],
    ['b', 'b', 1000, 256 * 1024 * 1024, 0, '1'],
    ['c', 'c', 1000, 256 * 1024 * 1024, 0, '2'],
    ['d', 'd', 1000, 256 * 1024 * 1024, 0, '2'],
  ];
  const calls = [];
  const runCase = async i => {
    calls.push(i);
    return { case: i + 1, ...(i === 3 ? WA : AC) };
  };
  const defs = [
    { id: '1', bundled: false, depends_on: ['2'] },
    { id: '2', bundled: false, depends_on: [] },
  ];
  const { results, subtasks } = await runWithSubtasks(cases, defs, runCase, { workers: 2 });
  assert.deepEqual([...calls].sort((x, y) => x - y), [2, 3]);
  assert.equal(results[0].status, 'SKIP');
  assert.equal(results[1].status, 'SKIP');
  assert.equal(results[2].status, 'AC');
  assert.equal(results[3].status, 'WA');
  assert.match(results[0].detail, /依赖子任务 #2 未通过/);
  const byId = Object.fromEntries(subtasks.map(s => [s.id, s]));
  assert.equal(byId['1'].passed, false);
  assert.equal(byId['1'].skipped, 2);
  assert.deepEqual(byId['1'].cases, [1, 2]);
  assert.equal(byId['2'].passed, false);
  assert.deepEqual(byId['2'].failed, [4]);
});

test('依赖子任务通过后才评测本子任务（链式依赖）', async () => {
  const cases = [
    ['a', 'a', 1000, 256 * 1024 * 1024, 0, '1'],
    ['b', 'b', 1000, 256 * 1024 * 1024, 0, '2'],
    ['c', 'c', 1000, 256 * 1024 * 1024, 0, '3'],
  ];
  const defs = [
    { id: '1', bundled: false, depends_on: ['2'] },
    { id: '2', bundled: true, depends_on: ['3'] },
    { id: '3', bundled: false, depends_on: [] },
  ];
  const callsPass = [];
  const { results, subtasks } = await runWithSubtasks(cases, defs, async i => {
    callsPass.push(i);
    return { case: i + 1, ...AC };
  }, { workers: 1 });
  // 只有 3 先跑完后 2 才跑，最后 1 才跑
  assert.deepEqual(callsPass, [2, 1, 0]);
  assert.deepEqual(results.map(r => r.status), ['AC', 'AC', 'AC']);
  assert.equal(subtasks.every(s => s.passed), true);

  // 子任务 3 失败：2 依赖 3 未通过被跳过，1 依赖 2 未通过也被跳过
  const callsFail = [];
  const failed = await runWithSubtasks(cases, defs, async i => {
    callsFail.push(i);
    return { case: i + 1, ...(i === 2 ? WA : AC) };
  }, { workers: 2 });
  assert.deepEqual(callsFail, [2]);
  assert.deepEqual(failed.results.map(r => r.status), ['SKIP', 'SKIP', 'WA']);
  const byId = Object.fromEntries(failed.subtasks.map(s => [s.id, s]));
  assert.equal(byId['1'].passed, false);
  assert.equal(byId['2'].passed, false);
  assert.equal(byId['3'].passed, false);
  assert.match(failed.results[1].detail, /依赖子任务 #3 未通过/);
  assert.match(failed.results[0].detail, /依赖子任务 #2 未通过/);
});

test('普通测试点与子任务共用并发额度，且不受子任务规则影响', async () => {
  const cases = [
    ['a', 'a', 1000, 256 * 1024 * 1024, 0],
    ['b', 'b', 1000, 256 * 1024 * 1024, 0, '1'],
    ['c', 'c', 1000, 256 * 1024 * 1024, 0],
    ['d', 'd', 1000, 256 * 1024 * 1024, 0, '1'],
    ['e', 'e', 1000, 256 * 1024 * 1024, 0],
  ];
  let active = 0; let peak = 0;
  const calls = [];
  const runCase = async i => {
    calls.push(i);
    active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 8));
    active--;
    return { case: i + 1, ...(i === 1 ? WA : AC) };
  };
  const { results } = await runWithSubtasks(cases, [{ id: '1', bundled: true, depends_on: [] }], runCase, { workers: 2 });
  assert.ok(peak <= 2, `并发峰值应不超过 2，实际 ${peak}`);
  assert.deepEqual([...calls].sort((x, y) => x - y), [0, 1, 2, 4]);
  assert.equal(results[3].status, 'SKIP');
  assert.equal(results[0].status, 'AC');
  assert.equal(results[2].status, 'AC');
  assert.equal(results[4].status, 'AC');
});

test('防御：配置出现循环依赖时不会死循环，相关子任务整体跳过', async () => {
  const cases = [
    ['a', 'a', 1000, 256 * 1024 * 1024, 0, '1'],
    ['b', 'b', 1000, 256 * 1024 * 1024, 0, '2'],
  ];
  const defs = [{ id: '1', bundled: false, depends_on: ['2'] }, { id: '2', bundled: false, depends_on: ['1'] }];
  const calls = [];
  const { results, subtasks } = await runWithSubtasks(cases, defs, async i => {
    calls.push(i);
    return { case: i + 1, ...AC };
  }, { workers: 2 });
  assert.deepEqual(calls, []);
  assert.deepEqual(results.map(r => r.status), ['SKIP', 'SKIP']);
  assert.match(results[0].detail, /循环依赖/);
  assert.equal(subtasks.every(s => !s.passed), true);
});

// ---------- 题目存储与接口 ----------
function callRoute(method, url, user, params, body = {}) {
  const matched = router.match(method, url);
  assert.ok(matched, `路由应存在: ${method} ${url}`);
  const merged = { ...matched.params, ...(params || {}) };
  return matched.handler({ user, params: merged, query: {}, body, req: {}, res: {} });
}

test('测试点子任务字段与子任务配置：读写、校验与接口', () => {
  const owner = makeUser('owner');
  const pid = createProblem(owner, {
    title: `SUBTEST ${tag}`, description: 'subtask cases',
    sample_in: '1 2', sample_out: '3', time_limit: 1000, memory_limit: 128 * 1048576,
    domain: 'private',
  });
  created.problems.push(pid);
  const sampleSeq = 0;
  const s1 = addCase(pid, '1', '1', { subtask: '1' });
  const s2 = addCase(pid, '2', '2', { subtask: '2' });
  const s3 = addCase(pid, '3', '3', {});
  assert.equal(s1, 1); assert.equal(s2, 2); assert.equal(s3, 3);
  assert.throws(() => addCase(pid, '4', '4', { subtask: 'bad id' }), /子任务编号/);
  assert.throws(() => addCase(pid, '4', '4', { subtask: 'A' }), /子任务编号/);
  assert.throws(() => addCase(pid, '4', '4', { subtask: '0' }), /子任务编号/);

  // 样例点不能归入子任务；非法编号拒绝
  updateCase(pid, sampleSeq, { subtask: '1' });
  let view = getCaseView(pid);
  assert.equal(view[sampleSeq].subtask, '');
  assert.equal(view[s1].subtask, '1');
  assert.equal(view[s2].subtask, '2');
  assert.equal(view[s3].subtask, '');
  assert.throws(() => updateCase(pid, s1, { subtask: 'x y' }), /子任务编号/);
  assert.throws(() => updateCase(pid, s1, { subtask: 'A' }), /子任务编号/);
  assert.throws(() => updateCase(pid, s1, { subtask: '01' }), /子任务编号/);
  assert.deepEqual(subtaskIdsOf(pid), ['1', '2']);
  assert.deepEqual(loadSubtaskCfg(pid), [
    { id: '1', bundled: false, depends_on: [] },
    { id: '2', bundled: false, depends_on: [] },
  ]);

  // 保存配置（捆绑 + 依赖）并持久化到 config.json
  const saved = saveSubtaskCfg(pid, [
    { id: '1', bundled: true, depends_on: ['2'] },
    { id: '2', bundled: false, depends_on: [] },
  ]);
  assert.deepEqual(saved, [
    { id: '1', bundled: true, depends_on: ['2'] },
    { id: '2', bundled: false, depends_on: [] },
  ]);
  assert.deepEqual(loadSubtaskCfg(pid), saved);
  const cfgFile = JSON.parse(fs.readFileSync(path.join(problemDir(pid), 'config.json'), 'utf8'));
  assert.deepEqual(cfgFile.subtasks, saved);
  assert.throws(() => saveSubtaskCfg(pid, [{ id: '1', bundled: true, depends_on: ['2'] }, { id: '2', bundled: true, depends_on: ['1'] }]), /形成环/);
  assert.throws(() => saveSubtaskCfg(pid, [{ id: '1', depends_on: ['nope'] }]), /不存在的子任务/);
  assert.throws(() => saveSubtaskCfg(pid, [{ id: '9', depends_on: [] }]), /没有对应/);
  assert.throws(() => saveSubtaskCfg(pid, [{ id: 'A', bundled: true, depends_on: [] }]), /子任务编号/);

  // 路由：GET cases 返回 subtasks 与各点 subtask；PUT subtasks 保存
  let r = callRoute('GET', '/api/problems/:pid/cases', owner, { pid: String(pid) });
  assert.equal(r.json.subtasks.length, 2);
  assert.equal(r.json.subtasks[0].bundled, true);
  assert.equal(r.json.cases.find(c => c.seq === s1).subtask, '1');
  r = callRoute('PUT', '/api/problems/:pid/cases/:seq', owner, { pid: String(pid), seq: String(s2) }, { subtask: '3' });
  assert.deepEqual(r.json, { ok: true });
  assert.equal(getCaseView(pid).find(c => c.seq === s2).subtask, '3');
  assert.deepEqual(subtaskIdsOf(pid), ['1', '3']);
  // 原 '2' 已无对应测试点：读取时自动过滤，只剩 '1'（其依赖 2 也被过滤）与 3
  assert.deepEqual(loadSubtaskCfg(pid), [
    { id: '1', bundled: true, depends_on: [] },
    { id: '3', bundled: false, depends_on: [] },
  ]);
  r = callRoute('PUT', '/api/problems/:pid/subtasks', owner, { pid: String(pid) }, {
    subtasks: [{ id: '1', bundled: false, depends_on: ['3'] }, { id: '3', bundled: true, depends_on: [] }],
  });
  assert.deepEqual(r.json.subtasks, [
    { id: '1', bundled: false, depends_on: ['3'] },
    { id: '3', bundled: true, depends_on: [] },
  ]);
  assert.throws(() => callRoute('PUT', '/api/problems/:pid/subtasks', owner, { pid: String(pid) }, {
    subtasks: [{ id: '1', depends_on: ['1'] }],
  }), /不能依赖自身/);
  // 清除测试点编号
  callRoute('PUT', '/api/problems/:pid/cases/:seq', owner, { pid: String(pid), seq: String(s2) }, { subtask: '' });
  assert.equal(getCaseView(pid).find(c => c.seq === s2).subtask, '');
  assert.deepEqual(subtaskIdsOf(pid), ['1']);
  assert.deepEqual(loadSubtaskCfg(pid), [{ id: '1', bundled: false, depends_on: [] }]);
  // 设为样例后清除子任务编号
  updateCase(pid, s1, { subtask: '4', is_sample: 1 });
  let v2 = getCaseView(pid);
  assert.equal(v2.find(c => c.seq === s1).is_sample, true);
  assert.equal(v2.find(c => c.seq === s1).subtask, '');
  assert.deepEqual(subtaskIdsOf(pid), []);
  // clearSubtaskCfg 清空 config.json 的 subtasks
  clearSubtaskCfg(pid);
  const cfgFile2 = JSON.parse(fs.readFileSync(path.join(problemDir(pid), 'config.json'), 'utf8'));
  assert.deepEqual(cfgFile2.subtasks, []);
});

test('批量设置/移出测试点子任务编号（含路由）', () => {
  const owner = makeUser('batch');
  const pid = createProblem(owner, {
    title: `SUBTEST BATCH ${tag}`, description: 'batch subtask cases',
    sample_in: '1 2', sample_out: '3', time_limit: 1000, memory_limit: 128 * 1048576,
    domain: 'private',
  });
  created.problems.push(pid);
  const a = addCase(pid, '1', '1', {});
  const b = addCase(pid, '2', '2', {});
  const c = addCase(pid, '3', '3', {});
  assert.deepEqual([a, b, c], [1, 2, 3]);

  // 批量设为子任务 5
  let r = callRoute('POST', '/api/problems/:pid/cases/batch-subtask', owner, { pid: String(pid) }, { seqs: [a, b], subtask: '5' });
  assert.deepEqual(r.json, { updated: 2, subtask: '5' });
  assert.deepEqual(subtaskIdsOf(pid), ['5']);
  assert.deepEqual(loadSubtaskCfg(pid), [{ id: '5', bundled: false, depends_on: [] }]);
  let view = getCaseView(pid);
  assert.equal(view.find(x => x.seq === a).subtask, '5');
  assert.equal(view.find(x => x.seq === b).subtask, '5');
  assert.equal(view.find(x => x.seq === c).subtask, '');

  // 包含样例点时自动忽略样例，只处理正式测试点
  r = callRoute('POST', '/api/problems/:pid/cases/batch-subtask', owner, { pid: String(pid) }, { seqs: [0, c], subtask: '7' });
  assert.deepEqual(r.json, { updated: 1, subtask: '7' });
  view = getCaseView(pid);
  assert.equal(view.find(x => x.seq === 0).subtask, '');
  assert.equal(view.find(x => x.seq === c).subtask, '7');

  // 批量移出子任务（subtask 为空）
  r = callRoute('POST', '/api/problems/:pid/cases/batch-subtask', owner, { pid: String(pid) }, { seqs: [a, b], subtask: '' });
  assert.deepEqual(r.json, { updated: 2, subtask: '' });
  assert.deepEqual(subtaskIdsOf(pid), ['7']);
  view = getCaseView(pid);
  assert.equal(view.find(x => x.seq === a).subtask, '');
  assert.equal(view.find(x => x.seq === b).subtask, '');
  assert.equal(view.find(x => x.seq === c).subtask, '7');

  // 批量改到另一个子任务并合并
  r = callRoute('POST', '/api/problems/:pid/cases/batch-subtask', owner, { pid: String(pid) }, { seqs: [a, c], subtask: '3' });
  assert.deepEqual(r.json, { updated: 2, subtask: '3' });
  assert.deepEqual(subtaskIdsOf(pid), ['3']);
  assert.deepEqual(getCaseView(pid).filter(x => x.subtask === '3').map(x => x.seq), [a, c]);

  // 参数校验
  assert.throws(() => batchSetCaseSubtask(pid, [], '1'), /至少选择一个/);
  assert.throws(() => batchSetCaseSubtask(pid, [0], '1'), /样例/);
  assert.throws(() => batchSetCaseSubtask(pid, [999], '1'), /不存在/);
  assert.throws(() => batchSetCaseSubtask(pid, [a], 'A'), /子任务编号/);
  assert.throws(() => batchSetCaseSubtask(pid, [a], '0'), /子任务编号/);
  assert.throws(() => batchSetCaseSubtask(pid, ['x'], '1'), /序号不合法/);
  assert.throws(() => callRoute('POST', '/api/problems/:pid/cases/batch-subtask', owner, { pid: String(pid) }, { seqs: [a], subtask: '01' }), /子任务编号/);
});

test('normalizeJob 保留 subtasks 配置字段', () => {
  const defs = [{ id: '1', bundled: true, depends_on: [] }];
  const job = normalizeJob({ sid: 1, pid: 2, subtasks: defs });
  assert.deepEqual(job.subtasks, defs);
  assert.equal(normalizeJob({ sid: 1 }).subtasks, undefined);
});
