import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { PROBLEMS_DIR } from '../config.js';
import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import {
  createProblem, updateProblem, deleteProblem, problemView, listProblems,
  canEditProblem, setProblemLock, getCaseView, updateCase, addCase, deleteCase,
  listAttachments, addAttachment, deleteAttachment, attachmentPath, loadCaseCfg,
  caseTotalTime, caseCount,
} from '../core/problems.js';
import { hasPerm } from '../auth.js';

function requireEdit(ctx, pid) {
  const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
  if (!p) fail('题目不存在', 404);
  const [o, msg] = canEditProblem(ctx.user, pid, p.owner_uid);
  if (!o) fail(msg, 403);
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

export function registerProblemRoutes(r) {
  r.get('/api/problems', ctx => ok(listProblems(ctx.user, {
    q: ctx.query.q, tag: ctx.query.tag, difficulty: ctx.query.difficulty,
    page: ctx.query.page, size: ctx.query.size, sort: ctx.query.sort,
  })));

  r.post('/api/problems', ctx => {
    const u = needLogin(ctx);
    const n = db.prepare('SELECT COUNT(*) n FROM problems WHERE owner_uid=?').get(u.uid).n;
    if (n >= 50 && !hasPerm(u, 'problem')) fail('普通用户最多创建 50 道题目', 403);
    return ok({ id: createProblem(u, ctx.body) }, { status: 201 });
  });

  r.get('/api/problems/:pid', ctx => ok(problemView(ctx.user, parseId(ctx, 'pid'))));
  r.put('/api/problems/:pid', ctx => {
    const u = needLogin(ctx); const pid = parseId(ctx, 'pid'); requireEdit({ ...ctx, user: u }, pid);
    // A problem-level limit is copied to every test case, so validate cases * new limit.
    if (ctx.body.time_limit !== undefined) guardTotalTime(u, pid, caseCount(pid) * (Number(ctx.body.time_limit) || 0));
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

  r.get('/api/problems/:pid/cases', ctx => { requireEdit(ctx, parseId(ctx, 'pid')); return ok({ cases: getCaseView(parseId(ctx, 'pid')) }); });
  r.put('/api/problems/:pid/cases/:seq', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    // Total after editing one case = sum of all other cases + this case's new limit.
    if (ctx.body.time_limit !== undefined) {
      const seq = parseId(ctx, 'seq');
      const old = loadCaseCfg(pid).cfg.find(t => t.seq === seq);
      const others = caseTotalTime(pid) - (old ? (Number(old.time_limit) || 0) : 0);
      guardTotalTime(ctx.user, pid, others + (Number(ctx.body.time_limit) || 0));
    }
    updateCase(pid, parseId(ctx, 'seq'), ctx.body); return ok({ ok: true });
  });
  r.post('/api/problems/:pid/cases', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    const { cfg } = loadCaseCfg(pid);
    const problemTime = Number(db.prepare('SELECT time_limit FROM problems WHERE id=?').get(pid)?.time_limit) || 1000;
    guardTotalTime(ctx.user, pid, caseTotalTime(pid) + problemTime);
    return ok({ seq: addCase(pid, ctx.body.input, ctx.body.output) }, { status: 201 });
  });
  r.del('/api/problems/:pid/cases/:seq', ctx => { const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid); deleteCase(pid, parseId(ctx, 'seq')); return ok({ ok: true }); });

  r.get('/api/problems/:pid/files', ctx => ok({ files: listAttachments(parseId(ctx, 'pid')) }));
  r.post('/api/problems/:pid/files', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    const file = ctx.file;
    if (!file) fail('请选择文件', 400);
    return ok({ id: addAttachment(pid, file, ctx.user.uid, ctx.body.note) }, { status: 201 });
  });
  r.del('/api/problems/:pid/files/:fid', ctx => {
    const pid = parseId(ctx, 'pid'); requireEdit(ctx, pid);
    deleteAttachment(pid, parseId(ctx, 'fid'));
    return ok({ ok: true });
  });
  r.get('/api/problems/:pid/files/:fid/download', ctx => {
    const f = attachmentPath(parseId(ctx, 'pid'), parseId(ctx, 'fid'));
    if (!f) fail('附件不存在', 404);
    db.prepare('UPDATE problem_files SET downloads=downloads+1 WHERE id=?').run(f.row.id);
    return ok(null, { file: { path: f.path, filename: f.filename } });
  });

  r.get('/api/problems/:pid/data/:seq/:ext', ctx => {
    const pid = parseId(ctx, 'pid');
    const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
    if (!p) fail('题目不存在', 404);
    const { cfg } = loadCaseCfg(pid);
    const seq = parseInt(ctx.params.seq, 10);
    const ext = ctx.params.ext === 'out' ? 'out' : 'in';
    if (!cfg[seq]) fail('测试点不存在', 404);
    const file = `${seq}.${ext}`;
    const full = path.join(PROBLEMS_DIR, String(pid), 'data', file);
    return ok(null, { file: { path: full, filename: file } });
  });
}
