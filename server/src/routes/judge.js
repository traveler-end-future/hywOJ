import { db } from '../db.js';
import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import { submit as doSubmit, submissionView, rejudge, parseO2Option, deleteSubmission, runOnInput, judgeQueueStatus, sandboxStatus, pauseJudge, stopAllJudges, cancelJudge, canViewSubmissionCode, redactSubmissionDetail } from '../core/judge.js';
import { hasPerm, canManage, isSuperUser } from '../auth.js';
import { RUN_MIN_GAP } from '../config.js';
import {
  listJudgeNodes, addJudgeNode, updateJudgeNode, deleteJudgeNode, probeJudgeNodes,
} from '../core/judgeNodes.js';

const lastRun = new Map();

export function registerJudgeRoutes(r) {
  r.post('/api/submit', ctx => {
    const u = needLogin(ctx);
    const sid = doSubmit(u, ctx.body, ctx.ip);
    return ok({ id: sid }, { status: 201 });
  });

  r.get('/api/submissions', ctx => {
    const where = []; const args = [];
    if (ctx.query.uid) { where.push('uid=?'); args.push(parseInt(ctx.query.uid, 10)); }
    if (ctx.query.pid) { where.push('problem_id=?'); args.push(parseInt(ctx.query.pid, 10)); }
    if (ctx.query.contest_id) { where.push('contest_id=?'); args.push(parseInt(ctx.query.contest_id, 10)); }
    if (ctx.query.status) { where.push('status=?'); args.push(ctx.query.status); }
    if (ctx.query.username) { where.push('username LIKE ?'); args.push(`%${ctx.query.username}%`); }
    if (ctx.query.vp === '1') where.push('COALESCE(vp,0)>0');
    else if (ctx.query.vp !== 'all') where.push('COALESCE(vp,0)=0');
    const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const page = Math.max(1, parseInt(ctx.query.page || '1', 10));
    // Page size is fixed by the server; client-supplied size is ignored.
    const size = 20;
    const total = db.prepare(`SELECT COUNT(*) n FROM submissions ${sql}`).get(...args).n;
    // 排序固定为“提交时间（id）”，可选按分数/耗时；任何排序都再以 id 兜底，避免同分乱序。
    const sortKey = String(ctx.query.sort || 'time');
    const order = sortKey === 'score' ? 'score DESC, id DESC'
      : sortKey === 'runtime' ? 'runtime ASC, id DESC'
      : sortKey === 'time_asc' ? 'id ASC'
      : 'id DESC';
    const rows = db.prepare(`SELECT id,uid,username,problem_id,contest_id,language,o2,status,score,runtime,created_at,hacked,locked,vp FROM submissions ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, size, (page - 1) * size);
    return ok({ total, page, size, submissions: rows.map(x => submissionView(x)) });
  });

  r.get('/api/submissions/:sid', ctx => {
    const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(parseId(ctx, 'sid'));
    if (!row) fail('提交记录不存在', 404);
    const p = db.prepare('SELECT domain,owner_uid FROM problems WHERE id=?').get(row.problem_id);
    const allowed = canViewSubmissionCode(ctx.user, row, p);
    const out = submissionView(row, { withCode: allowed });
    out.code_visible = allowed;
    if (!allowed) {
      // 普通用户看不到代码，但仍可查看测试点信息（去掉 expected/got 等敏感字段）。
      delete out.code;
      out.detail_obj = redactSubmissionDetail(out.detail_obj);
      if (out.detail) {
        try {
          const parsed = JSON.parse(out.detail);
          if (parsed && typeof parsed === 'object') out.detail = JSON.stringify(redactSubmissionDetail(parsed));
        } catch { /* 非 JSON 的编译错误文本等保持原样 */ }
      }
    }
    return ok({ submission: out });
  });

  r.post('/api/run', async ctx => {
    const u = needLogin(ctx);
    if (u.is_muted) fail('你已被禁言', 403);
    const last = lastRun.get(u.uid) || 0;
    if (Date.now() - last < RUN_MIN_GAP * 1000) fail('自测太频繁，请稍后再试', 429);
    lastRun.set(u.uid, Date.now());
    return ok(await awaitRun(ctx));
  });

  r.post('/api/admin/rejudge/batch', ctx => {
    needPerm(ctx, 'rejudge');
    const ids = Array.isArray(ctx.body.ids) ? ctx.body.ids.slice(0, 200) : [];
    const o2 = parseO2Option(ctx.body.o2);
    let n = 0;
    for (const id of ids) {
      if (rejudge(parseInt(id, 10), o2 === null ? {} : { o2 })) n++;
    }
    return ok({ count: n });
  });
  // 注意：/batch 必须注册在 /:sid 之前，否则会被当成 sid 解析并报参数格式不正确。
  r.post('/api/admin/rejudge/:sid', ctx => {
    needPerm(ctx, 'rejudge');
    // full=true：不启用二分评测外推，全部测试点实测（用于复核被推断 TLE 的提交）。
    const o2 = parseO2Option(ctx.body && ctx.body.o2);
    return ok({ ok: rejudge(parseId(ctx, 'sid'), { full: !!(ctx.body && ctx.body.full), ...(o2 === null ? {} : { o2 }) }) });
  });
  r.post('/api/admin/judge/pause', ctx => { needPerm(ctx, 'rejudge'); return ok({ paused: pauseJudge(ctx.body.paused !== false) }); });
  // 按题目 / 按比赛暂停或恢复评测；暂停期间这些题目的新提交会被拒绝（不产生评测记录）。
  r.get('/api/admin/judge/paused', ctx => {
    needPerm(ctx, 'rejudge');
    return ok({
      global: !!judgeQueueStatus().paused,
      problems: db.prepare('SELECT id,title FROM problems WHERE COALESCE(judge_paused,0)=1 ORDER BY id').all(),
      contests: db.prepare('SELECT id,title FROM contests WHERE COALESCE(judge_paused,0)=1 ORDER BY id').all(),
    });
  });
  r.post('/api/admin/judge/pause-target', ctx => {
    needPerm(ctx, 'rejudge');
    const scope = String(ctx.body.scope || '');
    const target = parseInt(ctx.body.target, 10);
    const on = ctx.body.on === true || ctx.body.on === 1 || ctx.body.on === '1';
    if (!target || target <= 0) fail('请输入题目或比赛编号', 400);
    if (scope === 'problem') {
      if (!db.prepare('SELECT 1 FROM problems WHERE id=?').get(target)) fail('题目不存在', 404);
      db.prepare('UPDATE problems SET judge_paused=? WHERE id=?').run(on ? 1 : 0, target);
      return ok({ ok: true, message: `题目 #${target} 评测已${on ? '暂停' : '恢复'}` });
    }
    if (scope === 'contest') {
      if (!db.prepare('SELECT 1 FROM contests WHERE id=?').get(target)) fail('比赛不存在', 404);
      db.prepare('UPDATE contests SET judge_paused=? WHERE id=?').run(on ? 1 : 0, target);
      return ok({ ok: true, message: `比赛 #${target} 评测已${on ? '暂停' : '恢复'}` });
    }
    fail('范围只能是 problem 或 contest', 400);
  });
  r.post('/api/admin/judge/stop', ctx => { needPerm(ctx, 'rejudge'); return ok({ stopped: stopAllJudges() }); });
  r.post('/api/admin/judge/cancel/:sid', ctx => { needPerm(ctx, 'rejudge'); cancelJudge(parseId(ctx, 'sid')); return ok({ ok: true }); });
  r.get('/api/admin/judge/status', ctx => { needPerm(ctx, 'rejudge'); return ok(judgeQueueStatus()); });
  r.get('/api/admin/sandbox', ctx => { needPerm(ctx, 'rejudge'); return ok(sandboxStatus()); });

  // 远程评测节点管理（增删改查 + 健康探测）
  r.get('/api/admin/judge-nodes', ctx => {
    needPerm(ctx, 'rejudge');
    return ok({ nodes: listJudgeNodes(), local: judgeQueueStatus() });
  });
  r.post('/api/admin/judge-nodes', ctx => {
    needPerm(ctx, 'rejudge');
    return ok({ node: addJudgeNode(ctx.body || {}) }, { status: 201 });
  });
  r.put('/api/admin/judge-nodes/:id', ctx => {
    needPerm(ctx, 'rejudge');
    return ok({ node: updateJudgeNode(parseId(ctx), ctx.body || {}) });
  });
  r.delete('/api/admin/judge-nodes/:id', ctx => {
    needPerm(ctx, 'rejudge');
    deleteJudgeNode(parseId(ctx));
    return ok({ ok: true });
  });
  r.post('/api/admin/judge-nodes/probe', async ctx => {
    needPerm(ctx, 'rejudge');
    const id = parseInt(ctx.body?.id || 0, 10) || 0;
    return ok(await probeJudgeNodes(id));
  });

  r.delete('/api/admin/submissions/:sid', ctx => {
    needPerm(ctx, 'submit');
    deleteSubmission(parseId(ctx, 'sid'));
    return ok({ ok: true });
  });
  r.post('/api/admin/submissions/delete', ctx => {
    needPerm(ctx, 'submit');
    const ids = Array.isArray(ctx.body.ids) ? ctx.body.ids.slice(0, 500).map(x => parseInt(x, 10)).filter(Boolean) : [];
    let count = 0;
    for (const id of ids) if (deleteSubmission(id, { silent: true })) count++;
    return ok({ count });
  });
}

async function awaitRun(ctx) {
  const lang = String(ctx.body.language || '');
  const code = String(ctx.body.code || '');
  if (!['cpp14', 'python3', 'plusc'].includes(lang)) fail('不支持的语言', 400);
  if (code.length < 5 || code.length > 65536) fail('代码长度不合法', 400);
  const wantO2 = ctx.body.o2 === true || ctx.body.o2 === 1 || ctx.body.o2 === '1' || ctx.body.o2 === 'true';
  const o2 = (lang === 'cpp14' || lang === 'plusc') && wantO2;
  const result = await runOnInput(code, lang, ctx.body.input || '', { tl: Math.min(5000, parseInt(ctx.body.time_limit || '1000', 10)), o2, enforce: true });
  return result;
}
