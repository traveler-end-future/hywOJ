import { db, setting } from '../db.js';
import { isSuperUser } from '../auth.js';
import { myAccessKey, listAccessKeys, createAdminKey, revokeKey } from '../core/paint.js';
import { paintStatus, startPaint, stopPaint, resetPaintData, setPaintEnabled } from '../core/paint-process.js';
import { ok, fail, needLogin, parseId } from './router.js';

export function registerPaintRoutes(r) {
  // Current user applies for their own single access key.
  r.get('/api/paint/my-key', ctx => {
    const u = needLogin(ctx);
    return ok({ access_key: myAccessKey(u.uid), uid: u.uid });
  });

  // Rust board polls this endpoint to validate an access key locally.
  // Token is a shared secret configured via paintboard config.
  r.get('/api/paint/verify', ctx => {
    const want = String(process.env.HYWOJ_PAINT_VERIFY_TOKEN || '');
    const got = String(ctx.query.token || '');
    if (!want || got !== want) fail('unauthorized', 403);
    const key = String(ctx.query.key || '').trim();
    const uid = parseInt(ctx.query.uid || '0', 10);
    if (!key || !Number.isFinite(uid)) return ok({ valid: false });
    const row = db.prepare('SELECT uid,revoked FROM paint_access_keys WHERE access_key=?').get(key);
    return ok({ valid: !!row && !row.revoked && Number(row.uid) === uid });
  });

  r.get('/api/admin/paint/keys', ctx => {
    if (!ctx.user || !isSuperUser(ctx.user)) fail('只有超级管理员可以查看 Access key', 403);
    return ok({ keys: listAccessKeys(parseInt(ctx.query.uid || '0', 10) || 0) });
  });

  r.post('/api/admin/paint/keys', ctx => {
    if (!ctx.user || !isSuperUser(ctx.user)) fail('只有超级管理员可以签发 Access key', 403);
    const uid = parseInt(ctx.body.uid, 10);
    if (!Number.isFinite(uid) || uid <= 0) fail('无效的 UID', 400);
    return ok({ item: createAdminKey(uid) });
  });

  r.post('/api/admin/paint/keys/:id/revoke', ctx => {
    if (!ctx.user || !isSuperUser(ctx.user)) fail('只有超级管理员可以撤销 Access key', 403);
    if (!revokeKey(parseId(ctx, 'id'))) fail('记录不存在', 404);
    return ok({ ok: true });
  });

  // Lifecycle management: enable/disable only controls the child process; data is kept.
  function paintAdmin(ctx) {
    if (!ctx.user || !isSuperUser(ctx.user)) fail('只有超级管理员可以管理冬日绘版', 403);
  }

  r.get('/api/admin/paint/status', async ctx => {
    paintAdmin(ctx);
    return ok(await paintStatus());
  });

  r.post('/api/admin/paint/enable', async ctx => {
    paintAdmin(ctx);
    setPaintEnabled(true);
    const result = await startPaint();
    return ok({ enabled: true, ...result });
  });

  r.post('/api/admin/paint/disable', async ctx => {
    paintAdmin(ctx);
    return ok(await stopPaint());
  });

  r.post('/api/admin/paint/reset', async ctx => {
    paintAdmin(ctx);
    const wasEnabled = String(setting('paint_enabled', '0')) === '1';
    const cleared = await resetPaintData();
    let started = { running: false };
    if (wasEnabled) {
      setPaintEnabled(true);
      started = await startPaint();
    }
    return ok({ ...cleared, restarted: !!started.running, ...started });
  });
}
