// 2^n bitmask permission system: each permission occupies one binary bit.
// bit0 (2^0=1) is the superadmin flag: setting it implicitly grants every
// admin permission, so no other bits are needed. perm_mask is the only
// source of truth; legacy perm_* columns remain as compatibility mirrors.
export const SUPERADMIN_BIT = 1 << 0;

export const PERMISSIONS = [
  { key: 'superadmin', bit: SUPERADMIN_BIT, name: '超级管理员', desc: '隐式拥有全部权限，可分配所有位（仅超管可授）' },
  { key: 'problem', bit: 1 << 1, name: '题目管理', desc: '建题、改题、删题、测试数据、题目域' },
  { key: 'contest', bit: 1 << 2, name: '比赛管理', desc: '创建/修改/删除比赛、比赛域与榜单控制' },
  { key: 'discuss', bit: 1 << 3, name: '讨论管理', desc: '站务公告、删帖、置顶与改版' },
  { key: 'ticket', bit: 1 << 4, name: '工单&用户管理', desc: '处理工单、封禁/解封、禁言、处罚' },
  { key: 'solution', bit: 1 << 5, name: '题解审核', desc: '审核专栏题解、通过或驳回' },
  { key: 'rejudge', bit: 1 << 6, name: '重测管理', desc: '单条/批量重测、暂停与强制停止评测' },
  { key: 'submit', bit: 1 << 7, name: '提交管理', desc: '删除提交记录与批量清理' },
  { key: 'backup', bit: 1 << 8, name: '备份权限', desc: '生成/下载全站数据快照' },
  { key: 'grant', bit: 1 << 9, name: '分配权限', desc: '给用户分配普通管理权限' },
  { key: 'senior', bit: 1 << 10, name: '高级管理', desc: '管理链加权、导入数据与彻底删号（仅超管可授）' },
  { key: 'paint', bit: 1 << 11, name: '绘版管理', desc: '冬日绘版开关、无冷却绘制、清零与 Access Key 管理' },
  { key: 'docs', bit: 1 << 12, name: '文档管理', desc: '编辑底栏静态页（帮助/协议/隐私）与本站公告' },
];

export const PERM_BITS = Object.fromEntries(PERMISSIONS.map(p => [p.key, p.bit]));
export const ALL_PERM_MASK = PERMISSIONS.reduce((m, p) => m | p.bit, 0); // 2^12 - 1 = 4095
// Grantable permissions: excludes the superadmin bit and the senior-admin bit
export const GRANTABLE_MASK = PERMISSIONS.filter(p => p.key !== 'senior' && p.key !== 'superadmin').reduce((m, p) => m | p.bit, 0);
// Bits that only a superadmin may grant or revoke
export const SUPER_ONLY_MASK = SUPERADMIN_BIT | PERM_BITS.backup | PERM_BITS.grant | PERM_BITS.senior;

// Migration only: old bit layout (bit0=problem ... bit9=senior), shifted one position right
export const LEGACY_BITS = {
  problem: 1 << 0, contest: 1 << 1, discuss: 1 << 2, ticket: 1 << 3,
  solution: 1 << 4, rejudge: 1 << 5, submit: 1 << 6, backup: 1 << 7,
  grant: 1 << 8, senior: 1 << 9,
};
export const LEGACY_ALL_MASK = Object.values(LEGACY_BITS).reduce((m, b) => m | b, 0); // 1023

export const LEGACY_COLUMNS = {
  problem: 'perm_problem', contest: 'perm_contest', discuss: 'perm_discuss',
  ticket: 'perm_ticket', solution: 'perm_solution', rejudge: 'perm_rejudge',
  submit: 'perm_submit', backup: 'perm_backup', grant: 'perm_grant',
};

export function isSuperUser(user) {
  if (!user) return false;
  // 仅 uid 1 或 perm_mask 中的超管位有效；旧 is_admin 标志只是镜像，不能再永久授予管理身份。
  if (Number(user.uid) === 1) return true;
  const saved = Number(user.perm_mask);
  return Number.isFinite(saved) && (saved & SUPERADMIN_BIT) !== 0;
}

// Fold legacy perm_* columns into the old bit layout (bit0=problem ...) for the one-time migration.
export function maskFromLegacyColumns(row, bits = PERM_BITS) {
  if (!row) return 0;
  let mask = 0;
  for (const [key, col] of Object.entries(LEGACY_COLUMNS)) {
    if (row[col] || (key === 'ticket' && row.perm_user)) mask |= bits[key];
  }
  if (row.is_senior) mask |= bits.senior;
  return mask;
}

export function maskFromLegacy(row) {
  if (!row) return 0;
  return maskFromLegacyColumns(row) & ALL_PERM_MASK;
}

export function effectiveMask(user) {
  if (!user) return 0;
  if (isSuperUser(user)) return ALL_PERM_MASK;
  const saved = Number(user.perm_mask);
  if (Number.isFinite(saved) && saved > 0) return saved & ALL_PERM_MASK;
  return maskFromLegacy(user);
}

export function hasBit(user, keyOrBit) {
  if (!user) return false;
  if (isSuperUser(user)) return true;
  const bit = typeof keyOrBit === 'number' ? keyOrBit : PERM_BITS[keyOrBit];
  if (!bit) return false;
  return (effectiveMask(user) & bit) !== 0;
}

export function popcount(mask) {
  let n = 0; let v = Number(mask) || 0;
  while (v) { v &= v - 1; n++; }
  return n;
}

export function permNames(mask) {
  return PERMISSIONS.filter(p => (Number(mask) & p.bit) !== 0).map(p => p.key);
}

export function permsObject(mask) {
  const m = Number(mask) || 0;
  return Object.fromEntries(PERMISSIONS.map(p => [p.key, (m & p.bit) !== 0]));
}

export function maskFromInput(input, current = 0) {
  if (input === undefined || input === null) return Number(current) || 0;
  if (typeof input === 'number' || /^\d+$/.test(String(input).trim())) {
    return (parseInt(input, 10) || 0) & ALL_PERM_MASK;
  }
  let mask = Number(current) || 0;
  for (const [key, bit] of Object.entries(PERM_BITS)) {
    if (input[key] === undefined) continue;
    if (input[key]) mask |= bit;
    else mask &= ~bit;
  }
  // Backward compatibility for legacy field names: perm_problem / perm_user ...
  for (const [key, col] of Object.entries(LEGACY_COLUMNS)) {
    if (input[col] === undefined) continue;
    if (input[col]) mask |= PERM_BITS[key];
    else mask &= ~PERM_BITS[key];
  }
  if (input.perm_user) mask |= PERM_BITS.ticket;
  return mask & ALL_PERM_MASK;
}
