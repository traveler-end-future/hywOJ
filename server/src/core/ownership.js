import { db } from '../db.js';
import { intOr, ValueError } from '../util.js';
import { isSuperUser, hasPerm, userRow, getUserByName } from '../auth.js';

// 超级管理员「内容归属」：把任意内容的所属者转给其他用户。
// 每个 kind 描述表名、所属者列、列表展示与转移时的额外同步（如缓存的 username）。
const KINDS = [
  {
    key: 'problem', label: '题目', table: 'problems', ownerCol: 'owner_uid', hasDomain: true,
    titleSql: 't.title', searchSql: 't.title LIKE ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, q],
    transfer: (row, to) => { db.prepare('UPDATE problems SET owner_uid=? WHERE id=?').run(to.uid, row.id); },
  },
  {
    key: 'contest', label: '比赛', table: 'contests', ownerCol: 'owner_uid', hasDomain: true,
    titleSql: 't.title', searchSql: 't.title LIKE ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, q],
    transfer: (row, to) => { db.prepare('UPDATE contests SET owner_uid=? WHERE id=?').run(to.uid, row.id); },
  },
  {
    key: 'ticket', label: '工单', table: 'tickets', ownerCol: 'uid', hasDomain: true, defaultDomain: 'private',
    titleSql: 't.title', searchSql: 't.title LIKE ? OR t.content LIKE ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, `%${q}%`, q],
    nameFallback: 't.username',
    transfer: (row, to) => { db.prepare('UPDATE tickets SET uid=?, username=? WHERE id=?').run(to.uid, to.username, row.id); },
  },
  {
    key: 'ticket_reply', label: '工单回复', table: 'ticket_replies', ownerCol: 'uid',
    titleSql: `'工单 #' || t.ticket_id || ' · ' || substr(t.content, 1, 120)`,
    searchSql: 't.content LIKE ? OR CAST(t.ticket_id AS TEXT) = ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, q, q],
    nameFallback: 't.username',
    transfer: (row, to) => {
      db.prepare('UPDATE ticket_replies SET uid=?, username=?, is_admin=? WHERE id=?')
        .run(to.uid, to.username, hasPerm(to, 'ticket') ? 1 : 0, row.id);
    },
  },
  {
    key: 'discussion', label: '讨论', table: 'discussions', ownerCol: 'uid',
    titleSql: 't.title', searchSql: 't.title LIKE ? OR t.content LIKE ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, `%${q}%`, q],
    nameFallback: 't.username',
    transfer: (row, to) => {
      db.prepare('UPDATE discussions SET uid=?, username=? WHERE id=?').run(to.uid, to.username, row.id);
      // 投票帖内嵌的 polls 表也保存了发起人，投票结束权限依此判定。
      if (Number(row.poll_id) > 0) {
        db.prepare('UPDATE polls SET uid=?, username=? WHERE id=?').run(to.uid, to.username, row.poll_id);
      }
    },
  },
  {
    key: 'discussion_reply', label: '讨论回复', table: 'discussion_replies', ownerCol: 'uid',
    titleSql: `'帖子 #' || t.post_id || ' · ' || substr(t.content, 1, 120)`,
    searchSql: 't.content LIKE ? OR CAST(t.post_id AS TEXT) = ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, q, q],
    nameFallback: 't.username',
    transfer: (row, to) => { db.prepare('UPDATE discussion_replies SET uid=?, username=? WHERE id=?').run(to.uid, to.username, row.id); },
  },
  {
    key: 'article', label: '专栏文章', table: 'articles', ownerCol: 'uid', hasDomain: true,
    titleSql: 't.title', searchSql: 't.title LIKE ? OR t.content LIKE ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, `%${q}%`, q],
    nameFallback: 't.username',
    transfer: (row, to) => { db.prepare('UPDATE articles SET uid=?, username=? WHERE id=?').run(to.uid, to.username, row.id); },
  },
  {
    key: 'problem_list', label: '题单', table: 'problem_lists', ownerCol: 'owner_uid', hasDomain: true,
    titleSql: 't.title', searchSql: 't.title LIKE ? OR t.description LIKE ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, `%${q}%`, q],
    nameFallback: 't.owner_name',
    transfer: (row, to) => { db.prepare('UPDATE problem_lists SET owner_uid=?, owner_name=? WHERE id=?').run(to.uid, to.username, row.id); },
  },
  {
    key: 'team', label: '团队', table: 'teams', ownerCol: 'owner_uid',
    titleSql: 't.name', searchSql: 't.name LIKE ? OR t.description LIKE ? OR CAST(t.id AS TEXT) = ?',
    searchParams: q => [`%${q}%`, `%${q}%`, q],
    transfer: (row, to) => {
      const other = db.prepare('SELECT id,name FROM teams WHERE owner_uid=? AND id<>?').get(to.uid, row.id);
      if (other) throw new ValueError(`目标用户已拥有团队「${other.name}」（#${other.id}），每个用户只能担任一个团队的团长`);
      // 原团长降为普通成员；新团长若已在团队中则提升为团长，否则自动加入。
      db.prepare("UPDATE team_members SET role='member' WHERE team_id=? AND uid=?").run(row.id, row.owner_uid);
      const upd = db.prepare("UPDATE team_members SET role='owner' WHERE team_id=? AND uid=?").run(row.id, to.uid);
      if (!upd.changes) db.prepare("INSERT INTO team_members(team_id,uid,role) VALUES(?,?,'owner')").run(row.id, to.uid);
      db.prepare('UPDATE teams SET owner_uid=? WHERE id=?').run(to.uid, row.id);
    },
  },
  {
    key: 'submission', label: '提交记录', table: 'submissions', ownerCol: 'uid',
    titleSql: `'题目 #' || t.problem_id || ' · ' || t.language || ' · ' || t.status`,
    searchSql: 'CAST(t.id AS TEXT) = ? OR CAST(t.problem_id AS TEXT) = ?',
    searchParams: q => [q, q],
    nameFallback: 't.username',
    transfer: (row, to) => { db.prepare('UPDATE submissions SET uid=?, username=? WHERE id=?').run(to.uid, to.username, row.id); },
  },
];

const KIND_MAP = new Map(KINDS.map(k => [k.key, k]));

export function ownershipKinds() {
  return KINDS.map(k => ({ key: k.key, label: k.label }));
}

export function listOwnedContent(actor, kind = 'problem', { q = '', page = 1, size = 20, domain = '' } = {}) {
  if (!isSuperUser(actor)) throw new ValueError('只有超级管理员可以查看内容归属');
  const k = KIND_MAP.get(kind);
  if (!k) throw new ValueError('未知的内容类型');
  const p = Math.max(1, intOr(page, 1));
  const s = Math.min(100, Math.max(1, intOr(size, 20)));
  const kw = String(q || '').trim();
  const conds = []; const params = [];
  if (kw) { conds.push(`(${k.searchSql})`); params.push(...k.searchParams(kw)); }
  const wantDomain = String(domain || '');
  // 仅对带有可见性域的内容类型启用域筛选（工单默认私有，其余内容默认公开）。
  if (k.hasDomain && ['public', 'link', 'private'].includes(wantDomain)) {
    const fallbackDomain = k.defaultDomain || 'public';
    conds.push(`COALESCE(t.domain,?) = ?`); params.push(fallbackDomain, wantDomain);
  }
  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM ${k.table} t ${whereSql}`).get(...params).n;
  const fallback = k.nameFallback || `'UID ' || t.${k.ownerCol}`;
  const items = db.prepare(`SELECT t.id AS id, ${k.titleSql} AS title, t.${k.ownerCol} AS owner_uid,
      COALESCE(u.username, ${fallback}) AS owner_name
    FROM ${k.table} t LEFT JOIN users u ON u.uid = t.${k.ownerCol}
    ${whereSql} ORDER BY t.id DESC LIMIT ? OFFSET ?`).all(...params, s, (p - 1) * s);
  return { kinds: ownershipKinds(), kind: k.key, label: k.label, has_domain: !!k.hasDomain, total, page: p, size: s, items };
}

export function transferOwnership(actor, kind, id, target) {
  if (!isSuperUser(actor)) throw new ValueError('只有超级管理员可以修改内容所属者');
  const k = KIND_MAP.get(kind);
  if (!k) throw new ValueError('未知的内容类型');
  const key = String(target ?? '').trim().replace(/^@/, '');
  if (!key) throw new ValueError('请填写目标用户（UID 或用户名）');
  const to = (/^\d+$/.test(key) ? userRow(Number(key)) : null) || getUserByName(key);
  if (!to) throw new ValueError('目标用户不存在（请输入 UID 或用户名）');
  const row = db.prepare(`SELECT * FROM ${k.table} WHERE id=?`).get(intOr(id));
  if (!row) throw new ValueError(`${k.label}不存在`);
  if (Number(row[k.ownerCol]) === Number(to.uid)) throw new ValueError('目标用户已是该内容的所属者');
  db.transaction(() => { k.transfer(row, to); })();
  return { ok: true, kind: k.key, id: Number(row.id), owner_uid: Number(to.uid), owner_name: to.username };
}
