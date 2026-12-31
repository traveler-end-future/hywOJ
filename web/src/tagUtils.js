// 题目标签分类与展示顺序：
// - 来源标签：颜色 #6A1B9A
// - 特殊标签：颜色 #FDD835（如 Special Judge / 交互题 / 通信题 / 模版题 等）
// - 其余：算法标签
// 顺序固定为 算法标签 → 来源标签 → 特殊标签（同类内保持原顺序）。
export const SOURCE_TAG_COLOR = '#6a1b9a';
export const SPECIAL_TAG_COLOR = '#fdd835';
export const SHOW_ALGO_TAGS_KEY = 'hywoj_show_algo_tags';

const KIND_ORDER = { algorithm: 0, source: 1, special: 2 };
const COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function tagKindByColor(color) {
  const c = String(color || '').trim().toLowerCase();
  if (c === SOURCE_TAG_COLOR) return 'source';
  if (c === SPECIAL_TAG_COLOR) return 'special';
  return 'algorithm';
}

// 将逗号分隔的标签串解析为 { name, color, kind } 列表，并按 算法→来源→特殊 排序。
export function parseProblemTags(tags, colorOf) {
  const resolve = typeof colorOf === 'function'
    ? colorOf
    : (name => (colorOf instanceof Map ? colorOf.get(name) : colorOf?.[name]));
  const seen = new Set();
  const out = [];
  String(tags || '').split(/[,，]/).map(s => s.trim()).filter(Boolean).forEach((name, index) => {
    if (seen.has(name)) return;
    seen.add(name);
    const raw = resolve ? resolve(name) : '';
    const color = COLOR_RE.test(String(raw || '')) ? String(raw) : '';
    out.push({ name, color, kind: tagKindByColor(color), index });
  });
  out.sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (a.index - b.index));
  return out.map(({ name, color, kind }) => ({ name, color, kind }));
}

export function selectVisibleProblemTags(tags, colorOf, { showAlgorithm = false, hideSourceForAlgorithm = false } = {}) {
  return parseProblemTags(tags, colorOf).filter(t => {
    if (t.kind === 'special') return true;
    if (t.kind === 'algorithm') return !!showAlgorithm;
    if (t.kind === 'source') return !(showAlgorithm && hideSourceForAlgorithm);
    return false;
  });
}

export function readShowAlgoTags() {
  try { return localStorage.getItem(SHOW_ALGO_TAGS_KEY) === '1'; } catch { return false; }
}

export function writeShowAlgoTags(value) {
  try { localStorage.setItem(SHOW_ALGO_TAGS_KEY, value ? '1' : '0'); } catch { /* ignore */ }
}
