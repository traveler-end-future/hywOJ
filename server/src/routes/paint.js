import { hasPerm } from '../auth.js';
import {
  paintEnabled, setPaintEnabled, initPaintboard, shutdownPaintboard,
  getPaintStatus, resetPaintboard, adminPaintPixels, paintRgbaImage,
} from '../core/paintboard.js';
import {
  fetchRemoteImage, decodeRemoteImage, computeImageTarget, resizeRgba,
} from '../core/remoteImage.js';
import { ok, fail, needLogin, parseId } from './router.js';
import { myAccessKey, listAccessKeys, createAdminKey, revokeKey, batchAccessKeys } from '../core/paint.js';

// The board is served directly by the main process under /paint-api/*, so the
// HTTP handler in index.js answers getboard/gettoken before the JSON router
// ever sees them. This router keeps the account/admin endpoints.

export function registerPaintRoutes(r) {
  r.get('/api/paint/my-key', ctx => {
    const u = needLogin(ctx);
    return ok({ access_key: myAccessKey(u.uid), uid: u.uid });
  });

  r.get('/api/admin/paint/keys', ctx => {
    if (!ctx.user || !hasPerm(ctx.user, 'paint')) fail('没有绘版管理权限', 403);
    return ok({ keys: listAccessKeys(parseInt(ctx.query.uid || '0', 10) || 0) });
  });

  r.post('/api/admin/paint/keys', ctx => {
    if (!ctx.user || !hasPerm(ctx.user, 'paint')) fail('没有绘版管理权限', 403);
    const uid = parseInt(ctx.body.uid, 10);
    if (!Number.isFinite(uid) || uid <= 0) fail('无效的 UID', 400);
    return ok({ item: createAdminKey(uid) });
  });

  r.post('/api/admin/paint/keys/:id/revoke', ctx => {
    if (!ctx.user || !hasPerm(ctx.user, 'paint')) fail('没有绘版管理权限', 403);
    if (!revokeKey(parseId(ctx, 'id'))) fail('记录不存在', 404);
    return ok({ ok: true });
  });

  // Batch lookup/issue: accepts { uids: [1, 2, ...] } (max 200) and reuses an
  // existing user key for each uid instead of creating duplicates.
  r.post('/api/admin/paint/keys/batch', ctx => {
    if (!ctx.user || !hasPerm(ctx.user, 'paint')) fail('没有绘版管理权限', 403);
    const uids = ctx.body?.uids;
    if (!Array.isArray(uids) || !uids.length) fail('请提供 UID 列表', 400);
    if (uids.length > 200) fail('一次最多查询 200 个 UID', 400);
    return ok({ items: batchAccessKeys(uids) });
  });

  // Admin paint bypasses token and cooldown. Accepts { pixels: [[x,y,r,g,b], ...] }.
  r.post('/api/admin/paint/pixels', ctx => {
    if (!ctx.user || !hasPerm(ctx.user, 'paint')) fail('没有绘版管理权限', 403);
    if (!paintEnabled()) fail('画板未启用', 409);
    const pixels = ctx.body?.pixels;
    if (!Array.isArray(pixels) || !pixels.length) fail('请提供像素数据', 400);
    if (pixels.length > 10000) fail('一次最多绘制 10000 个像素', 400);
    return ok({ painted: adminPaintPixels(pixels) });
  });

  // Import an external image (PNG/JPEG) by URL and paint it onto the board.
  // Body: { url, scale?, width?, height?, x?, y? }. Same placement semantics
  // as the admin console's local-image import; requires paint permission.
  r.post('/api/admin/paint/image', async ctx => {
    if (!ctx.user || !hasPerm(ctx.user, 'paint')) fail('没有绘版管理权限', 403);
    if (!paintEnabled()) fail('画板未启用', 409);
    const url = String(ctx.body?.url || '').trim();
    if (!url) fail('请提供图片地址 url', 400);
    let fetched, decoded, target;
    try {
      fetched = await fetchRemoteImage(url);
    } catch (e) {
      fail(e.message || '获取远程图片失败', e.status || 502);
    }
    try {
      decoded = decodeRemoteImage(fetched.buffer);
    } catch (e) {
      fail(e.message || '图片解码失败', e.status || 422);
    }
    try {
      target = computeImageTarget(decoded.width, decoded.height, {
        scale: ctx.body?.scale,
        width: ctx.body?.width,
        height: ctx.body?.height,
        x: ctx.body?.x,
        y: ctx.body?.y,
      });
    } catch (e) {
      fail(e.message || '图片尺寸参数无效', e.status || 400);
    }
    const resized = resizeRgba(decoded.rgba, decoded.width, decoded.height, target.width, target.height);
    const painted = paintRgbaImage(resized, target.width, target.height, target.x, target.y);
    return ok({
      url: fetched.finalUrl,
      format: decoded.format,
      source: { width: decoded.width, height: decoded.height },
      x: target.x, y: target.y, width: target.width, height: target.height,
      painted,
      total: target.width * target.height,
    });
  });

  function paintAdmin(ctx) {
    if (!ctx.user || !hasPerm(ctx.user, 'paint')) fail('没有绘版管理权限', 403);
  }

  r.get('/api/admin/paint/status', ctx => {
    paintAdmin(ctx);
    return ok({ enabled: !!paintEnabled(), running: !!paintEnabled(), ...getPaintStatus() });
  });

  r.post('/api/admin/paint/enable', async ctx => {
    paintAdmin(ctx);
    setPaintEnabled(true);
    await initPaintboard();
    return ok({ enabled: true, running: true, ...getPaintStatus() });
  });

  r.post('/api/admin/paint/disable', ctx => {
    paintAdmin(ctx);
    setPaintEnabled(false);
    shutdownPaintboard();
    return ok({ enabled: false, running: false });
  });

  r.post('/api/admin/paint/reset', async ctx => {
    paintAdmin(ctx);
    const wasEnabled = paintEnabled();
    resetPaintboard();
    if (wasEnabled) await initPaintboard();
    return ok({ cleared: true, restarted: !!paintEnabled(), running: !!paintEnabled(), ...getPaintStatus() });
  });
}
