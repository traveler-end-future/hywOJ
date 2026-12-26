// 陶片放逐（洛谷风格的处罚 / 任免公示）。
// 一张陶片 = 一个公示事件：有类型（封禁 / 禁言 / 棕名 / 添加权限 / 撤销权限 / 管理轮换）、
// 动作、标题、必填原因，以及多名因同一原因被放进同一张陶片的当事人（shard_items）。
import { db } from '../db.js';
import { nowStr, intOr, ValueError } from '../util.js';
import {
  userRow, manageGuard, userNameClass, userLevel, hasPerm, isSuperUser, permMask, setPermMask,
} from '../auth.js';
import {
  PERM_BITS, GRANTABLE_MASK, ALL_PERM_MASK, SUPER_ONLY_MASK, PERMISSIONS,
} from '../permissions.js';
import { banUser, muteUser, setBrown } from './users.js';

export const SHARD_TYPES = {
  ban: { key: 'ban', label: '封禁', icon: 'fa-gavel', tone: 'red' },
  mute: { key: 'mute', label: '禁言', icon: 'fa-volume-xmark', tone: 'orange' },
  brown: { key: 'brown', label: '棕名', icon: 'fa-palette', tone: 'brown' },
  perm_add: { key: 'perm_add', label: '添加权限', icon: 'fa-user-plus', tone: 'green' },
  perm_revoke: { key: 'perm_revoke', label: '撤销权限', icon: 'fa-user-minus', tone: 'purple' },
  admin_rotate: { key: 'admin_rotate', label: '管理轮换', icon: 'fa-arrows-rotate', tone: 'blue' },
};
export const SHARD_TYPE_KEYS = Object.keys(SHARD_TYPES);
export const ADMIN_SHARD_TYPES = new Set(['perm_add', 'perm_revoke', 'admin_rotate']);

export const SHARD_ACTIONS = {
  add: { key: 'add', label: '执行' },
  remove: { key: 'remove', label: '解除' },
  rotate: { key: 'rotate', label: '轮换' },
};

// 「设为管理」默认授予的普通管理权限集合：覆盖题目/比赛/讨论/工单用户/题解/重测/提交/绘版/文档，
// 不含超级管理员位、高级管理位，也不含「分配权限」「备份」这两个敏感位。
export const DEFAULT_ADMIN_MASK = GRANTABLE_MASK & ~(PERM_BITS.grant | PERM_BITS.backup);

const PERM_NAME = Object.fromEntries(PERMISSIONS.map(p => [p.key, p.name]));

export function validateReason(input, required = true) {
  const reason = String(input ?? '').trim();
  if (required && !reason) throw new ValueError('必须填写原因，原因会公示在陶片上');
  if (reason.length > 500) throw new ValueError('原因不能超过 500 字');
  return reason;
}

// 把前端输入的 UID 列表（数组，或逗号/空格/换行/顿号分隔的字符串，支持 20-30 区间）解析成去重 UID。
export function normalizeUids(input) {
  const raw = Array.isArray(input) ? input.join(',') : String(input ?? '');
  const ids = [];
  const push = n => { const id = Math.trunc(Number(n)); if (id > 0 && !ids.includes(id)) ids.push(id); };
  for (const part of raw.split(/[\s,，、;；]+/)) {
    const s = part.trim();
    if (!s) continue;
    const m = /^(\d+)\s*[-~～]\s*(\d+)$/.exec(s);
    if (m) {
      let a = Number(m[1]); let b = Number(m[2]);
      if (b < a) [a, b] = [b, a];
      for (let i = a; i <= b && ids.length < 200; i++) push(i);
    } else if (/^\d+$/.test(s)) {
      push(s);
    }
  }
  return ids.slice(0, 100);
}

export function permNamesCN(mask) {
  return PERMISSIONS.filter(p => (Number(mask) & p.bit) !== 0).map(p => PERM_NAME[p.key] || p.key).join('、');
}

function permissionBits(input = {}) {
  if (input.mask !== undefined && input.mask !== null && input.mask !== '') return Number(input.mask) & ALL_PERM_MASK;
  const hasList = Array.isArray(input.perms) || Array.isArray(input.perm_keys);
  if (hasList) {
    const list = Array.isArray(input.perms) ? input.perms : input.perm_keys;
    let mask = 0;
    for (const key of list) if (key in PERM_BITS) mask |= PERM_BITS[key];
    return mask & ALL_PERM_MASK;
  }
  return DEFAULT_ADMIN_MASK;
}

function normalizeAction(type, action, allowRotate = false) {
  if (type === 'perm_add') return 'add';
  if (type === 'perm_revoke') return 'remove';
  if (type === 'admin_rotate') {
    if (allowRotate && action === 'rotate') return 'rotate';
    return action === 'remove' ? 'remove' : 'add';
  }
  return action === 'remove' ? 'remove' : 'add';
}

function defaultItemLabel(type, action, days) {
  if (type === 'ban') return action === 'remove' ? '已解除封禁' : '已封禁';
  if (type === 'mute') {
    if (action === 'remove') return '已解除禁言';
    return days > 0 ? `禁言 ${days} 天` : '永久禁言';
  }
  if (type === 'brown') return action === 'remove' ? '已解除棕名' : '棕名公示';
  if (type === 'perm_add') return action === 'remove' ? '撤销管理权限' : '设为管理员';
  if (type === 'perm_revoke') return '撤销管理权限';
  if (type === 'admin_rotate') return action === 'remove' ? '卸任管理' : '担任管理';
  return '';
}

// 只写陶片记录，不触发实际处置。用于把既有入口（工单批准、批量操作、作弊判定等）登记进陶片。
// items: [{ uid, label }] 或 uid 数组。
export function recordShard(input = {}) {
  const type = String(input.type || '');
  if (!SHARD_TYPES[type]) throw new ValueError('陶片类型不正确');
  const action = normalizeAction(type, input.action, true);
  const reason = validateReason(input.reason);
  const title = String(input.title ?? '').trim().slice(0, 80);
  const days = Math.max(0, Math.min(3650, intOr(input.days, 0)));
  const byUid = intOr(input.byUid, 0);
  const items = [];
  for (const it of Array.isArray(input.items) ? input.items : []) {
    const uid = intOr(it?.uid ?? it, 0);
    if (uid > 0 && !items.some(x => x.uid === uid)) items.push({ uid, label: String(it?.label ?? '').slice(0, 200) });
  }
  if (!items.length) throw new ValueError('陶片至少需要一名当事人');
  const info = db.prepare(`INSERT INTO shards(type,action,title,reason,days,by_uid,created_at)
    VALUES(?,?,?,?,?,?,?)`).run(type, action, title, reason, days, byUid, nowStr());
  const shardId = Number(info.lastInsertRowid);
  const ins = db.prepare('INSERT OR IGNORE INTO shard_items(shard_id,uid,label,created_at) VALUES(?,?,?,?)');
  for (const it of items) ins.run(shardId, it.uid, it.label, nowStr());
  return shardId;
}

function applyAction(type, action, u, { days, reason, actorUid, bits }) {
  const uid = u.uid;
  if (type === 'ban') {
    banUser(actorUid, uid, action === 'add', reason);
  } else if (type === 'mute') {
    if (action === 'add') muteUser(actorUid, uid, days, reason, days === 0);
    else muteUser(actorUid, uid, 0, reason);
  } else if (type === 'brown') {
    setBrown(actorUid, uid, action === 'add', reason);
  } else if (type === 'perm_add' || type === 'perm_revoke' || type === 'admin_rotate') {
    const cur = permMask(u);
    const next = (type === 'perm_revoke' || (type === 'admin_rotate' && action === 'remove'))
      ? (cur & ~bits)
      : (cur | bits);
    const [ok, msg] = setPermMask(uid, next, actorUid);
    if (!ok) throw new ValueError(msg);
  }
}

// 管理端发布陶片：校验原因 / 当事人 / 权限，事务内写陶片并对每个当事人执行联动处置。
export function issueShard(actorUid, input = {}) {
  const type = String(input.type || '');
  if (!SHARD_TYPES[type]) throw new ValueError('请选择陶片类型');
  const reason = validateReason(input.reason);
  const action = normalizeAction(type, input.action, false);
  const title = String(input.title ?? '').trim().slice(0, 80);
  const muteDays = Math.max(0, Math.min(3650, intOr(input.days, 7)));
  const days = type === 'mute' && action === 'add' ? muteDays : 0;
  const uids = normalizeUids(input.uids);
  if (!uids.length) throw new ValueError('请至少填写一个有效 UID');

  const actor = userRow(actorUid);
  if (!actor) throw new ValueError('操作者账号不存在');
  if (ADMIN_SHARD_TYPES.has(type)) {
    if (!isSuperUser(actor) && !hasPerm(actor, 'grant')) {
      throw new ValueError('只有拥有「分配权限」的管理员可以设置或撤销管理权限');
    }
  } else if (!hasPerm(actor, 'ticket')) {
    throw new ValueError('只有拥有「工单 & 用户管理」权限的管理员可以执行封禁 / 禁言 / 棕名');
  }

  let bits = ADMIN_SHARD_TYPES.has(type) ? permissionBits(input) : DEFAULT_ADMIN_MASK;
  // 非超管不能通过陶片添加/撤销超管专属位；setPermMask 本身也会保留这些位，这里同步过滤掉，避免陶片文案误导。
  if (!isSuperUser(actor)) bits &= ~SUPER_ONLY_MASK;
  if (ADMIN_SHARD_TYPES.has(type) && !bits) throw new ValueError('请至少选择一项权限');

  const users = [];
  for (const uid of uids) {
    if (uid === 1) throw new ValueError('超级管理员 UID 1 不能被放进陶片处置');
    const u = userRow(uid);
    if (!u) throw new ValueError(`UID ${uid} 不存在`);
    const [ok, msg] = manageGuard(actorUid, uid, '该用户');
    if (!ok) throw new ValueError(msg);
    users.push(u);
  }

  let itemLabel = '';
  if (type === 'perm_add' || type === 'perm_revoke' || type === 'admin_rotate') {
    const names = permNamesCN(bits) || permNamesCN(DEFAULT_ADMIN_MASK);
    if (type === 'perm_add') itemLabel = `添加：${names}`;
    else if (type === 'perm_revoke') itemLabel = `撤销：${names}`;
    else itemLabel = action === 'remove' ? `卸任并撤销：${names}` : `担任并添加：${names}`;
  }

  let shardId = 0;
  db.transaction(() => {
    shardId = recordShard({
      type, action, title, reason, days, byUid: actorUid,
      items: users.map(u => ({ uid: u.uid, label: itemLabel || defaultItemLabel(type, action, days) })),
    });
    for (const u of users) applyAction(type, action, u, { days, reason, actorUid, bits });
  })();
  return getShard(shardId);
}

// 记录一次权限变更（不执行变更）：自动判断添加权限 / 撤销权限 / 管理轮换。
export function recordPermChange({ actorUid, targetUid, beforeMask, afterMask, reason, title = '' }) {
  const before = Number(beforeMask) || 0;
  const after = Number(afterMask) || 0;
  const added = after & ~before;
  const removed = before & ~after;
  if (!added && !removed) return 0;
  const type = added && removed ? 'admin_rotate' : (added ? 'perm_add' : 'perm_revoke');
  const action = type === 'admin_rotate' ? 'rotate' : (type === 'perm_add' ? 'add' : 'remove');
  const parts = [];
  if (added) parts.push(`添加：${permNamesCN(added)}`);
  if (removed) parts.push(`撤销：${permNamesCN(removed)}`);
  return recordShard({
    type, action, title, reason, byUid: actorUid,
    items: [{ uid: targetUid, label: parts.join('；') }],
  });
}

// 修改用户权限并强制记录陶片。权限没有变化时返回 null，不要求填写原因。
export function changeUserPerms(actorUid, targetUid, newMask, reason = '', opts = {}) {
  const actor = userRow(actorUid);
  if (!actor) throw new ValueError('操作者账号不存在');
  const target = userRow(targetUid);
  if (!target) throw new ValueError('用户不存在');
  const before = permMask(target);
  let after = Number(newMask) & ALL_PERM_MASK;
  if (!isSuperUser(actor)) after = (after & ~SUPER_ONLY_MASK) | (before & SUPER_ONLY_MASK);
  if (after === before) return null;
  const text = validateReason(reason);
  let shardId = 0;
  db.transaction(() => {
    const [ok, msg] = setPermMask(target.uid, after, actor.uid);
    if (!ok) throw new ValueError(msg);
    shardId = recordPermChange({
      actorUid: actor.uid, targetUid: target.uid,
      beforeMask: before, afterMask: after, reason: text, title: opts.title || '',
    });
  })();
  return getShard(shardId);
}

const ITEM_SELECT = `SELECT si.label AS item_label,
    u.uid, u.username, u.nickname, u.avatar, u.is_banned, u.is_muted, u.is_cheater,
    u.perm_mask, u.is_admin, u.is_senior, u.guzhi, u.hide_purple, u.tag, u.mute_until
  FROM shard_items si JOIN users u ON u.uid = si.uid
  WHERE si.shard_id = ? ORDER BY si.id`;

function decorateItem(r) {
  return {
    uid: r.uid,
    username: r.username,
    nickname: r.nickname || r.username,
    avatar: r.avatar || '',
    label: r.item_label || '',
    name_class: userNameClass(r),
    level: userLevel(r),
    is_banned: !!r.is_banned,
    is_muted: !!r.is_muted,
    is_brown: !!Number(r.is_cheater || 0),
    mute_until: r.mute_until || '',
  };
}

export function getShard(id) {
  const s = db.prepare('SELECT * FROM shards WHERE id=?').get(intOr(id, 0));
  if (!s) return null;
  const items = db.prepare(ITEM_SELECT).all(s.id).map(decorateItem);
  let by = null;
  if (s.by_uid) {
    const b = db.prepare('SELECT uid,username,nickname,avatar FROM users WHERE uid=?').get(s.by_uid);
    if (b) by = { uid: b.uid, username: b.username, nickname: b.nickname || b.username, avatar: b.avatar || '' };
  }
  return { ...s, type_label: SHARD_TYPES[s.type]?.label || s.type, items, by };
}

export function listShards({ type = '', page = 1, size = 20 } = {}) {
  const p = Math.max(1, intOr(page, 1));
  const ps = Math.min(50, Math.max(1, intOr(size, 20)));
  const validType = SHARD_TYPES[type] ? type : '';
  const where = validType ? 'WHERE type=?' : '';
  const args = validType ? [validType] : [];
  const total = db.prepare(`SELECT COUNT(*) AS n FROM shards ${where}`).get(...args).n;
  const ids = db.prepare(`SELECT id FROM shards ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...args, ps, (p - 1) * ps)
    .map(r => r.id);
  const rows = ids.map(getShard).filter(Boolean);
  const counts = Object.fromEntries(SHARD_TYPE_KEYS.map(k => [k, 0]));
  for (const r of db.prepare('SELECT type, COUNT(*) AS n FROM shards GROUP BY type').all()) {
    if (r.type in counts) counts[r.type] = r.n;
  }
  return { total, page: p, size: ps, rows, counts };
}
