// 工单可见性域：与题目/比赛/题单/文章一致使用 public / link / private 三域。
// 审核类（专栏/题解审核、申请进入主题库、比赛公开审核、题目完善）以及
// 权限变更/申请、标签、禁言、注销等敏感工单强制为私有域，不随请求参数改变；
// 其余普通工单（其他/反馈/咨询）默认公开，可按需指定 link / private。
export const TICKET_DOMAINS = ['public', 'link', 'private'];

export const TICKET_PRIVATE_KINDS = new Set([
  'permission', 'perm',
  'article', 'article_audit', 'publish', 'contest',
  'problem', 'problem_improve',
  'tag', 'mute', 'deactivate', 'mothers',
]);

export function normalizeTicketDomain(domain, fallback = 'public') {
  const d = String(domain || '').trim();
  return TICKET_DOMAINS.includes(d) ? d : fallback;
}

export function ticketDomainForKind(kind, requested = '') {
  const k = String(kind || '').trim();
  if (TICKET_PRIVATE_KINDS.has(k)) return 'private';
  return normalizeTicketDomain(requested, 'public');
}
