import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, db } from '../src/db.js';
import { USERS_DIR } from '../src/config.js';
import { buildProgressDetail, submit, submissionView } from '../src/core/judge.js';
import { createProblem, deleteProblem, addCase, saveSubtaskCfg, problemDir } from '../src/core/problems.js';
import { runWithSubtasks } from '../src/core/subtasks.js';
import { mergeProgressResults } from '../../web/src/submissionProgress.js';

// 评测中进度：提交后立即写入测试点结构（judging 进度），评测过程中逐点补入结果；
// 前端把未完成的测试点补成「评测中」占位，先按原格式渲染，已完成的展示真实结果。

initDb();

const tag = `jprog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
    try { db.prepare('DELETE FROM notifications WHERE uid=?').run(uid); } catch { /* ignore */ }
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
    try {
      for (const d of fs.existsSync(USERS_DIR) ? fs.readdirSync(USERS_DIR) : []) {
        if (d.startsWith(`${uid}_`)) fs.rmSync(path.join(USERS_DIR, d), { recursive: true, force: true });
      }
    } catch { /* ignore */ }
  }
});

test('进度结构：包含全部测试点与子任务分组，可附带已完成的 results 与生成式信息', () => {
  const MB = 1024 * 1024;
  const cases = [
    ['in1', 'out1', 1000, 256 * MB, 10, '1'],
    ['in2', 'out2', 2000, 128 * MB, 20, '1'],
    ['in3', 'out3', 1000, 256 * MB, 30, ''],
    ['in4', 'out4', 500, 64 * MB, 40, ''],
  ];
  const subtasks = [{ id: '1', bundled: true, depends_on: [] }];
  const base = buildProgressDetail({ cases, subtasks });
  assert.equal(base.judging, true);
  assert.equal(base.max_score, 100);
  assert.deepEqual(base.cases.map(c => [c.case, c.limit_ms, c.limit_mem, c.score, c.subtask]), [
    [1, 1000, 256 * MB, 10, '1'],
    [2, 2000, 128 * MB, 20, '1'],
    [3, 1000, 256 * MB, 30, ''],
    [4, 500, 64 * MB, 40, ''],
  ]);
  assert.deepEqual(base.subtasks, [{ id: '1', bundled: true, depends_on: [], cases: [1, 2] }]);
  assert.deepEqual(base.results, []);

  const partial = buildProgressDetail({
    cases, subtasks,
    gen: { mode: 'generated', base_seed: 42, points: 4 },
    results: [{ case: 1, status: 'AC', score: 10, runtime: 12 }, null],
  });
  assert.equal(partial.results.length, 1);
  assert.deepEqual(partial.gen, { mode: 'generated', base_seed: 42, points: 4 });
});

test('前端合并进度：已完成的点展示结果，未完成的点标记 JUDGING 并保留时限/子任务', () => {
  const MB = 1024 * 1024;
  const progress = buildProgressDetail({
    cases: [
      ['', '', 1000, 256 * MB, 10, '1'],
      ['', '', 2000, 128 * MB, 20, '1'],
      ['', '', 1500, 512 * MB, 30, '2'],
    ],
    subtasks: [{ id: '1', bundled: true, depends_on: [] }, { id: '2', bundled: false, depends_on: ['1'] }],
    results: [{ case: 1, status: 'WA', score: 0, runtime: 7, memory: 1024, detail: '答案错误' }],
  });
  const merged = mergeProgressResults(progress);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    [merged[0].status, merged[0].runtime, merged[0].memory, merged[0].limit_ms, merged[0].subtask, merged[0].judging],
    ['WA', 7, 1024, 1000, '1', undefined],
  );
  assert.equal(merged[0].detail, '答案错误');
  // 未完成的测试点补 JUDGING 占位
  assert.equal(merged[1].status, 'JUDGING');
  assert.equal(merged[1].judging, true);
  assert.equal(merged[1].limit_ms, 2000);
  assert.equal(merged[1].limit_mem, 128 * MB);
  assert.equal(merged[1].subtask, '1');
  assert.equal(merged[2].status, 'JUDGING');
  assert.equal(merged[2].subtask, '2');
  // 非进度结构不处理
  assert.deepEqual(mergeProgressResults(null), []);
  assert.deepEqual(mergeProgressResults({ judging: true, cases: [] }), []);
});

test('子任务评测逐点回调 onResult：完成一个点立即通知（跳过点也回调），用于实时进度', async () => {
  const cases = [['', '', 1000, 1000, 0, '1'], ['', '', 1000, 1000, 0, '1']];
  const seen = [];
  const res = await runWithSubtasks(cases, [{ id: '1', bundled: true, depends_on: [] }], async i => (
    i === 0
      ? { case: 1, status: 'WA', score: 0, runtime: 1, memory: 0 }
      : { case: 2, status: 'AC', score: 0, runtime: 1, memory: 0 }
  ), { workers: 1, onResult: (i, r) => seen.push([i, r.status]) });
  assert.deepEqual(seen, [[0, 'WA'], [1, 'SKIP']]);
  assert.equal(res.results[1].status, 'SKIP');
});

test('提交后立即写入评测进度结构（PENDING 阶段即可渲染测试点），submissionView 可解析', () => {
  const owner = makeUser('owner');
  const pid = createProblem(owner, {
    title: `${tag} progress`, description: 'd', time_limit: 1234, memory_limit: 128 * 1024 * 1024,
  });
  created.push(pid);
  addCase(pid, '1\n', '2\n', { is_sample: true });
  addCase(pid, '1\n', '1\n', { time_limit: 1000, memory_limit: 64 * 1024 * 1024, subtask: '2' });
  addCase(pid, '2\n', '2\n', { time_limit: 2000, memory_limit: 128 * 1024 * 1024 });
  saveSubtaskCfg(pid, [{ id: '2', bundled: true, depends_on: [] }]);

  const sid = submit(owner, { problem_id: pid, language: 'cpp14', code: 'int main(){ return 0; }\n// progress' });
  const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(sid);
  assert.equal(row.status, 'PENDING');
  const view = submissionView(row);
  assert.equal(view.detail_obj.judging, true);
  assert.equal(view.detail_obj.cases.length, 2);
  assert.deepEqual(
    view.detail_obj.cases.map(c => [c.case, c.limit_ms, c.limit_mem, c.subtask]),
    [[1, 1000, 64 * 1024 * 1024, '2'], [2, 2000, 128 * 1024 * 1024, '']],
  );
  assert.deepEqual(view.detail_obj.subtasks, [{ id: '2', bundled: true, depends_on: [], cases: [1] }]);
  assert.deepEqual(view.detail_obj.results, []);
});
