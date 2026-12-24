// 专栏 / 题解共享的分类与可见性文案（与后端 core/content.js 保持一致）。
export const ARTICLE_CATS = [
  ['personal', '个人记录'],
  ['solution', '题解'],
  ['algorithm', '算法·理论'],
  ['engineering', '科技·工程'],
  ['travel', '游记'],
  ['other', '其他'],
];
export const ARTICLE_CAT_LABEL = Object.fromEntries(ARTICLE_CATS);
export const ARTICLE_DOMAINS = [
  ['public', '公开（可被推荐展示）'],
  ['link', '仅链接公开（不出现在专栏列表）'],
  ['private', '隐藏（仅自己与管理员可见）'],
];
export const ARTICLE_DOMAIN_LABEL = Object.fromEntries(ARTICLE_DOMAINS);
export const AUDIT_LABELS = {
  '': '未审核',
  pending: '审核中',
  approved: '已通过',
  rejected: '已驳回',
};
