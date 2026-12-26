import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerAdminRoutes } from '../src/routes/admin.js';
import { listContests, createContest } from '../src/core/contests.js';
import { listOwnedContent } from '../src/core/ownership.js';
import { PERM_BITS } from '../src/permissions.js';

initDb();
const router = new Router();
registerAdminRoutes(router);
const tag = `admdom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdContests = [];
const createdLists = [];
const createdArticles = [];

function makeUser(name, perm_mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', perm_mask, 0);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
}

function callAdmin(url, user) {
  const u = new URL(url, 'http://x');
  const matched = router.match('GET', u.pathname);
  if (!matched) throw new Error(`接口不存在: ${url}`);
  return matched.handler({ user, params: matched.params, query: Object.fromEntries(u.searchParams), body: {}, req: {}, res: {} });
}

test.after(() => {
  for (const id of createdLists) db.prepare('DELETE FROM problem_lists WHERE id=?').run(id);
  for (const id of createdArticles) db.prepare('DELETE FROM articles WHERE id=?').run(id);
  db.prepare('DELETE FROM contests WHERE title LIKE ?').run(`${tag}%`);
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${tag}_%`);
});

test('管理列表按查看域筛选：题单 / 题解审核 / 内容归属', () => {
  const problemAdmin = makeUser('padmin', PERM_BITS.problem);
  const solutionAdmin = makeUser('sadmin', PERM_BITS.solution);
  const superUser = { uid: 1, perm_mask: 1 };
  const insList = db.prepare('INSERT INTO problem_lists(owner_uid,owner_name,title,domain,created_at,updated_at) VALUES(?,?,?,?,?,?)');
  for (const d of ['public', 'private']) {
    createdLists.push(Number(insList.run(1, 'x', `${tag} list ${d}`, d, '2026-01-01 00:00:00', '2026-01-01 00:00:00').lastInsertRowid));
  }
  let r = callAdmin('/api/admin/problem-lists?domain=private', problemAdmin);
  assert.ok(r.json.lists.length >= 1);
  assert.ok(r.json.lists.every(l => l.domain === 'private'));
  assert.ok(!r.json.lists.some(l => l.title === `${tag} list public`));
  r = callAdmin('/api/admin/problem-lists', problemAdmin);
  assert.ok(r.json.lists.some(l => l.title === `${tag} list public`) && r.json.lists.some(l => l.title === `${tag} list private`));

  const insArt = db.prepare(`INSERT INTO articles(uid,username,category,title,content,audit_status,domain,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  for (const [d, st] of [['public', 'pending'], ['private', 'approved']]) {
    createdArticles.push(Number(insArt.run(1, 'x', 'travel', `${tag} art ${d}`, 'c', st, d, '2026-01-01 00:00:00', '2026-01-01 00:00:00').lastInsertRowid));
  }
  r = callAdmin('/api/admin/audits?domain=private', solutionAdmin);
  assert.ok(r.json.all.every(a => a.domain === 'private'));
  assert.ok(r.json.all.some(a => a.title === `${tag} art private`));
  assert.ok(!r.json.articles.some(a => a.title === `${tag} art public`));
  r = callAdmin('/api/admin/audits?domain=public', solutionAdmin);
  assert.ok(r.json.all.every(a => a.domain === 'public'));
  assert.ok(r.json.articles.some(a => a.title === `${tag} art public`));

  const owned = listOwnedContent(superUser, 'problem_list', { domain: 'private', size: 100 });
  assert.ok(owned.items.every(x => x.id > 0));
  assert.ok(owned.items.some(x => x.title === `${tag} list private`));
  assert.ok(!owned.items.some(x => x.title === `${tag} list public`));
  // 无可见性域的类型忽略 domain 参数，不报错。
  assert.ok(Array.isArray(listOwnedContent(superUser, 'ticket', { domain: 'private' }).items));
});

test('比赛管理列表支持查看域筛选，非管理员仍只看到公开比赛', () => {
  const admin = makeUser('cadmin', PERM_BITS.contest);
  const plain = makeUser('cplain', 0);
  const fmt = ms => new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
  const now = Date.now();
  for (const d of ['public', 'private']) {
    createdContests.push(createContest(admin, {
      title: `${tag} contest ${d}`, description: 'd', start_time: fmt(now), end_time: fmt(now + 3600000),
      domain: d, rule: 'ioi',
    }));
  }
  const priv = listContests(admin, { domain: 'private', size: 100 });
  assert.ok(priv.contests.some(c => c.title === `${tag} contest private`));
  assert.ok(!priv.contests.some(c => c.title === `${tag} contest public`));
  const pub = listContests(admin, { domain: 'public', size: 100 });
  assert.ok(pub.contests.some(c => c.title === `${tag} contest public`));
  assert.ok(!pub.contests.some(c => c.title === `${tag} contest private`));
  // 普通用户传入 domain 不能看到非公开比赛
  const leak = listContests(plain, { domain: 'private', size: 100 });
  assert.ok(!leak.contests.some(c => c.title === `${tag} contest private`));
});
