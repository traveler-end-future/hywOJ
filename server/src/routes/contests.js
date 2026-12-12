import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import { listContests, getContest, createContest, updateContest, deleteContest, standings, contestSettings, contestPhase, contestBoardMode, activeVp, startVp, stopVp, CONTEST_RULES, ratingRanking } from '../core/contests.js';
import { hasPerm, isSuperUser } from '../auth.js';
import { db } from '../db.js';

export function registerContestRoutes(r) {
  r.get('/api/contests', ctx => ok(listContests(ctx.user, { page: ctx.query.page, size: ctx.query.size })));
  r.get('/api/contests/rules', ctx => ok({ rules: CONTEST_RULES.map(([key, label, desc]) => ({ key, label, desc })) }));

  r.post('/api/contests', ctx => {
    const u = needLogin(ctx);
    return ok({ id: createContest(u, ctx.body) }, { status: 201 });
  });

  r.get('/api/contests/:cid', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    const s = contestSettings(ct);
    const vp = ctx.user ? activeVp(ct.id, ctx.user.uid) : null;
    const mgr = ctx.user && (isSuperUser(ctx.user) || hasPerm(ctx.user, 'contest'));
    return ok({ contest: ct, settings: s, phase: contestPhase(ct), vp: vp ? { id: vp.id, start_at: vp.start_at, end_at: vp.end_at } : null, editable: !!mgr || (ctx.user && Number(ctx.user.uid) === Number(ct.owner_uid)) });
  });

  r.put('/api/contests/:cid', ctx => {
    const u = needLogin(ctx);
    updateContest(u, parseId(ctx, 'cid'), ctx.body);
    return ok({ ok: true });
  });
  r.del('/api/contests/:cid', ctx => { const u = needLogin(ctx); deleteContest(u, parseId(ctx, 'cid')); return ok({ ok: true }); });

  r.get('/api/contests/:cid/standings', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    return ok(standings(ct, ctx.user, { forceFull: ctx.query.full === '1', vpMode: ctx.query.vp === '1' }));
  });

  r.post('/api/contests/:cid/vp/start', ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    return ok({ id: startVp(ct, u) }, { status: 201 });
  });
  r.post('/api/contests/:cid/vp/stop', ctx => { const u = needLogin(ctx); stopVp(parseId(ctx, 'cid'), u.uid); return ok({ ok: true }); });

  r.get('/api/contests/:cid/hacks', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    return ok({ hacks: db.prepare('SELECT id,problem_id,sid,hacker_uid,hacker_name,verdict,delta,created_at FROM hacks WHERE contest_id=? ORDER BY id DESC LIMIT 200').all(ct.id) });
  });
  r.get('/api/contests/:cid/hack-targets', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    if (!ct.hack_enabled) return ok({ targets: [] });
    const targets = db.prepare("SELECT id,uid,username,problem_id,status FROM submissions WHERE contest_id=? AND status='AC' AND locked=1 ORDER BY id DESC LIMIT 200").all(ct.id);
    return ok({ targets });
  });
  r.post('/api/contests/:cid/hack', ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    if (!ct.hack_enabled) fail('本场比赛未启用 Hack', 403);
    const sid = parseInt(ctx.body.sid, 10);
    const input = String(ctx.body.input || '').slice(0, 100000);
    if (!sid || !input) fail('请选择目标提交并提供输入数据', 400);
    const target = db.prepare('SELECT * FROM submissions WHERE id=? AND contest_id=?').get(sid, ct.id);
    if (!target) fail('目标提交不存在', 404);
    if (Number(target.uid) === Number(u.uid)) fail('不能 Hack 自己的提交', 400);
    return runOnInputHack(ctx, ct, u, target, input);
  });
}

async function runOnInputHack(ctx, ct, user, target, input) {
  const { runOnInput } = await import('../core/judge.js');
  const code = ctx.body.code || '';
  const result = await runOnInput(code, target.language, input);
  const verdict = result.status === 'AC' || result.status === 'OK' ? 'success' : 'fail';
  const delta = verdict === 'success' ? (ct.hack_success_score || 100) : -(ct.hack_fail_penalty || 50);
  db.prepare('INSERT INTO hacks(contest_id,problem_id,sid,hacker_uid,hacker_name,input_data,verdict,jury_status,target_status,delta,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(ct.id, target.problem_id, target.id, user.uid, user.username, input, verdict, '', '', delta, new Date().toISOString().slice(0, 19).replace('T', ' '));
  return ok({ verdict, delta });
}
