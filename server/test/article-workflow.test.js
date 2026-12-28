import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import { createProblem, deleteProblem, problemDir } from '../src/core/problems.js';
import {
  createArticle, getArticle, updateArticle, requestArticleAudit, auditArticle, listArticles,
  listSolutions, deleteArticle, adminBulkDelete, createTicket, getTicket, toggleArticleLike,
} from '../src/core/content.js';

initDb();
const tag = `arttest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [], articles: [], tickets: [] };

function makeUser(name, mask = 0) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', mask, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

const author = makeUser('author', 0);
const reviewer = makeUser('reviewer', PERM_BITS.solution);
const reviewer2 = makeUser('reviewer2', PERM_BITS.solution);

const p1 = createProblem(author, { title: `${tag} open`, description: 'desc' });
const p2 = createProblem(author, { title: `${tag} closed`, description: 'desc' });
created.problems.push(p1, p2);
db.prepare("UPDATE problems SET domain='public' WHERE id IN (?,?)").run(p1, p2);
db.prepare('UPDATE problems SET allow_solution=0 WHERE id=?').run(p2);

test.after(() => {
  for (const aid of created.articles) db.prepare('DELETE FROM article_likes WHERE article_id=?').run(aid);
  for (const aid of created.articles) db.prepare('DELETE FROM articles WHERE id=?').run(aid);
  for (const tid of created.tickets) {
    db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(tid);
    db.prepare('DELETE FROM tickets WHERE id=?').run(tid);
  }
  for (const pid of created.problems) {
    try { deleteProblem(author, pid); } catch { /* ignore */ }
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of created.users) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  db.prepare('DELETE FROM notifications WHERE title LIKE ?').run(`%${tag}%`);
});

test('题解必须关联开放题解通道的可见题目', () => {
  assert.throws(() => createArticle(author, {
    title: 't', content: 'c', category: 'solution', problem_id: 0,
  }), /题解必须指定题目编号/);
  assert.throws(() => createArticle(author, {
    title: 't', content: 'c', category: 'solution', problem_id: p2,
  }), /题解通道已关闭/);
  assert.throws(() => createArticle(author, {
    title: 't', content: 'c', category: 'solution', problem_id: 99999999,
  }), /不存在|不可见/);
});

test('新文章默认不展示，申请审核生成工单，审核通过后才进入专栏与题解区', () => {
  const aid = createArticle(author, {
    title: `${tag} travel`, content: 'hello', category: 'travel', domain: 'link',
  });
  created.articles.push(aid);
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(aid);
  assert.equal(a.audit_status, '');
  assert.equal(a.domain, 'link');
  // 未审核文章不进入专栏列表；仅链接可见，知道链接可访问。
  assert.equal(listArticles({ category: 'travel', q: tag }).articles.some(x => x.id === aid), false);
  assert.equal(getArticle(aid, null, { raw: true }).title, `${tag} travel`);

  // 编辑为公开题解：分类/题号/可见性生效，状态回到审核中。
  updateArticle(author, aid, { title: `${tag} sol`, content: 'solve', category: 'solution', problem_id: p1, domain: 'public' });
  const aft = db.prepare('SELECT * FROM articles WHERE id=?').get(aid);
  assert.equal(aft.category, 'solution');
  assert.equal(aft.problem_id, p1);
  assert.equal(aft.audit_status, 'pending');
  assert.equal(aft.domain, 'public');

  const tid = requestArticleAudit(author, aid);
  created.tickets.push(tid);
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(tid);
  assert.equal(t.kind, 'article');
  assert.equal(t.article_id, aid);
  // 工单模板中的文章链接使用站内快捷链接语法，直接渲染成可点击链接。
  assert.match(t.content, new RegExp(`\\?\\[article\\]\\(${aid}\\)`));
  assert.equal(t.content.includes(`/article/${aid}`), false);
  // 审核员/管理员也不能替他人申请专栏审核工单。
  assert.throws(() => requestArticleAudit(reviewer, aid), /只能为自己的文章申请审核/);
  assert.throws(() => createTicket(reviewer, {
    kind: 'article', title: '代提交', content: '代提交', article_id: aid,
  }), /只能为自己的文章提交审核工单/);
  assert.throws(() => createTicket(author, {
    kind: 'article', title: '重复', content: '重复', article_id: aid,
  }), /已经在工单/);
  assert.equal(listArticles({ category: 'solution', q: tag }).articles.some(x => x.id === aid), false);
  assert.throws(() => requestArticleAudit(author, aid), /已经在工单/);
  assert.equal(listSolutions(p1, author).some(x => x.id === aid), true);
  assert.equal(listSolutions(p1, null).some(x => x.id === aid), false);
});

test('审核员不能审核自己的文章，其他审核员可通过或驳回', () => {
  const own = createArticle(reviewer, { title: `${tag} own`, content: 'x', category: 'travel' });
  created.articles.push(own);
  assert.throws(() => auditArticle(reviewer, own, true), /不能审核自己/);

  const aid = createArticle(author, { title: `${tag} audit`, content: 'x', category: 'travel', domain: 'public' });
  created.articles.push(aid);
  assert.equal(db.prepare('SELECT audit_status FROM articles WHERE id=?').get(aid).audit_status, '');
  // 管理员直接审核通过
  auditArticle(reviewer, aid, true, 'nice');
  assert.equal(listArticles({ category: 'travel', q: tag }).articles.some(x => x.id === aid), true);
  assert.equal(getArticle(aid, null, { raw: true }).audit_status, 'approved');

  // 改内容后回到未审核，需重新审核
  updateArticle(author, aid, { content: 'changed' });
  assert.equal(db.prepare('SELECT audit_status FROM articles WHERE id=?').get(aid).audit_status, '');
  assert.equal(listArticles({ category: 'travel', q: tag }).articles.some(x => x.id === aid), false);

  // 驳回：作者与审核员可见，其他人不可见
  auditArticle(reviewer2, aid, false, 'bad');
  assert.equal(getArticle(aid, author, { raw: true }).audit_status, 'rejected');
  assert.equal(getArticle(aid, reviewer2, { raw: true }).audit_status, 'rejected');
  assert.throws(() => getArticle(aid, null, { raw: true }), /未通过审核/);
});

test('隐藏文章仅作者与管理员可见，删除与批量删除有效', () => {
  const aid = createArticle(author, { title: `${tag} private`, content: 'x', category: 'travel', domain: 'private' });
  created.articles.push(aid);
  assert.throws(() => getArticle(aid, null, { raw: true }), /不可见/);
  assert.equal(getArticle(aid, author, { raw: true }).id, aid);
  assert.equal(getArticle(aid, reviewer, { raw: true }).id, aid);
  deleteArticle(author, aid);
  assert.equal(db.prepare('SELECT id FROM articles WHERE id=?').get(aid), undefined);

  const a2 = createArticle(author, { title: `${tag} bulk`, content: 'x', category: 'travel' });
  created.articles.push(a2);
  assert.equal(adminBulkDelete('article', [a2]), 1);
  assert.equal(db.prepare('SELECT id FROM articles WHERE id=?').get(a2), undefined);
});

test('题解与自请禁言工单类型已下线', () => {
  assert.throws(() => createTicket(author, { kind: 'mute', title: `${tag} mute`, content: 'self' }), /已下线/);
  assert.throws(() => createTicket(author, { kind: 'solution', title: `${tag} sol`, content: 'solution' }), /已下线/);
});

test('关闭题解通道只禁止新投稿，已有题解仍可查看', () => {
  const aid = createArticle(author, {
    title: `${tag} closed-view`, content: 'solution', category: 'solution', problem_id: p1,
  });
  created.articles.push(aid);
  auditArticle(reviewer, aid, true);
  // 模拟该题原本已有题解，之后关闭了题解通道（p2.allow_solution=0）
  db.prepare('UPDATE articles SET problem_id=? WHERE id=?').run(p2, aid);
  assert.throws(() => createArticle(author, {
    title: `${tag} new-sol`, content: 'solution', category: 'solution', problem_id: p2,
  }), /题解通道已关闭/);
  const list = listSolutions(p2, null);
  assert.equal(list.some(x => x.id === aid), true);
  assert.equal(getArticle(aid, null, { raw: true }).id, aid);
});

test('点赞每用户每篇最多计一次，取消点赞会减少', () => {
  const aid = createArticle(author, { title: `${tag} likes`, content: 'x', category: 'travel' });
  created.articles.push(aid);
  const viewer = makeUser('liker', 0);
  const viewer2 = makeUser('liker2', 0);
  const detail = u => getArticle(aid, u);
  assert.equal(detail(viewer).likes, 0);
  assert.equal(detail(viewer).liked, false);
  const r1 = toggleArticleLike(viewer, aid);
  assert.deepEqual(r1, { liked: true, likes: 1 });
  // 重复请求只会取消，不会无限累加
  const r2 = toggleArticleLike(viewer, aid);
  assert.deepEqual(r2, { liked: false, likes: 0 });
  toggleArticleLike(viewer, aid);
  toggleArticleLike(viewer2, aid);
  assert.equal(detail(viewer).likes, 2);
  assert.equal(detail(viewer).liked, true);
  assert.equal(detail(null).likes, 2);
  assert.equal(detail(null).liked, false);
  // 返回中不再包含阅读量字段
  assert.equal('views' in detail(viewer), false);
  assert.throws(() => toggleArticleLike(null, aid), /请先登录/);
});

test('专栏与题解列表按点赞数降序排序', () => {
  const tok = `${tag}_bylikes`;
  const oldTravel = createArticle(author, { title: `${tok} old`, content: 'a', category: 'travel' });
  const newTravel = createArticle(author, { title: `${tok} new`, content: 'b', category: 'travel' });
  created.articles.push(oldTravel, newTravel);
  auditArticle(reviewer, oldTravel, true);
  auditArticle(reviewer, newTravel, true);
  const v1 = makeUser('rank1', 0);
  const v2 = makeUser('rank2', 0);
  // 旧文章获得 2 赞，新文章 0 赞；除非按点赞排序，否则新文章会排前面
  toggleArticleLike(v1, oldTravel);
  toggleArticleLike(v2, oldTravel);
  const listed = listArticles({ category: 'travel', q: tok }).articles;
  assert.deepEqual(listed.map(x => x.id), [oldTravel, newTravel]);
  assert.deepEqual(listed.map(x => x.likes), [2, 0]);

  const solOld = createArticle(author, { title: `${tok} sol old`, content: 'a', category: 'solution', problem_id: p1 });
  const solNew = createArticle(author, { title: `${tok} sol new`, content: 'b', category: 'solution', problem_id: p1 });
  created.articles.push(solOld, solNew);
  auditArticle(reviewer, solOld, true);
  auditArticle(reviewer, solNew, true);
  toggleArticleLike(v1, solNew);
  const sols = listSolutions(p1, null);
  assert.ok(sols.findIndex(x => x.id === solNew) < sols.findIndex(x => x.id === solOld));
  assert.equal(sols.find(x => x.id === solNew).likes, 1);
  assert.equal('views' in sols.find(x => x.id === solNew), false);
});

test('非主题库题目不允许提交题解', () => {
  const padmin = makeUser('soladmin2', PERM_BITS.problem);
  const hidden = createProblem(author, { title: `${tag} hidden`, description: 'desc' });
  const link = createProblem(padmin, { title: `${tag} link`, description: 'desc', domain: 'link' });
  created.problems.push(hidden, link);
  // 出题人本人 / 题目管理员均不能为非主题库题目提交题解
  assert.throws(() => createArticle(author, {
    title: 't', content: 'c', category: 'solution', problem_id: hidden,
  }), /非主题库题目不允许提交题解/);
  assert.throws(() => createArticle(padmin, {
    title: 't', content: 'c', category: 'solution', problem_id: hidden,
  }), /非主题库题目不允许提交题解/);
  assert.throws(() => createArticle(padmin, {
    title: 't', content: 'c', category: 'solution', problem_id: link,
  }), /非主题库题目不允许提交题解/);
  // 已关联主题库题目的题解，编辑时改成非主题库题目也被拒绝
  const aid = createArticle(author, { title: `${tag} good sol`, content: 'ok', category: 'solution', problem_id: p1 });
  created.articles.push(aid);
  assert.throws(() => updateArticle(author, aid, { problem_id: link, category: 'solution' }), /非主题库题目不允许提交题解/);
});
