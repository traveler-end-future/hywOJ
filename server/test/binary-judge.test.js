import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { createProblem, updateProblem, deleteProblem, problemDir, problemView } from '../src/core/problems.js';
import {
  normalizeBinaryThreshold, binaryConfigFromRow, resolveBinarySettings,
  caseInputSize, isFarTimeout, runBinaryProbePlan,
  BINARY_THRESHOLD_MIN, BINARY_THRESHOLD_MAX, BINARY_THRESHOLD_DEFAULT,
} from '../src/core/binaryJudge.js';
import { normalizeJob } from '../src/core/judge.js';

initDb();
const tag = `bintest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [] };

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  const u = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
  created.users.push(u.uid);
  return u;
}

function makeProblem(owner, data = {}) {
  const pid = createProblem(owner, { title: `${tag} problem`, description: 'desc', ...data });
  created.problems.push(pid);
  return pid;
}

test.after(() => {
  for (const pid of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM users WHERE uid IN (SELECT uid FROM users WHERE username LIKE ?)').run(`${tag}_%`);
});

function tuple(size, tl = 1000, score = 10) {
  return ['x'.repeat(size), '', tl, 256 * 1024 * 1024, score];
}
const AC = { status: 'AC', runtime: 10, score: 10 };
const FAR = { status: 'TLE', runtime: 3500, score: 0 };

test('二分评测阈值校验：默认 3×，范围 2× ~ 10×', () => {
  assert.equal(BINARY_THRESHOLD_DEFAULT, 3);
  assert.equal(BINARY_THRESHOLD_MIN, 2);
  assert.equal(BINARY_THRESHOLD_MAX, 10);
  assert.equal(normalizeBinaryThreshold(3), 3);
  assert.equal(normalizeBinaryThreshold('2.5'), 2.5);
  assert.equal(normalizeBinaryThreshold(2), 2);
  assert.equal(normalizeBinaryThreshold(10), 10);
  assert.equal(normalizeBinaryThreshold(1.9), null);
  assert.equal(normalizeBinaryThreshold(10.1), null);
  assert.equal(normalizeBinaryThreshold('abc'), null);
  assert.deepEqual(binaryConfigFromRow({}), { enabled: false, threshold: 3 });
  assert.deepEqual(binaryConfigFromRow({ binary_judge: 1, binary_threshold: 4.5 }), { enabled: true, threshold: 4.5 });
  assert.deepEqual(binaryConfigFromRow({ binary_judge: 1, binary_threshold: 99 }), { enabled: true, threshold: 10 });
});

test('只有启用二分评测时才能调整外推阈值', () => {
  const disabled = { binary_judge: 0, binary_threshold: 3 };
  assert.deepEqual(resolveBinarySettings({}, { binary_judge: false }), { enabled: false, threshold: 3 });
  assert.throws(() => resolveBinarySettings(disabled, { binary_threshold: 5 }), /请先启用二分评测/);
  assert.throws(() => resolveBinarySettings({}, { binary_judge: false, binary_threshold: 5 }), /请先启用二分评测/);
});

test('启用后可设置阈值，关闭后保留阈值且不允许同时修改', () => {
  const enabled = resolveBinarySettings({}, { binary_judge: true });
  assert.deepEqual(enabled, { enabled: true, threshold: 3 });
  const custom = resolveBinarySettings({}, { binary_judge: true, binary_threshold: 2.5 });
  assert.deepEqual(custom, { enabled: true, threshold: 2.5 });
  assert.throws(() => resolveBinarySettings({}, { binary_judge: true, binary_threshold: 11 }), /2× ~ 10×/);
  assert.throws(() => resolveBinarySettings({}, { binary_judge: true, binary_threshold: 1.5 }), /2× ~ 10×/);
  const disabled = resolveBinarySettings({ binary_judge: 1, binary_threshold: 6 }, { binary_judge: false });
  assert.deepEqual(disabled, { enabled: false, threshold: 6 });
  assert.throws(() => resolveBinarySettings({ binary_judge: 1, binary_threshold: 6 }, { binary_judge: false, binary_threshold: 4 }), /请先启用二分评测/);
  // 关闭状态下的非法阈值应优先报范围错误
  assert.throws(() => resolveBinarySettings({}, { binary_threshold: 99 }), /2× ~ 10×/);
});

test('锚点“超得离谱”判定：TLE 且耗时达到时限 × 阈值', () => {
  assert.equal(isFarTimeout({ status: 'TLE', runtime: 3000 }, 1000, 3), true);
  assert.equal(isFarTimeout({ status: 'TLE', runtime: 2999 }, 1000, 3), false);
  assert.equal(isFarTimeout({ status: 'TLE', runtime: 1500 }, 1000, 3), false);
  assert.equal(isFarTimeout({ status: 'AC', runtime: 9000 }, 1000, 3), false);
  assert.equal(isFarTimeout({ status: 'WA', runtime: 9000 }, 1000, 3), false);
  assert.equal(caseInputSize(tuple(123)), 123);
});

test('二分探测：锚点外推超时的更大后缀，未外推的点全部保留实跑', async () => {
  const cases = [100, 200, 300, 400, 500, 600, 700, 800].map(n => tuple(n));
  const probed = [];
  const plan = await runBinaryProbePlan(cases, 3, async i => {
    probed.push(i);
    return i >= 4 ? FAR : AC;
  });
  // sizes 升序 100..800，取中值 index 4(size500) 超时离谱 → 低半区二分确认 index 2、3 均未超时
  assert.deepEqual(probed, [4, 2, 3]);
  assert.equal(plan.probes.length, 3);
  assert.deepEqual(plan.farAnchors.map(a => a.case), [5]);
  assert.deepEqual(plan.inferred.map(x => x.index), [5, 6, 7]);
  assert.ok(plan.inferred.every(x => x.anchor.case === 5));
  assert.equal(plan.sizes[7], 800);
});

test('二分探测：全部超时离谱时只实跑少量锚点，其余全部外推', async () => {
  const cases = [100, 200, 300, 400, 500, 600, 700, 800].map(n => tuple(n));
  const seq = [];
  const plan = await runBinaryProbePlan(cases, 3, async i => { seq.push(i); return FAR; });
  assert.deepEqual(seq, [4, 2, 1, 0]);
  assert.deepEqual(plan.inferred.map(x => x.index), [3, 5, 6, 7]);
});

test('二分探测：仅最大点超时/普通 TLE 未达阈值时不做外推', async () => {
  const cases = [100, 200, 300, 400, 500, 600, 700, 800].map(n => tuple(n));
  const onlyMax = [];
  const plan1 = await runBinaryProbePlan(cases, 3, async i => {
    onlyMax.push(i);
    return i === 7 ? FAR : AC;
  });
  assert.deepEqual(onlyMax, [4, 6]); // 最大点无需探测（没有更大点可外推）
  assert.equal(plan1.inferred.length, 0);

  const mildTle = [];
  const plan2 = await runBinaryProbePlan(cases, 3, async i => {
    mildTle.push(i);
    return { status: 'TLE', runtime: 1200 };
  });
  assert.deepEqual(mildTle, [4, 6]);
  assert.equal(plan2.farAnchors.length, 0);
  assert.equal(plan2.inferred.length, 0);
});

test('二分探测：同规模测试点不外推；更大但时限更高的点不外推', async () => {
  const sameSize = [tuple(100), tuple(200), tuple(200), tuple(300)];
  const plan1 = await runBinaryProbePlan(sameSize, 3, async i => (i === 2 ? FAR : AC));
  // 中值落在第二个 size=200；仅严格更大(size 300) 的 index 3 被外推，同 size 的 index 1 不推断
  assert.deepEqual(plan1.inferred.map(x => x.index), [3]);

  const higherLimit = [tuple(100), tuple(200), tuple(300, 1000), tuple(400, 2000)];
  const plan2 = await runBinaryProbePlan(higherLimit, 3, async i => (i === 2 ? FAR : AC));
  assert.equal(plan2.inferred.length, 0);
  const lowerLimit = [tuple(100), tuple(200), tuple(300, 1000), tuple(400, 500)];
  const plan3 = await runBinaryProbePlan(lowerLimit, 3, async i => (i === 2 ? FAR : AC));
  assert.deepEqual(plan3.inferred.map(x => x.index), [3]);
});

test('二分探测：规模全相同或取消时不探测/立即停止', async () => {
  const equal = [tuple(100), tuple(100), tuple(100)];
  let called = 0;
  const p1 = await runBinaryProbePlan(equal, 3, async () => { called++; return FAR; });
  assert.equal(called, 0);
  assert.equal(p1.inferred.length, 0);
  assert.equal(p1.probes.length, 0);

  const cases = [100, 200, 300, 400, 500, 600, 700, 800].map(n => tuple(n));
  let count = 0;
  const p2 = await runBinaryProbePlan(cases, 3, async () => { count++; return FAR; }, { isCancelled: () => count >= 1 });
  assert.equal(count, 1);
  assert.equal(p2.probes.length, 1);
  assert.equal(p2.inferred.length, 0, '取消后不应继续外推');
});

test('两个测试点：小规模锚点超时离谱可外推更大者', async () => {
  const cases = [tuple(100), tuple(200)];
  const seq = [];
  const plan = await runBinaryProbePlan(cases, 3, async i => { seq.push(i); return FAR; });
  assert.deepEqual(seq, [0]);
  assert.deepEqual(plan.inferred.map(x => x.index), [1]);
});

test('题目保存二分评测配置：启用/阈值/关闭与配置同步', () => {
  const owner = makeUser('owner');
  const pid = makeProblem(owner, { binary_judge: true, binary_threshold: 4 });
  let row = db.prepare('SELECT binary_judge,binary_threshold FROM problems WHERE id=?').get(pid);
  assert.equal(row.binary_judge, 1);
  assert.equal(row.binary_threshold, 4);
  assert.equal(problemView(owner, pid).binary_judge, 1);
  assert.equal(problemView(owner, pid).binary_threshold, 4);
  const cfg = JSON.parse(fs.readFileSync(`${problemDir(pid)}/config.json`, 'utf8'));
  assert.equal(cfg.binary_judge, 1);
  assert.equal(cfg.binary_threshold, 4);

  // 未启用时调整阈值被拒绝
  assert.throws(() => updateProblem(owner, pid, { binary_judge: false, binary_threshold: 5 }), /请先启用二分评测/);
  updateProblem(owner, pid, { binary_threshold: 2.5 });
  row = db.prepare('SELECT binary_judge,binary_threshold FROM problems WHERE id=?').get(pid);
  assert.equal(row.binary_threshold, 2.5);

  // 非法阈值被拒绝
  assert.throws(() => updateProblem(owner, pid, { binary_threshold: 10.5 }), /2× ~ 10×/);
  // 关闭后保留阈值，且不能再直接改阈值
  updateProblem(owner, pid, { binary_judge: false });
  row = db.prepare('SELECT binary_judge,binary_threshold FROM problems WHERE id=?').get(pid);
  assert.equal(row.binary_judge, 0);
  assert.equal(row.binary_threshold, 2.5);
  assert.throws(() => updateProblem(owner, pid, { binary_threshold: 4 }), /请先启用二分评测/);

  // 重新启用且未传阈值：沿用保存的 2.5
  updateProblem(owner, pid, { binary_judge: true });
  row = db.prepare('SELECT binary_judge,binary_threshold FROM problems WHERE id=?').get(pid);
  assert.equal(row.binary_judge, 1);
  assert.equal(row.binary_threshold, 2.5);

  // 创建时未启用却指定阈值被拒绝
  assert.throws(() => makeProblem(owner, { binary_judge: false, binary_threshold: 4 }), /请先启用二分评测/);
  // 创建默认关闭、阈值 3
  const pid2 = makeProblem(owner);
  const row2 = db.prepare('SELECT binary_judge,binary_threshold FROM problems WHERE id=?').get(pid2);
  assert.equal(row2.binary_judge, 0);
  assert.equal(row2.binary_threshold, 3);
});

test('normalizeJob 保留完整重测标记 no_binary', () => {
  const job = normalizeJob({ sid: 1, language: 'cpp14', code: 'x', pid: 2, no_binary: true });
  assert.equal(job.no_binary, true);
  assert.equal(normalizeJob({}).no_binary, false);
});
