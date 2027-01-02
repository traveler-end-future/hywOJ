import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerAdminRoutes } from '../src/routes/admin.js';
import { listContests, createContest } from '../src/core/contests.js';
import { listOwnedContent } from '../src/core/ownership.js';
import { listTickets, getTicket, createTicket } from '../src/core/content.js';
import { registerContentRoutes } from '../src/routes/content.js';
import { PERM_BITS } from '../src/permissions.js';

initDb();
const router = new Router();
registerAdminRoutes(router);
registerContentRoutes(router);
const tag = `admdom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdContests = [];
const createdLists = [];
const createdArticles = [];
const createdTickets = [];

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
  for (const id of createdTickets) {
    db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(id);
    db.prepare('DELETE FROM tickets WHERE id=?').run(id);
  }
  db.prepare("DELETE FROM notifications WHERE title LIKE ? OR body LIKE ?").run(`${tag}%`, `%${tag}%`);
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
  // 无可见性域的类型（团队/讨论）忽略 domain 参数，不报错。
  assert.ok(Array.isArray(listOwnedContent(superUser, 'team', { domain: 'private' }).items));
});

test('比赛管理列表支持查看域筛选，非管理员仍只看到公开比赛', () => {
  const admin = makeUser('cadmin', PERM_BITS.contest);
  const plain = makeUser('cplain', 0);
  const fmt = ms => new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
  const now = Date.now();
  for (const d of ['public', 'private']) {
    createdContests.push(createContest(admin, {
      title: `${tag} contest ${d}`, description: 'd', start_time: fmt(now + 60000), end_time: fmt(now + 3660000),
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

test('工单可见性域：审核类与权限变更默认私有，工单管理支持按查看域筛选', () => {
  const author = makeUser('tauthor', 0);
  const ticketAdmin = makeUser('tadmin', PERM_BITS.ticket | PERM_BITS.contest);
  const plain = makeUser('tplain', 0);
  const superUser = { uid: 1, perm_mask: 1 };

  const artId = Number(db.prepare(`INSERT INTO articles(uid,username,category,title,content,audit_status,domain,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(author.uid, author.username, 'travel', `${tag} ticket article`, 'x', 'pending', 'public', '2026-01-01 00:00:00', '2026-01-01 00:00:00').lastInsertRowid);
  createdArticles.push(artId);

  const addTicket = (user, data) => {
    const id = createTicket(user, data);
    createdTickets.push(id);
    return db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
  };

  // 审核类工单即使请求公开域也强制归为私有。
  const auditContest = addTicket(author, { kind: 'contest', title: `${tag} 比赛审核`, content: '申请公开比赛', domain: 'public' });
  assert.equal(auditContest.domain, 'private');
  const auditArticle = addTicket(author, { kind: 'article', article_id: artId, title: `${tag} 文章审核`, content: '请审核', domain: 'public' });
  assert.equal(auditArticle.domain, 'private');
  // 权限变更工单强制私有。
  const permTicket = addTicket(author, { kind: 'permission', title: `${tag} 权限变更`, content: '申请权限', perm_items: [{ target: 'problem', action: 'grant' }], domain: 'public' });
  assert.equal(permTicket.domain, 'private');
  // 普通工单默认公开，可指定仅链接。
  const pubTicket = addTicket(author, { kind: 'other', title: `${tag} 普通公开`, content: '反馈' });
  assert.equal(pubTicket.domain, 'public');
  const linkTicket = addTicket(author, { kind: 'other', title: `${tag} 仅链接`, content: '仅链接工单', domain: 'link' });
  assert.equal(linkTicket.domain, 'link');

  // 管理员按查看域筛选工单列表。
  const priv = listTickets(ticketAdmin, { domain: 'private', size: 100 });
  assert.ok(priv.tickets.length >= 3);
  assert.ok(priv.tickets.every(t => t.domain === 'private'));
  assert.ok(priv.tickets.some(t => t.id === auditContest.id) && priv.tickets.some(t => t.id === permTicket.id) && priv.tickets.some(t => t.id === auditArticle.id));
  assert.ok(!priv.tickets.some(t => t.id === pubTicket.id));
  const pub = listTickets(ticketAdmin, { domain: 'public', size: 100 });
  assert.ok(pub.tickets.every(t => t.domain === 'public'));
  assert.ok(pub.tickets.some(t => t.id === pubTicket.id));
  assert.ok(!pub.tickets.some(t => t.id === auditContest.id));
  const link = listTickets(ticketAdmin, { domain: 'link', size: 100 });
  assert.ok(link.tickets.every(t => t.domain === 'link'));
  assert.ok(link.tickets.some(t => t.id === linkTicket.id));

  // 路由透传 domain 参数。
  const r = callAdmin('/api/tickets?domain=private', ticketAdmin);
  assert.ok(r.json.tickets.length >= 3);
  assert.ok(r.json.tickets.every(t => t.domain === 'private'));
  assert.ok(r.json.tickets.some(t => t.id === auditContest.id));

  // 普通用户：除隐藏（private）工单外全部可见；他人的私有审核/权限工单不可见，自己的私有工单可见。
  const seen = listTickets(plain, { domain: 'private', size: 100 });
  assert.ok(seen.tickets.some(t => t.id === pubTicket.id));
  assert.ok(seen.tickets.some(t => t.id === linkTicket.id));
  assert.ok(!seen.tickets.some(t => t.id === auditContest.id));
  assert.ok(!seen.tickets.some(t => t.id === permTicket.id));
  assert.ok(!seen.tickets.some(t => t.id === auditArticle.id));
  // 作者本人列出自己的工单时不被 domain 过滤掉私有项。
  const mine = listTickets(author, { domain: 'public', size: 100 });
  assert.ok(mine.tickets.some(t => t.id === auditContest.id));
  assert.ok(mine.tickets.some(t => t.id === pubTicket.id));
  // 普通用户可直接查看公开/仅链接工单详情，但隐藏工单仍拒绝访问。
  assert.equal(getTicket(plain, pubTicket.id).ticket.id, pubTicket.id);
  assert.equal(getTicket(plain, linkTicket.id).ticket.id, linkTicket.id);
  assert.throws(() => getTicket(plain, auditContest.id), /没有权限查看该工单/);
  assert.equal(getTicket(author, auditContest.id).ticket.id, auditContest.id);

  // 内容归属的工单类型也支持可见性域筛选（默认私有）。
  const ownedPriv = listOwnedContent(superUser, 'ticket', { domain: 'private', size: 100 });
  assert.equal(ownedPriv.has_domain, true);
  assert.ok(ownedPriv.items.some(x => x.id === auditContest.id));
  assert.ok(!ownedPriv.items.some(x => x.id === pubTicket.id));
  const ownedLink = listOwnedContent(superUser, 'ticket', { domain: 'link', size: 100 });
  assert.ok(ownedLink.items.some(x => x.id === linkTicket.id));
  assert.ok(!ownedLink.items.some(x => x.id === pubTicket.id));
});
