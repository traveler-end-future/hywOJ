import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerAdminRoutes } from '../src/routes/admin.js';
import { registerContentRoutes } from '../src/routes/content.js';
import { getArticle } from '../src/core/content.js';
import { PERM_BITS } from '../src/permissions.js';

initDb();
const router = new Router();
registerAdminRoutes(router);
registerContentRoutes(router);
const tag = `artmgr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdArticles = [];

function makeUser(name, perm_mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm_mask, 0);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
}

function call(method, url, user, body = {}) {
  const u = new URL(url, 'http://x');
  const matched = router.match(method, u.pathname);
  if (!matched) throw new Error(`接口不存在: ${method} ${url}`);
  return matched.handler({ user, params: matched.params, query: Object.fromEntries(u.searchParams), body, req: {}, res: {} });
}

function addArticle({ uid, username, category = 'travel', title, audit_status = '', domain = 'public' }) {
  const info = db.prepare(`INSERT INTO articles(uid,username,category,title,content,audit_status,domain,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    uid, username, category, title, `${tag} content ${title}`, audit_status, domain,
    '2026-01-01 00:00:00', '2026-01-01 00:00:00',
  );
  const id = Number(info.lastInsertRowid);
  createdArticles.push(id);
  return id;
}

test.after(() => {
  for (const id of createdArticles) {
    db.prepare('DELETE FROM article_likes WHERE article_id=?').run(id);
    db.prepare('DELETE FROM articles WHERE id=?').run(id);
  }
  db.prepare('DELETE FROM notifications WHERE title LIKE ? OR body LIKE ?').run(`%${tag}%`, `%${tag}%`);
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${tag}_%`);
});

test('文章管理接口需要题解审核权限', () => {
  const author = makeUser('a', 0);
  const ticketAdmin = makeUser('t', PERM_BITS.ticket | PERM_BITS.problem);
  const solutionAdmin = makeUser('s', PERM_BITS.solution);
  const artId = addArticle({ uid: author.uid, username: author.username, title: `${tag} 权限校验` });

  for (const u of [author, ticketAdmin]) {
    assert.throws(() => call('GET', '/api/admin/articles', u), err => err.status === 403 && /没有权限/.test(err.message));
    assert.throws(() => call('PUT', `/api/admin/articles/${artId}/domain`, u, { domain: 'private' }),
      err => err.status === 403 && /没有权限/.test(err.message));
  }
  const r = call('GET', `/api/admin/articles?q=${encodeURIComponent(`${tag} 权限校验`)}`, solutionAdmin);
  assert.equal(r.json.total, 1);
  assert.equal(r.json.articles[0].id, artId);
  // 未登录也不能访问
  assert.throws(() => call('GET', '/api/admin/articles', null), err => err.status === 401);
});

test('文章管理列表支持关键词、分类、审核状态、可见性筛选与分页', () => {
  const ftag = `${tag}_f`;
  const author = makeUser('f', 0);
  const admin = makeUser('fa', PERM_BITS.solution);
  const a1 = addArticle({ uid: author.uid, username: author.username, category: 'travel', title: `${ftag} 公开游记`, audit_status: 'approved', domain: 'public' });
  const a2 = addArticle({ uid: author.uid, username: author.username, category: 'solution', title: `${ftag} 私有题解`, audit_status: 'pending', domain: 'private' });
  const a3 = addArticle({ uid: author.uid, username: author.username, category: 'algorithm', title: `${ftag} 仅链接算法`, audit_status: 'rejected', domain: 'link' });

  const all = call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&size=100`, admin).json;
  assert.equal(all.total, 3);
  assert.deepEqual(all.articles.map(a => a.id).sort((x, y) => x - y), [a1, a2, a3].sort((x, y) => x - y));
  assert.ok(all.articles.every(a => 'likes' in a && 'audit_status' in a && 'domain' in a));

  assert.deepEqual(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&domain=private`, admin).json.articles.map(a => a.id), [a2]);
  assert.deepEqual(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&domain=link`, admin).json.articles.map(a => a.id), [a3]);
  assert.deepEqual(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&domain=public`, admin).json.articles.map(a => a.id), [a1]);

  assert.deepEqual(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&audit_status=pending`, admin).json.articles.map(a => a.id), [a2]);
  assert.deepEqual(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&audit_status=approved`, admin).json.articles.map(a => a.id), [a1]);
  assert.deepEqual(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&audit_status=rejected`, admin).json.articles.map(a => a.id), [a3]);
  assert.equal(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&audit_status=none`, admin).json.total, 0);

  assert.deepEqual(call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&category=solution`, admin).json.articles.map(a => a.id), [a2]);

  const p1 = call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&size=1&page=1`, admin).json;
  assert.equal(p1.total, 3);
  assert.equal(p1.articles.length, 1);
  assert.equal(p1.articles[0].id, a3);
  const p2 = call('GET', `/api/admin/articles?q=${encodeURIComponent(ftag)}&size=1&page=2`, admin).json;
  assert.equal(p2.articles[0].id, a2);

  const none = call('GET', `/api/admin/articles?q=${encodeURIComponent(`${ftag}_no_such_article`)}`, admin).json;
  assert.equal(none.total, 0);
  assert.deepEqual(none.articles, []);
});

test('管理员可直接修改文章可见性且不重置审核状态，并通知作者', () => {
  const author = makeUser('m', 0);
  const admin = makeUser('ma', PERM_BITS.solution);
  const artId = addArticle({ uid: author.uid, username: author.username, title: `${tag} 可改可见性`, audit_status: 'approved', domain: 'public' });
  db.prepare('UPDATE articles SET audit_uid=?,audit_note=?,audited_at=? WHERE id=?').run(admin.uid, 'ok', '2026-02-02 00:00:00', artId);

  let r = call('PUT', `/api/admin/articles/${artId}/domain`, admin, { domain: 'private' });
  assert.equal(r.json.ok, true);
  assert.equal(r.json.domain, 'private');
  let row = db.prepare('SELECT * FROM articles WHERE id=?').get(artId);
  assert.equal(row.domain, 'private');
  // 只改 domain 与 updated_at：审核状态、审核员、审核备注与审核时间保持原样。
  assert.equal(row.audit_status, 'approved');
  assert.equal(row.audit_uid, admin.uid);
  assert.equal(row.audit_note, 'ok');
  assert.equal(row.audited_at, '2026-02-02 00:00:00');
  assert.equal(row.title, `${tag} 可改可见性`);
  assert.notEqual(row.updated_at, '2026-01-01 00:00:00');
  // 隐藏后普通读者不可见，审核员仍能读取。
  assert.throws(() => getArticle(artId, null), /文章不可见/);
  assert.equal(getArticle(artId, admin).domain, 'private');
  // 作者收到可见性变更通知。
  const n = db.prepare('SELECT * FROM notifications WHERE uid=? AND link=? ORDER BY id DESC LIMIT 1').get(author.uid, `/article/${artId}`);
  assert.ok(n);
  assert.match(n.title, /可见性已修改/);
  assert.match(n.body, /隐藏/);

  r = call('PUT', `/api/admin/articles/${artId}/domain`, admin, { domain: 'link' });
  assert.equal(r.json.ok, true);
  assert.equal(db.prepare('SELECT domain FROM articles WHERE id=?').get(artId).domain, 'link');
  r = call('PUT', `/api/admin/articles/${artId}/domain`, admin, { domain: 'public' });
  assert.equal(db.prepare('SELECT domain FROM articles WHERE id=?').get(artId).domain, 'public');
  assert.equal(db.prepare('SELECT audit_status FROM articles WHERE id=?').get(artId).audit_status, 'approved');

  // 非法可见性 / 不存在的文章报错；重新设为相同值不报错也不新增通知。
  assert.throws(() => call('PUT', `/api/admin/articles/${artId}/domain`, admin, { domain: 'secret' }), /无效的可见性/);
  assert.throws(() => call('PUT', `/api/admin/articles/99999999/domain`, admin, { domain: 'private' }), /文章不存在/);
  const beforeN = db.prepare('SELECT COUNT(*) n FROM notifications WHERE uid=?').get(author.uid).n;
  call('PUT', `/api/admin/articles/${artId}/domain`, admin, { domain: 'public' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications WHERE uid=?').get(author.uid).n, beforeN);

  // 管理员修改自己的文章允许且不会给自己发通知。
  const ownArt = addArticle({ uid: admin.uid, username: admin.username, title: `${tag} 管理员自己的文章` });
  const ownBefore = db.prepare('SELECT COUNT(*) n FROM notifications WHERE uid=?').get(admin.uid).n;
  call('PUT', `/api/admin/articles/${ownArt}/domain`, admin, { domain: 'private' });
  assert.equal(db.prepare('SELECT domain FROM articles WHERE id=?').get(ownArt).domain, 'private');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications WHERE uid=?').get(admin.uid).n, ownBefore);
});
