// 解析测试点编号范围输入，例如 "1-10, 15, 20-30"。
// 兼容中文逗号/顿号/分号与空白分隔，兼容 ~ / ～ / — / – / － 作为范围连接符；
// 返回升序去重的 1 起编号数组。无法解析、范围倒置、超过单次上限时抛出带中文说明的 Error。
export function parseCaseRangeText(text, { limit = 2000, unit = '测试点' } = {}) {
  const src = String(text ?? '')
    .replace(/[，、；;]/g, ',')
    .replace(/[~～—–－]/g, '-')
    .trim();
  if (!src) return [];
  const parts = src.split(/[\s,]+/).filter(Boolean);
  const nums = new Set();
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) throw new Error(`无法识别的编号范围「${part}」，示例：1-10, 15, 20-30`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) throw new Error(`编号「${part}」过大`);
    if (a < 1 || b < 1) throw new Error('编号从 1 开始');
    if (a > b) throw new Error(`范围「${part}」起点大于终点`);
    if (b - a + 1 > limit) throw new Error(`单次最多选择 ${limit} 个${unit}`);
    for (let n = a; n <= b; n++) {
      nums.add(n);
      if (nums.size > limit) throw new Error(`单次最多选择 ${limit} 个${unit}`);
    }
  }
  return [...nums].sort((x, y) => x - y);
}
