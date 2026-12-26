// 陶片放逐：公开看板查询 + 管理端发布陶片（禁言/封禁/棕名/设为管理，支持多人同因）。
import { ok, fail, needLogin } from './router.js';
import { hasPerm } from '../auth.js';
import { listShards, getShard, issueShard, SHARD_TYPES, ADMIN_SHARD_TYPES } from '../core/shards.js';

export function registerShardRoutes(r) {
  // 公开的陶片列表：?type=ban|mute|brown|perm_add|perm_revoke|admin_rotate&page=1&size=10
  r.get('/api/shards', ctx => {
    const type = String(ctx.query.type || '');
    if (type && !SHARD_TYPES[type]) fail('陶片类型不正确', 400);
    return ok(listShards({ type, page: ctx.query.page, size: ctx.query.size }));
  });

  r.get('/api/shards/:id', ctx => {
    const s = getShard(ctx.params.id);
    if (!s) fail('陶片不存在', 404);
    return ok({ shard: s });
  });

  // 发布陶片并执行联动处置。封禁/禁言/棕名需要「工单&用户管理」权限；
  // 添加权限/撤销权限/管理轮换需要「分配权限」。原因必填由 issueShard 统一校验。
  r.post('/api/admin/shards/issue', ctx => {
    const u = needLogin(ctx);
    const type = String(ctx.body?.type || '');
    if (!SHARD_TYPES[type]) fail('请选择正确的陶片类型', 400);
    const need = ADMIN_SHARD_TYPES.has(type) ? 'grant' : 'ticket';
    if (!hasPerm(u, need)) fail('没有权限执行此操作', 403);
    const shard = issueShard(u.uid, ctx.body || {});
    return ok({ shard, message: '陶片已发布，处置已生效' }, { status: 201 });
  });
}
