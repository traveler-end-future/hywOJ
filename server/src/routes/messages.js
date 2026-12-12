import { ok, fail, needLogin, parseId } from './router.js';
import {
  sendMessage, conversations, messagesWith, unreadCount, markConversationRead,
  listBlocks, blockUser, unblockUser,
} from '../core/messages.js';
import { publicUser } from '../core/users.js';
import { db } from '../db.js';

export function registerMessageRoutes(r) {
  r.get('/api/messages', ctx => { const u = needLogin(ctx); return ok({ conversations: conversations(u.uid), unread: unreadCount(u.uid) }); });
  r.get('/api/messages/:uid', ctx => {
    const u = needLogin(ctx);
    const peer = db.prepare('SELECT * FROM users WHERE uid=?').get(parseId(ctx, 'uid'));
    if (!peer) fail('用户不存在', 404);
    return ok({ peer: publicUser(peer), ...messagesWith(u.uid, peer.uid, { page: ctx.query.page }) });
  });
  r.post('/api/messages/send', ctx => {
    const u = needLogin(ctx);
    return ok({ id: sendMessage(u.uid, ctx.body.to_uid, ctx.body.content, u.username) }, { status: 201 });
  });
  r.post('/api/messages/read/:uid', ctx => { const u = needLogin(ctx); markConversationRead(u.uid, parseId(ctx, 'uid')); return ok({ ok: true }); });

  r.get('/api/blocks', ctx => { const u = needLogin(ctx); return ok({ blocks: listBlocks(u.uid) }); });
  r.post('/api/blocks/:uid', ctx => { const u = needLogin(ctx); blockUser(u.uid, parseId(ctx, 'uid')); return ok({ ok: true }); });
  r.del('/api/blocks/:uid', ctx => { const u = needLogin(ctx); unblockUser(u.uid, parseId(ctx, 'uid')); return ok({ ok: true }); });
}
