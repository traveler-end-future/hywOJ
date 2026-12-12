import { db, setting } from '../db.js';
import { nowStr } from '../util.js';
import { register, login as doLogin, publicUser, listUsers, updateProfile, changePassword, notifications, markNotificationsRead, registrationOpen, banUser, muteUser, punish, revokePunish } from '../core/users.js';
import { createSession, deleteSession, cookieHeader, clientIp, ipBanned, currentUser, hasPerm, manageGuard, userLevel } from '../auth.js';
import { listTags, addTag, deleteTag } from '../core/problems.js';
import { ratingRanking } from '../core/contests.js';
import { autoSettleRatings } from '../core/contests.js';
import { ok, fail, needLogin, needPerm, parseId } from './router.js';
import { unreadCount, conversations } from '../core/messages.js';

export function registerCoreRoutes(r) {
  r.get('/api/site', ctx => {
    const counts = {
      users: db.prepare('SELECT COUNT(*) n FROM users').get().n,
      problems: db.prepare("SELECT COUNT(*) n FROM problems WHERE domain='public'").get().n,
      submissions: db.prepare('SELECT COUNT(*) n FROM submissions').get().n,
      contests: db.prepare('SELECT COUNT(*) n FROM contests').get().n,
    };
    const quotes = db.prepare('SELECT text,author FROM quotes').all();
    const quote = quotes.length ? quotes[Math.floor(Math.random() * quotes.length)] : { text: '路漫漫其修远兮，吾将上下而求索。', author: '屈原' };
    const links = [
      { title: '如形の小站', url: 'https://ruxing.xyz' },
      { title: '如形の笔记', url: 'https://note.ruxing.xyz' },
      { title: '补水小栈', url: 'https://bslzzz.cn' },
      { title: '补水小栈的博客', url: 'https://blog.bslzzz.cn' },
    ];
    return ok({ counts, quote, links, registration_open: registrationOpen(), paint_enabled: setting('paint_enabled', '0') === '1', me: ctx.user ? publicUser(ctx.user) : null,
      unread_messages: ctx.user ? unreadCount(ctx.user.uid) : 0,
      unread_notifications: ctx.user ? db.prepare('SELECT COUNT(*) n FROM notifications WHERE uid=? AND is_read=0').get(ctx.user.uid).n : 0 });
  });

  r.post('/api/auth/register', ctx => {
    if (ipBanned(ctx.ip)) fail('当前 IP 已被封禁，无法注册', 403);
    const uid = register(ctx.body.username, ctx.body.password, ctx.body.nickname, ctx.ip);
    const u = db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
    const token = createSession(uid);
    return ok({ uid, me: publicUser(u) }, { setCookie: cookieHeader(token, false, ctx.secure), status: 201 });
  });

  r.post('/api/auth/login', ctx => {
    if (ipBanned(ctx.ip)) fail('当前 IP 已被封禁，只能浏览首页', 403);
    const u = doLogin(ctx.body.username, ctx.body.password, ctx.ip, ctx.ua);
    const token = createSession(u.uid);
    return ok({ me: publicUser(u) }, { setCookie: cookieHeader(token, false, ctx.secure) });
  });

  r.post('/api/auth/logout', ctx => {
    const token = ctx.cookies.oj_token;
    if (token) deleteSession(token);
    return ok({ ok: true }, { setCookie: cookieHeader('', true) });
  });

  r.get('/api/me', ctx => ok({ me: ctx.user ? publicUser(ctx.user) : null }));
  r.put('/api/me', ctx => { const u = needLogin(ctx); return ok({ me: updateProfile(u.uid, ctx.body) }); });
  r.post('/api/me/password', ctx => { const u = needLogin(ctx); changePassword(u.uid, ctx.body.old_password, ctx.body.new_password); return ok({ ok: true }); });

  r.get('/api/users', ctx => ok(listUsers({ q: ctx.query.q, page: ctx.query.page, size: ctx.query.size })));
  // Batch lookup for @mentions: returns display info used to colour/link usernames.
  r.get('/api/users/lookup', ctx => {
    const names = [...new Set(String(ctx.query.names || '').split(',').map(s => s.trim()).filter(Boolean))].slice(0, 50);
    if (!names.length) return ok({ users: [] });
    const ph = names.map(() => '?').join(',');
    const rows = db.prepare(`SELECT uid,username,nickname,rating,is_admin,is_senior,perm_mask FROM users WHERE username IN (${ph})`).all(...names);
    return ok({ users: rows.map(u => ({ uid: u.uid, username: u.username, nickname: u.nickname || u.username, rating: u.rating ?? 1500, level: userLevel(u) })) });
  });
  r.get('/api/users/:uid', ctx => {
    const u = db.prepare('SELECT * FROM users WHERE uid=?').get(parseId(ctx, 'uid'));
    if (!u) fail('用户不存在', 404);
    const stats = {
      submissions: db.prepare('SELECT COUNT(*) n FROM submissions WHERE uid=?').get(u.uid).n,
      accepted: db.prepare("SELECT COUNT(*) n FROM submissions WHERE uid=? AND status='AC'").get(u.uid).n,
      problems: db.prepare('SELECT COUNT(*) n FROM problems WHERE owner_uid=?').get(u.uid).n,
      articles: db.prepare('SELECT COUNT(*) n FROM articles WHERE uid=?').get(u.uid).n,
    };
    const recent = db.prepare('SELECT id,problem_id,status,score,created_at FROM submissions WHERE uid=? ORDER BY id DESC LIMIT 10').all(u.uid);
    return ok({ user: publicUser(u), stats, recent });
  });

  r.get('/api/notifications', ctx => { const u = needLogin(ctx); return ok(notifications(u.uid, { page: ctx.query.page, size: ctx.query.size })); });
  r.post('/api/notifications/read', ctx => { const u = needLogin(ctx); markNotificationsRead(u.uid, ctx.body.id); return ok({ ok: true }); });

  r.get('/api/tags', ctx => ok({ tags: listTags() }));
  r.post('/api/tags', ctx => { needPerm(ctx, 'problem'); return ok({ id: addTag(ctx.body.name, ctx.body.color) }, { status: 201 }); });
  r.del('/api/tags/:id', ctx => { needPerm(ctx, 'problem'); deleteTag(parseId(ctx)); return ok({ ok: true }); });

  r.get('/api/rating', ctx => ok({ rows: ratingRanking(parseInt(ctx.query.limit || '100', 10)) }));
  r.get('/api/quotes', ctx => ok({ quotes: db.prepare('SELECT id,text,author FROM quotes ORDER BY id').all() }));
  r.post('/api/quotes', ctx => {
    needPerm(ctx, 'problem');
    const info = db.prepare('INSERT INTO quotes(text,author,created_by,created_at) VALUES(?,?,?,?)').run(String(ctx.body.text || '').slice(0, 1000), String(ctx.body.author || '').slice(0, 100), ctx.user.uid, nowStr());
    return ok({ id: Number(info.lastInsertRowid) }, { status: 201 });
  });
  r.del('/api/quotes/:id', ctx => { needPerm(ctx, 'problem'); db.prepare('DELETE FROM quotes WHERE id=?').run(parseId(ctx)); return ok({ ok: true }); });

  r.get('/api/messages/unread', ctx => ctx.user ? ok({ count: unreadCount(ctx.user.uid) }) : ok({ count: 0 }));
  r.get('/api/messages/conversations', ctx => { const u = needLogin(ctx); return ok({ conversations: conversations(u.uid) }); });
}
