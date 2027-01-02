import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import {
  createProblem, updateProblem, deleteProblem, problemView, listProblems,
  canEditProblem, canViewProblem, canDownloadCase, setProblemLock, getCaseView, updateCase, addCase, addCases, deleteCase,
  batchSetCaseScore, resetDefaultCaseScores,
  listAttachments, addAttachment, deleteAttachment, attachmentPath, loadCaseCfg, problemDir,
  caseTotalTime, caseCount, loadSubtaskCfg, saveSubtaskCfg, batchSetCaseSubtask,
  isSpecialJudgeProblem, checkerExists, readChecker, saveChecker, deleteChecker,
  isInteractiveTag, isCommunicationTag, isInteractiveProblem, interactiveLibExists, readInteractiveLib, saveInteractiveLib, deleteInteractiveLib,
} from '../core/problems.js';
import { hasPerm } from '../auth.js';
import { assertNoSensitive } from '../core/sensitive.js';
import { normalizeDataMode, readGenConfig, saveGenConfig, randomSeed, parseSeed, generatePoint } from '../core/generator.js';
import { listSolutions } from '../core/content.js';
import { contestSolutionBlock } from '../core/contestHide.js';
import { intOr } from '../util.js';

function requireEdit(ctx, pid) {
  const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
  if (!p) fail('题目不存在', 404);
  const [o, msg] = canEditProblem(ctx.user, pid, p.owner_uid);
  if (!o) fail(msg, 403);
  return p;
}

// 题目可见性校验：私有题、仅链接题对无权者不可见；比赛赛题需从包含它的比赛页面查看（?contest=）。
function contestIdOf(ctx) {
  return intOr(ctx.query?.contest ?? ctx.query?.contest_id ?? 0);
}

function requireVisible(ctx, pid) {
  const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
  if (!p) fail('题目不存在', 404);
  if (!canViewProblem(ctx.user, p, { contestId: contestIdOf(ctx) })) {
    fail(p.domain === 'contest' ? '该题为比赛赛题，请从对应的比赛页面查看' : '题目不可见', 403);
  }
  return p;
}

// Regular users (no problem permission) may not configure a total time limit over 60s.
// Administrators are exempt. totalMs is the sum the problem would have after the edit.
function guardTotalTime(user, pid, totalMs) {
  if (hasPerm(user, 'problem')) return;
  if ((Number(totalMs) || 0) > 60000) {
    fail(`本题测试点总时限合计 ${Math.ceil(totalMs / 1000)}s，超过普通用户 60s 的上限；请减少测试点或降低单点时限`, 400);
  }
}

// 空限统一以字节入库，这里拦截负数、0 以及前端重复换算导致的超大值（如 2^48）。
const MEM_MIN_BYTES = 1024 * 1024;
const MEM_MAX_BYTES = 64 * 1024 * 1024 * 1024;
function guardMemoryLimit(value) {
  if (value === undefined || value === null || value === '') return;
  const n = Number(value);
  if (!Number.isInteger(n) || n < MEM_MIN_BYTES || n > MEM_MAX_BYTES) {
    fail(`空间限制必须在 1MB ~ 64GB 之间（当前收到 ${value} 字节）`, 400);
  }
}

export function registerProblemRoutes(r) {
  r.get('/api/problems', ctx => ok(listProblems(ctx.user, {
    q: ctx.query.q, tag: ctx.query.tag, difficulty: ctx.query.difficulty,
    page: ctx.query.page, size: 30, sort: ctx.query.sort, scope: ctx.query.scope, domain: ctx.query.domain,
  })));

  r.post('/api/problems', ctx => {
    // 普通用户也可以创建题目（默认非公开）；加入主题库需通过「申请进入主题库」工单审核。
    const u = needLogin(ctx);
    guardMemoryLimit(ctx.body.memory_limit);
    return ok({ id: createProblem(u, ctx.body) }, { status: 201 });
  });

  r.get('/api/problems/:pid', ctx => ok(problemView(ctx.user, parseId(ctx, 'pid'), { contestId: contestIdOf(ctx) })));
  // 题目题解区：已通过审核的题解按人气排序，另附当前用户自己的待审/被驳回题解。
  r.get('/api/problems/:pid/solutions', ctx => {
    const pid = parseId(ctx, 'pid');
    requireVisible(ctx, pid);
    const [blocked, reason] = contestSolutionBlock(pid, ctx.user, contestIdOf(ctx));
    if (blocked) fail(reason, 403);
    return ok({ solutions: listSolutions(pid, ctx.user) });
  });
  r.put('/api/problems/:pid', ctx => {
    const u = needLogin(ctx); const pid = parseId(ctx, 'pid'); requireEdit({ ...ctx, user: u }, pid);
    // A problem-level limit is copied to every test case, so validate cases * new limit.
    if (ctx.body.time_limit !== undefined) guardTotalTime(u, pid, caseCount(pid) * (Number(ctx.body.time_limit) || 0));
    guardMemoryLimit(ctx.body.memory_limit);
    updateProblem(u, pid, ctx.body); return ok({ ok: true });
  });
  r.del('/api/problems/:pid', ctx => { const u = needLogin(ctx); const pid = parseId(ctx, 'pid'); requireEdit({ ...ctx, user: u }, pid); deleteProblem(u, pid); return ok({ ok: true }); });

  r.post('/api/problems/:pid/lock', ctx => {
    needLogin(ctx); const pid = parseId(ctx, 'pid');
    const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
    if (!p) fail('题目不存在', 404);
    if (!(Number(ctx.user.uid) === p.owner_uid || hasPerm(ctx.user, 'problem'))) fail('没有权限', 403);
    const msg = setProblemLock(pid, ctx.body.locked, ctx.user.uid);
    return ok({ locked: !!ctx.body.locked, msg });
  });

  r.get('/api/problems/:pid/cases', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    return ok({
      cases: getCaseView(pid), subtasks: loadSubtaskCfg(pid),
      data_mode: normalizeDataMode(p.data_mode), time_limit: p.time_limit, memory_limit: p.memory_limit,
      special_judge: isSpecialJudgeProblem(p),
      interactive: isInteractiveTag(p),
      communication: isCommunicationTag(p),
    });
  });

  // Special Judge 校验器（checker.cpp）：需要题目标签中包含「Special Judge」才能写入/删除。
  r.get('/api/problems/:pid/checker', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    const exists = checkerExists(pid);
    return ok({ special_judge: isSpecialJudgeProblem(p), exists, source: exists ? readChecker(pid) : '' });
  });
  r.put('/api/problems/:pid/checker', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    if (!isSpecialJudgeProblem(p)) fail('请先在题目编辑的标签中勾选「Special Judge」标签，再写入 checker.cpp', 400);
    const info = saveChecker(pid, ctx.body.source);
    return ok({ ok: true, exists: true, size: info.size });
  });
  r.del('/api/problems/:pid/checker', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    if (!isSpecialJudgeProblem(p)) fail('请先在题目编辑的标签中勾选「Special Judge」标签，再操作 checker.cpp', 400);
    deleteChecker(pid);
    return ok({ ok: true });
  });

  // 交互题 / 通信题交互库（interactive_lib.cpp）：需要同时勾选「交互题」（或「通信题」）与「Special Judge」标签。
  r.get('/api/problems/:pid/interactive-lib', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    const exists = interactiveLibExists(pid);
    return ok({
      interactive: isInteractiveTag(p), communication: isCommunicationTag(p),
      special_judge: isSpecialJudgeProblem(p),
      ready: isInteractiveProblem(p), exists, source: exists ? readInteractiveLib(pid) : '',
    });
  });
  r.put('/api/problems/:pid/interactive-lib', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    if (!isInteractiveTag(p)) fail('请先在题目编辑的标签中勾选「交互题」或「通信题」标签，再写入 interactive_lib.cpp', 400);
    if (!isSpecialJudgeProblem(p)) fail('交互题/通信题需要同时勾选「Special Judge」标签，再写入 interactive_lib.cpp', 400);
    const info = saveInteractiveLib(pid, ctx.body.source);
    return ok({ ok: true, exists: true, size: info.size });
  });
  r.del('/api/problems/:pid/interactive-lib', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    if (!isInteractiveTag(p) || !isSpecialJudgeProblem(p)) fail('交互题/通信题需要同时勾选「交互题」（或「通信题」）和「Special Judge」标签，再操作 interactive_lib.cpp', 400);
    deleteInteractiveLib(pid);
    return ok({ ok: true });
  });

  // 保存子任务配置（是否捆绑、依赖哪些子任务）；子任务编号本身写在测试点上。
  r.put('/api/problems/:pid/subtasks', ctx => {
    const pid = parseId(ctx, 'pid');
    requireEdit(ctx, pid);
    return ok({ subtasks: saveSubtaskCfg(pid, ctx.body.subtasks) });
  });

  // 生成式数据（gen）配置与预览：仅在生成式数据模式下可用。
  r.get('/api/problems/:pid/gen', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    return ok({ data_mode: normalizeDataMode(p.data_mode), ...readGenConfig(pid) });
  });
  r.put('/api/problems/:pid/gen', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    if (normalizeDataMode(p.data_mode) !== 'generated') fail('当前题目不是生成式数据模式，请先切换数据模式', 400);
    return ok(saveGenConfig(pid, ctx.body));
  });
  r.post('/api/problems/:pid/gen/preview', async ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    if (normalizeDataMode(p.data_mode) !== 'generated') fail('当前题目不是生成式数据模式', 400);
    const point = Math.max(1, Math.min(100000, parseInt(ctx.body.point, 10) || 1));
    const seed = (ctx.body.seed === undefined || ctx.body.seed === null || ctx.body.seed === '')
      ? randomSeed() : parseSeed(ctx.body.seed);
    const res = await generatePoint(pid, point, seed, {});
    const LIMIT = 20000;
    return ok({
      point: res.point, seed: res.seed, runtime: res.runtime || 0,
      input: res.input.length > LIMIT ? res.input.slice(0, LIMIT) : res.input,
      output: res.output.length > LIMIT ? res.output.slice(0, LIMIT) : res.output,
      input_size: Buffer.byteLength(res.input, 'utf8'), output_size: Buffer.byteLength(res.output, 'utf8'),
      truncated: res.input.length > LIMIT || res.output.length > LIMIT,
    });
  });
  r.put('/api/problems/:pid/cases/:seq', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    // Total after editing one case = sum of all other cases + this case's new limit.
    if (ctx.body.time_limit !== undefined) {
      const seq = parseId(ctx, 'seq');
      const old = loadCaseCfg(pid).cfg.find(t => t.seq === seq);
      const others = caseTotalTime(pid) - (old ? (Number(old.time_limit) || 0) : 0);
      guardTotalTime(ctx.user, pid, others + (Number(ctx.body.time_limit) || 0));
    }
    guardMemoryLimit(ctx.body.memory_limit);
    updateCase(pid, parseId(ctx, 'seq'), ctx.body); return ok({ ok: true });
  });
  // 生成式数据下批量添加测试点：沿用题目时空限制，按测试点序号依次派生。
  r.post('/api/problems/:pid/cases/batch', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireEdit(ctx, pid);
    if (normalizeDataMode(p.data_mode) !== 'generated') fail('批量添加测试点仅在生成式数据模式下可用', 400);
    const count = Number(ctx.body.count);
    if (!Number.isInteger(count) || count < 1 || count > 1000) fail('批量添加数量需在 1 ~ 1000 之间', 400);
    const problemTime = Number(p.time_limit) || 1000;
    guardTotalTime(ctx.user, pid, caseTotalTime(pid) + count * problemTime);
    const seqs = addCases(pid, count);
    return ok({ added: seqs.length, seqs }, { status: 201 });
  });
  // 批量对正式测试点设置/清除子任务编号（subtask 为空字符串表示移出子任务）。
  r.post('/api/problems/:pid/cases/batch-subtask', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    return ok(batchSetCaseSubtask(pid, ctx.body.seqs, ctx.body.subtask));
  });
  // 批量对正式测试点设置分值（必须为非负整数；样例点自动跳过）。
  r.post('/api/problems/:pid/cases/batch-score', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    return ok(batchSetCaseScore(pid, ctx.body.seqs, ctx.body.score));
  });
  // 将全部正式测试点的分值重置为默认规则（floor(100/N)，余数均摊到最后 r 个测试点）。
  r.post('/api/problems/:pid/cases/reset-scores', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    return ok(resetDefaultCaseScores(pid));
  });
  r.post('/api/problems/:pid/cases', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    guardMemoryLimit(ctx.body.memory_limit);
    const problemTime = Number(db.prepare('SELECT time_limit FROM problems WHERE id=?').get(pid)?.time_limit) || 1000;
    const caseTime = ctx.body.time_limit !== undefined && Number(ctx.body.time_limit) > 0 ? Number(ctx.body.time_limit) : problemTime;
    guardTotalTime(ctx.user, pid, caseTotalTime(pid) + caseTime);
    return ok({ seq: addCase(pid, ctx.body.input, ctx.body.output, {
      time_limit: ctx.body.time_limit, memory_limit: ctx.body.memory_limit, subtask: ctx.body.subtask,
      is_sample: ctx.body.is_sample, score: ctx.body.score,
    }) }, { status: 201 });
  });
  r.del('/api/problems/:pid/cases/:seq', ctx => { const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid); deleteCase(pid, parseId(ctx, 'seq')); return ok({ ok: true }); });

  r.get('/api/problems/:pid/files', ctx => {
    const pid = parseId(ctx, 'pid');
    requireVisible(ctx, pid);
    return ok({ files: listAttachments(pid) });
  });
  r.post('/api/problems/:pid/files', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    const file = ctx.file;
    if (!file) fail('请选择文件', 400);
    assertNoSensitive(ctx.user, ctx.body.note, file.originalname);
    return ok({ id: addAttachment(pid, file, ctx.user.uid, ctx.body.note) }, { status: 201 });
  });
  r.del('/api/problems/:pid/files/:fid', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    deleteAttachment(pid, parseId(ctx, 'fid'));
    return ok({ ok: true });
  });
  r.get('/api/problems/:pid/files/:fid/download', ctx => {
    const pid = parseId(ctx, 'pid');
    requireVisible(ctx, pid);
    const f = attachmentPath(pid, parseId(ctx, 'fid'));
    if (!f) fail('附件不存在', 404);
    db.prepare('UPDATE problem_files SET downloads=downloads+1 WHERE id=?').run(f.row.id);
    return ok(null, { file: { path: f.path, filename: f.filename } });
  });

  r.get('/api/problems/:pid/data/:seq/:ext', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = requireVisible(ctx, pid);
    // 扩展名只允许 in / out，其余一律拒绝，避免拼出任意文件名。
    const ext = String(ctx.params.ext || '').toLowerCase();
    if (ext !== 'in' && ext !== 'out') fail('文件类型只能是 in 或 out', 400);
    // 测试点序号必须是真实的整数序号。
    const raw = String(ctx.params.seq || '');
    if (!/^\d+$/.test(raw)) fail('测试点不存在', 404);
    const seq = Number(raw);
    const { cfg } = loadCaseCfg(pid);
    const c = cfg[seq];
    if (!c) fail('测试点不存在', 404);
    // 样例随题面公开，正式测试点只给出题人与题目管理员。
    const [allowed, msg] = canDownloadCase(ctx.user, p, c, { contestId: contestIdOf(ctx) });
    if (!allowed) fail(msg, 403);
    const file = `${seq}.${ext}`;
    const full = path.join(problemDir(pid), 'data', file);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) fail('测试数据文件不存在', 404);
    return ok(null, { file: { path: full, filename: file } });
  });
}
