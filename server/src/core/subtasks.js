// 子任务（subtask）配置与评测调度纯逻辑。
// 不依赖数据库/沙箱，供主站 runner、远程评测节点与测试共用。
//
// 数据模型：
//   - 每个正式测试点可带一个子任务编号（testcases.json 的 subtask 字段）；
//   - 题目 config.json 的 subtasks 保存子任务级配置：[{ id, bundled, depends_on }]；
//   - 捆绑（bundled）：子任务内按测试点序号依次实跑，遇到第一个非 AC 后跳过剩余测试点；
//   - 依赖（depends_on）：所依赖的子任务全部通过（该子任务内每个测试点均 AC）才评测本子任务，
//     否则整个子任务跳过；
//   - 未归入任何子任务的测试点不受影响，按原有方式并行评测。
import { intOr, ValueError } from '../util.js';

// 子任务编号只允许纯数字（正整数，最多 16 位，不允许前导零）。
export const SUBTASK_ID_RE = /^[1-9]\d{0,15}$/;
export const DEFAULT_CASE_MEM = 256 * 1024 * 1024;

export function isValidSubtaskId(id) {
  return SUBTASK_ID_RE.test(String(id ?? ''));
}

// 服务端写入时调用：空字符串表示清除，否则必须是合法编号，非法抛 ValueError。
export function parseSubtaskId(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (!isValidSubtaskId(s)) throw new ValueError('子任务编号只能使用数字编号（正整数，最多 16 位，不能以 0 开头）');
  return s;
}

// 测试点元组第 6 项（cases[i][5]）读取子任务编号；兼容字符串或 { subtask } 对象。
function rawCaseSubtask(c) {
  const raw = Array.isArray(c) && c.length > 5 ? c[5] : '';
  return raw && typeof raw === 'object' ? raw.subtask : raw;
}

export function caseSubtaskId(c) {
  const s = String(rawCaseSubtask(c) ?? '').trim();
  return isValidSubtaskId(s) ? s : '';
}

// 去重并按出现顺序收集合法子任务编号。
export function collectSubtaskIds(list = []) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const s = String(raw ?? '').trim();
    if (isValidSubtaskId(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

// 读取时宽松归一化：只保留存在于 existingIds 的子任务配置与依赖，非法/失效项静默丢弃。
export function normalizeSubtaskDefs(defs, existingIds = []) {
  const ids = collectSubtaskIds(existingIds);
  const idSet = new Set(ids);
  const rawMap = new Map();
  for (const item of Array.isArray(defs) ? defs : []) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id ?? '').trim();
    if (!idSet.has(id) || rawMap.has(id)) continue;
    rawMap.set(id, item);
  }
  return ids.map(id => {
    const item = rawMap.get(id) || {};
    const deps = [];
    for (const raw of Array.isArray(item.depends_on) ? item.depends_on : []) {
      const d = String(raw ?? '').trim();
      if (d !== id && idSet.has(d) && !deps.includes(d)) deps.push(d);
    }
    return { id, bundled: !!item.bundled, depends_on: deps };
  });
}

// 保存时严格校验（不存在的子任务、非法依赖、自依赖、循环依赖都会抛 ValueError）。
export function sanitizeSubtaskConfig(list, existingIds = []) {
  const ids = collectSubtaskIds(existingIds);
  const idSet = new Set(ids);
  if (list !== undefined && list !== null && !Array.isArray(list)) throw new ValueError('子任务配置格式错误');
  const byId = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') throw new ValueError('子任务配置格式错误');
    const id = String(item.id ?? '').trim();
    if (!isValidSubtaskId(id)) throw new ValueError('子任务编号只能使用数字编号（正整数，最多 16 位，不能以 0 开头）');
    if (!idSet.has(id)) throw new ValueError(`子任务 ${id} 没有对应的正式测试点`);
    if (byId.has(id)) throw new ValueError(`子任务 ${id} 重复配置`);
    if (item.depends_on !== undefined && item.depends_on !== null && !Array.isArray(item.depends_on)) {
      throw new ValueError(`子任务 ${id} 的依赖配置格式错误`);
    }
    const deps = [];
    for (const raw of Array.isArray(item.depends_on) ? item.depends_on : []) {
      const d = String(raw ?? '').trim();
      if (!idSet.has(d)) throw new ValueError(`子任务 ${id} 依赖了不存在的子任务 ${d}`);
      if (d === id) throw new ValueError(`子任务 ${id} 不能依赖自身`);
      if (!deps.includes(d)) deps.push(d);
    }
    byId.set(id, { bundled: !!item.bundled, depends_on: deps });
  }
  const out = ids.map(id => ({
    id,
    bundled: !!(byId.get(id) && byId.get(id).bundled),
    depends_on: (byId.get(id) && byId.get(id).depends_on) || [],
  }));
  // 环检测（Kahn）：依赖边 dep -> id
  const indeg = new Map(out.map(d => [d.id, 0]));
  const next = new Map(out.map(d => [d.id, []]));
  for (const d of out) {
    for (const dep of d.depends_on) {
      next.get(dep).push(d.id);
      indeg.set(d.id, indeg.get(d.id) + 1);
    }
  }
  const queue = out.filter(d => indeg.get(d.id) === 0).map(d => d.id);
  let seen = 0;
  while (queue.length) {
    const cur = queue.shift();
    seen++;
    for (const nxt of next.get(cur) || []) {
      indeg.set(nxt, indeg.get(nxt) - 1);
      if (indeg.get(nxt) === 0) queue.push(nxt);
    }
  }
  if (seen !== out.length) throw new ValueError('子任务依赖不能形成环');
  return out;
}

// 根据测试点元组（第 6 项为子任务编号）与题目子任务配置生成评测计划。
// groups 按子任务在测试点列表中首次出现的顺序排列；normalIndices 为未归入子任务的测试点下标。
export function buildSubtaskPlan(cases, defs) {
  const list = Array.isArray(cases) ? cases : [];
  const order = [];
  const indexMap = new Map();
  const normalIndices = [];
  list.forEach((c, i) => {
    const id = caseSubtaskId(c);
    if (!id) { normalIndices.push(i); return; }
    if (!indexMap.has(id)) { indexMap.set(id, []); order.push(id); }
    indexMap.get(id).push(i);
  });
  const normalized = normalizeSubtaskDefs(defs, order);
  const groups = normalized.map(d => ({
    id: d.id, bundled: d.bundled, depends_on: d.depends_on, indices: indexMap.get(d.id) || [],
  }));
  return { active: groups.length > 0, groups, normalIndices };
}

function skipCase(cases, i, subtask, reason) {
  const c = Array.isArray(cases[i]) ? cases[i] : [];
  return {
    case: i + 1, status: 'SKIP', score: 0, runtime: 0, memory: 0,
    limit_ms: intOr(c[2], 1000), limit_mem: intOr(c[3], DEFAULT_CASE_MEM),
    subtask, skipped: true, detail: reason,
  };
}

// 按子任务规则调度评测：runCase(i) 返回该测试点的评测结果对象（取消/中止时可返回 null）。
// 返回 { results, subtasks, plan }：
//   - results[i] 为各测试点结果（未运行的被跳过点标记 status='SKIP'）；
//   - subtasks 为各子任务汇总（是否通过、跳过的点数、失败的点号）。
export async function runWithSubtasks(cases, defs, runCase, { workers = 1, isAborted = () => false, onResult = null } = {}) {
  const plan = buildSubtaskPlan(cases, defs);
  const n = Array.isArray(cases) ? cases.length : 0;
  const results = new Array(n);
  // 单个测试点结果产生时立即写入并通知调用方（主站据此实时更新评测进度）。
  const setResult = (i, r) => {
    if (!r || results[i]) return;
    results[i] = r;
    try { if (typeof onResult === 'function') onResult(i, r); } catch { /* ignore */ }
  };
  const workersN = Math.max(1, Math.min(intOr(workers, 1) || 1, n || 1));
  // 共享的并发信号量：所有实际运行的测试点（未分组点与子任务点）合计不超过 workersN。
  let activeCount = 0;
  const waiters = [];
  const acquire = () => new Promise(resolve => {
    if (activeCount < workersN) { activeCount++; resolve(); return; }
    waiters.push(resolve);
  });
  const release = () => {
    activeCount = Math.max(0, activeCount - 1);
    const next = waiters.shift();
    if (next) { activeCount++; next(); }
  };
  const runOne = async i => {
    if (isAborted()) return null;
    await acquire();
    try {
      if (isAborted()) return null;
      if (results[i]) return results[i];
      const r = await runCase(i);
      if (r) setResult(i, r);
      return r || null;
    } finally {
      release();
    }
  };

  // 未分组的测试点立即开始（与子任务共用并发额度）。
  const normalTasks = plan.normalIndices.map(i => runOne(i));
  const subDone = new Map();
  const remaining = new Set(plan.groups.map((_, gi) => gi));

  while (remaining.size && !isAborted()) {
    const ready = [...remaining].filter(gi => plan.groups[gi].depends_on.every(d => subDone.has(d)));
    if (!ready.length) {
      // 防御：配置损坏出现环时，把剩余子任务整体跳过，避免死循环。
      for (const gi of [...remaining]) {
        const g = plan.groups[gi];
        for (const i of g.indices) {
          if (!results[i]) setResult(i, skipCase(cases, i, g.id, `子任务 #${g.id} 存在无法满足的循环依赖，已跳过`));
        }
        subDone.set(g.id, false);
        remaining.delete(gi);
      }
      break;
    }
    await Promise.all(ready.map(async gi => {
      const g = plan.groups[gi];
      const unmet = g.depends_on.filter(d => !subDone.get(d));
      if (unmet.length) {
        for (const i of g.indices) {
          if (!results[i]) {
            setResult(i, skipCase(cases, i, g.id, `依赖子任务 ${unmet.map(x => '#' + x).join('、')} 未通过，跳过该子任务`));
          }
        }
        subDone.set(g.id, false);
        return;
      }
      let passed = true;
      if (g.bundled) {
        // 捆绑子任务：按测试点序号串行执行，遇到第一个非 AC 即跳过剩余测试点。
        let failedCase = null;
        for (const i of g.indices) {
          if (isAborted()) { passed = false; break; }
          if (failedCase !== null) {
            setResult(i, skipCase(cases, i, g.id, `捆绑子任务 #${g.id} 中测试点 ${failedCase} 未通过，跳过后续测试点`));
            continue;
          }
          const r = await runOne(i);
          if (!r) { passed = false; break; }
          if (r.status !== 'AC') { passed = false; failedCase = r.case || i + 1; }
        }
      } else {
        await Promise.all(g.indices.map(async i => {
          if (isAborted()) { passed = false; return; }
          const r = await runOne(i);
          if (!r) { passed = false; return; }
          if (r.status !== 'AC') passed = false;
        }));
      }
      subDone.set(g.id, !isAborted() && passed);
    }));
    for (const gi of ready) remaining.delete(gi);
  }

  await Promise.all(normalTasks);

  // 为属于子任务的结果补上 subtask 字段，并汇总各子任务状态。
  const subtasks = plan.groups.map(g => {
    for (const i of g.indices) {
      const r = results[i];
      if (r && r.subtask === undefined) r.subtask = g.id;
    }
    const rs = g.indices.map(i => results[i]).filter(Boolean);
    const skipped = rs.filter(r => r.status === 'SKIP').length;
    const passed = rs.length === g.indices.length && rs.every(r => r.status === 'AC');
    const failed = rs.filter(r => r.status !== 'AC' && r.status !== 'SKIP').map(r => r.case);
    // 子任务得分与满分均按测试点分值总和计算（不是按点数平均）。
    const score = rs.reduce((s, r) => s + (r.status === 'AC' || r.status === 'PC' ? (Number(r.score) || 0) : 0), 0);
    const maxScore = g.indices.reduce((s, i) => s + Math.max(0, intOr(Array.isArray(cases[i]) ? cases[i][4] : 0, 0)), 0);
    return {
      id: g.id, bundled: g.bundled, depends_on: g.depends_on,
      cases: g.indices.map(i => i + 1), passed, skipped, failed, score, max_score: maxScore,
    };
  });
  return { results, subtasks, plan };
}
