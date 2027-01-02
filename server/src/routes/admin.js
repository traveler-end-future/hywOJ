import fs from 'node:fs';
import path from 'node:path';
import { db, setting, setSetting } from '../db.js';
import { DATA, SNAPSHOT_DIR, BASE } from '../config.js';
import { nowStr, fileStamp, intOr, ValueError, hashPassword } from '../util.js';
import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import { hasPerm, userRow, manageGuard, PERMISSIONS, SUPER_ONLY_PERMS, setPermMask, permMask, getPermInfo, isSuperUser, userLevel } from '../auth.js';
import { maskFromInput, ALL_PERM_MASK, SUPER_ONLY_MASK, PERM_BITS } from '../permissions.js';
import { listUsers, publicUser, adminSetUserTag } from '../core/users.js';
import { issueShard, changeUserPerms, recordShard } from '../core/shards.js';
import { autoSettleRatings } from '../core/contests.js';
import { ipStats, recalcAllGuzhi, setManualGuzhi } from '../core/extra.js';
import { listSensitiveWords, addSensitiveWords, removeSensitiveWord } from '../core/sensitive.js';
import { listOwnedContent, transferOwnership } from '../core/ownership.js';
import { adminBulkDelete, listAdminArticles, setArticleDomain } from '../core/content.js';
import { DEFAULT_RATE_PER_MINUTE, listIpRateLimits, setIpRateLimit, removeIpRateLimit } from '../core/ipRateLimit.js';
import { maintGroupConfig, maintGroupWhitelist, saveMaintGroupConfig, MAINT_GROUP_SETTING_KEY } from '../core/maintGroup.js';

// 敏感词管理：任何管理成员（含仅持单项权限的管理员）可用。
function needAdminUser(ctx) {
  const u = needLogin(ctx);
  if (userLevel(u) === 'user') fail('没有权限执行此操作', 403);
  return u;
}

function childProc(cmd, args, cwd) {
  return new Promise(resolve => {
    import('node:child_process').then(({ spawn }) => {
      const p = spawn(cmd, args, { cwd, windowsHide: true });
      let out = '', err = '';
      p.stdout.on('data', d => out += d);
      p.stderr.on('data', d => err += d);
      p.on('close', code => resolve({ code, out, err }));
      p.on('error', e => resolve({ code: -1, out: '', err: String(e) }));
    });
  });
}

function linkInput(body) {
  const title = String(body.title || '').trim().slice(0, 80);
  const url = String(body.url || '').trim().slice(0, 1000);
  if (!title) fail('请填写链接名称');
  let parsed;
  try { parsed = new URL(url); } catch { fail('链接地址不正确'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail('链接地址只支持 http/https');
  return { title, url };
}

export function registerAdminRoutes(r) {
  // Admin list management must see all lists, including other users' private ones.
  r.get('/api/admin/problem-lists', ctx => {
    needPerm(ctx, 'problem');
    const domain = String(ctx.query.domain || '');
    const where = ['public', 'link', 'private'].includes(domain) ? 'WHERE l.domain=?' : '';
    const args = where ? [domain] : [];
    const lists = db.prepare(`SELECT l.*,
        (SELECT COUNT(*) FROM problem_list_items i WHERE i.list_id=l.id) AS count
      FROM problem_lists l ${where} ORDER BY l.id DESC`).all(...args);
    return ok({ lists });
  });
  // Manually settle Ratings (recalculate after a contest ends).
  r.post('/api/admin/settle-ratings', ctx => {
    needPerm(ctx, 'contest');
    const n = autoSettleRatings();
    return ok({ ok: true, settled: n || 0 });
  });

  r.get('/api/admin/overview', ctx => {
    needAdminUser(ctx);
    const count = q => db.prepare(q).get().n;
    return ok({
      users: count('SELECT COUNT(*) n FROM users'),
      problems: count('SELECT COUNT(*) n FROM problems'),
      submissions: count('SELECT COUNT(*) n FROM submissions'),
      contests: count('SELECT COUNT(*) n FROM contests'),
      discussions: count('SELECT COUNT(*) n FROM discussions'),
      tickets: count("SELECT COUNT(*) n FROM tickets WHERE status='open'"),
      pending_articles: count("SELECT COUNT(*) n FROM articles WHERE audit_status='pending'"),
      judge: { queued: 0 },
    });
  });

  r.get('/api/admin/settings', ctx => {
    needLogin(ctx);
    if (!isSuperUser(ctx.user)) fail('只有超级管理员可以查看站点设置', 403);
    const rows = db.prepare('SELECT key,value FROM settings').all();
    return ok({ settings: Object.fromEntries(rows.map(x => [x.key, x.value])) });
  });

  r.post('/api/admin/settings', ctx => {
    needLogin(ctx);
    if (!isSuperUser(ctx.user)) fail('只有超级管理员可以修改站点设置', 403);
    for (const [k, v] of Object.entries(ctx.body || {})) {
      if (!/^[a-z_]{1,40}$/.test(k)) continue;
      // 维护群配置必须走 /api/admin/maint-group 的校验逻辑，不允许直接以字符串覆盖。
      if (k === MAINT_GROUP_SETTING_KEY) continue;
      setSetting(k, String(v).slice(0, k.startsWith('doc_') ? 20000 : 4000));
    }
    return ok({ ok: true });
  });

  // 维护群（私信里的管理成员群聊）：站点设置里配置谁能进群。
  r.get('/api/admin/maint-group', ctx => {
    needLogin(ctx);
    if (!isSuperUser(ctx.user)) fail('只有超级管理员可以查看站点设置', 403);
    return ok({ config: maintGroupConfig(), whitelist: maintGroupWhitelist() });
  });
  r.put('/api/admin/maint-group', ctx => {
    needLogin(ctx);
    if (!isSuperUser(ctx.user)) fail('只有超级管理员可以修改站点设置', 403);
    try {
      const config = saveMaintGroupConfig(ctx.body || {});
      return ok({ config, whitelist: maintGroupWhitelist() });
    } catch (e) {
      if (e instanceof ValueError) fail(e.message, 400);
      throw e;
    }
  });

  r.get('/api/admin/links', ctx => {
    needPerm(ctx, 'ticket');
    return ok({ links: db.prepare('SELECT id,title,url,sort_order FROM links ORDER BY sort_order,id').all() });
  });
  r.post('/api/admin/links', ctx => {
    needPerm(ctx, 'ticket');
    const { title, url } = linkInput(ctx.body);
    const sort = Math.max(0, Math.min(100000, intOr(ctx.body.sort_order, 0)));
    const info = db.prepare('INSERT INTO links(title,url,sort_order) VALUES(?,?,?)').run(title, url, sort);
    return ok({ id: Number(info.lastInsertRowid) }, { status: 201 });
  });
  r.put('/api/admin/links/:id', ctx => {
    needPerm(ctx, 'ticket');
    const id = parseId(ctx);
    if (!db.prepare('SELECT id FROM links WHERE id=?').get(id)) fail('链接不存在', 404);
    const { title, url } = linkInput(ctx.body);
    const sort = Math.max(0, Math.min(100000, intOr(ctx.body.sort_order, 0)));
    db.prepare('UPDATE links SET title=?,url=?,sort_order=? WHERE id=?').run(title, url, sort, id);
    return ok({ ok: true });
  });
  r.del('/api/admin/links/:id', ctx => {
    needPerm(ctx, 'ticket');
    db.prepare('DELETE FROM links WHERE id=?').run(parseId(ctx));
    return ok({ ok: true });
  });
  r.put('/api/admin/links/:id/move', ctx => {
    needPerm(ctx, 'ticket');
    const rows = db.prepare('SELECT id FROM links ORDER BY sort_order,id').all();
    const from = rows.findIndex(x => x.id === parseId(ctx));
    if (from < 0) fail('链接不存在', 404);
    const to = ctx.body.direction === 'up' ? from - 1 : from + 1;
    if (to >= 0 && to < rows.length) {
      [rows[from], rows[to]] = [rows[to], rows[from]];
      const update = db.prepare('UPDATE links SET sort_order=? WHERE id=?');
      rows.forEach((row, i) => update.run(i, row.id));
    }
    return ok({ ok: true });
  });

  // ---------- 文档管理：底栏静态页 + 本站公告 ----------
  function announcementsInput(list) {
    if (!Array.isArray(list)) fail('公告格式不正确');
    if (list.length > 50) fail('公告最多 50 条');
    return list.map(item => {
      const text = String(item?.text || '').trim().slice(0, 120);
      const url = String(item?.url || '').trim().slice(0, 1000);
      if (!text) fail('公告文字不能为空');
      if (url && !/^https?:\/\/\S+$/i.test(url) && !url.startsWith('/')) fail('公告链接需以 http:// 或 https:// 开头，或为站内路径（/ 开头）');
      return { text, url };
    });
  }

  r.get('/api/admin/docs-content', ctx => {
    needPerm(ctx, 'docs');
    let announcements = [];
    try { announcements = JSON.parse(setting('site_announcements', '[]') || '[]'); } catch { announcements = []; }
    if (!Array.isArray(announcements)) announcements = [];
    return ok({
      docs: {
        doc_help: setting('doc_help', ''),
        doc_terms: setting('doc_terms', ''),
        doc_privacy: setting('doc_privacy', ''),
      },
      announcements,
    });
  });

  r.post('/api/admin/docs-content', ctx => {
    needPerm(ctx, 'docs');
    const b = ctx.body || {};
    for (const k of ['doc_help', 'doc_terms', 'doc_privacy']) {
      if (b[k] !== undefined) setSetting(k, String(b[k]).slice(0, 20000));
    }
    if (b.announcements !== undefined) {
      setSetting('site_announcements', JSON.stringify(announcementsInput(b.announcements)));
    }
    return ok({ ok: true });
  });

  // 管理员列表额外带上「最后一次登录 IP」，方便在用户表格里直接核对。
  r.get('/api/admin/users', ctx => {
    needPerm(ctx, 'ticket');
    const out = listUsers({ q: ctx.query.q, page: ctx.query.page, size: 20 });
    const ipStmt = db.prepare('SELECT last_ip,last_ip_lan,last_login_at FROM users WHERE uid=?');
    out.users = out.users.map(u => ({ ...u, ...(ipStmt.get(u.uid) || {}) }));
    return ok(out);
  });

  r.get('/api/admin/users/:uid/perms', ctx => {
    needPerm(ctx, 'grant');
    const u = userRow(parseId(ctx, 'uid'));
    if (!u) fail('用户不存在', 404);
    return ok(getPermInfo(u));
  });

  // 管理员手动修改用户的专属标签（需「工单 & 用户管理」权限；遵循管理链限制）。
  r.post('/api/admin/users/:uid/tag', ctx => {
    needPerm(ctx, 'ticket');
    const uid = parseId(ctx, 'uid');
    try {
      const user = adminSetUserTag(ctx.user.uid, uid, ctx.body?.tag);
      return ok({ ok: true, user });
    } catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
  });

  // 超级管理员手动修改某用户的咕值（0~500 整数；留空 / null 恢复自动计算）。
  r.post('/api/admin/users/:uid/guzhi', ctx => {
    const actor = needLogin(ctx);
    if (!isSuperUser(actor)) fail('只有超级管理员可以手动修改用户咕值', 403);
    const uid = parseId(ctx, 'uid');
    try {
      const guzhi = setManualGuzhi(actor.uid, uid, ctx.body?.guzhi);
      return ok({ ok: true, guzhi });
    } catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
  });

  r.post('/api/admin/users/:uid/perms', ctx => {
    needPerm(ctx, 'grant');
    const uid = parseId(ctx, 'uid');
    const target = userRow(uid);
    if (!target) fail('用户不存在', 404);
    const patch = { ...(ctx.body || {}) };
    if (patch.is_senior !== undefined) { patch.senior = patch.is_senior; delete patch.is_senior; }
    const before = permMask(target);
    const mask = patch.mask !== undefined ? maskFromInput(patch.mask, before) : maskFromInput(patch, before);
    if (mask === before) return ok(getPermInfo(userRow(uid)));
    try { changeUserPerms(ctx.user.uid, uid, mask, patch.reason); }
    catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
    return ok(getPermInfo(userRow(uid)));
  });

  r.get('/api/permissions', ctx => {
    needLogin(ctx);
    return ok({ permissions: PERMISSIONS.map(p => ({ key: p.key, bit: p.bit, name: p.name, desc: p.desc, super_only: (p.bit & SUPER_ONLY_MASK) !== 0 })), all_mask: ALL_PERM_MASK, my_mask: permMask(ctx.user) });
  });

  r.post('/api/admin/users/:uid/senior', ctx => {
    needLogin(ctx);
    if (!isSuperUser(ctx.user)) fail('只有超级管理员可以指定高级管理', 403);
    const uid = parseId(ctx, 'uid');
    const target = userRow(uid);
    if (!target) fail('用户不存在', 404);
    if (isSuperUser(target)) fail('该账号不能设置为高级管理', 400);
    const before = permMask(target);
    const on = !!(ctx.body && ctx.body.on);
    const after = on ? (before | PERM_BITS.senior) : (before & ~PERM_BITS.senior);
    if (after !== before) {
      try { changeUserPerms(ctx.user.uid, uid, after, ctx.body?.reason, { title: '高级管理任免' }); }
      catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
    }
    return ok({ ok: true });
  });

  r.post('/api/admin/users/:uid/ban', ctx => {
    needPerm(ctx, 'ticket');
    try {
      const shard = issueShard(ctx.user.uid, {
        type: 'ban', action: ctx.body?.banned !== false ? 'add' : 'remove',
        uids: [parseId(ctx, 'uid')], reason: ctx.body?.reason,
      });
      return ok({ ok: true, shard });
    } catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
  });
  r.post('/api/admin/users/:uid/mute', ctx => {
    needPerm(ctx, 'ticket');
    const remove = ctx.body?.action === 'remove' || !!ctx.body?.remove || !!ctx.body?.unmute;
    try {
      const shard = issueShard(ctx.user.uid, {
        type: 'mute', action: remove ? 'remove' : 'add', uids: [parseId(ctx, 'uid')],
        days: remove ? 0 : intOr(ctx.body?.days, 7), reason: ctx.body?.reason,
      });
      return ok({ ok: true, shard });
    } catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
  });
  r.post('/api/admin/users/:uid/punish', ctx => {
    needPerm(ctx, 'ticket');
    try {
      const shard = issueShard(ctx.user.uid, {
        type: 'brown', action: 'add', uids: [parseId(ctx, 'uid')], reason: ctx.body?.reason,
      });
      return ok({ ok: true, shard });
    } catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
  });
  // 强制重新结算全站咕值：每位管理成员（含超管）每天限一次。
  const guzhiRecalcKey = uid => `guzhi_recalc_uid_${uid}`;
  const guzhiRecalcInfo = uid => {
    const today = nowStr().slice(0, 10);
    const last = setting(guzhiRecalcKey(uid), '');
    return { today, last_date: last, can_recalc: last !== today };
  };
  r.get('/api/admin/guzhi-recalc', ctx => {
    const u = needAdminUser(ctx);
    return ok(guzhiRecalcInfo(u.uid));
  });
  r.post('/api/admin/guzhi-recalc', ctx => {
    const u = needAdminUser(ctx);
    const info = guzhiRecalcInfo(u.uid);
    if (!info.can_recalc) fail('今天已经执行过强制重新结算咕值，每位管理成员每天限一次', 429);
    const count = recalcAllGuzhi();
    setSetting(guzhiRecalcKey(u.uid), info.today);
    return ok({ ok: true, count, ...guzhiRecalcInfo(u.uid) });
  });
  r.get('/api/admin/punishments', ctx => {
    needPerm(ctx, 'ticket');
    const limit = Math.min(100, Math.max(1, intOr(ctx.query.limit, 30)));
    return ok({
      rows: db.prepare(`SELECT p.*, u.username, u.nickname, b.username AS by_username
        FROM punishments p LEFT JOIN users u ON u.uid=p.uid LEFT JOIN users b ON b.uid=p.by_uid
        ORDER BY p.id DESC LIMIT ?`).all(limit),
    });
  });
  r.post('/api/admin/users/:uid/revoke', ctx => {
    needPerm(ctx, 'ticket');
    try {
      const shard = issueShard(ctx.user.uid, {
        type: 'brown', action: 'remove', uids: [parseId(ctx, 'uid')], reason: ctx.body?.reason,
      });
      return ok({ ok: true, shard });
    } catch (e) { if (e instanceof ValueError) fail(e.message, 400); throw e; }
  });

  r.post('/api/admin/users/:uid/reset-password', ctx => {
    needPerm(ctx, 'ticket');
    const uid = parseId(ctx, 'uid');
    const [o, msg] = manageGuard(ctx.user.uid, uid, '该用户');
    if (!o) fail(msg, 403);
    const pw = String(ctx.body.password || '');
    if (pw.length < 6 || pw.length > 64) fail('密码长度需 6~64 位', 400);
    const [salt, hash] = hashPassword(pw);
    db.prepare('UPDATE users SET salt=?,password_hash=? WHERE uid=?').run(salt, hash, uid);
    db.prepare('DELETE FROM sessions WHERE uid=?').run(uid);
    return ok({ ok: true });
  });

  r.del('/api/admin/users/:uid', ctx => {
    needPerm(ctx, 'ticket');
    const uid = parseId(ctx, 'uid');
    if (!ctx.user.is_senior && !isSuperUser(ctx.user)) fail('只有高级管理可以永久删除账号', 403);
    const [o, msg] = manageGuard(ctx.user.uid, uid, '该用户');
    if (!o) fail(msg, 403);
    for (const t of ['notifications', 'submissions', 'private_messages', 'user_blocks', 'problems', 'articles', 'discussions', 'team_discussions', 'team_discussion_replies', 'tickets', 'sessions', 'maint_group_members']) {
      try { db.prepare(`DELETE FROM ${t} WHERE uid=?`).run(uid); } catch { /* some tables have no uid column */ }
    }
    try { db.prepare('DELETE FROM maint_group_messages WHERE sender_uid=?').run(uid); } catch { /* 表尚未创建时忽略 */ }
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
    return ok({ ok: true });
  });

  r.get('/api/admin/ip-bans', ctx => { needPerm(ctx, 'ticket'); return ok({ bans: db.prepare('SELECT * FROM ip_bans ORDER BY created_at DESC').all() }); });
  // 登录 IP 统计：按最后登录 IP 聚合账号（同 IP 多账号 = 疑似小号）。
  r.get('/api/admin/ip-stats', ctx => {
    needPerm(ctx, 'ticket');
    return ok({
      rows: ipStats(),
      bans: db.prepare('SELECT * FROM ip_bans ORDER BY created_at DESC').all(),
    });
  });
  r.post('/api/admin/ip-bans', ctx => {
    needPerm(ctx, 'ticket');
    const ip = String(ctx.body.ip || '').trim();
    if (!ip) fail('IP 不能为空', 400);
    db.prepare('INSERT INTO ip_bans(ip,reason,by_uid,created_at) VALUES(?,?,?,?) ON CONFLICT(ip) DO UPDATE SET reason=excluded.reason,by_uid=excluded.by_uid')
      .run(ip, String(ctx.body.reason || '').slice(0, 500), ctx.user.uid, nowStr());
    return ok({ ok: true });
  });
  r.del('/api/admin/ip-bans/:ip', ctx => { needPerm(ctx, 'ticket'); db.prepare('DELETE FROM ip_bans WHERE ip=?').run(ctx.params.ip); return ok({ ok: true }); });

  // IP 请求限流上限：默认每 IP 每分钟 DEFAULT_RATE_PER_MINUTE 条；为指定 IP 单独设置上限（0 = 无限制）。
  r.get('/api/admin/rate-limits', ctx => {
    needPerm(ctx, 'ticket');
    return ok({ limits: listIpRateLimits(), default_limit: DEFAULT_RATE_PER_MINUTE });
  });
  r.put('/api/admin/rate-limits', ctx => {
    needPerm(ctx, 'ticket');
    const saved = setIpRateLimit(ctx.body, ctx.user.uid);
    return ok({ ok: true, limit: saved, limits: listIpRateLimits(), default_limit: DEFAULT_RATE_PER_MINUTE });
  });
  r.del('/api/admin/rate-limits/:ip', ctx => {
    needPerm(ctx, 'ticket');
    const removed = removeIpRateLimit(ctx.params.ip);
    return ok({ ok: true, removed });
  });

  r.get('/api/admin/uid-bans', ctx => { needPerm(ctx, 'ticket'); return ok({ bans: db.prepare('SELECT * FROM uid_bans ORDER BY id DESC').all() }); });
  r.post('/api/admin/uid-bans', ctx => {
    needPerm(ctx, 'ticket');
    const a = intOr(ctx.body.start_uid), b = intOr(ctx.body.end_uid || ctx.body.start_uid);
    if (a <= 0 || b < a) fail('UID 区间不合法', 400);
    const reason = String(ctx.body.reason || '').trim().slice(0, 500);
    if (!reason) fail('必须填写封禁原因，原因会公示在陶片上', 400);
    const targets = db.prepare('SELECT uid FROM users WHERE uid BETWEEN ? AND ? AND uid<>1 ORDER BY uid').all(a, b);
    for (const u of targets) {
      const [ok, msg] = manageGuard(ctx.user.uid, u.uid, '该用户');
      if (!ok) fail(msg, 403);
    }
    db.transaction(() => {
      db.prepare('INSERT INTO uid_bans(start_uid,end_uid,reason,by_uid,created_at) VALUES(?,?,?,?,?)').run(a, b, reason, ctx.user.uid, nowStr());
      db.prepare('UPDATE users SET is_banned=1,banned_at=? WHERE uid BETWEEN ? AND ? AND uid<>1').run(nowStr(), a, b);
      if (targets.length) {
        recordShard({
          type: 'ban', action: 'add', title: `封禁 UID ${a}~${b}`, reason,
          byUid: ctx.user.uid, items: targets.map(u => ({ uid: u.uid, label: `UID ${a}~${b} 区间封禁` })),
        });
      }
    })();
    return ok({ ok: true });
  });
  r.del('/api/admin/uid-bans/:id', ctx => { needPerm(ctx, 'ticket'); db.prepare('DELETE FROM uid_bans WHERE id=?').run(parseId(ctx, 'id')); return ok({ ok: true }); });

  r.get('/api/admin/audits', ctx => {
    needPerm(ctx, 'solution');
    const domain = String(ctx.query.domain || '');
    const onlyDomain = ['public', 'link', 'private'].includes(domain);
    const where = onlyDomain ? 'WHERE domain=?' : '';
    const args = onlyDomain ? [domain] : [];
    const pendingWhere = onlyDomain ? "WHERE audit_status='pending' AND domain=?" : "WHERE audit_status='pending'";
    return ok({
      articles: db.prepare(`SELECT id,uid,username,title,category,problem_id,domain,created_at FROM articles ${pendingWhere} ORDER BY id DESC`).all(...args),
      all: db.prepare(`SELECT id,uid,username,title,category,problem_id,domain,audit_status,created_at FROM articles ${where} ORDER BY id DESC LIMIT 100`).all(...args),
    });
  });
  // 文章管理：需要题解审核权限，支持筛选分页与直接修改可见性（无需工单，不重置审核状态）。
  r.get('/api/admin/articles', ctx => {
    needPerm(ctx, 'solution');
    return ok(listAdminArticles({
      q: ctx.query.q || '',
      category: ctx.query.category || '',
      auditStatus: ctx.query.audit_status || ctx.query.auditStatus || '',
      domain: ctx.query.domain || '',
      page: ctx.query.page,
      size: ctx.query.size,
    }));
  });
  r.put('/api/admin/articles/:id/domain', ctx => {
    needPerm(ctx, 'solution');
    const domain = String(ctx.body?.domain || '');
    setArticleDomain(ctx.user, parseId(ctx, 'id'), domain);
    return ok({ ok: true, domain });
  });
  // 批量删除讨论 / 工单 / 专栏文章 / 提交（按对应管理权限校验）。
  r.post('/api/admin/bulk-delete', async ctx => {
    const kind = String(ctx.body?.kind || '');
    const ids = Array.isArray(ctx.body?.ids) ? ctx.body.ids : [];
    const need = { discussion: 'discuss', ticket: 'ticket', article: 'solution', submission: 'submit' }[kind];
    if (!need) fail('不支持的类型', 400);
    needPerm(ctx, need);
    if (kind === 'submission') {
      const { deleteSubmission } = await import('../core/judge.js');
      let count = 0;
      for (const id of ids.slice(0, 500)) if (deleteSubmission(parseInt(id, 10), { silent: true })) count++;
      return ok({ count });
    }
    return ok({ count: adminBulkDelete(kind, ids) });
  });

  r.get('/api/admin/snapshots', ctx => {
    needPerm(ctx, 'backup');
    const files = fs.existsSync(SNAPSHOT_DIR) ? fs.readdirSync(SNAPSHOT_DIR).filter(f => f.endsWith('.zip') || f.endsWith('.tar.gz')) : [];
    return ok({ snapshots: files.map(f => ({ name: f, size: fs.statSync(path.join(SNAPSHOT_DIR, f)).size, created_at: fs.statSync(path.join(SNAPSHOT_DIR, f)).mtime.toISOString() })) });
  });
  r.post('/api/admin/snapshots', async ctx => {
    needPerm(ctx, 'backup');
    const name = `snapshot_${fileStamp()}`;
    const out = path.join(SNAPSHOT_DIR, name + '.zip');
    const r = await childProc(process.platform === 'win32' ? 'powershell' : 'zip',
      process.platform === 'win32' ? ['-NoProfile', '-Command', `Compress-Archive -Force -Path '${DATA}/*' -DestinationPath '${out}'`] : ['-r', '-q', out, '.'],
      DATA);
    if (r.code !== 0) fail('快照创建失败：' + (r.err || '').slice(0, 500), 500);
    return ok({ name: name + '.zip' }, { status: 201 });
  });
  r.post('/api/admin/snapshots/delete', ctx => {
    needPerm(ctx, 'backup');
    const raw = Array.isArray(ctx.body?.names) ? ctx.body.names : (ctx.body?.name ? [ctx.body.name] : []);
    const names = [...new Set(raw.map(n => path.basename(String(n || ''))).filter(Boolean))];
    if (!names.length) fail('请选择要删除的快照', 400);
    const deleted = [];
    for (const name of names) {
      if (!/\.(zip|tar\.gz)$/i.test(name)) continue;
      const fp = path.join(SNAPSHOT_DIR, name);
      if (fs.existsSync(fp)) { fs.unlinkSync(fp); deleted.push(name); }
    }
    if (!deleted.length) fail('快照不存在', 404);
    return ok({ deleted });
  });
  r.get('/api/admin/snapshots/:name', ctx => {
    needPerm(ctx, 'backup');
    const name = path.basename(String(ctx.params.name));
    const fp = path.join(SNAPSHOT_DIR, name);
    if (!fs.existsSync(fp)) fail('快照不存在', 404);
    return ok(null, { file: { path: fp, filename: name } });
  });
  r.post('/api/admin/snapshots/import', ctx => {
    if (!isSuperUser(ctx.user) && !ctx.user.is_senior) fail('只有超级管理员或高级管理（持备份权限）可以导入快照', 403);
    if (ctx.body.password !== '覆盖导入') fail('口令不正确', 403);
    return ok({ ok: true, message: '请通过 install 脚本或手工解压快照到 data/ 后重启服务' });
  });

  r.post('/api/admin/reset', ctx => {
    if (!isSuperUser(ctx.user)) fail('只有超级管理员可以清空数据', 403);
    if (ctx.body.password !== '清空数据') fail('口令不正确', 403);
    return ok({ ok: true, message: '请停止服务后删除 data/oj.db 并重启' });
  });

  r.get('/api/admin/sensitive-words', ctx => { needAdminUser(ctx); return ok({ words: listSensitiveWords() }); });
  r.post('/api/admin/sensitive-words', ctx => {
    needAdminUser(ctx);
    const added = addSensitiveWords(ctx.body?.words ?? ctx.body?.word ?? '');
    return ok({ added, words: listSensitiveWords() });
  });
  r.del('/api/admin/sensitive-words/:word', ctx => {
    needAdminUser(ctx);
    removeSensitiveWord(ctx.params.word);
    return ok({ words: listSensitiveWords() });
  });

  // 内容归属：仅超级管理员可查看并转移任意内容的所属者。
  r.get('/api/admin/ownership', ctx => {
    const u = needLogin(ctx);
    if (!isSuperUser(u)) fail('只有超级管理员可以查看内容归属', 403);
    return ok(listOwnedContent(u, ctx.query.kind || 'problem', {
      q: ctx.query.q || '', page: ctx.query.page, size: ctx.query.size || 20, domain: ctx.query.domain || '',
    }));
  });
  r.post('/api/admin/ownership/transfer', ctx => {
    const u = needLogin(ctx);
    if (!isSuperUser(u)) fail('只有超级管理员可以修改内容所属者', 403);
    return ok(transferOwnership(u, ctx.body?.kind, ctx.body?.id, ctx.body?.target));
  });

  r.get('/api/admin/system', ctx => {
    needLogin(ctx);
    if (!isSuperUser(ctx.user) && !hasPerm(ctx.user, 'backup')) fail('没有权限', 403);
    return ok({ node: process.version, platform: process.platform, uptime: process.uptime(), cwd: BASE, git: fs.existsSync(path.join(BASE, '.git')) });
  });
}
