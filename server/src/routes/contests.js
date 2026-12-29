import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import { listContests, getContest, createContest, updateContest, deleteContest, standings, contestSettings, contestPhase, contestBoardMode, activeVp, startVp, stopVp, CONTEST_RULES, ratingRanking, isContestManager, isContestManagerView, isContestManagementMember, signupContest, cancelSignup, isSignedUp, signupCount, listSignups, listContestManagers, addContestManager, removeContestManager, setContestCheat, clearContestCheat, ensureInviteCode, regenerateInviteCode, contestSignupRequired, contestFlexWindow, contestProblems, publicContest, contestIsPublic, contestPendingTicket, requestContestPublic } from '../core/contests.js';
import { hasPerm, isSuperUser } from '../auth.js';
import { db } from '../db.js';
import { contestMetaHidden } from '../core/contestHide.js';
import {
  contestHackAvailable, autoLockFinished, lockSubmission, listHackTargets, listHacks, setHackOpen, performHack,
} from '../core/hacks.js';

function requireContestManager(ctx, ct) {
  const u = needLogin(ctx);
  if (!isContestManagerView(u, ct)) fail('只有举办者、比赛管理和管理员可以操作', 403);
  return u;
}

export function registerContestRoutes(r) {
  // Page size is server-controlled; the client cannot change it via query.
  r.get('/api/contests', ctx => {
    const preview = ctx.query.preview === '1';
    return ok(listContests(ctx.user, {
      page: ctx.query.page, size: preview ? 6 : 20, publicOnly: preview, domain: ctx.query.domain,
    }));
  });
  r.get('/api/contests/rules', ctx => ok({ rules: CONTEST_RULES.map(([key, label, desc]) => ({ key, label, desc })) }));

  r.post('/api/contests', ctx => {
    const u = needLogin(ctx);
    return ok({ id: createContest(u, ctx.body) }, { status: 201 });
  });

  r.get('/api/contests/:cid', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    // 比赛结束或开放 Hack 阶段后自动锁定本赛全部 AC 提交。
    try { autoLockFinished(ct); } catch { /* ignore */ }
    const [hackAvailable, hackReason] = contestHackAvailable(ct, ctx.user);
    const s = contestSettings(ct);
    const vp = ctx.user ? activeVp(ct.id, ctx.user.uid) : null;
    const canManage = isContestManagerView(ctx.user, ct);
    // is_manager 仅表示本场管理组成员（举办者 / 管理组名单），用于限制报名；
    // 全局管理员即使拥有管理权限，只要不在管理组里也可以报名参赛。
    const isMgr = ctx.user ? isContestManagementMember(ct, ctx.user.uid) : false;
    const signed = ctx.user ? isSignedUp(ct.id, ctx.user.uid) : false;
    const flexible = !!Number(ct.flexible || 0);
    const flexWin = ctx.user && flexible ? contestFlexWindow(ct, ctx.user.uid) : null;
    const signupInfo = {
      required: contestSignupRequired(ct),
      invite_only: !!Number(ct.invite_only || 0),
      flexible,
      flexible_minutes: Math.max(0, parseInt(ct.flexible_minutes, 10) || 0),
      joined_at: flexWin ? flexWin.joined_at : '',
      deadline: flexWin ? flexWin.deadline : '',
      time_left_ms: flexWin ? flexWin.ms_left : 0,
      signed,
      count: signupCount(ct.id),
      is_manager: !!isMgr,
      can_manage: !!canManage,
    };
    const owner = db.prepare('SELECT username FROM users WHERE uid=?').get(ct.owner_uid);
    // 赛时对选手隐藏难度、算法标签等题面元信息（管理成员仍可见）。
    const hideMeta = contestMetaHidden(ct, ctx.user);
    const problems = contestProblems(ctx.user, ct).map(p => (hideMeta ? { ...p, difficulty: '', tags: '' } : p));
    // 可编辑比赛：比赛管理员（contest 权限）、超管、或举办者本人（与 updateContest 的权限判定一致）。
    const editable = !!(ctx.user && isContestManagerView(ctx.user, ct));
    const pendingPublic = contestPendingTicket(ct.id);
    return ok({
      contest: publicContest(ct), settings: s, problems, owner_name: owner?.username || '', hide_problem_meta: hideMeta,
      phase: contestPhase(ct), vp: vp ? { id: vp.id, start_at: vp.start_at, end_at: vp.end_at } : null,
      editable, signup: signupInfo,
      audit: {
        status: String(ct.audit_status || ''),
        is_public: contestIsPublic(ct),
        pending_ticket: pendingPublic ? Number(pendingPublic.id) : 0,
        note: String(ct.audit_note || ''),
      },
      hack: {
        enabled: !!ct.hack_enabled, open: !!ct.hack_open,
        available: !!hackAvailable, reason: hackReason || '',
      },
    });
  });

  r.post('/api/contests/:cid/request-public', ctx => {
    const u = needLogin(ctx);
    return ok({ ticket_id: requestContestPublic(u, parseId(ctx, 'cid')) }, { status: 201 });
  });

  r.put('/api/contests/:cid', ctx => {
    const u = needLogin(ctx);
    updateContest(u, parseId(ctx, 'cid'), ctx.body);
    return ok({ ok: true });
  });
  r.del('/api/contests/:cid', ctx => { const u = needLogin(ctx); deleteContest(u, parseId(ctx, 'cid')); return ok({ ok: true }); });

  r.get('/api/contests/:cid/standings', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    const mgr = isContestManagerView(ctx.user, ct);
    const wantVp = ctx.query.vp === '1';
    const ownVp = wantVp && !mgr && !!ctx.user && !!activeVp(ct.id, ctx.user.uid);
    return ok(standings(ct, ctx.user, {
      // full / 全量 VP 榜单仅管理成员可用；普通用户只能看自己的 VP 提交并沿用隐藏/封榜规则。
      forceFull: mgr && ctx.query.full === '1',
      vpMode: wantVp && (mgr || ownVp),
      vpUid: ownVp ? ctx.user.uid : 0,
    }));
  });

  r.post('/api/contests/:cid/vp/start', ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    return ok({ id: startVp(ct, u) }, { status: 201 });
  });
  r.post('/api/contests/:cid/vp/stop', ctx => { const u = needLogin(ctx); stopVp(parseId(ctx, 'cid'), u.uid); return ok({ ok: true }); });

  // ---------- Signup / invite code ----------
  r.post('/api/contests/:cid/signup', ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    const [okay, msg] = signupContest(ct.id, u, ctx.body.code);
    if (!okay) fail(msg, 400);
    return ok({ ok: true, message: msg });
  });
  r.post('/api/contests/:cid/unsignup', ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    const [okay, msg] = cancelSignup(ct.id, u.uid);
    if (!okay) fail(msg, 400);
    return ok({ ok: true, message: msg });
  });
  r.get('/api/contests/:cid/signups', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    requireContestManager(ctx, ct);
    return ok({ signups: listSignups(ct.id), count: signupCount(ct.id) });
  });

  // ---------- Contest management group ----------
  r.get('/api/contests/:cid/managers', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    if (!isContestManagerView(ctx.user, ct)) fail('只有管理成员可以查看', 403);
    return ok({ managers: listContestManagers(ct.id), invite_code: String(ct.invite_code || '') });
  });
  r.post('/api/contests/:cid/managers', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    const u = requireContestManager(ctx, ct);
    // Only the owner or a global contest admin may add/remove managers.
    if (!(isSuperUser(u) || hasPerm(u, 'contest') || Number(u.uid) === Number(ct.owner_uid))) fail('只有举办者或比赛管理员可以管理管理组', 403);
    const [okay, msg] = addContestManager(ct.id, ctx.body.user || ctx.body.key, u.uid);
    if (!okay) fail(msg, 400);
    return ok({ ok: true, message: msg });
  });
  r.del('/api/contests/:cid/managers/:uid', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    const u = requireContestManager(ctx, ct);
    if (!(isSuperUser(u) || hasPerm(u, 'contest') || Number(u.uid) === Number(ct.owner_uid))) fail('只有举办者或比赛管理员可以管理管理组', 403);
    const [okay, msg] = removeContestManager(ct.id, parseId(ctx, 'uid'), u.uid);
    if (!okay) fail(msg, 400);
    return ok({ ok: true, message: msg });
  });
  r.post('/api/contests/:cid/invite-code', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    const u = requireContestManager(ctx, ct);
    if (!(isSuperUser(u) || hasPerm(u, 'contest') || Number(u.uid) === Number(ct.owner_uid))) fail('只有举办者或比赛管理员可以重新生成邀请码', 403);
    const code = regenerateInviteCode(ct.id);
    return ok({ code, message: `新的邀请码：${code}（已报名的选手不受影响）` });
  });

  // ---------- Cheat marking (-1) and per-problem rejudge ----------
  r.post('/api/contests/:cid/cheat', async ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    const u = requireContestManager(ctx, ct);
    const uid = parseInt(ctx.body.user || ctx.body.uid, 10);
    if (!uid) fail('请填写要处理的用户', 400);
    const [okay, msg] = await setContestCheat(ct.id, uid, u, ctx.body.reason);
    if (!okay) fail(msg, 400);
    return ok({ ok: true, message: msg });
  });
  r.post('/api/contests/:cid/clear-cheat', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    requireContestManager(ctx, ct);
    clearContestCheat(ct.id, parseInt(ctx.body.user || ctx.body.uid, 10));
    return ok({ ok: true, message: '已撤销本场的 -1 成绩' });
  });
  r.post('/api/contests/:cid/rejudge-problem', async ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    requireContestManager(ctx, ct);
    const pid = parseInt(ctx.body.problem_id, 10);
    if (!pid) fail('请选择要重测的赛题', 400);
    const m = await import('../core/maintenance.js');
    const { parseO2Option } = await import('../core/judge.js');
    const label = `比赛 #${ct.id} 赛题 #${pid}（管理组）`;
    const o2 = parseO2Option(ctx.body.o2);
    const [okay, result] = m.startRejudgeJob('contest', ct.id, label, '', m.jobCreate('rejudge'), pid, o2);
    if (!okay) fail(String(result), 400);
    return ok(result, { status: 201 });
  });

  r.get('/api/contests/:cid/hacks', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    return ok({ hacks: listHacks(ct.id) });
  });
  r.get('/api/contests/:cid/hack-targets', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    return ok({ targets: listHackTargets(ct) });
  });
  // 管理成员开放 / 关闭 Hack 阶段（开放后无需等比赛结束即可 Hack）。
  r.post('/api/contests/:cid/hack-open', ctx => {
    const ct = getContest(ctx.user, parseId(ctx, 'cid'));
    requireContestManager(ctx, ct);
    const open = ctx.body.open !== undefined ? !!ctx.body.open : !!ctx.body.value;
    setHackOpen(ct.id, open);
    return ok({ ok: true, message: open ? '已开放 Hack 阶段' : '已关闭 Hack 阶段', open });
  });
  // 锁定本人某次 AC 提交（供 Hack）；锁定后本场比赛内不能再提交该题。
  r.post('/api/contests/:cid/submissions/:sid/lock', ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    const sid = parseId(ctx, 'sid');
    const sub = db.prepare('SELECT contest_id FROM submissions WHERE id=?').get(sid);
    if (!sub || Number(sub.contest_id) !== Number(ct.id)) fail('提交不存在或不属于本场比赛', 404);
    return ok(lockSubmission(u, sid));
  });
  r.post('/api/contests/:cid/hack', async ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    if (!ct.hack_enabled) fail('本场比赛未启用 Hack', 403);
    const sid = parseInt(ctx.body.sid, 10);
    if (!sid) fail('请选择目标提交', 400);
    const input = ctx.body.input_data !== undefined ? ctx.body.input_data : ctx.body.input;
    return ok(await performHack(ct, u, sid, input));
  });
}
