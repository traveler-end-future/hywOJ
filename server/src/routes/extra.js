import fs from 'node:fs';
import path from 'node:path';
import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import { db } from '../db.js';
import { SNAPSHOT_DIR } from '../config.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { hasPerm, isSuperUser, userRow } from '../auth.js';
import { publicUser } from '../core/users.js';
import {
  renameSelf, adminRenameUser, deactivate, punishments, usersWithIp, uidBulk,
  calcGuzhi, ensureGuzhi, guzhiRank, ratingHistory, contestSolutionBlock,
  resetVp, approvePermTicket, approvePublishTicket,
  updateProblemList, deleteProblemList, addListItem, removeListItem,
} from '../core/extra.js';
import {
  jobCreate, jobProgress, jobFinish, jobSnapshot, buildSnapshot, importSnapshot,
  jobBusy, repoInfo, runUpdate, scheduleRestart, renumberAll, startRejudgeJob,
  sandboxBench,
} from '../core/maintenance.js';
import { getContest } from '../core/contests.js';
import { auditArticle } from '../core/content.js';

function superOnly(ctx) {
  if (!isSuperUser(ctx.user)) fail('只有超级管理员可以执行此操作', 403);
}
function ticketPerm(ctx) {
  if (!hasPerm(ctx.user, 'ticket')) fail('没有权限', 403);
}

export function registerExtraRoutes(r) {
  // ---------- Personal account ----------
  r.post('/api/me/rename', ctx => {
    const u = needLogin(ctx);
    const [okay, msg] = renameSelf(u.uid, ctx.body.username, ctx.body.password);
    if (!okay) fail(msg, 400);
    return ok({ message: msg, me: publicUser(userRow(u.uid)) });
  });
  r.post('/api/me/deactivate', ctx => {
    const u = needLogin(ctx);
    const res = deactivate(u.uid, ctx.body.confirm_name);
    if (typeof res !== 'number') fail(String(res), 400);
    return ok({ ticket_id: res });
  });
  r.get('/api/me/guzhi', ctx => { const u = needLogin(ctx); return ok(ensureGuzhi(u.uid, ctx.query.force === '1')); });
  r.get('/api/me/rating-history', ctx => { const u = needLogin(ctx); return ok({ rows: ratingHistory(u.uid, intOr(ctx.query.limit, 200)) }); });

  r.get('/api/guzhi', ctx => ok({ rows: guzhiRank(ctx.query.limit) }));
  r.get('/api/users/:uid/guzhi', ctx => ok(ensureGuzhi(parseId(ctx, 'uid'), ctx.query.force === '1')));
  r.get('/api/users/:uid/rating-history', ctx => ok({ rows: ratingHistory(parseId(ctx, 'uid'), intOr(ctx.query.limit, 200)) }));
  r.get('/api/users/:uid/punishments', ctx => { ticketPerm(ctx); return ok({ rows: punishments(parseId(ctx, 'uid'), ctx.query.limit) }); });
  r.get('/api/users/with-ip', ctx => { needPerm(ctx, 'ticket'); return ok({ rows: usersWithIp() }); });
  r.post('/api/users/:uid/quota', ctx => { const u = needLogin(ctx); const [okay, msg] = quotaCheck(u.uid, ctx.body.kind); return ok({ ok: okay, message: msg }); });

  // ---------- Admin: account enhancements ----------
  r.post('/api/admin/users/:uid/rename', ctx => {
    needPerm(ctx, 'ticket');
    const [okay, msg] = adminRenameUser(ctx.user.uid, parseId(ctx, 'uid'), ctx.body.username, true);
    if (!okay) fail(msg, 400);
    return ok({ message: msg });
  });
  r.post('/api/admin/users/uid-bulk', ctx => {
    needPerm(ctx, 'ticket');
    const [okay, msg] = uidBulk(ctx.body.action, ctx.body.spec, ctx.user.uid, ctx.body.reason, ctx.body.confirm);
    if (!okay) fail(msg, 400);
    return ok({ message: msg });
  });
  r.post('/api/admin/users/bulk-ban', ctx => {
    needPerm(ctx, 'ticket');
    const ids = Array.isArray(ctx.body.uids) ? ctx.body.uids : [];
    let n = 0;
    for (const uid of ids) {
      if (Number(uid) === 1) continue;
      try { db.prepare('UPDATE users SET is_banned=1,banned_at=? WHERE uid=?').run(nowStr(), intOr(uid)); n++; } catch { /* ignore */ }
    }
    return ok({ count: n });
  });

  // ---------- Ticket approval ----------
  r.post('/api/tickets/:id/approve-perm', ctx => {
    needPerm(ctx, 'ticket');
    const [okay, msg] = approvePermTicket(parseId(ctx, 'id'), ctx.user);
    if (!okay) fail(msg, 400);
    return ok({ message: msg });
  });
  r.post('/api/tickets/:id/approve-publish', ctx => {
    needPerm(ctx, 'problem');
    const [okay, msg] = approvePublishTicket(parseId(ctx, 'id'), ctx.user);
    if (!okay) fail(msg, 400);
    return ok({ message: msg });
  });
  r.post('/api/tickets/:id/approve-article', ctx => {
    needPerm(ctx, 'solution');
    const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(parseId(ctx, 'id'));
    if (!t || !intOr(t.article_id)) fail('工单未指定文章', 400);
    auditArticle(ctx.user, t.article_id, true, ctx.body.note || '');
    db.prepare("UPDATE tickets SET status='done',updated_at=? WHERE id=?").run(nowStr(), t.id);
    return ok({ ok: true });
  });

  // ---------- Problem list maintenance ----------
  r.put('/api/problem-lists/:id', ctx => {
    const u = needLogin(ctx);
    updateProblemList(u, parseId(ctx, 'id'), ctx.body);
    return ok({ ok: true });
  });
  r.del('/api/problem-lists/:id', ctx => {
    const u = needLogin(ctx);
    deleteProblemList(u, parseId(ctx, 'id'));
    return ok({ ok: true });
  });
  r.post('/api/problem-lists/:id/items', ctx => {
    const u = needLogin(ctx);
    addListItem(u, parseId(ctx, 'id'), ctx.body.problem_id, ctx.body.note);
    return ok({ ok: true });
  });
  r.del('/api/problem-lists/:id/items/:pid', ctx => {
    const u = needLogin(ctx);
    removeListItem(u, parseId(ctx, 'id'), parseId(ctx, 'pid'));
    return ok({ ok: true });
  });
  r.get('/api/me/ac-problems', ctx => {
    const u = needLogin(ctx);
    return ok({ ids: db.prepare("SELECT DISTINCT problem_id FROM submissions WHERE uid=? AND status='AC'").all(u.uid).map(r => r.problem_id) });
  });

  // ---------- Contest enhancements ----------
  r.post('/api/contests/:cid/vp/reset', ctx => {
    const u = needLogin(ctx);
    const ct = getContest(u, parseId(ctx, 'cid'));
    resetVp(ct, u);
    return ok({ ok: true });
  });
  r.get('/api/contests/:cid/solution-block/:pid', ctx => {
    const u = needLogin(ctx);
    const cid = parseId(ctx, 'cid');
    const [blocked, reason] = contestSolutionBlock(parseId(ctx, 'pid'), u, cid);
    return ok({ blocked, reason });
  });

  // ---------- Markdown preview ----------
  r.post('/api/md-preview', ctx => {
    needLogin(ctx);
    return ok({ html: String(ctx.body.text || '').slice(0, 500000) });
  });

  // ---------- Bulk rejudge jobs ----------
  r.get('/api/admin/rejudge-jobs', ctx => { needPerm(ctx, 'rejudge'); return ok(jobSnapshot(ctx.query.job)); });
  r.post('/api/admin/rejudge-jobs', ctx => {
    needPerm(ctx, 'rejudge');
    const job = jobCreate('rejudge');
    const [okay, result] = startRejudgeJob(ctx.body.kind, ctx.body.target, ctx.body.label, ctx.body.status_filter, job);
    if (!okay) { jobFinish(job, 'error', String(result)); fail(String(result), 400); }
    return ok(result, { status: 201 });
  });

  // ---------- Snapshot jobs ----------
  r.get('/api/admin/snapshot-jobs', ctx => { needPerm(ctx, 'backup'); return ok(jobSnapshot(ctx.query.job)); });
  r.post('/api/admin/snapshot-jobs', ctx => {
    needPerm(ctx, 'backup');
    if (jobBusy('snapshot')) fail('已有一个快照任务在进行', 409);
    const job = jobCreate('snapshot');
    setImmediate(async () => {
      try {
        const res = await buildSnapshot(job);
        jobFinish(job, 'done', `快照已生成：${res.name}`, res);
      } catch (e) { jobFinish(job, 'error', '生成快照失败：' + e.message); }
    });
    return ok({ job }, { status: 201 });
  });
  r.post('/api/admin/snapshots/import-upload', ctx => {
    needPerm(ctx, 'backup');
    if (!isSuperUser(ctx.user) && !hasPerm(ctx.user, 'senior')) fail('只有超管或高级管理可以导入快照', 403);
    if (String(ctx.body.password) !== '覆盖导入') fail('口令不正确', 403);
    const source = String(ctx.body.path || ctx.body.server_name || '');
    let fp = source;
    if (ctx.body.server_name) fp = path.join(SNAPSHOT_DIR, path.basename(source));
    if (!fp.startsWith(SNAPSHOT_DIR) && !fp.includes(`${path.sep}uploads${path.sep}`)) fail('只能导入服务器上的快照文件', 400);
    if (!fs.existsSync(fp)) fail('快照文件不存在', 404);
    if (jobBusy('import')) fail('已有一个导入任务在进行', 409);
    const job = jobCreate('import');
    setImmediate(() => {
      try {
        const res = importSnapshot(fp, job, !ctx.body.server_name);
        jobFinish(job, 'done', `导入完成：${res.files} 个文件`, res);
      } catch (e) { jobFinish(job, 'error', '导入失败：' + e.message + '（现有数据保持原样）'); }
    });
    return ok({ job }, { status: 201 });
  });

  // ---------- Service update / restart / ID renumbering ----------
  r.get('/api/admin/update-info', ctx => { needPerm(ctx, 'backup'); return ok(repoInfo()); });
  r.post('/api/admin/update', ctx => {
    needPerm(ctx, 'backup');
    if (String(ctx.body.password) !== '更新服务') fail('口令不正确', 403);
    if (jobBusy('update')) fail('已有一个更新任务在进行', 409);
    const job = jobCreate('update');
    setImmediate(() => {
      try {
        const res = runUpdate(ctx.body.repo, job);
        jobFinish(job, 'done', res.state === 'uptodate' ? '已是最新版本' : '更新完成，新代码即将生效', res);
      } catch (e) { jobFinish(job, 'error', '更新失败：' + e.message); }
    });
    return ok({ job }, { status: 201 });
  });
  r.get('/api/admin/update-job', ctx => { needPerm(ctx, 'backup'); return ok(jobSnapshot(ctx.query.job)); });
  r.post('/api/admin/restart', ctx => {
    needPerm(ctx, 'backup');
    if (String(ctx.body.password) !== '重启服务') fail('口令不正确', 403);
    scheduleRestart(3);
    return ok({ message: '服务将在几秒后重启' });
  });
  r.post('/api/admin/shift-ids', ctx => {
    superOnly(ctx);
    if (String(ctx.body.password) !== '数据前移') fail('口令不正确', 403);
    const result = renumberAll();
    try { db.exec('VACUUM'); } catch { /* ignore VACUUM failures */ }
    return ok({ result });
  });
  r.get('/api/admin/sandbox-bench', ctx => { needPerm(ctx, 'rejudge'); return ok(sandboxBench()); });

  // ---------- Permission bit definitions ----------
  r.get('/api/me/permissions', async ctx => {
    needLogin(ctx);
    const { PERMISSIONS, ALL_PERM_MASK, SUPER_ONLY_MASK, permMask } = await import('../auth.js');
    return ok({
      permissions: PERMISSIONS.map(p => ({ key: p.key, bit: p.bit, name: p.name, desc: p.desc, super_only: !!(p.bit & SUPER_ONLY_MASK) })),
      all_mask: ALL_PERM_MASK, my_mask: permMask(ctx.user),
    });
  });
}
