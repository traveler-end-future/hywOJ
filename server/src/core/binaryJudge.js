// 题目的「二分评测」配置与纯决策编排。
//
// 背景：评测机少时，大量测试点在超时边缘或明显超时会浪费评测资源。
// 做法不是让 AI 猜复杂度，而是对按数据规模（输入字节数）排序的测试点做二分实测：
//   - 取当前区间的中间量级测试点作为「锚点」实跑；
//   - 若锚点超时且实测耗时 ≥ 阈值 × 自身时限（“超得离谱”），则比它数据更大、
//     且时限不高于它的测试点直接外推判 TLE（不实际运行）；
//   - 否则继续对更大的一半做二分探测；
//   - 没有被外推的测试点最后全部实跑，保证正确性下限。
// 这只是减负启发式，不替代实测：外推点会标注 inferred 并允许完整重测复核。
import { intOr, ValueError } from '../util.js';

export const BINARY_THRESHOLD_MIN = 2;
export const BINARY_THRESHOLD_MAX = 10;
export const BINARY_THRESHOLD_DEFAULT = 3;

export function normalizeBinaryThreshold(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < BINARY_THRESHOLD_MIN || n > BINARY_THRESHOLD_MAX) return null;
  return Math.round(n * 100) / 100;
}

// 从数据库 problems 行读取二分评测配置（旧数据/缺省字段回退到关闭与默认阈值）。
export function binaryConfigFromRow(row) {
  const enabled = !!intOr(row && row.binary_judge);
  const raw = row ? Number(row.binary_threshold) : NaN;
  let threshold = BINARY_THRESHOLD_DEFAULT;
  if (Number.isFinite(raw)) threshold = Math.min(BINARY_THRESHOLD_MAX, Math.max(BINARY_THRESHOLD_MIN, Math.round(raw * 100) / 100));
  return { enabled, threshold };
}

// 计算题目保存后的二分评测配置并校验：
// 只有启用时才能调整阈值；阈值限制在 2× ~ 10×（上限 10×）。
// patch 中未出现的字段保持当前值。
export function resolveBinarySettings(current, patch = {}) {
  const cur = binaryConfigFromRow(current || {});
  const hasEnabled = Object.prototype.hasOwnProperty.call(patch || {}, 'binary_judge') && patch.binary_judge !== undefined;
  const hasThreshold = Object.prototype.hasOwnProperty.call(patch || {}, 'binary_threshold')
    && patch.binary_threshold !== undefined && patch.binary_threshold !== null && patch.binary_threshold !== '';
  const enabled = hasEnabled ? !!patch.binary_judge : cur.enabled;
  let threshold = cur.threshold;
  if (hasThreshold) {
    const parsed = normalizeBinaryThreshold(patch.binary_threshold);
    if (parsed === null) {
      throw new ValueError(`二分评测外推阈值需在 ${BINARY_THRESHOLD_MIN}× ~ ${BINARY_THRESHOLD_MAX}× 之间（上限 ${BINARY_THRESHOLD_MAX}×）`);
    }
    if (!enabled) throw new ValueError('请先启用二分评测，再调整外推阈值');
    threshold = parsed;
  }
  if (hasEnabled && !enabled) {
    // 关闭时保留上次阈值，重新启用时无需重填；若同一次请求既关闭又改阈值则拒绝。
    if (hasThreshold) throw new ValueError('关闭二分评测时不能调整外推阈值');
    return { enabled: false, threshold };
  }
  return { enabled, threshold };
}

// 测试点输入规模：用输入文本的 UTF-8 字节数作为“数据量级”的客观代理（无需人工标注）。
// 惰性测试点对象会提供 inputBytes（stat 大小），避免为了量大小读入整个输入文件撑爆内存。
export function caseInputSize(c) {
  if (c && Number.isFinite(c.inputBytes) && c.inputBytes >= 0) return c.inputBytes;
  return Buffer.byteLength(String((c && c[0]) ?? ''), 'utf8');
}

// 锚点是否“超时且超得离谱”：只有 TLE 且实测耗时达到时限的 threshold 倍才允许外推。
export function isFarTimeout(result, limitMs, threshold) {
  if (!result || result.status !== 'TLE') return false;
  const tl = Math.max(1, intOr(limitMs, 1000));
  const t = Number(result.runtime) || 0;
  return t >= tl * threshold;
}

// 纯决策编排（不依赖数据库/沙箱）：runProbe(index) 返回该测试点的评测结果。
// 返回 { sizes, probes:[{index,result}], farAnchors:[...], inferred:[{index, anchor}] }。
// 注意：只做探测决策；未探测、未外推的测试点由调用方全部实跑。
export async function runBinaryProbePlan(cases, threshold, runProbe, { isCancelled } = {}) {
  const out = { sizes: [], probes: [], farAnchors: [], inferred: [] };
  if (!Array.isArray(cases) || cases.length < 2 || typeof runProbe !== 'function') return out;
  // 构造 sizes 时保留原始下标（cases 为测试点元组数组）。
  const sizes = cases.map(caseInputSize);
  out.sizes = sizes;
  const minSize = Math.min(...sizes);
  const maxSize = Math.max(...sizes);
  if (maxSize <= minSize) return out;
  const order = cases.map((_, i) => i).sort((a, b) => sizes[a] - sizes[b] || a - b);
  const probed = new Set();
  let lo = 0, hi = order.length;
  let cancelled = false;
  while (lo < hi) {
    if (isCancelled && isCancelled()) { cancelled = true; break; }
    const midRaw = Math.floor((lo + hi) / 2);
    let mid = midRaw;
    let ci = order[mid];
    // 中值落在最大输入规模组：向左找严格更小量级的锚点（例如只有两个测试点时取较小者）；
    // 区间内全是最大规模则结束，因为没有严格更大的测试点可外推。
    if (sizes[ci] >= maxSize) {
      let j = mid;
      while (j > lo && sizes[order[j]] >= maxSize) j--;
      if (sizes[order[j]] >= maxSize) break;
      mid = j; ci = order[mid];
    }
    if (probed.has(ci)) break;
    const res = await runProbe(ci);
    if (!res) { cancelled = true; break; } // 取消/沙箱异常中止，探测结束
    probed.add(ci);
    out.probes.push({ index: ci, result: res });
    const tl = intOr(cases[ci] && cases[ci][2], 1000);
    if (isFarTimeout(res, tl, threshold)) {
      out.farAnchors.push({
        index: ci, case: ci + 1, size: sizes[ci], limit_ms: tl,
        runtime: Number(res.runtime) || 0,
      });
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  if (!cancelled && out.farAnchors.length) {
    for (let i = 0; i < cases.length; i++) {
      if (probed.has(i)) continue;
      const tl = intOr(cases[i] && cases[i][2], 1000);
      // 只外推：输入严格更大，且自身时限不高于锚点时限（否则锚点阈值不能代表它）。
      const anchor = out.farAnchors.find(a => sizes[i] > a.size && tl <= a.limit_ms);
      if (anchor) out.inferred.push({ index: i, anchor });
    }
  }
  return out;
}
