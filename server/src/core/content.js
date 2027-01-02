import { db } from '../db.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { hasPerm, hasAnyPerm, canManage, notify, userRow, manageGuard, userLevel, isSuperUser } from '../auth.js';
import { getPoll, createPoll } from './polls.js';
import { assertNoSensitive } from './sensitive.js';
import { contestHiddenProblemIds } from './contestHide.js';
import { normalizeUserTag } from './users.js';
import { PERM_BITS } from '../permissions.js';
import { resolveSourceTeam, canManageTeam } from './teamSource.js';
import { TICKET_DOMAINS, ticketDomainForKind } from '../ticketDomain.js';

const MENTION_RE = /@([A-Za-z0-9_\-\u4e00-\u9fa5]{2,24})/g;

function notifyMentions(text, kind, title, link, actor) {
  const names = [...new Set(Array.from(String(text || '').matchAll(MENTION_RE), m => m[1]))];
  for (const name of names.slice(0, 30)) {
    const u = db.prepare('SELECT uid FROM users WHERE username=?').get(name);
    if (u) notify(u.uid, kind, title, String(text || '').slice(0, 300), link, actor.uid, actor.username);
  }
}

// ---------- Discussion ----------
export function listDiscussions({ board = '', problemId = 0, page = 1, size = 20 } = {}) {
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 20)));
  const where = ['1=1']; const args = [];
  if (board) { where.push('board=?'); args.push(board); }
  if (intOr(problemId)) { where.push('problem_id=?'); args.push(intOr(problemId)); }
  const total = db.prepare(`SELECT COUNT(*) n FROM discussions WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db.prepare(`SELECT d.*,(SELECT COUNT(*) FROM discussion_replies r WHERE r.post_id=d.id) replies FROM discussions d WHERE ${where.join(' AND ')} ORDER BY d.pinned DESC,d.id DESC LIMIT ? OFFSET ?`).all(...args, s, (p - 1) * s);
  return { total, page: p, size: s, posts: rows };
}

export function getDiscussion(id, { page = 1, size = 50, viewer = 0 } = {}) {
  const post = db.prepare('SELECT * FROM discussions WHERE id=?').get(intOr(id));
  if (!post) throw new ValueError('帖子不存在');
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 50)));
  const total = db.prepare('SELECT COUNT(*) n FROM discussion_replies WHERE post_id=?').get(post.id).n;
  const replies = db.prepare('SELECT * FROM discussion_replies WHERE post_id=? ORDER BY id LIMIT ? OFFSET ?').all(post.id, s, (p - 1) * s);
  // 投票帖带上投票器数据（选项/票数/我投了什么）。
  const poll = post.poll_id ? getPoll(post.poll_id, viewer) : null;
  return { post, replies, total, page: p, size: s, poll };
}

export function createDiscussion(user, data) {
  const board = ['academic', 'problem', 'notice'].includes(data.board) ? data.board : 'academic';
  const kind = data.kind === 'poll' ? 'poll' : 'text';
  const title = String(data.title || '').trim().slice(0, 200);
  const content = String(data.content || '').trim().slice(0, 100000);
  if (!title) throw new ValueError('标题不能为空');
  if (kind !== 'poll' && !content) throw new ValueError('标题和内容不能为空');
  const pollSpec = kind === 'poll' ? (data.poll && typeof data.poll === 'object' ? data.poll : data) : null;
  assertNoSensitive(user, title, content, pollSpec && Array.isArray(pollSpec.options) ? pollSpec.options : []);
  if (board === 'notice' && !hasPerm(user, 'discuss')) throw new ValueError('只有管理员可以在站务版发帖');
  if (board === 'problem' && !intOr(data.problem_id)) throw new ValueError('题目版必须选择题目');
  const id = db.transaction(() => {
    let pollId = 0;
    if (kind === 'poll') {
      const spec = data.poll && typeof data.poll === 'object' ? data.poll : data;
      pollId = createPoll(user, {
        title: title.slice(0, 120), content: content.slice(0, 5000),
        options: spec.options, multi: spec.multi, ends_at: spec.ends_at,
      });
    }
    const info = db.prepare('INSERT INTO discussions(uid,username,board,problem_id,title,content,kind,poll_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(user.uid, user.username, board, intOr(data.problem_id), title, content, kind, pollId, nowStr());
    return Number(info.lastInsertRowid);
  })();
  notifyMentions(content, 'discussion', `讨论区提及：${title}`, `/discussion/${id}`, user);
  return id;
}

export function replyDiscussion(user, id, content) {
  const text = String(content || '').trim().slice(0, 100000);
  if (!text) throw new ValueError('回复内容不能为空');
  assertNoSensitive(user, text);
  const post = db.prepare('SELECT * FROM discussions WHERE id=?').get(intOr(id));
  if (!post) throw new ValueError('帖子不存在');
  if (post.board === 'notice' && !hasPerm(user, 'discuss')) throw new ValueError('站务帖只有管理员可以回复');
  const info = db.prepare('INSERT INTO discussion_replies(post_id,uid,username,content,created_at) VALUES(?,?,?,?,?)')
    .run(post.id, user.uid, user.username, text, nowStr());
  notify(post.uid, 'discussion', `你的帖子有新回复：${post.title}`, text.slice(0, 200), `/discussion/${post.id}`, user.uid, user.username);
  notifyMentions(text, 'discussion', `讨论区提及：${post.title}`, `/discussion/${post.id}`, user);
  return Number(info.lastInsertRowid);
}

export function pinDiscussion(user, id, on) {
  if (!hasPerm(user, 'discuss')) throw new ValueError('只有讨论管理员可以置顶');
  db.prepare('UPDATE discussions SET pinned=?,pinned_at=? WHERE id=?').run(on ? 1 : 0, on ? nowStr() : '', intOr(id));
  return true;
}

export function moveDiscussion(user, id, board, problemId = 0) {
  if (!hasPerm(user, 'discuss')) throw new ValueError('只有讨论管理员可以改版');
  if (!['academic', 'problem', 'notice'].includes(board)) throw new ValueError('无效板块');
  if (board === 'problem' && !intOr(problemId)) throw new ValueError('题目版必须填题号');
  db.prepare('UPDATE discussions SET board=?,problem_id=? WHERE id=?').run(board, intOr(problemId), intOr(id));
  return true;
}

export function deleteDiscussion(user, id) {
  const post = db.prepare('SELECT * FROM discussions WHERE id=?').get(intOr(id));
  if (!post) throw new ValueError('帖子不存在');
  const ok = Number(post.uid) === Number(user.uid) || hasPerm(user, 'discuss');
  if (!ok) throw new ValueError('没有权限删除该帖');
  if (post.board === 'notice' && Number(post.uid) !== Number(user.uid) && !canManage(user, post.uid) && Number(user.uid) !== 1) throw new ValueError('站务帖受管理链约束');
  db.transaction(() => {
    if (post.poll_id) {
      db.prepare('DELETE FROM poll_votes WHERE poll_id=?').run(post.poll_id);
      db.prepare('DELETE FROM poll_options WHERE poll_id=?').run(post.poll_id);
      db.prepare('DELETE FROM polls WHERE id=?').run(post.poll_id);
    }
    db.prepare('DELETE FROM discussion_replies WHERE post_id=?').run(post.id);
    db.prepare('DELETE FROM discussions WHERE id=?').run(post.id);
  })();
  return true;
}

export function deleteReply(user, id) {
  const r = db.prepare('SELECT * FROM discussion_replies WHERE id=?').get(intOr(id));
  if (!r) throw new ValueError('评论不存在');
  const mine = Number(r.uid) === Number(user.uid);
  if (mine || isSuperUser(user)) {
    db.prepare('DELETE FROM discussion_replies WHERE id=?').run(r.id);
    return true;
  }
  // Senior admins and superadmins bypass the management chain for replies.
  const level = userLevel(user);
  if (level === 'senior' && hasPerm(user, 'discuss')) {
    db.prepare('DELETE FROM discussion_replies WHERE id=?').run(r.id);
    return true;
  }
  if (hasPerm(user, 'discuss') && canManage(user, r.uid)) {
    db.prepare('DELETE FROM discussion_replies WHERE id=?').run(r.id);
    return true;
  }
  throw new ValueError('没有权限删除该评论');
}

// Notice-board posts can be edited by senior/super admins only.
export function canEditPost(user, post) {
  if (!user || !post || post.board !== 'notice') return false;
  return ['senior', 'super'].includes(userLevel(user));
}

export function updatePost(user, id, data) {
  const post = db.prepare('SELECT * FROM discussions WHERE id=?').get(intOr(id));
  if (!post) throw new ValueError('帖子不存在');
  if (!canEditPost(user, post)) throw new ValueError('只有高级管理或超级管理员可以修改站务版帖子');
  const title = String(data.title || '').trim().slice(0, 200);
  const content = String(data.content || '').trim().slice(0, 100000);
  if (!title || !content) throw new ValueError('标题和内容不能为空');
  assertNoSensitive(user, title, content);
  db.prepare('UPDATE discussions SET title=?,content=? WHERE id=?').run(title, content, post.id);
  return true;
}

// ---------- Columns ----------
export const ARTICLE_CATEGORY_LABELS = {
  personal: '个人记录', solution: '题解', algorithm: '算法·理论',
  engineering: '科技·工程', travel: '游记', other: '其他',
};
const ARTICLE_DOMAINS = ['public', 'link', 'private'];
export function normalizeArticleDomain(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'hidden') return 'private';
  return ARTICLE_DOMAINS.includes(s) ? s : 'public';
}
function validateSolutionProblem(user, problemId) {
  const pid = intOr(problemId);
  if (pid <= 0) throw new ValueError('题解必须指定题目编号');
  const p = db.prepare('SELECT id,domain,owner_uid,allow_solution FROM problems WHERE id=?').get(pid);
  const visible = p && (p.domain === 'public' || p.domain === 'link' ||
    (user && (hasPerm(user, 'problem') || Number(user.uid) === Number(p.owner_uid))));
  if (!visible) throw new ValueError('关联题目不存在或不可见');
  // 非主题库题目（仅链接 / 隐藏）不允许提交题解。
  if (p.domain !== 'public') throw new ValueError('非主题库题目不允许提交题解，请等待题目通过「申请进入主题库」审核');
  if (!Number(p.allow_solution)) throw new ValueError('该题题解通道已关闭，暂不能提交新题解（已有题解仍可查看；可在题目编辑中开启）');
  return pid;
}

export function listArticles({ category = '', q = '', page = 1, size = 20, includeHidden = false, user = null, uid = 0 } = {}) {
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 20)));
  // 只有审核通过且公开的文章进入专栏列表；仅链接 / 隐藏只能通过链接直接访问。
  const where = ["COALESCE(audit_status,'')='approved'"]; const args = [];
  if (!includeHidden) where.push("domain='public'");
  if (category) { where.push('category=?'); args.push(category); }
  if (intOr(uid)) { where.push('uid=?'); args.push(intOr(uid)); }
  if (q) { where.push('(title LIKE ? OR content LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  // 比赛进行中（含 VP）：题解列表里也不展示涉及赛题的文章。
  const hiddenIds = contestHiddenProblemIds(user);
  if (hiddenIds.size && !(user && hasPerm(user, 'problem'))) {
    const ids = [...hiddenIds];
    where.push(`NOT (category='solution' AND problem_id IN (${ids.map(() => '?').join(',')}))`);
    args.push(...ids);
  }
  const total = db.prepare(`SELECT COUNT(*) n FROM articles WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db.prepare(`SELECT id,uid,username,category,problem_id,title,substr(content,1,500) preview,created_at,updated_at,domain,audit_status,
    (SELECT COUNT(*) FROM article_likes l WHERE l.article_id=articles.id) likes
    FROM articles WHERE ${where.join(' AND ')} ORDER BY likes DESC, id DESC LIMIT ? OFFSET ?`).all(...args, s, (p - 1) * s);
  return { total, page: p, size: s, articles: rows };
}

// 个人主页「专栏」：某用户可见的文章列表（未通过审核/私有仅作者与有权限者可见）。
export function listUserArticles(uid, viewer = null) {
  const target = intOr(uid);
  const self = !!viewer && Number(viewer.uid) === target;
  const mgr = !!viewer && (hasPerm(viewer, 'solution') || hasPerm(viewer, 'discuss'));
  const hidden = contestHiddenProblemIds(viewer);
  const rows = db.prepare(`SELECT id,title,category,problem_id,audit_status,domain,created_at,
    (SELECT COUNT(*) FROM article_likes l WHERE l.article_id=articles.id) likes
    FROM articles WHERE uid=? ORDER BY likes DESC, id DESC`).all(target);
  return rows.filter(a => {
    if (self || mgr) return true;
    if (String(a.audit_status || '') !== 'approved') return false;
    if (a.domain === 'private') return false;
    if (a.category === 'solution' && intOr(a.problem_id) && hidden.has(Number(a.problem_id))) return false;
    return true;
  }).slice(0, 100);
}

export function getArticle(id, user, { raw = false } = {}) {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(intOr(id));
  if (!a) throw new ValueError('文章不存在');
  const uid = Number(user?.uid) || 0;
  const owner = !!uid && uid === Number(a.uid);
  const privileged = !!user && (hasPerm(user, 'solution') || hasAnyPerm(user) || isSuperUser(user));
  const domain = normalizeArticleDomain(a.domain);
  if (domain === 'private' && !owner && !privileged) throw new ValueError('文章不可见');
  if (String(a.audit_status || '') === 'rejected' && !owner && !privileged) throw new ValueError('文章未通过审核');
  const likes = db.prepare('SELECT COUNT(*) n FROM article_likes WHERE article_id=?').get(a.id).n;
  const liked = !!uid && !!db.prepare('SELECT 1 AS x FROM article_likes WHERE article_id=? AND uid=?').get(a.id, uid);
  const { views, ...rest } = a;
  return { ...rest, likes, liked: raw ? false : liked, domain, audit_status: String(a.audit_status || '') };
}

// 每用户每篇专栏最多计一次赞；再次调用为取消点赞。
export function toggleArticleLike(user, id) {
  if (!user || !user.uid) throw new ValueError('请先登录后再点赞');
  const a = getArticle(id, user, { raw: true });
  return db.transaction(() => {
    const existing = db.prepare('SELECT 1 AS x FROM article_likes WHERE article_id=? AND uid=?').get(a.id, user.uid);
    if (existing) {
      db.prepare('DELETE FROM article_likes WHERE article_id=? AND uid=?').run(a.id, user.uid);
    } else {
      db.prepare('INSERT INTO article_likes(article_id,uid,created_at) VALUES(?,?,?)').run(a.id, user.uid, nowStr());
    }
    const likes = db.prepare('SELECT COUNT(*) n FROM article_likes WHERE article_id=?').get(a.id).n;
    return { liked: !existing, likes };
  })();
}

export function createArticle(user, data) {
  const title = String(data.title || '').trim().slice(0, 200);
  const content = String(data.content || '').trim().slice(0, 500000);
  if (!title || !content) throw new ValueError('标题和内容不能为空');
  assertNoSensitive(user, title, content);
  const category = Object.prototype.hasOwnProperty.call(ARTICLE_CATEGORY_LABELS, data.category) ? data.category : 'other';
  const pid = category === 'solution' ? validateSolutionProblem(user, data.problem_id) : 0;
  // 新文章默认未推荐（题解默认审核中）；需在文章页「申请审核」生成审核工单，管理员通过后才进专栏区/题解区。
  const status = category === 'solution' ? 'pending' : '';
  const domain = normalizeArticleDomain(data.domain);
  const info = db.prepare('INSERT INTO articles(uid,username,category,problem_id,title,content,created_at,updated_at,audit_status,domain) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(user.uid, user.username, category, pid, title, content, nowStr(), nowStr(), status, domain);
  return Number(info.lastInsertRowid);
}

export function updateArticle(user, id, patch) {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(intOr(id));
  if (!a) throw new ValueError('文章不存在');
  if (Number(user.uid) !== Number(a.uid) && !hasPerm(user, 'solution')) throw new ValueError('没有权限');
  const category = patch.category !== undefined
    ? (Object.prototype.hasOwnProperty.call(ARTICLE_CATEGORY_LABELS, patch.category) ? patch.category : 'other')
    : a.category;
  let pid = 0;
  if (category === 'solution') {
    pid = validateSolutionProblem(user, patch.problem_id !== undefined ? patch.problem_id : a.problem_id);
  }
  const title = patch.title !== undefined ? String(patch.title).trim().slice(0, 200) : a.title;
  const content = patch.content !== undefined ? String(patch.content).trim().slice(0, 500000) : a.content;
  if (!title || !content) throw new ValueError('标题和内容不能为空');
  assertNoSensitive(user, title, content);
  const domain = patch.domain !== undefined ? normalizeArticleDomain(patch.domain) : normalizeArticleDomain(a.domain);
  // 内容或分类改动后回到未推荐状态（题解回到审核中），需要重新申请审核。
  const status = category === 'solution' ? 'pending' : '';
  db.prepare("UPDATE articles SET category=?,problem_id=?,title=?,content=?,domain=?,audit_status=?,audit_uid=0,audit_note='',audited_at='',updated_at=? WHERE id=?")
    .run(category, pid, title, content, domain, status, nowStr(), a.id);
  return true;
}

// ---------- Article comments ----------
// 文章评论：对可见的文章开放；列表复用文章可见性校验（隐藏/驳回/比赛题解屏蔽不泄露评论）。
export function listArticleComments(articleId, viewer = null) {
  const a = getArticle(articleId, viewer, { raw: true });
  const comments = db.prepare(`SELECT id,uid,username,content,created_at
    FROM article_comments WHERE article_id=? ORDER BY id ASC`).all(a.id);
  return { comments, total: comments.length };
}

export function replyArticle(user, articleId, content) {
  const text = String(content || '').trim().slice(0, 20000);
  if (!text) throw new ValueError('评论内容不能为空');
  assertNoSensitive(user, text);
  const a = getArticle(articleId, user, { raw: true });
  const info = db.prepare('INSERT INTO article_comments(article_id,uid,username,content,created_at) VALUES(?,?,?,?,?)')
    .run(a.id, user.uid, user.username, text, nowStr());
  const cid = Number(info.lastInsertRowid);
  const label = ARTICLE_CATEGORY_LABELS[a.category] || '文章';
  if (Number(a.uid) !== Number(user.uid)) {
    notify(a.uid, 'reply', `你的${label}《${a.title}》有新评论`, text.slice(0, 200), `/article/${a.id}`, user.uid, user.username);
  }
  notifyMentions(text, 'mention', `文章评论提及：${a.title}`, `/article/${a.id}`, user);
  return cid;
}

export function deleteArticleComment(user, id) {
  const c = db.prepare('SELECT * FROM article_comments WHERE id=?').get(intOr(id));
  if (!c) throw new ValueError('评论不存在');
  const a = db.prepare('SELECT id,uid FROM articles WHERE id=?').get(c.article_id);
  const uid = Number(user.uid);
  const mine = uid === Number(c.uid);
  const articleOwner = !!a && uid === Number(a.uid);
  if (mine || articleOwner || isSuperUser(user) || hasPerm(user, 'solution')) {
    db.prepare('DELETE FROM article_comments WHERE id=?').run(c.id);
    return true;
  }
  // 讨论管理员可按管理链删除评论；高级管理不受管理链限制。
  if (hasPerm(user, 'discuss') && (userLevel(user) === 'senior' || canManage(user, c.uid))) {
    db.prepare('DELETE FROM article_comments WHERE id=?').run(c.id);
    return true;
  }
  throw new ValueError('没有权限删除该评论');
}

export function deleteArticle(user, id) {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(intOr(id));
  if (!a) throw new ValueError('文章不存在');
  if (Number(user.uid) !== Number(a.uid) && !hasPerm(user, 'solution') && !isSuperUser(user)) throw new ValueError('没有权限');
  db.transaction(() => {
    db.prepare('DELETE FROM article_comments WHERE article_id=?').run(a.id);
    db.prepare('DELETE FROM article_likes WHERE article_id=?').run(a.id);
    db.prepare('DELETE FROM articles WHERE id=?').run(a.id);
  })();
  return true;
}

// 管理端文章列表（文章管理）：需题解审核权限，支持关键词/分类/审核状态/可见性筛选与分页。
export function listAdminArticles({ q = '', category = '', auditStatus = '', domain = '', page = 1, size = 30 } = {}) {
  const p = Math.max(1, intOr(page, 1));
  const s = Math.min(100, Math.max(1, intOr(size, 30)));
  const where = ['1=1'];
  const args = [];
  const kw = String(q || '').trim();
  if (kw) {
    const uidMatch = /^\d+$/.test(kw) ? Number(kw) : 0;
    if (uidMatch > 0) {
      where.push('(a.title LIKE ? OR a.content LIKE ? OR a.username LIKE ? OR a.uid=?)');
      args.push(`%${kw}%`, `%${kw}%`, `%${kw}%`, uidMatch);
    } else {
      where.push('(a.title LIKE ? OR a.content LIKE ? OR a.username LIKE ?)');
      args.push(`%${kw}%`, `%${kw}%`, `%${kw}%`);
    }
  }
  const cat = String(category || '').trim();
  if (cat && Object.prototype.hasOwnProperty.call(ARTICLE_CATEGORY_LABELS, cat)) {
    where.push('a.category=?'); args.push(cat);
  }
  const st = String(auditStatus || '').trim();
  if (st === 'none') where.push("COALESCE(a.audit_status,'')=''");
  else if (['pending', 'approved', 'rejected'].includes(st)) { where.push('a.audit_status=?'); args.push(st); }
  const dom = String(domain || '').trim();
  if (ARTICLE_DOMAINS.includes(dom)) { where.push("COALESCE(a.domain,'public')=?"); args.push(dom); }
  const total = db.prepare(`SELECT COUNT(*) n FROM articles a WHERE ${where.join(' AND ')}`).get(...args).n;
  const articles = db.prepare(`SELECT a.id,a.uid,a.username,a.category,a.problem_id,a.title,a.domain,a.audit_status,
    a.audit_uid,a.audit_note,a.audited_at,a.created_at,a.updated_at,
    (SELECT COUNT(*) FROM article_likes l WHERE l.article_id=a.id) likes
    FROM articles a WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...args, s, (p - 1) * s);
  return { total, page: p, size: s, articles };
}

// 管理端直接修改文章可见性：需题解审核权限；只改 domain，不重置审核状态、不删除已有审核记录。
export function setArticleDomain(user, id, domain) {
  if (!hasPerm(user, 'solution')) throw new ValueError('只有题解审核员可以修改文章可见性');
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(intOr(id));
  if (!a) throw new ValueError('文章不存在');
  const next = String(domain || '').trim();
  if (!ARTICLE_DOMAINS.includes(next)) throw new ValueError('无效的可见性设置');
  const prev = normalizeArticleDomain(a.domain);
  if (prev === next) return true;
  db.prepare('UPDATE articles SET domain=?,updated_at=? WHERE id=?').run(next, nowStr(), a.id);
  if (Number(a.uid) !== Number(user.uid)) {
    const label = ARTICLE_CATEGORY_LABELS[a.category] || '文章';
    const domainLabel = { public: '公开', link: '仅链接公开', private: '隐藏' }[next];
    notify(a.uid, 'system', `${label}《${a.title}》可见性已修改`,
      `管理员 ${user.username} 将文章可见性修改为「${domainLabel}」。`,
      `/article/${a.id}`, user.uid, user.username);
  }
  return true;
}

export function auditArticle(user, id, approve, note = '') {
  if (!hasPerm(user, 'solution')) throw new ValueError('只有题解审核员可以操作');
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(intOr(id));
  if (!a) throw new ValueError('文章不存在');
  if (Number(user.uid) === Number(a.uid)) throw new ValueError('不能审核自己发布的文章，请由其他审核员处理');
  db.prepare("UPDATE articles SET audit_status=?,audit_uid=?,audit_note=?,audited_at=? WHERE id=?")
    .run(approve ? 'approved' : 'rejected', user.uid, String(note).slice(0, 500), nowStr(), a.id);
  const label = ARTICLE_CATEGORY_LABELS[a.category] || '文章';
  if (approve) notify(a.uid, 'system', `${label}《${a.title}》已通过审核`, `审核员：${user.username}；已推荐展示。`, `/article/${a.id}`, user.uid, user.username);
  else notify(a.uid, 'system', `${label}《${a.title}》未通过审核`, `审核员：${user.username}；理由：${String(note || '').slice(0, 300) || '未填写'}`, `/article/${a.id}`, user.uid, user.username);
  return true;
}

// 作者为自己的文章申请审核：状态置为审核中，并生成一条审核工单（管理员在工单里通过/驳回）。
export function requestArticleAudit(user, id) {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(intOr(id));
  if (!a) throw new ValueError('文章不存在');
  // 只能为本人文章申请审核，管理员也不能代他人提交专栏审核工单。
  if (Number(user.uid) !== Number(a.uid)) throw new ValueError('只能为自己的文章申请审核');
  if (String(a.audit_status || '') === 'approved') throw new ValueError('这篇已经通过审核了');
  const exist = db.prepare("SELECT id FROM tickets WHERE kind='article' AND article_id=? AND status IN ('open','processing') ORDER BY id DESC LIMIT 1").get(a.id);
  if (exist) throw new ValueError(`已经在工单 #${exist.id} 里等着审核了，请耐心等待`);
  const label = ARTICLE_CATEGORY_LABELS[a.category] || '文章';
  const title = `专栏审核 #${a.id}《${a.title}》`;
  // 工单正文里的文章链接使用站内快捷链接语法，渲染为可直接点击的站内链接。
  const content = `申请审核${label}《${a.title}》。\n\n- 文章链接：?[article](${a.id})\n- 分类：${label}\n- 作者：${a.username}\n\n审核通过后会进入${a.category === 'solution' ? '题目页的题解区' : '专栏区'}推荐展示。`;
  let tid = 0;
  db.transaction(() => {
    db.prepare("UPDATE articles SET audit_status='pending' WHERE id=?").run(a.id);
    tid = createTicket(user, { kind: 'article', title, content, article_id: a.id });
  })();
  return tid;
}

export function listSolutions(pid, viewer = null) {
  const problemId = intOr(pid);
  const rows = db.prepare(`SELECT id,uid,username,title,created_at,audit_status,domain,
    (SELECT COUNT(*) FROM article_likes l WHERE l.article_id=articles.id) likes
    FROM articles WHERE category='solution' AND problem_id=? AND audit_status='approved' AND domain<>'private'
    ORDER BY likes DESC,id DESC LIMIT 200`).all(problemId);
  const out = rows.map(r => ({ ...r, audit_status: 'approved' }));
  if (viewer) {
    const mine = db.prepare(`SELECT id,uid,username,title,created_at,audit_status,domain,
      (SELECT COUNT(*) FROM article_likes l WHERE l.article_id=articles.id) likes
      FROM articles WHERE category='solution' AND problem_id=? AND uid=? AND audit_status IN ('pending','rejected')
      ORDER BY id DESC LIMIT 50`).all(problemId, viewer.uid);
    for (const r of mine) if (!out.some(x => x.id === r.id)) out.push({ ...r, mine: true });
  }
  return out;
}

// ---------- Tickets ----------
// 比赛公开审核工单（kind='contest'）只对拥有「比赛管理」权限的管理员或超管可见/可处理；
// 其他工单仍由「工单 & 用户管理」权限处理。
export function canManageTicketKind(user, kind) {
  if (!user) return false;
  if (isSuperUser(user)) return true;
  return kind === 'contest' ? hasPerm(user, 'contest') : hasPerm(user, 'ticket');
}

export function listTickets(user, { status = '', page = 1, size = 20, mine = false, domain = '', kind = '' } = {}) {
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 20)));
  const where = ['1=1']; const args = [];
  if (status) { where.push('status=?'); args.push(status); }
  const superUser = isSuperUser(user);
  const canTicket = superUser || hasPerm(user, 'ticket');
  const canContest = superUser || hasPerm(user, 'contest');
  const isManager = !mine && (canTicket || canContest);
  if (mine) {
    where.push('uid=?'); args.push(user.uid);
  } else if (canTicket && canContest) {
    // 拥有全部工单管理权限：可见全部工单（含隐藏）
  } else if (canTicket) {
    where.push("kind<>'contest'");
  } else if (canContest) {
    where.push("(kind='contest' OR COALESCE(domain,'private')<>'private')");
  } else {
    // 普通用户：除隐藏（private）工单外全部可见；自己提交的隐藏工单也始终可见
    where.push("(uid=? OR COALESCE(domain,'private')<>'private')"); args.push(user.uid);
  }
  // 查看域/类型筛选：管理者可在自己可见的工单范围内筛选；普通用户始终只看到自己的工单。
  const wantDomain = String(domain || '');
  if (isManager && TICKET_DOMAINS.includes(wantDomain)) {
    where.push("COALESCE(domain,'private')=?"); args.push(wantDomain);
  }
  const wantKind = String(kind || '').trim();
  if (isManager && wantKind) { where.push('kind=?'); args.push(wantKind); }
  const total = db.prepare(`SELECT COUNT(*) n FROM tickets WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db.prepare(`SELECT * FROM tickets WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, s, (p - 1) * s);
  return { total, page: p, size: s, tickets: rows };
}

export function getTicket(user, id, { page = 1, size = 50 } = {}) {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(intOr(id));
  if (!t) throw new ValueError('工单不存在');
  const isOwner = Number(user.uid) === Number(t.uid);
  const isPublicDomain = String(t.domain || 'private') !== 'private';
  if (!isOwner && !canManageTicketKind(user, t.kind) && !isPublicDomain) throw new ValueError('没有权限查看该工单');
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 50)));
  const total = db.prepare('SELECT COUNT(*) n FROM ticket_replies WHERE ticket_id=?').get(t.id).n;
  const replies = db.prepare('SELECT * FROM ticket_replies WHERE ticket_id=? ORDER BY id LIMIT ? OFFSET ?').all(t.id, s, (p - 1) * s);
  const children = db.prepare('SELECT id,title,status FROM tickets WHERE parent_id=? ORDER BY id').all(t.id);
  const parent = intOr(t.parent_id) ? db.prepare('SELECT id,title,status FROM tickets WHERE id=?').get(t.parent_id) : null;
  // 申请进入主题库的工单：附带全部关联题目的摘要（id、标题、可见性），供详情页展示与审批。
  let problems = [];
  if (t.kind === 'publish') {
    const pidList = ticketProblemIds(t);
    problems = pidList.map(pid => {
      const row = db.prepare('SELECT id,title,domain FROM problems WHERE id=?').get(pid);
      return row ? { id: row.id, title: row.title || '', domain: row.domain || 'public' } : { id: pid, title: '', domain: '' };
    });
  }
  return { ticket: t, replies, children, parent, total, page: p, size: s, problems };
}

// The author may edit title/content of their own ticket once per calendar day.
// Admin status/reply changes do not consume this quota (author_edited_at only).
export function ticketAuthorEditAvailable(t) {
  if (!t) return false;
  const last = String(t.author_edited_at || '').trim();
  return last.slice(0, 10) !== nowStr().slice(0, 10);
}

export function updateTicketByAuthor(user, id, data) {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(intOr(id));
  if (!t) throw new ValueError('工单不存在');
  if (Number(user.uid) !== Number(t.uid)) throw new ValueError('只能修改自己发布的工单');
  const title = String(data.title || '').trim().slice(0, 200);
  const content = String(data.content || '').trim().slice(0, 100000);
  if (!title || !content) throw new ValueError('标题和内容不能为空');
  const info = db.prepare(`UPDATE tickets SET title=?,content=?,author_edited_at=?,updated_at=?
    WHERE id=? AND uid=? AND (COALESCE(author_edited_at,'')='' OR date(author_edited_at)<>date('now','localtime'))`)
    .run(title, content, nowStr(), nowStr(), t.id, user.uid);
  if (!info.changes) throw new ValueError('每张工单每天只能修改一次，请明天再来');
  return true;
}

// 「申请进入主题库」工单可关联多道题目：tickets.problem_ids 存逗号分隔的题目编号，
// problem_id 保留第一题以兼容旧的单题逻辑与列表展示；旧工单只有 problem_ids 为空串。
export function ticketProblemIds(t) {
  if (!t) return [];
  const raw = Array.isArray(t.problem_ids) ? t.problem_ids : String(t.problem_ids || '').split(/[\s,，;；]+/);
  const out = [];
  for (const part of raw) {
    const n = intOr(part);
    if (n > 0 && !out.includes(n)) out.push(n);
  }
  if (!out.length) {
    const single = intOr(t.problem_id);
    if (single > 0) out.push(single);
  }
  return out.slice(0, 300);
}

// 解析工单表单传入的题目列表（支持数组或逗号/空格/换行分隔的字符串）。
export function parseTicketProblemIds(input) {
  const raw = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[\s,，;；、]+/);
  const out = [];
  for (const part of raw) {
    const s = String(part == null ? '' : part).trim().replace(/^#/, '');
    if (!s) continue;
    const n = intOr(s);
    if (n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

export function createTicket(user, data) {
  const rawKind = String(data.kind || '').trim();
  if (rawKind === 'solution' || rawKind === 'mute') throw new ValueError('该工单类型已下线');
  const kinds = ['permission', 'perm', 'problem', 'problem_improve', 'contest', 'article', 'publish',
    'article_audit', 'deactivate', 'tag', 'other', 'mothers'];
  const kind = kinds.includes(rawKind) ? (rawKind === 'perm' ? 'permission' : rawKind === 'article_audit' ? 'article' : rawKind) : 'other';
  const title = String(data.title || '').trim().slice(0, 200);
  const content = String(data.content || '').trim().slice(0, 100000);
  if (!title || !content) throw new ValueError('标题和内容不能为空');
  let permItems = '';
  let tagItem = '';
  if (kind === 'permission') {
    const day = nowStr().slice(0, 10);
    const n = db.prepare("SELECT COUNT(*) n FROM tickets WHERE uid=? AND kind='permission' AND created_at LIKE ?").get(user.uid, `${day}%`).n;
    if (n >= 1) throw new ValueError('权限变更工单每用户每天只能提交 1 个');
    const raw = Array.isArray(data.perm_items) ? data.perm_items : [];
    const seen = new Set();
    const items = [];
    for (const it of raw) {
      if (!it || typeof it !== 'object') continue;
      const target = String(it.target || '');
      const action = String(it.action || 'grant');
      if (!(target in PERM_BITS) || target === 'superadmin' || !['grant', 'revoke'].includes(action) || seen.has(target)) continue;
      seen.add(target);
      items.push({ target, action });
      if (items.length >= 30) break;
    }
    if (!items.length) throw new ValueError('请至少选择一项要申请或解除的权限');
    permItems = JSON.stringify(items);
  }
  if (kind === 'tag') {
    tagItem = normalizeUserTag(data.tag_item ?? data.tag ?? '');
    if (!tagItem) throw new ValueError('请填写要申请的标签');
    const pending = db.prepare("SELECT 1 FROM tickets WHERE uid=? AND kind='tag' AND status IN ('open','processing') LIMIT 1").get(user.uid);
    if (pending) throw new ValueError('你已有待处理的标签申请工单，请处理完成后再提交');
  }
  let problemId = kind === 'contest' ? 0 : intOr(data.problem_id);
  let problemIds = [];
  if (kind === 'publish') {
    // 支持一次关联多题（套题 / 赛题批量推送）；未传列表时退化为表单里的单个 problem_id。
    const requested = parseTicketProblemIds([
      ...parseTicketProblemIds(data.problem_ids),
      ...(intOr(data.problem_id) > 0 ? [intOr(data.problem_id)] : []),
    ]);
    if (!requested.length) throw new ValueError('题目不存在');
    if (requested.length > 200) throw new ValueError('单张工单最多关联 200 道题目');
    // 同一题目在任意待审的申请工单里已有关联（含多题工单的 problem_ids）。
    const pendingRows = db.prepare("SELECT id,problem_id,problem_ids FROM tickets WHERE kind='publish' AND status IN ('open','processing') ORDER BY id DESC").all();
    const pendingByProblem = new Map();
    for (const row of pendingRows) {
      for (const pid of ticketProblemIds(row)) if (!pendingByProblem.has(pid)) pendingByProblem.set(pid, row.id);
    }
    for (const pid of requested) {
      const prob = db.prepare('SELECT id,owner_uid,domain FROM problems WHERE id=?').get(pid);
      if (!prob) throw new ValueError(`题目 #${pid} 不存在`);
      if (Number(prob.owner_uid) !== Number(user.uid) && !hasPerm(user, 'problem')) throw new ValueError('只能为自己的题目申请进入主题库');
      if ((prob.domain || 'public') === 'public') throw new ValueError(requested.length > 1 ? `题目 #${pid} 已经在主题库中` : '这道题已经在主题库中');
      const existId = pendingByProblem.get(pid);
      if (existId) throw new ValueError(requested.length > 1 ? `题目 #${pid} 已经在工单 #${existId} 里等着审核了，请耐心等待` : `已经在工单 #${existId} 里等着审核了，请耐心等待`);
    }
    problemIds = requested;
    problemId = requested[0] || 0;
  }
  const muteDays = 0;
  // 专栏/题解审核工单只能由文章作者本人提交，且不能重复提交待处理工单；
  // 其他类型工单忽略传入的 article_id，避免绕过审核流程。
  let articleId = 0;
  if (kind === 'article') {
    articleId = intOr(data.article_id);
    const art = articleId > 0 ? db.prepare('SELECT id, uid FROM articles WHERE id=?').get(articleId) : null;
    if (!art) throw new ValueError('文章不存在');
    if (Number(art.uid) !== Number(user.uid)) throw new ValueError('只能为自己的文章提交审核工单');
    const exist = db.prepare("SELECT id FROM tickets WHERE kind='article' AND article_id=? AND status IN ('open','processing') ORDER BY id DESC LIMIT 1").get(articleId);
    if (exist) throw new ValueError(`已经在工单 #${exist.id} 里等着审核了，请耐心等待`);
  }
  const domain = ticketDomainForKind(kind, data.domain);
  const info = db.prepare('INSERT INTO tickets(uid,username,kind,problem_id,contest_id,title,content,status,created_at,updated_at,perm_items,improve_item,tag_item,article_id,mute_days,parent_id,domain,problem_ids) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(user.uid, user.username, kind, problemId,
      kind === 'contest' ? intOr(data.contest_id || data.problem_id) : intOr(data.contest_id), title, content, 'open', nowStr(), nowStr(),
      permItems, String(data.improve_item || '').slice(0, 100), tagItem, articleId, muteDays, intOr(data.parent_id), domain,
      problemIds.length > 1 ? problemIds.join(',') : '');
  notify(1, 'ticket', '新工单', title, `/ticket/${info.lastInsertRowid}`, user.uid, user.username);
  notifyMentions(content, 'ticket', `工单提及：${title}`, `/ticket/${info.lastInsertRowid}`, user);
  return Number(info.lastInsertRowid);
}

export function replyTicket(user, id, content) {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(intOr(id));
  if (!t) throw new ValueError('工单不存在');
  const admin = canManageTicketKind(user, t.kind);
  if (!admin && Number(user.uid) !== Number(t.uid)) throw new ValueError('没有权限');
  const text = String(content || '').trim().slice(0, 100000);
  if (!text) throw new ValueError('回复内容不能为空');
  db.prepare('INSERT INTO ticket_replies(ticket_id,uid,username,is_admin,content,created_at) VALUES(?,?,?,?,?,?)')
    .run(t.id, user.uid, user.username, admin ? 1 : 0, text, nowStr());
  // Status sync flows downward only: an admin replying to an open ticket moves
  // that ticket and its children to "processing", but never touches the mother.
  if (admin && t.status === 'open') {
    const subtree = ticketSubtreeIds(db, t.id);
    const ph = subtree.map(() => '?').join(',');
    db.prepare(`UPDATE tickets SET status='processing',updated_at=? WHERE id IN (${ph})`).run(nowStr(), ...subtree);
  } else {
    db.prepare('UPDATE tickets SET updated_at=? WHERE id=?').run(nowStr(), t.id);
  }
  const target = Number(user.uid) === Number(t.uid) ? 1 : t.uid;
  notify(target, 'ticket', `工单有新回复：${t.title}`, text.slice(0, 200), `/ticket/${t.id}`, user.uid, user.username);
  notifyMentions(text, 'ticket', `工单提及：${t.title}`, `/ticket/${t.id}`, user);
  return true;
}

// Tickets form a tree via parent_id. Helpers below resolve the whole family so
// status and closing notes stay in sync across a mother ticket and its children.
function ticketRootId(conn, tid) {
  let cur = intOr(tid); const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const row = conn.prepare('SELECT parent_id FROM tickets WHERE id=?').get(cur);
    if (!row) break;
    const next = intOr(row.parent_id);
    if (!next) break;
    cur = next;
  }
  return cur;
}

function ticketFamilyIds(conn, tid) {
  const root = ticketRootId(conn, tid);
  if (!root) return [];
  const out = [], seen = new Set(), stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    if (seen.has(cur)) continue;
    seen.add(cur); out.push(cur);
    for (const r of conn.prepare('SELECT id FROM tickets WHERE parent_id=?').all(cur)) stack.push(r.id);
  }
  return out;
}

// Subtree rooted at tid: itself plus all descendant tickets, WITHOUT the mother.
// Status sync flows downward only: finishing a mother finishes children, but
// working on a child never changes its mother.
function ticketSubtreeIds(conn, tid) {
  const out = [], seen = new Set(), stack = [intOr(tid)];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur); out.push(cur);
    for (const r of conn.prepare('SELECT id FROM tickets WHERE parent_id=?').all(cur)) stack.push(r.id);
  }
  return out;
}

export function linkChildTicket(user, parentId, childId) {
  if (!hasPerm(user, 'ticket') && !hasPerm(user, 'discuss')) throw new ValueError('只有工单/讨论管理员可以关联工单');
  parentId = intOr(parentId); childId = intOr(childId);
  if (parentId <= 0 || childId <= 0) throw new ValueError('请填写有效的工单号');
  if (parentId === childId) throw new ValueError('不能把工单关联到自己');
  const p = db.prepare('SELECT * FROM tickets WHERE id=?').get(parentId);
  const c = db.prepare('SELECT * FROM tickets WHERE id=?').get(childId);
  if (!p || !c) throw new ValueError('工单不存在');
  if (intOr(c.parent_id)) throw new ValueError('该工单已经有母工单，不能重复关联');
  if (ticketRootId(db, parentId) === childId) throw new ValueError('不能把母工单关联到它自己的子工单下');
  db.transaction(() => {
    db.prepare("UPDATE tickets SET parent_id=?,updated_at=? WHERE id=?").run(parentId, nowStr(), childId);
    // Only the child subtree follows the mother's status; the mother's own
    // superiors are untouched.
    const subtree = ticketSubtreeIds(db, parentId);
    const ph = subtree.map(() => '?').join(',');
    db.prepare(`UPDATE tickets SET status=?,updated_at=? WHERE id IN (${ph})`).run(p.status || 'open', nowStr(), ...subtree);
  })();
  const who = user?.username || '管理员';
  const linkBody = `${who} 将两个工单关联为母/子工单：母工单结束时子工单会一起结束，关单留言也会同步到子工单（处理子工单不会自动结束母工单）。`;
  notify(p.uid, 'ticket', `工单 #${p.id} 已与工单 #${childId} 关联`, linkBody, `/ticket/${p.id}`, user?.uid, who);
  notify(c.uid, 'ticket', `工单 #${c.id} 已与工单 #${parentId} 关联`, linkBody, `/ticket/${c.id}`, user?.uid, who);
  return true;
}

export function unlinkChildTicket(user, parentId, childId) {
  if (!hasPerm(user, 'ticket') && !hasPerm(user, 'discuss')) throw new ValueError('只有工单/讨论管理员可以解除关联');
  parentId = intOr(parentId); childId = intOr(childId);
  const c = db.prepare('SELECT id,parent_id FROM tickets WHERE id=?').get(childId);
  if (!c || intOr(c.parent_id) !== parentId) throw new ValueError('该工单不是当前工单的子工单');
  db.prepare('UPDATE tickets SET parent_id=0,updated_at=? WHERE id=?').run(nowStr(), childId);
  return true;
}

export function setTicketStatus(user, id, status, note = '') {
  if (!['open', 'processing', 'done', 'rejected', 'closed'].includes(status)) throw new ValueError('无效状态');
  // Status flows downward only: changing a child never changes its mother.
  const ids = ticketSubtreeIds(db, id);
  if (!ids.length) throw new ValueError('工单不存在');
  const rows = db.prepare(`SELECT id,kind FROM tickets WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  if (!rows.every(r => canManageTicketKind(user, r.kind))) throw new ValueError('只有工单管理员可以操作');
  const ph = ids.map(() => '?').join(',');
  const text = String(note || '').trim().slice(0, 100000);
  db.transaction(() => {
    db.prepare(`UPDATE tickets SET status=?,updated_at=? WHERE id IN (${ph})`).run(status, nowStr(), ...ids);
    // 关闭类状态（完成/驳回/已关闭）可附带一条处理备注，同步写入整棵工单树（与 v2 一致）。
    if (text && ['done', 'rejected', 'closed'].includes(status)) {
      for (const tid of ids) {
        const latest = db.prepare('SELECT content FROM ticket_replies WHERE ticket_id=? ORDER BY id DESC LIMIT 1').get(tid);
        if (latest && latest.content === text) continue;
        db.prepare('INSERT INTO ticket_replies(ticket_id,uid,username,is_admin,content,created_at) VALUES(?,?,?,?,?,?)')
          .run(tid, user.uid, user.username, 1, text, nowStr());
      }
    }
  })();
  return true;
}

export function closeTicketTree(user, id, note = '') {
  const ids = ticketSubtreeIds(db, id);
  if (!ids.length) throw new ValueError('工单不存在');
  const rows = db.prepare(`SELECT id,kind FROM tickets WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  if (!rows.every(r => canManageTicketKind(user, r.kind))) throw new ValueError('只有工单管理员可以操作');
  const ph = ids.map(() => '?').join(',');
  db.prepare(`UPDATE tickets SET status='closed',updated_at=? WHERE id IN (${ph})`).run(nowStr(), ...ids);
  // The closing note is written to every ticket in the tree (once each) so the
  // same handling message is visible from any node.
  if (note) for (const tid of ids) {
    const latest = db.prepare('SELECT content FROM ticket_replies WHERE ticket_id=? ORDER BY id DESC LIMIT 1').get(tid);
    if (latest && latest.content === note) continue;
    db.prepare('INSERT INTO ticket_replies(ticket_id,uid,username,is_admin,content,created_at) VALUES(?,?,?,?,?,?)')
      .run(tid, user.uid, user.username, 1, String(note).slice(0, 100000), nowStr());
  }
  return true;
}

export function deleteTicket(user, id) {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(intOr(id));
  if (!t) throw new ValueError('工单不存在');
  if (Number(user.uid) !== Number(t.uid) && !canManageTicketKind(user, t.kind)) throw new ValueError('没有权限');
  db.transaction(() => {
    db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(t.id);
    // Children of a deleted ticket become top-level instead of keeping a dangling parent_id.
    db.prepare('UPDATE tickets SET parent_id=0 WHERE parent_id=?').run(t.id);
    db.prepare('DELETE FROM tickets WHERE id=?').run(t.id);
  })();
  return true;
}

// 管理端批量删除内容（讨论 / 工单 / 专栏文章）：按管理员已有对应权限直接删除，不受管理链限制。
export function adminBulkDelete(kind, ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(v => Number(v)).filter(v => Number.isInteger(v) && v > 0))].slice(0, 500);
  if (!list.length) throw new ValueError('请至少选择一条内容');
  if (!['discussion', 'ticket', 'article'].includes(kind)) throw new ValueError('不支持的内容类型');
  let count = 0;
  db.transaction(() => {
    for (const id of list) {
      if (kind === 'discussion') {
        const post = db.prepare('SELECT id,poll_id FROM discussions WHERE id=?').get(id);
        if (!post) continue;
        if (post.poll_id) {
          db.prepare('DELETE FROM poll_votes WHERE poll_id=?').run(post.poll_id);
          db.prepare('DELETE FROM poll_options WHERE poll_id=?').run(post.poll_id);
          db.prepare('DELETE FROM polls WHERE id=?').run(post.poll_id);
        }
        db.prepare('DELETE FROM discussion_replies WHERE post_id=?').run(id);
        db.prepare('DELETE FROM discussions WHERE id=?').run(id);
        count++;
      } else if (kind === 'ticket') {
        const t = db.prepare('SELECT id FROM tickets WHERE id=?').get(id);
        if (!t) continue;
        db.prepare('DELETE FROM ticket_replies WHERE ticket_id=?').run(id);
        db.prepare('UPDATE tickets SET parent_id=0 WHERE parent_id=?').run(id);
        db.prepare('DELETE FROM tickets WHERE id=?').run(id);
        count++;
      } else {
        db.prepare('DELETE FROM article_comments WHERE article_id=?').run(id);
        db.prepare('DELETE FROM article_likes WHERE article_id=?').run(id);
        const info = db.prepare('DELETE FROM articles WHERE id=?').run(id);
        if (info.changes) count++;
      }
    }
  })();
  return count;
}

// ---------- Problem sets ----------
export function listProblemLists(user, { page = 1, size = 50 } = {}) {
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 50)));
  const where = "domain='public' OR owner_uid=?";
  const uid = user?.uid || 0;
  const total = db.prepare(`SELECT COUNT(*) n FROM problem_lists WHERE ${where}`).get(uid).n;
  const rows = db.prepare(`SELECT l.*, st.name AS source_team_name FROM problem_lists l
    LEFT JOIN teams st ON st.id=l.source_team_id
    WHERE ${where.replace(/owner_uid/g, 'l.owner_uid')} ORDER BY l.id DESC LIMIT ? OFFSET ?`).all(uid, s, (p - 1) * s);
  const doneStmt = user ? db.prepare(`SELECT COUNT(DISTINCT i.problem_id) n FROM problem_list_items i
    JOIN (SELECT DISTINCT problem_id FROM submissions WHERE uid=? AND status='AC') s ON s.problem_id=i.problem_id
    WHERE i.list_id=?`) : null;
  return { total, page: p, size: s, lists: rows.map(l => ({
    ...l,
    count: db.prepare('SELECT COUNT(*) n FROM problem_list_items WHERE list_id=?').get(l.id).n,
    ...(doneStmt ? { done: doneStmt.get(user.uid, l.id).n } : {}),
  })) };
}

export function getProblemList(user, id) {
  const l = db.prepare(`SELECT l.*, st.name AS source_team_name FROM problem_lists l
    LEFT JOIN teams st ON st.id=l.source_team_id WHERE l.id=?`).get(intOr(id));
  if (!l) throw new ValueError('题单不存在');
  if (l.domain !== 'public' && Number(user?.uid || 0) !== Number(l.owner_uid)
    && !(l.source_team_id && canManageTeam(l.source_team_id, user))) throw new ValueError('题单不可见');
  const hiddenIds = contestHiddenProblemIds(user);
  const items = db.prepare(`SELECT i.*,p.title,p.difficulty,p.tags,p.domain,p.owner_uid,
      (SELECT username FROM users WHERE uid=p.owner_uid) AS owner_name
    FROM problem_list_items i LEFT JOIN problems p ON p.id=i.problem_id
    WHERE i.list_id=? ORDER BY i.sort_order,i.id`).all(l.id).map(it => {
    if (!hiddenIds.has(Number(it.problem_id))) return it;
    return { ...it, difficulty: '', tags: '', contest_hidden: true };
  });
  const canManage = !!user && (Number(user.uid) === Number(l.owner_uid) || hasPerm(user, 'problem') || isSuperUser(user)
    || (l.source_team_id && canManageTeam(l.source_team_id, user)));
  return { list: l, items, can_manage: canManage };
}

export function createProblemList(user, data) {
  const title = String(data.title || '').trim().slice(0, 200);
  const description = String(data.description || '');
  assertNoSensitive(user, title, description);
  const sourceTeamId = resolveSourceTeam(user, data.source_team_id, 0);
  const info = db.prepare('INSERT INTO problem_lists(owner_uid,owner_name,title,description,domain,created_at,updated_at,source_team_id) VALUES(?,?,?,?,?,?,?,?)')
    .run(user.uid, user.username, title, description, data.domain === 'private' ? 'private' : 'public', nowStr(), nowStr(), sourceTeamId);
  return Number(info.lastInsertRowid);
}
