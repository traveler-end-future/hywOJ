// 工单类型与状态的中文呈现（兼容 Python 版本留下的 kind/status 取值）。
export const TICKET_KINDS = [
  ['other', '其他'],
  ['feedback', '问题反馈'],
  ['permission', '权限变更'],
  ['perm', '权限申请'],
  ['problem', '题目完善'],
  ['publish', '申请进入主题库'],
  ['contest', '比赛相关'],
  ['article', '专栏/题解审核'],
  ['deactivate', '申请注销'],
  ['consult', '咨询'],
  ['tag', '申请标签'],
];

// 已下线的历史工单类型仅保留展示文案，不再出现在新建工单选项中。
export const LEGACY_TICKET_KINDS = [
  ['solution', '题解（已下线）'],
  ['mute', '自请禁言（已下线）'],
];

export const PERMISSION_LABELS = {
  superadmin: '超级管理员', problem: '题目管理', contest: '比赛管理', discuss: '讨论管理',
  ticket: '工单&用户管理', solution: '题解审核', rejudge: '重测管理', submit: '提交管理',
  backup: '备份权限', grant: '分配权限', senior: '高级管理', paint: '绘版管理', docs: '文档管理',
  mute: '自请禁言',
};

export function permissionLabel(key) {
  return PERMISSION_LABELS[key] || key || '';
}

const KIND_MAP = new Map([...TICKET_KINDS, ...LEGACY_TICKET_KINDS]);

export function ticketKindLabel(kind) {
  const k = String(kind || '').trim();
  return KIND_MAP.get(k) || k || '其他';
}

// 状态配色：待处理黄、处理中蓝、已完成绿、已驳回红、已关闭灰（v2 语义）
export const TICKET_STATUS = {
  open: { label: '待处理', cls: 'orange', closed: false },
  processing: { label: '处理中', cls: 'blue', closed: false },
  done: { label: '已完成', cls: 'green', closed: true },
  rejected: { label: '已驳回', cls: 'red', closed: true },
  closed: { label: '已关闭', cls: 'grey', closed: true },
};

export function ticketStatusInfo(status) {
  return TICKET_STATUS[String(status || '').trim()] || { label: status || '未知状态', cls: 'grey', closed: true };
}

export function isTicketClosed(status) {
  return ticketStatusInfo(status).closed;
}

// 工单可见性域（与题目/比赛/题单/文章一致）：审核类、权限变更等敏感工单为私有域。
export function ticketDomainLabel(domain) {
  const d = String(domain || '').trim();
  return d === 'public' ? '公开' : d === 'link' ? '仅链接' : '私有';
}

export function ticketDomainClass(domain) {
  const d = String(domain || '').trim();
  return d === 'public' ? 'green' : d === 'link' ? 'orange' : 'grey';
}

// 「申请进入主题库」工单关联的题目编号列表：优先 problem_ids（多题），兼容旧的 problem_id。
export function ticketProblemIds(t) {
  if (!t) return [];
  const parts = Array.isArray(t.problem_ids) ? t.problem_ids : String(t.problem_ids || '').split(/[\s,，;；]+/);
  const out = [];
  for (const part of parts) {
    const n = parseInt(String(part).replace(/^#/, ''), 10);
    if (Number.isFinite(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  if (!out.length) {
    const single = parseInt(t.problem_id, 10);
    if (Number.isFinite(single) && single > 0) out.push(single);
  }
  return out;
}
