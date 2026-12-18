import { db } from '../db.js';
import { intOr } from '../util.js';

// Inline site links: ?[type](id). type -> (Chinese label, URL prefix, title lookup SQL).
const QUICK_LINK = {
  problem: ['题目', '/problem/%d', 'SELECT title AS t FROM problems WHERE id=?'],
  user: ['用户', '/user/%d', 'SELECT username AS t FROM users WHERE uid=?'],
  ticket: ['工单', '/ticket/%d', 'SELECT title AS t FROM tickets WHERE id=?'],
  record: ['提交', '/result/%d', "SELECT ('#' || id) AS t FROM submissions WHERE id=?"],
  discuss: ['帖子', '/discuss/%d', 'SELECT title AS t FROM discussions WHERE id=?'],
  article: ['文章', '/article/%d', 'SELECT title AS t FROM articles WHERE id=?'],
  list: ['题单', '/list/%d', 'SELECT title AS t FROM problem_lists WHERE id=?'],
  contest: ['比赛', '/contest/%d', 'SELECT title AS t FROM contests WHERE id=?'],
};

const cache = new Map();

export function clearQuickLinkCache() { cache.clear(); }

// Returns { label, text, url } or null when the target does not exist.
export function resolveQuickLink(type, id) {
  const spec = QUICK_LINK[String(type || '').toLowerCase()];
  const oid = intOr(id);
  if (!spec || oid <= 0) return null;
  const key = `${type}:${oid}`;
  if (cache.has(key)) return cache.get(key);
  let result = null;
  try {
    const row = db.prepare(spec[2]).get(oid);
    const title = String(row?.t || '').trim();
    if (title) {
      result = {
        label: spec[0],
        text: type === 'record' ? `${spec[0]} #${oid}` : `${spec[0]} #${oid} ${title}`,
        url: spec[1].replace('%d', String(oid)),
      };
    }
  } catch { /* ignore */ }
  if (cache.size > 800) cache.clear();
  cache.set(key, result);
  return result;
}
