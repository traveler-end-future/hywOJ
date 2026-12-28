import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerContentRoutes } from '../src/routes/content.js';
import { needsCapPublish } from '../src/capgate.js';
import { PERM_BITS } from '../src/permissions.js';
import {
  replyArticle, listArticleComments, deleteArticleComment, deleteArticle, adminBulkDelete,
} from '../src/core/content.js';

initDb();
const router = new Router();
registerContentRoutes(router);
const tag = `acmt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const users = [];
const articles = [];

function makeUser(name, mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', mask, 0);
  const uid = Number(info.lastInsertRowid);
  users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function makeShortUser(username) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(username, username, 'salt', 'hash', 0, 0);
  const uid = Number(info.lastInsertRowid);
  users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function addArticle(uid, username, { domain = 'public', audit_status = 'approved', category = 'travel', title = '' } = {}) {
  const info = db.prepare(`INSERT INTO articles(uid,username,category,title,content,audit_status,domain,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    uid, username, category, title || `${tag} article`, 'body', audit_status, domain,
    '2026-01-01 00:00:00', '2026-01-01 00:00:00',
  );
  const id = Number(info.lastInsertRowid);
  articles.push(id);
  return id;
}

function call(method, url, user, body = {}) {
  const u = new URL(url, 'http://x');
  const matched = router.match(method, u.pathname);
  if (!matched) throw new Error(`接口不存在: ${method} ${url}`);
  return matched.handler({ user, params: matched.params, query: Object.fromEntries(u.searchParams), body, req: {}, res: {} });
}

test.after(() => {
  for (const id of articles) {
    db.prepare('DELETE FROM article_comments WHERE article_id=?').run(id);
    db.prepare('DELETE FROM article_likes WHERE article_id=?').run(id);
    db.prepare('DELETE FROM articles WHERE id=?').run(id);
  }
  db.prepare('DELETE FROM notifications WHERE title LIKE ? OR body LIKE ?').run(`%${tag}%`, `%${tag}%`);
  for (const uid of users) {
    db.prepare('DELETE FROM article_comments WHERE uid=?').run(uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
});

test('文章评论：登录用户可发表、列表按时间顺序返回，作者与提及用户收到通知', () => {
  const author = makeUser('author', 0);
  const reader = makeUser('reader', 0);
  // 提及用户名需不超过 24 字符才能被 @ 正识别
  const mentioned = makeShortUser(`m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`);
  const aid = addArticle(author.uid, author.username, { title: `${tag} 评论测试` });

  assert.equal(listArticleComments(aid, null).total, 0);
  assert.throws(() => call('POST', `/api/articles/${aid}/comments`, null, { content: 'x' }), err => err.status === 401);
  assert.throws(() => replyArticle(reader, aid, '   '), /评论内容不能为空/);

  const r1 = call('POST', `/api/articles/${aid}/comments`, reader, { content: `沙发 @${mentioned.username}` });
  assert.equal(r1.status, 201);
  assert.ok(r1.json.id > 0);
  const r2 = call('POST', `/api/articles/${aid}/comments`, author, { content: '作者回复' });
  assert.equal(r2.status, 201);

  const list = call('GET', `/api/articles/${aid}/comments`, null).json;
  assert.equal(list.total, 2);
  assert.deepEqual(list.comments.map(c => c.username), [reader.username, author.username]);
  assert.equal(list.comments[0].content, `沙发 @${mentioned.username}`);

  // 作者收到 reader 的评论通知；作者评论自己的文章不产生自通知。
  const authorNotifs = db.prepare('SELECT * FROM notifications WHERE uid=? AND title LIKE ?').all(author.uid, `%${tag}%`);
  assert.equal(authorNotifs.length, 1);
  assert.match(authorNotifs[0].title, /有新评论/);
  assert.equal(authorNotifs[0].link, `/article/${aid}`);
  // 被 @ 的用户收到 mention 通知。
  const mentionNotifs = db.prepare('SELECT * FROM notifications WHERE uid=? AND title LIKE ?').all(mentioned.uid, `%${tag}%`);
  assert.equal(mentionNotifs.length, 1);
  assert.match(mentionNotifs[0].title, /提及/);
});

test('文章评论可见性：隐藏/已驳回文章对普通用户不可查看或评论，作者与管理员可见', () => {
  const author = makeUser('pauthor', 0);
  const other = makeUser('pother', 0);
  const admin = makeUser('padmin', PERM_BITS.solution);
  const priv = addArticle(author.uid, author.username, { title: `${tag} private`, domain: 'private' });
  const rej = addArticle(author.uid, author.username, { title: `${tag} rejected`, audit_status: 'rejected', domain: 'public' });

  replyArticle(author, priv, '作者自己的笔记');
  assert.throws(() => replyArticle(other, priv, '偷看'), /文章不可见/);
  assert.throws(() => listArticleComments(priv, other), /文章不可见/);
  assert.throws(() => call('GET', `/api/articles/${priv}/comments`, other), /文章不可见/);
  assert.throws(() => call('POST', `/api/articles/${priv}/comments`, other, { content: '偷看' }), /文章不可见/);
  assert.equal(listArticleComments(priv, admin).total, 1);
  replyArticle(admin, priv, '管理员评论');
  assert.equal(listArticleComments(priv, admin).total, 2);

  assert.throws(() => replyArticle(other, rej, 'x'), /文章未通过审核/);
  assert.throws(() => listArticleComments(rej, null), /文章未通过审核/);
  assert.equal(listArticleComments(rej, author).total, 0);
});

test('文章评论删除权限：评论者本人、文章作者、题解审核管理员可删，其他普通用户不可删', () => {
  const author = makeUser('dauthor', 0);
  const commenter = makeUser('dcommenter', 0);
  const other = makeUser('dother', 0);
  const solAdmin = makeUser('dsol', PERM_BITS.solution);
  const aid = addArticle(author.uid, author.username, { title: `${tag} 删除测试` });
  const c1 = replyArticle(commenter, aid, '评论1');
  const c2 = replyArticle(commenter, aid, '评论2');
  const c3 = replyArticle(commenter, aid, '评论3');
  const c4 = replyArticle(commenter, aid, '评论4');

  assert.throws(() => deleteArticleComment(other, c1), /没有权限删除该评论/);
  // 评论者本人
  assert.equal(deleteArticleComment(commenter, c1), true);
  // 文章作者
  assert.equal(deleteArticleComment(author, c2), true);
  // 有题解审核权限的管理员
  assert.equal(deleteArticleComment(solAdmin, c3), true);
  // 路由删除（本人）
  assert.equal(call('DELETE', `/api/comments/${c4}`, commenter).json.ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM article_comments WHERE article_id=?').get(aid).n, 0);
  assert.throws(() => deleteArticleComment(commenter, c1), /评论不存在/);
});

test('删除文章与批量删除都会级联清理文章评论', () => {
  const author = makeUser('cascade', 0);
  const commenter = makeUser('ccommenter', 0);
  const solAdmin = makeUser('csol', PERM_BITS.solution);
  const aid = addArticle(author.uid, author.username, { title: `${tag} 级联` });
  replyArticle(commenter, aid, '评论A');
  replyArticle(commenter, aid, '评论B');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM article_comments WHERE article_id=?').get(aid).n, 2);
  deleteArticle(author, aid);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM article_comments WHERE article_id=?').get(aid).n, 0);

  const aid2 = addArticle(author.uid, author.username, { title: `${tag} 批量` });
  replyArticle(commenter, aid2, '评论C');
  assert.equal(adminBulkDelete('article', [aid2]), 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM article_comments WHERE article_id=?').get(aid2).n, 0);
});

test('文章评论发表属于发布内容，需要 Cap 发布验证', () => {
  assert.equal(needsCapPublish('POST', '/api/articles/12/comments'), true);
  assert.equal(needsCapPublish('GET', '/api/articles/12/comments'), false);
  assert.equal(needsCapPublish('POST', '/api/articles/12/comments/'), true);
  assert.equal(needsCapPublish('DELETE', '/api/comments/5'), false);
});
