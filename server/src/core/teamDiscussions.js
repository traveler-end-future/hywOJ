import { db } from '../db.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { notify } from '../auth.js';
import { assertNoSensitive } from './sensitive.js';
import { teamCanManage } from './teams.js';

// @ 提及规则与全站讨论完全一致（core/content.js）：同一个正则、去重、最多通知 30 人、
// 只有真实存在的用户才会收到通知。
const MENTION_RE = /@([A-Za-z0-9_\-\u4e00-\u9fa5]{2,24})/g;

function notifyMentions(text, title, link, actor) {
  const names = [...new Set(Array.from(String(text || '').matchAll(MENTION_RE), m => m[1]))];
  for (const name of names.slice(0, 30)) {
    const u = db.prepare('SELECT uid FROM users WHERE username=?').get(name);
    if (u) notify(u.uid, 'discussion', title, String(text || '').slice(0, 300), link, actor.uid, actor.username);
  }
}

// 团队讨论存放在独立表中：全站讨论列表、首页预览、站内搜索、编号前移都读不到它，
// 因此天然满足「只属于本团队，不进入全站讨论」的约束。
export function teamDiscussionRow(teamId, id) {
  return db.prepare('SELECT * FROM team_discussions WHERE id=? AND team_id=?').get(intOr(id), intOr(teamId)) || null;
}

export function listTeamDiscussions(teamId, { page = 1, size = 20 } = {}) {
  const t = intOr(teamId);
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 20)));
  const total = db.prepare('SELECT COUNT(*) n FROM team_discussions WHERE team_id=?').get(t).n;
  const rows = db.prepare(`SELECT d.*,(SELECT COUNT(*) FROM team_discussion_replies r WHERE r.post_id=d.id) replies
    FROM team_discussions d WHERE d.team_id=? ORDER BY d.pinned DESC,d.id DESC LIMIT ? OFFSET ?`).all(t, s, (p - 1) * s);
  return { total, page: p, size: s, posts: rows };
}

export function getTeamDiscussion(teamId, id, { page = 1, size = 50 } = {}) {
  const post = teamDiscussionRow(teamId, id);
  if (!post) throw new ValueError('帖子不存在');
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(100, Math.max(1, intOr(size, 50)));
  const total = db.prepare('SELECT COUNT(*) n FROM team_discussion_replies WHERE post_id=?').get(post.id).n;
  const replies = db.prepare('SELECT * FROM team_discussion_replies WHERE post_id=? ORDER BY id LIMIT ? OFFSET ?').all(post.id, s, (p - 1) * s);
  return { post, replies, total, page: p, size: s };
}

export function createTeamDiscussion(team, user, data) {
  const title = String(data.title || '').trim().slice(0, 200);
  const content = String(data.content || '').trim().slice(0, 100000);
  if (!title) throw new ValueError('标题不能为空');
  if (!content) throw new ValueError('标题和内容不能为空');
  assertNoSensitive(user, title, content);
  const info = db.prepare('INSERT INTO team_discussions(team_id,uid,username,title,content,created_at) VALUES(?,?,?,?,?,?)')
    .run(intOr(team.id), user.uid, user.username, title, content, nowStr());
  const id = Number(info.lastInsertRowid);
  notifyMentions(content, `团队讨论提及：${title}`, `/team/${intOr(team.id)}/discussions/${id}`, user);
  return id;
}

export function replyTeamDiscussion(team, user, id, content) {
  const text = String(content || '').trim().slice(0, 100000);
  if (!text) throw new ValueError('回复内容不能为空');
  assertNoSensitive(user, text);
  const post = teamDiscussionRow(team.id, id);
  if (!post) throw new ValueError('帖子不存在');
  const info = db.prepare('INSERT INTO team_discussion_replies(post_id,uid,username,content,created_at) VALUES(?,?,?,?,?)')
    .run(post.id, user.uid, user.username, text, nowStr());
  const link = `/team/${intOr(team.id)}/discussions/${post.id}`;
  notify(post.uid, 'discussion', `你的帖子有新回复：${post.title}`, text.slice(0, 200), link, user.uid, user.username);
  notifyMentions(text, `团队讨论提及：${post.title}`, link, user);
  return Number(info.lastInsertRowid);
}

export function pinTeamDiscussion(team, user, id, on) {
  const post = teamDiscussionRow(team.id, id);
  if (!post) throw new ValueError('帖子不存在');
  if (!teamCanManage(team, user)) throw new ValueError('只有团长或团队管理员可以置顶');
  db.prepare('UPDATE team_discussions SET pinned=?,pinned_at=? WHERE id=? AND team_id=?')
    .run(on ? 1 : 0, on ? nowStr() : '', post.id, intOr(team.id));
  return true;
}

export function deleteTeamDiscussion(team, user, id) {
  const post = teamDiscussionRow(team.id, id);
  if (!post) throw new ValueError('帖子不存在');
  if (Number(post.uid) !== Number(user.uid) && !teamCanManage(team, user)) throw new ValueError('没有权限删除该帖');
  db.transaction(() => {
    db.prepare('DELETE FROM team_discussion_replies WHERE post_id=?').run(post.id);
    db.prepare('DELETE FROM team_discussions WHERE id=? AND team_id=?').run(post.id, intOr(team.id));
  })();
  return true;
}

export function deleteTeamReply(team, user, postId, replyId) {
  const post = teamDiscussionRow(team.id, postId);
  if (!post) throw new ValueError('帖子不存在');
  const r = db.prepare('SELECT * FROM team_discussion_replies WHERE id=? AND post_id=?').get(intOr(replyId), post.id);
  if (!r) throw new ValueError('评论不存在');
  if (Number(r.uid) !== Number(user.uid) && !teamCanManage(team, user)) throw new ValueError('没有权限删除该评论');
  db.prepare('DELETE FROM team_discussion_replies WHERE id=? AND post_id=?').run(r.id, post.id);
  return true;
}
