// 维护群：私信里的管理成员群聊（仅群内成员可见）。
// - 只有一个固定的维护群，进群后可以查看全部历史消息；不在群里的人看不到入口，也读不到任何群消息；
// - 进群的唯一方式是超级管理员手动拉人（核心函数 addMaintGroupMember），可拉任意用户，不限管理身份；
// - 站点设置（settings.maint_group）只控制维护群是否启用；
// - 进群 / 退群 / 被移出都会在群里留下一条系统消息并推送给所有成员；
// - 群里可以 @ 群内成员：发送时解析 @用户名 / @昵称，给被提及的群成员发站内提及通知。
import { db, setting, setSetting } from '../db.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { userRow, isSuperUser, notify } from '../auth.js';
import { wsHub } from '../ws.js';

export const MAINT_GROUP_SETTING_KEY = 'maint_group';
export const MAINT_GROUP_MAX_LEN = 10000;
export const MAINT_GROUP_RATE_PER_MIN = 10;

function parseBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(s)) return true;
  if (['0', 'false', 'off', 'no', ''].includes(s)) return false;
  return fallback;
}

// 站点设置里的维护群配置；未设置过时默认开启。只有 enabled 一个开关，不限制可被拉入的人选范围。
export function maintGroupConfig() {
  let raw = {};
  try { raw = JSON.parse(setting(MAINT_GROUP_SETTING_KEY, '') || '{}') || {}; }
  catch { raw = {}; }
  return { enabled: parseBool(raw.enabled, true) };
}

export function saveMaintGroupConfig(input = {}) {
  const cur = maintGroupConfig();
  const next = { enabled: parseBool(input.enabled, cur.enabled) };
  setSetting(MAINT_GROUP_SETTING_KEY, JSON.stringify(next));
  return maintGroupConfig();
}

export function isMaintGroupMember(uid) {
  const n = intOr(uid);
  if (!n) return false;
  return !!db.prepare('SELECT 1 FROM maint_group_members WHERE uid=?').get(n);
}

export function maintGroupMemberCount() {
  return db.prepare('SELECT COUNT(*) n FROM maint_group_members').get().n;
}

export function maintGroupMembers() {
  return db.prepare(`SELECT m.uid, m.joined_at, u.username, u.nickname, u.avatar
    FROM maint_group_members m JOIN users u ON u.uid=m.uid
    ORDER BY m.joined_at ASC, m.uid ASC`).all().map(r => ({
    uid: Number(r.uid), username: r.username, nickname: r.nickname || '',
    avatar: r.avatar || '', joined_at: r.joined_at || '',
  }));
}

// 群未读数：加入之后比自己的 last_read_id 更新的消息，不含自己发的。
export function maintGroupUnread(uid) {
  const n = intOr(uid);
  if (!n) return 0;
  try {
    const row = db.prepare(`SELECT COUNT(*) n FROM maint_group_messages g
      JOIN maint_group_members m ON m.uid=?
      WHERE g.id > COALESCE(m.last_read_id, 0) AND g.sender_uid <> ?`).get(n, n);
    return Number(row?.n || 0);
  } catch { return 0; }
}

// 会话列表里的维护群摘要：维护群只对群内成员可见；超级管理员未加入时也能看到入口用于管理（拉人 / 自己加入）。
export function maintGroupSummary(uid) {
  const n = intOr(uid);
  const cfg = maintGroupConfig();
  const user = n ? userRow(n) : null;
  const joined = n ? isMaintGroupMember(n) : false;
  const isSuper = !!user && isSuperUser(user);
  const visible = cfg.enabled && (joined || isSuper);
  const last = joined && cfg.enabled
    ? db.prepare('SELECT sender_uid, kind, content, created_at FROM maint_group_messages ORDER BY id DESC LIMIT 1').get()
    : null;
  return {
    enabled: cfg.enabled,
    joined,
    is_super: isSuper,
    visible,
    can_add: isSuper && cfg.enabled,
    member_count: maintGroupMemberCount(),
    unread: cfg.enabled && joined ? maintGroupUnread(n) : 0,
    last_message: last ? String(last.content || '').slice(0, 200) : '',
    last_kind: last ? last.kind : '',
    last_sender_uid: last ? Number(last.sender_uid) || 0 : 0,
    updated_at: last ? last.created_at : '',
  };
}

// 60 秒滑动窗口限流（按写入的群消息统计）。
function localTimeAgo(ms) {
  const d = new Date(Date.now() - ms);
  const pad = v => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function rowToMessage(r) {
  let mentions = [];
  try { mentions = JSON.parse(r.mentions || '[]'); } catch { mentions = []; }
  if (!Array.isArray(mentions)) mentions = [];
  return {
    id: Number(r.id),
    sender_uid: Number(r.sender_uid) || 0,
    kind: r.kind || 'text',
    content: r.content || '',
    mentions: mentions.map(Number).filter(n => n > 0),
    created_at: r.created_at || '',
    sender: Number(r.sender_uid) > 0 ? {
      uid: Number(r.sender_uid),
      username: r.sender_username || '',
      nickname: r.sender_nickname || '',
      avatar: r.sender_avatar || '',
    } : null,
  };
}

function addSystemMessage(kind, content, ts = nowStr()) {
  const info = db.prepare("INSERT INTO maint_group_messages(sender_uid,kind,content,mentions,created_at) VALUES(0,?,?,'',?)")
    .run(kind, String(content || '').slice(0, 500), ts);
  return Number(info.lastInsertRowid);
}

function displayNameOf(u) {
  return (u && (u.nickname || u.username)) || `UID ${Number(u && u.uid) || 0}`;
}

function broadcastGroup(event, extra = {}) {
  let members = [];
  try { members = db.prepare('SELECT uid FROM maint_group_members').all(); } catch { return; }
  for (const m of members) {
    try {
      wsHub.pushToUser(Number(m.uid), 'group', { event, ...extra, unread: maintGroupUnread(m.uid) });
    } catch { /* socket push must never break the request */ }
  }
}

// 获取维护群状态；已加入且群开启时附带消息（按 page 分页，第 1 页为最新）与成员列表，并把群标记为已读。
export function maintGroupState(uid, { page = 1, size = 50 } = {}) {
  const n = intOr(uid);
  const cfg = maintGroupConfig();
  const user = userRow(n);
  const joined = isMaintGroupMember(n);
  const isSuper = !!user && isSuperUser(user);
  const state = {
    ...maintGroupSummary(n),
    messages: [],
    total: 0,
    page: 1,
    size: 50,
    members: [],
  };
  if (!cfg.enabled) return state;
  if (joined) {
    const p = Math.max(1, intOr(page, 1));
    const s = Math.min(200, Math.max(1, intOr(size, 50)));
    const total = db.prepare('SELECT COUNT(*) n FROM maint_group_messages').get().n;
    const rows = db.prepare(`SELECT g.*, u.username sender_username, u.nickname sender_nickname, u.avatar sender_avatar
      FROM maint_group_messages g LEFT JOIN users u ON u.uid=g.sender_uid
      ORDER BY g.id DESC LIMIT ? OFFSET ?`).all(s, (p - 1) * s).reverse();
    // 只有打开第 1 页才把全部新消息标记为已读；翻看历史页不改变未读状态（读取本身已全部可见）。
    if (p === 1) {
      const maxId = db.prepare('SELECT COALESCE(MAX(id),0) m FROM maint_group_messages').get().m;
      db.prepare('UPDATE maint_group_members SET last_read_id=? WHERE uid=? AND last_read_id<?').run(maxId, n, maxId);
    }
    state.messages = rows.map(rowToMessage);
    state.members = maintGroupMembers();
    state.total = total;
    state.page = p;
    state.size = s;
    state.unread = maintGroupUnread(n);
  } else if (isSuper) {
    // 超级管理员未加入时：只能看成员列表用于管理（拉人 / 移出），看不到任何群消息。
    state.members = maintGroupMembers();
  }
  return state;
}

function findMaintAddTarget(query) {
  const q = String(query ?? '').trim().replace(/^@/, '');
  if (!q) throw new ValueError('请输入要拉入维护群的 UID、用户名或昵称');
  let u = null;
  if (/^\d+$/.test(q)) u = userRow(Number(q));
  if (!u) u = db.prepare('SELECT * FROM users WHERE username=?').get(q);
  if (!u) {
    const rows = db.prepare('SELECT * FROM users WHERE nickname=? ORDER BY uid LIMIT 2').all(q);
    if (rows.length > 1) throw new ValueError(`昵称「${q}」对应多个用户，请改用 UID 或用户名`);
    u = rows[0] || null;
  }
  if (!u) throw new ValueError(`用户不存在：${q}`);
  return u;
}

// 进群的唯一方式：由超级管理员手动把用户拉进维护群（可拉自己）。
export function addMaintGroupMember(actor, query) {
  if (!actor || !isSuperUser(actor)) throw new ValueError('只有超级管理员可以拉人进维护群');
  const cfg = maintGroupConfig();
  if (!cfg.enabled) throw new ValueError('维护群未开启');
  const target = findMaintAddTarget(query);
  const n = Number(target.uid);
  if (isMaintGroupMember(n)) throw new ValueError(`${displayNameOf(target)} 已在维护群中`);
  const actorId = intOr(actor.uid);
  const self = actorId === n;
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) m FROM maint_group_messages').get().m;
  const ts = nowStr();
  db.prepare('INSERT OR IGNORE INTO maint_group_members(uid,joined_at,last_read_id,by_uid) VALUES(?,?,?,?)')
    .run(n, ts, maxId, actorId);
  const text = self
    ? `${displayNameOf(target)} 加入了维护群`
    : `${displayNameOf(target)} 加入了维护群（由 ${displayNameOf(actor)} 拉入）`;
  const mid = addSystemMessage('join', text, ts);
  // 新成员自己刚进群，从这条加入通知起视为已读；历史消息仍完整可见（进群即可查看所有过往消息）。
  db.prepare('UPDATE maint_group_members SET last_read_id=? WHERE uid=? AND last_read_id<?').run(mid, n, mid);
  broadcastGroup('join', { id: mid, uid: n, by_uid: actorId });
  return { joined: true, uid: n, id: mid };
}

export function leaveMaintGroup(uid) {
  const n = intOr(uid);
  if (!isMaintGroupMember(n)) throw new ValueError('你不在维护群中');
  const user = userRow(n);
  db.prepare('DELETE FROM maint_group_members WHERE uid=?').run(n);
  const mid = addSystemMessage('leave', `${displayNameOf(user)} 退出了维护群`);
  // 先通知其他成员，再通知刚退出的人（让其未读归零、多端同步）。
  broadcastGroup('leave', { id: mid, uid: n });
  try { wsHub.pushToUser(n, 'group', { event: 'leave', uid: n, unread: 0 }); } catch { /* ignore */ }
  return { joined: false, id: mid };
}

export function kickMaintGroupMember(actor, targetUid) {
  if (!actor || !isSuperUser(actor)) throw new ValueError('只有超级管理员可以移出维护群成员');
  const t = intOr(targetUid);
  if (!isMaintGroupMember(t)) throw new ValueError('该用户不在维护群中');
  const user = userRow(t);
  db.prepare('DELETE FROM maint_group_members WHERE uid=?').run(t);
  const mid = addSystemMessage('kick', `${displayNameOf(user)} 被移出了维护群`);
  broadcastGroup('kick', { id: mid, uid: t });
  try { wsHub.pushToUser(t, 'group', { event: 'kick', uid: t, unread: 0 }); } catch { /* ignore */ }
  return { joined: false, id: mid };
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 群内 @所有人：支持 `@所有人` / `@全体成员`（也兼容 `@all`，大小写不敏感）。
// 前面不能紧接字母数字下划线，避免命中邮箱；`所有人` 后不要求空格，方便直接跟正文。
const MENTION_ALL_RE = /(?<![A-Za-z0-9_])@(?:所有人|全体成员|all(?![A-Za-z0-9_\-\u4e00-\u9fa5]))/i;
export function isMaintMentionAll(text) {
  return MENTION_ALL_RE.test(String(text || ''));
}

// 解析消息正文里 @ 到的群成员（匹配用户名或昵称，前面不能紧接字母数字下划线，避免邮箱误命中）。
export function resolveMaintMentions(text) {
  const src = String(text || '');
  if (!src.includes('@')) return [];
  const members = db.prepare(`SELECT m.uid, u.username, u.nickname
    FROM maint_group_members m JOIN users u ON u.uid=m.uid`).all();
  const hits = [];
  for (const m of members) {
    const names = [m.username, m.nickname].map(x => String(x || '').trim()).filter(Boolean);
    for (const name of names) {
      const re = new RegExp(`(?<![A-Za-z0-9_])@${escapeRegExp(name)}(?![A-Za-z0-9_\\-\\u4e00-\\u9fa5])`);
      if (re.test(src)) {
        const uid = Number(m.uid);
        if (!hits.includes(uid)) hits.push(uid);
        break;
      }
    }
    if (hits.length >= 50) break;
  }
  return hits;
}

export function sendMaintGroupMessage(fromUid, content) {
  const a = intOr(fromUid);
  const cfg = maintGroupConfig();
  if (!cfg.enabled) throw new ValueError('维护群未开启');
  const sender = userRow(a);
  if (!sender) throw new ValueError('用户不存在');
  if (!isMaintGroupMember(a)) throw new ValueError('请先加入维护群');
  const text = String(content ?? '').trim();
  if (!text) throw new ValueError('消息不能为空');
  if (text.length > MAINT_GROUP_MAX_LEN) throw new ValueError(`消息过长（最多 ${MAINT_GROUP_MAX_LEN} 字）`);
  const recent = db.prepare("SELECT COUNT(*) n FROM maint_group_messages WHERE sender_uid=? AND kind='text' AND created_at>=?")
    .get(a, localTimeAgo(60 * 1000)).n;
  if (recent >= MAINT_GROUP_RATE_PER_MIN) {
    throw new ValueError(`发送过于频繁：一分钟内最多发送 ${MAINT_GROUP_RATE_PER_MIN} 条群消息，请稍后再试`);
  }
  const mentionAll = isMaintMentionAll(text);
  const mentions = mentionAll
    ? maintGroupMembers().map(m => Number(m.uid))
    : resolveMaintMentions(text);
  const ts = nowStr();
  const info = db.prepare("INSERT INTO maint_group_messages(sender_uid,kind,content,mentions,created_at) VALUES(?,'text',?,?,?)")
    .run(a, text, JSON.stringify(mentions), ts);
  const id = Number(info.lastInsertRowid);
  db.prepare('UPDATE maint_group_members SET last_read_id=? WHERE uid=? AND last_read_id<?').run(id, a, id);
  const snippet = text.length > 300 ? `${text.slice(0, 300)}…` : text;
  for (const mu of mentions) {
    if (mu === a || !isMaintGroupMember(mu)) continue;
    const title = mentionAll
      ? `${displayNameOf(sender)} 在维护群中 @所有人`
      : `${displayNameOf(sender)} 在维护群中提到了你`;
    try {
      notify(mu, 'mention', title, snippet, '/messages/group', a, sender.username);
    } catch { /* notification failure must not lose the message */ }
  }
  broadcastGroup('message', { id, sender_uid: a });
  return { id, mentions, mention_all: mentionAll, created_at: ts };
}
