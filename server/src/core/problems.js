import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { normalizeDifficulty, DIFFICULTY_SQL_CASE } from '../difficulty.js';
import { PROBLEMS_DIR, MB, CASE_MAX_FILE, CASE_MAX_TOTAL } from '../config.js';
import { nowStr, intOr, ValueError, humanSize } from '../util.js';
import { hasPerm, userRow, canManage, isSuperUser } from '../auth.js';
import { assertNoSensitive } from './sensitive.js';
import { contestHiddenProblemIds, contestProblemVisibleTo } from './contestHide.js';
import { resolveSourceTeam, canManageTeam } from './teamSource.js';
import { clearGenConfig, normalizeDataMode } from './generator.js';
import { resolveBinarySettings, binaryConfigFromRow } from './binaryJudge.js';
import {
  parseSubtaskId, sanitizeSubtaskConfig, normalizeSubtaskDefs, isValidSubtaskId,
} from './subtasks.js';

const ST_ORDER = [
  ['题目背景', 'background'], ['题目描述', 'description'], ['输入格式', 'input_desc'],
  ['输出格式', 'output_desc'], ['数据范围', 'data_range'], ['提示', 'hint'],
];

export function problemDir(pid) { return path.join(PROBLEMS_DIR, String(intOr(pid))); }

// 题目是否勾选了 Special Judge 标签（兼容 Special Judge / SpecialJudge / SPJ）。
export function isSpecialJudgeProblem(p) {
  const tags = typeof p === 'string' ? p : (p?.tags || '');
  return String(tags).split(/[,，]/).map(s => s.trim())
    .some(t => /^(?:special[\s_-]*judge|spj)$/i.test(t));
}

export const CHECKER_MAX_BYTES = 512 * 1024;
export function checkerPath(pid) { return path.join(problemDir(pid), 'checker.cpp'); }
export function checkerExists(pid) {
  try { return fs.statSync(checkerPath(pid)).isFile(); } catch { return false; }
}
export function readChecker(pid) {
  try { return fs.readFileSync(checkerPath(pid), 'utf8'); } catch { return ''; }
}
export function saveChecker(pid, source) {
  const s = String(source ?? '');
  if (!s.trim()) throw new ValueError('checker.cpp 源码不能为空');
  const size = Buffer.byteLength(s, 'utf8');
  if (size > CHECKER_MAX_BYTES) throw new ValueError('checker.cpp 过大（最多 512KB）');
  const file = checkerPath(pid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, s, 'utf8');
  return { size };
}
export function deleteChecker(pid) {
  try { fs.rmSync(checkerPath(pid), { force: true }); } catch { /* ignore */ }
  return true;
}

// 题目是否勾选了「通信题」标签（兼容 Communication）。
// 洛谷式通信题复用交互题机制：checker.cpp + interactive_lib.cpp（内置通信库，内部会 fork 子进程）。
export function isCommunicationTag(p) {
  const tags = typeof p === 'string' ? p : (p?.tags || '');
  return String(tags).split(/[,，]/).map(s => s.trim())
    .some(t => /^(?:通信题|communication|communication\s*problem)$/i.test(t));
}
// 题目是否勾选了「交互题」或「通信题」标签（兼容 Interactive / Communication）。
export function isInteractiveTag(p) {
  return isInteractiveTagOnly(p) || isCommunicationTag(p);
}
function isInteractiveTagOnly(p) {
  const tags = typeof p === 'string' ? p : (p?.tags || '');
  return String(tags).split(/[,，]/).map(s => s.trim())
    .some(t => /^(?:交互题|interactive)$/i.test(t));
}
// 交互题 / 通信题需要同时勾选对应标签与「Special Judge」标签。
export function isInteractiveProblem(p) {
  return isInteractiveTag(p) && isSpecialJudgeProblem(p);
}

export const INTERACTIVE_LIB_MAX_BYTES = 512 * 1024;
export function interactiveLibPath(pid) { return path.join(problemDir(pid), 'interactive_lib.cpp'); }
export function interactiveLibExists(pid) {
  try { return fs.statSync(interactiveLibPath(pid)).isFile(); } catch { return false; }
}
export function readInteractiveLib(pid) {
  try { return fs.readFileSync(interactiveLibPath(pid), 'utf8'); } catch { return ''; }
}
export function saveInteractiveLib(pid, source) {
  const s = String(source ?? '');
  if (!s.trim()) throw new ValueError('interactive_lib.cpp 源码不能为空');
  const size = Buffer.byteLength(s, 'utf8');
  if (size > INTERACTIVE_LIB_MAX_BYTES) throw new ValueError('interactive_lib.cpp 过大（最多 512KB）');
  const file = interactiveLibPath(pid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, s, 'utf8');
  return { size };
}
export function deleteInteractiveLib(pid) {
  try { fs.rmSync(interactiveLibPath(pid), { force: true }); } catch { /* ignore */ }
  return true;
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}

export function parseStatement(md) {
  const out = { background: '', description: '', input_desc: '', output_desc: '', data_range: '', hint: '' };
  const aliases = { '题目背景': 'background', '题目描述': 'description', '输入格式': 'input_desc', '输出格式': 'output_desc', '数据范围': 'data_range', '数据范围与提示': 'data_range', '说明/提示': 'data_range', '提示': 'hint' };
  const text = String(md || '').replace(/\r\n?/g, '\n');
  let curKey = null;
  let curLines = [];
  const looseLines = [];
  const flush = () => {
    if (!curKey) return;
    const val = curLines.join('\n').trim();
    // 同一分节出现多次时合并，避免后一段覆盖前一段。
    if (out[curKey]) out[curKey] = val ? `${out[curKey]}\n\n${val}` : out[curKey];
    else out[curKey] = val;
    curLines = [];
  };
  for (const line of text.split('\n')) {
    // 只有 1~2 级且标题文字恰好是已知分节名（题目背景/题目描述/输入格式等）才切分；
    // 题面正文中的 ### 子标题（如「### 术语」）、#### 标题和未知标题都原样保留为正文，不能再按 # 号一刀切。
    const m = /^#{1,2}(?!#)\s+(.+?)\s*$/.exec(line);
    const head = m ? m[1].replace(/\s+#+\s*$/, '').replace(/[:：]\s*$/, '').trim() : '';
    const key = head && Object.prototype.hasOwnProperty.call(aliases, head) ? aliases[head] : null;
    if (key) { flush(); curKey = key; continue; }
    if (curKey) curLines.push(line);
    else looseLines.push(line);
  }
  flush();
  // 首个已知分节之前的内容（含完全没有任何分节标题的纯文本题面）都归入「题目描述」，不丢内容。
  const loose = looseLines.join('\n').trim();
  if (loose) out.description = out.description ? `${loose}\n\n${out.description}`.trim() : loose;
  return out;
}

export function statementMarkdown(st) {
  const parts = [];
  for (const [heading, key] of ST_ORDER) {
    const val = String(st?.[key] || '').trim();
    if (!val && key !== 'description') continue;
    parts.push(`## ${heading}\n\n${val}`);
  }
  return parts.join('\n\n') + '\n';
}

export function readProblemText(pid) {
  const d = problemDir(pid);
  const metaFile = path.join(d, 'meta.json');
  if (!fs.existsSync(metaFile)) return null;
  const meta = readJson(metaFile, null);
  const config = readJson(path.join(d, 'config.json'), {});
  let statement = {};
  try { statement = parseStatement(fs.readFileSync(path.join(d, 'statement.md'), 'utf8')); } catch { /* ignore */ }
  if (!meta) return null;
  return { meta, statement, config };
}

export function loadCaseCfg(pid) {
  const p = path.join(problemDir(pid), 'testcases.json');
  const cfg = readJson(p, []);
  return { p, cfg: Array.isArray(cfg) ? cfg : [] };
}

export function saveCaseCfg(p, cfg) {
  cfg.forEach((t, i) => { t.seq = i; });
  writeJson(p, cfg);
}

// ---- 测试点分值 ----
// 默认每个正式测试点获得 floor(100/N) 分，余数 r 均摊到最后 r 个测试点（各 +1）；
// 样例点恒为 0 分且不计入 N。所有分值必须是非负整数，暂不支持自定义计分脚本。
export const DEFAULT_TOTAL_SCORE = 100;
export const MAX_CASE_SCORE = 100000;

export function defaultCaseScores(count) {
  const n = Math.max(0, intOr(count, 0));
  if (!n) return [];
  const base = Math.floor(DEFAULT_TOTAL_SCORE / n);
  const rest = DEFAULT_TOTAL_SCORE - base * n;
  const out = new Array(n).fill(base);
  for (let i = n - rest; i < n; i++) out[i] = base + 1;
  return out;
}

// 原始分值解析：null/undefined/'' 表示未设置；否则必须是非负整数（允许纯数字字符串）。
export function parseScoreValue(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  if (typeof v === 'boolean') throw new ValueError('测试点分值必须为非负整数');
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  if (!Number.isInteger(n) || n < 0 || n > MAX_CASE_SCORE) {
    throw new ValueError(`测试点分值必须为 0 ~ ${MAX_CASE_SCORE} 的整数`);
  }
  return n;
}

export function isValidScore(v) {
  return Number.isInteger(v) && v >= 0 && v <= MAX_CASE_SCORE;
}

export function defaultFormalSum(cfg) {
  return (Array.isArray(cfg) ? cfg : []).reduce((s, t) => (t && !t.is_sample ? s + (isValidScore(t.score) ? t.score : 0) : s), 0);
}

// 正式测试点列表按默认规则重新分配分值（样例保持 0）。
export function assignDefaultScores(cfg) {
  const list = (Array.isArray(cfg) ? cfg : []).filter(t => t && !t.is_sample);
  const scores = defaultCaseScores(list.length);
  list.forEach((t, i) => { t.score = scores[i]; });
  return cfg;
}

// 已保存的测试点配置：若所有正式测试点分值都为 0（旧数据未设置），评测时按默认规则回退分配，
// 不修改磁盘文件；只要有任何正式点设置了正值，就完全按已保存的分值计算。
export function effectiveCaseScores(cfg) {
  const list = (Array.isArray(cfg) ? cfg : []).filter(t => t && !t.is_sample);
  const saved = list.map(t => (isValidScore(t.score) ? t.score : 0));
  const hasPositive = saved.some(v => v > 0);
  return hasPositive ? saved : defaultCaseScores(list.length);
}

export function caseCount(pid, includeSamples = false) {
  const { cfg } = loadCaseCfg(pid);
  return includeSamples ? cfg.length : cfg.filter(t => !t.is_sample).length;
}

export function caseTotalTime(pid) {
  const { cfg } = loadCaseCfg(pid);
  return cfg.filter(t => !t.is_sample).reduce((s, t) => s + (Number(t.time_limit) || 0), 0);
}

export function readCase(pid, seq, ext = 'in') {
  const p = path.join(problemDir(pid), 'data', `${seq}.${ext}`);
  try { return { text: fs.readFileSync(p, 'utf8'), size: fs.statSync(p).size }; } catch { return { text: '', size: 0 }; }
}

// 题目全部正式测试点（in + out）的数据量（字节），只 stat 不读取内容。
// 用于判断能否把整题测试数据打包发给远程评测节点，避免大题目一次性读入/序列化导致主站内存溢出。
export function caseDataBytes(pid, includeSamples = false) {
  const { cfg } = loadCaseCfg(pid);
  let total = 0;
  for (const t of cfg) {
    if (!t || (!includeSamples && t.is_sample)) continue;
    for (const ext of ['in', 'out']) {
      try { total += fs.statSync(path.join(problemDir(pid), 'data', `${t.seq}.${ext}`)).size; } catch { /* ignore */ }
    }
  }
  return total;
}

export function getProblemLock(pid) {
  const row = db.prepare('SELECT locked,locked_by,locked_at,owner_uid,source_team_id FROM problems WHERE id=?').get(intOr(pid));
  if (!row) return { locked: false, by: 0, at: '', owner_uid: 0, source_team_id: 0 };
  return { locked: !!row.locked, by: Number(row.locked_by) || 0, at: row.locked_at || '', owner_uid: Number(row.owner_uid) || 0, source_team_id: Number(row.source_team_id) || 0 };
}

export function setProblemLock(pid, on, byUid = 0) {
  if (!db.prepare('SELECT 1 FROM problems WHERE id=?').get(intOr(pid))) throw new ValueError('题目不存在');
  if (on) db.prepare('UPDATE problems SET locked=1,locked_by=?,locked_at=? WHERE id=?').run(intOr(byUid), nowStr(), intOr(pid));
  else db.prepare('UPDATE problems SET locked=0,locked_by=0,locked_at=? WHERE id=?').run('', intOr(pid));
  return on ? '已锁定该题：级别不高于你的管理员将无法再修改' : '已解锁该题';
}

export function canEditProblem(user, pid, ownerUid = null) {
  if (!user) return [false, '请先登录'];
  const uid = Number(user.uid) || 0;
  const st = getProblemLock(pid);
  const own = ownerUid === null ? st.owner_uid : intOr(ownerUid);
  if (uid && uid === own) return [true, ''];
  // 来源团队（团队团长/管理员）也可以维护该题目。
  if (st.source_team_id && canManageTeam(st.source_team_id, user)) return [true, ''];
  if (!(isSuperUser(user) || hasPerm(user, 'problem'))) return [false, '只有出题人或题目管理员可以操作'];
  if (!st.locked || isSuperUser(user) || uid === st.by || canManage(user, st.by)) return [true, ''];
  return [false, `这道题已被题目管理员锁定（锁定人 UID ${st.by}，级别不低于你），只有出题人与更高层管理员可以修改或解锁`];
}

export function canViewProblem(user, p, opts = {}) {
  const uid = Number(user?.uid) || 0;
  const domain = p.domain || 'public';
  if (domain === 'public') return true;
  if (!user) return false;
  if (isSuperUser(user) || hasPerm(user, 'problem')) return true;
  if (uid === Number(p.owner_uid)) return true;
  if (p.source_team_id && canManageTeam(p.source_team_id, user)) return true;
  if (domain === 'link') return true;
  // 比赛赛题：只能从包含该题的对应比赛页面查看（?contest=比赛编号）。
  if (domain === 'contest') return contestProblemVisibleTo(user, p.id, opts.contestId);
  return false;
}

// 测试数据（data/<seq>.in|.out）的下载权限：
//   1) 题目本身必须对请求者可见，与题目页的可见性保持一致；
//   2) 样例测试点随题面公开，可见者都能下载；
//   3) 正式测试点就是答案数据，只有出题人和题目管理员能下载，
//      否则任何人拉到测试点就能写死答案 AC，破坏评测公平性。
export function canDownloadCase(user, p, caseCfg, opts = {}) {
  if (!p) return [false, '题目不存在'];
  if (!canViewProblem(user, p, opts)) return [false, '题目不可见'];
  if (caseCfg && caseCfg.is_sample) return [true, ''];
  if (!user) return [false, '请先登录'];
  if (Number(user.uid) === Number(p.owner_uid)) return [true, ''];
  if (p.source_team_id && canManageTeam(p.source_team_id, user)) return [true, ''];
  if (isSuperUser(user) || hasPerm(user, 'problem')) return [true, ''];
  return [false, '只有出题人或题目管理员可以下载测试数据'];
}

export function createProblem(user, data) {
  const uid = Number(user.uid) || 0;
  const title = String(data.title || '').trim().slice(0, 200);
  if (!title) throw new ValueError('标题不能为空');
  const description = String(data.description || '').trim();
  if (!description && !data.allowEmpty) throw new ValueError('题目描述不能为空');
  assertNoSensitive(user, title, description, data.background || '', data.input_desc || '', data.output_desc || '', data.data_range || '', data.hint || '', data.tags || '');
  const isAdmin = hasPerm(user, 'problem');
  const requestedDomain = data.domain ? String(data.domain) : '';
  if (!isAdmin && requestedDomain === 'public') {
    throw new ValueError('普通用户创建的题目不能直接加入主题库，保存后请提交「申请进入主题库」工单');
  }
  const domain = isAdmin ? (requestedDomain || 'private') : (requestedDomain === 'link' ? 'link' : 'private');
  const sourceTeamId = resolveSourceTeam(user, data.source_team_id, 0, { perm: 'problem', ownerUid: uid });
  const dataMode = normalizeDataMode(data.data_mode);
  const bin = resolveBinarySettings({}, { binary_judge: data.binary_judge, binary_threshold: data.binary_threshold });
  const info = db.prepare(`INSERT INTO problems(owner_uid,title,description,input_desc,output_desc,data_range,hint,sample_in,sample_out,time_limit,memory_limit,difficulty,tags,scoring,domain,allow_solution,created_at,data_mode,binary_judge,binary_threshold,source_team_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    uid, title, description, String(data.input_desc || ''), String(data.output_desc || ''),
    String(data.data_range || ''), String(data.hint || ''), String(data.sample_in || ''), String(data.sample_out || ''),
    intOr(data.time_limit, 1000), intOr(data.memory_limit, 256 * MB), normalizeDifficulty(data.difficulty),
    String(data.tags || ''), String(data.scoring || 'average'), domain,
    data.allow_solution === undefined ? 1 : (data.allow_solution ? 1 : 0), nowStr(), dataMode,
    bin.enabled ? 1 : 0, bin.threshold, sourceTeamId);
  const pid = Number(info.lastInsertRowid);
  const d = problemDir(pid);
  fs.mkdirSync(path.join(d, 'data'), { recursive: true });
  fs.mkdirSync(path.join(d, 'attach'), { recursive: true });
  const row = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
  const meta = { id: pid, owner_uid: uid, title, difficulty: row.difficulty, tags: row.tags, domain, source_team_id: sourceTeamId };
  writeJson(path.join(d, 'meta.json'), meta);
  const config = { time_limit: row.time_limit, memory_limit: row.memory_limit, scoring: row.scoring, binary_judge: bin.enabled ? 1 : 0, binary_threshold: bin.threshold, subtasks: [] };
  writeJson(path.join(d, 'config.json'), config);
  fs.writeFileSync(path.join(d, 'statement.md'), statementMarkdown({
    background: data.background || '', description, input_desc: data.input_desc || '',
    output_desc: data.output_desc || '', data_range: data.data_range || '', hint: data.hint || '',
  }), 'utf8');
  const samples = parseSamples(data.sample_in || '', data.sample_out || '');
  const cases = samples.map((s, i) => ({ seq: i, is_sample: 1, time_limit: row.time_limit, memory_limit: row.memory_limit, score: 0 }));
  saveCaseCfg(path.join(d, 'testcases.json'), cases);
  samples.forEach((s, i) => {
    fs.writeFileSync(path.join(d, 'data', `${i}.in`), s.input, 'utf8');
    fs.writeFileSync(path.join(d, 'data', `${i}.out`), s.output, 'utf8');
  });
  return pid;
}

export function parseSamples(input, output) {
  const ins = String(input || '').split(/^---+$/m).map(s => s.trim()).filter(Boolean);
  const outs = String(output || '').split(/^---+$/m).map(s => s.trim()).filter(Boolean);
  const n = Math.max(ins.length, outs.length);
  const out = [];
  for (let i = 0; i < n; i++) out.push({ input: ins[i] || '', output: outs[i] || '' });
  return out;
}

// 切换数据模式时清空旧模式的配置（保留样例测试点）：
//   传统式正式测试点数据/配置，或生成式生成器源码与生成式测试点列表。
function resetDataConfigForMode(pid) {
  const d = problemDir(pid);
  const { cfg } = loadCaseCfg(pid);
  const samples = cfg.filter(t => t.is_sample).map(t => ({
    input: readCase(pid, t.seq, 'in').text,
    output: readCase(pid, t.seq, 'out').text,
    time_limit: t.time_limit, memory_limit: t.memory_limit,
  }));
  const dataDir = path.join(d, 'data');
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  fs.mkdirSync(dataDir, { recursive: true });
  const nextCfg = samples.map((s, i) => {
    fs.writeFileSync(path.join(dataDir, `${i}.in`), s.input, 'utf8');
    fs.writeFileSync(path.join(dataDir, `${i}.out`), s.output, 'utf8');
    return { seq: i, is_sample: 1, time_limit: s.time_limit, memory_limit: s.memory_limit, score: 0 };
  });
  saveCaseCfg(path.join(d, 'testcases.json'), nextCfg);
  clearSubtaskCfg(pid);
  clearGenConfig(pid);
  return nextCfg.length;
}

// 当前正式测试点上实际出现的子任务编号（按首次出现顺序）。
export function subtaskIdsOf(pid) {
  const { cfg } = loadCaseCfg(pid);
  const ids = [];
  for (const t of cfg) {
    if (!t || t.is_sample) continue;
    const id = String(t.subtask || '').trim();
    if (isValidSubtaskId(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// 读取题目子任务配置（宽松归一化：失效子任务与依赖自动过滤）。
export function loadSubtaskCfg(pid) {
  const cfg = readJson(path.join(problemDir(pid), 'config.json'), {});
  return normalizeSubtaskDefs(cfg && cfg.subtasks, subtaskIdsOf(pid));
}

// 保存子任务配置（严格校验；仅保存当前有测试点的子任务）。
export function saveSubtaskCfg(pid, defs) {
  const ids = subtaskIdsOf(pid);
  const clean = sanitizeSubtaskConfig(defs, ids);
  const file = path.join(problemDir(pid), 'config.json');
  const cfg = readJson(file, {});
  cfg.subtasks = clean;
  writeJson(file, cfg);
  return clean;
}

export function clearSubtaskCfg(pid) {
  const file = path.join(problemDir(pid), 'config.json');
  if (!fs.existsSync(file)) return;
  const cfg = readJson(file, null);
  if (!cfg || typeof cfg !== 'object') return;
  if (cfg.subtasks !== undefined) {
    cfg.subtasks = [];
    writeJson(file, cfg);
  }
}

export function updateProblem(user, pid, patch) {
  const row = db.prepare('SELECT * FROM problems WHERE id=?').get(intOr(pid));
  if (!row) throw new ValueError('题目不存在');
  const [ok, msg] = canEditProblem(user, pid, row.owner_uid);
  if (!ok) throw new ValueError(msg);
  assertNoSensitive(user, ['title', 'background', 'description', 'input_desc', 'output_desc', 'data_range', 'hint', 'tags']
    .map(k => patch[k]).filter(v => v !== undefined));
  const allowed = ['title', 'difficulty', 'tags', 'time_limit', 'memory_limit', 'scoring', 'domain', 'allow_solution', 'judge_paused', 'data_mode'];
  if (patch.domain !== undefined) {
    const nextDomain = String(patch.domain);
    if (!['public', 'link', 'private', 'contest'].includes(nextDomain)) throw new ValueError('无效的可见性设置');
    // 「比赛赛题」只能由加入比赛自动设置，不能手动切换进来。
    if (nextDomain === 'contest' && row.domain !== 'contest') {
      throw new ValueError('「比赛赛题」由题目加入比赛时自动设置，不能手动选择');
    }
    // 普通用户不能直接把题目设为公开进入主题库，需走「申请进入主题库」工单审核。
    if (nextDomain === 'public' && !hasPerm(user, 'problem') && row.domain !== 'public') {
      throw new ValueError('普通用户不能直接将题目加入主题库，请提交「申请进入主题库」工单');
    }
    patch = { ...patch, domain: nextDomain };
  }
  const sets = []; const vals = [];
  if (patch.difficulty !== undefined) patch = { ...patch, difficulty: normalizeDifficulty(patch.difficulty) };
  let binaryFinal = binaryConfigFromRow(row);
  let ownerUidFinal = null;
  let sourceTeamFinal = null;
  if (patch.source_team_id !== undefined) {
    // 同时转让题目时按新出题人校验来源团队范围。
    const nextOwnerUid = patch.owner_uid !== undefined && Number.isInteger(Number(patch.owner_uid)) && Number(patch.owner_uid) > 0
      ? Number(patch.owner_uid) : row.owner_uid;
    sourceTeamFinal = resolveSourceTeam(user, patch.source_team_id, row.source_team_id, { perm: 'problem', ownerUid: nextOwnerUid });
    sets.push('source_team_id=?'); vals.push(sourceTeamFinal);
  }
  if (patch.owner_uid !== undefined) {
    const targetUid = Number(patch.owner_uid);
    if (!Number.isInteger(targetUid) || targetUid <= 0 || !db.prepare('SELECT 1 FROM users WHERE uid=?').get(targetUid)) {
      throw new ValueError('目标出题人不存在');
    }
    if (!(isSuperUser(user) || hasPerm(user, 'problem'))) throw new ValueError('只有出题人或题目管理员可以转让题目');
    ownerUidFinal = targetUid;
    sets.push('owner_uid=?'); vals.push(targetUid);
  }
  if (patch.binary_judge !== undefined || patch.binary_threshold !== undefined) {
    binaryFinal = resolveBinarySettings(row, patch);
    sets.push('binary_judge=?'); vals.push(binaryFinal.enabled ? 1 : 0);
    sets.push('binary_threshold=?'); vals.push(binaryFinal.threshold);
  }
  let modeChanged = false;
  if (patch.data_mode !== undefined) {
    const nextMode = normalizeDataMode(patch.data_mode);
    patch = { ...patch, data_mode: nextMode };
    modeChanged = nextMode !== normalizeDataMode(row.data_mode);
  }
  for (const k of allowed) {
    if (patch[k] === undefined) continue;
    sets.push(`${k}=?`); vals.push(k === 'data_mode' ? normalizeDataMode(patch[k]) : k === 'domain' ? String(patch[k]) : k === 'allow_solution' || k === 'judge_paused' ? (patch[k] ? 1 : 0) : ['time_limit', 'memory_limit'].includes(k) ? intOr(patch[k]) : String(patch[k]));
  }
  // 手动把比赛赛题改成其他可见性后，清掉待恢复的原可见性记录，避免以后移出比赛时被旧值覆盖。
  if (patch.domain !== undefined && patch.domain !== 'contest') sets.push("pre_contest_domain=''");
  if (sets.length) db.prepare(`UPDATE problems SET ${sets.join(',')} WHERE id=?`).run(...vals, pid);  if (modeChanged) resetDataConfigForMode(pid);
  // 题目级时空限制修改后同步到所有测试点，避免只改题目展示而评测仍用旧的测试点限制。
  if (patch.time_limit !== undefined || patch.memory_limit !== undefined) {
    const { cfg: caseCfg } = loadCaseCfg(pid);
    let changed = false;
    for (const t of caseCfg) {
      if (patch.time_limit !== undefined) { t.time_limit = intOr(patch.time_limit, 1000); changed = true; }
      if (patch.memory_limit !== undefined) { t.memory_limit = intOr(patch.memory_limit, 256 * MB); changed = true; }
    }
    if (changed) saveCaseCfg(path.join(problemDir(pid), 'testcases.json'), caseCfg);
  }
  const d = problemDir(pid);
  const got = readProblemText(pid);
  if (got) {
    const meta = { ...got.meta, ...(patch.title ? { title: patch.title } : {}), ...(patch.difficulty ? { difficulty: patch.difficulty } : {}), ...(patch.tags !== undefined ? { tags: patch.tags } : {}), ...(patch.domain ? { domain: patch.domain } : {}), ...(ownerUidFinal ? { owner_uid: ownerUidFinal } : {}), ...(sourceTeamFinal !== null ? { source_team_id: sourceTeamFinal } : {}) };
    writeJson(path.join(d, 'meta.json'), meta);
    const config = { ...got.config, ...(patch.time_limit !== undefined ? { time_limit: intOr(patch.time_limit, 1000) } : {}), ...(patch.memory_limit !== undefined ? { memory_limit: intOr(patch.memory_limit, 256 * MB) } : {}), ...(patch.scoring ? { scoring: patch.scoring } : {}), binary_judge: binaryFinal.enabled ? 1 : 0, binary_threshold: binaryFinal.threshold };
    writeJson(path.join(d, 'config.json'), config);
    const st = { ...got.statement };
    for (const k of ['background', 'description', 'input_desc', 'output_desc', 'data_range', 'hint']) {
      if (patch[k] !== undefined) st[k] = String(patch[k]);
    }
    fs.writeFileSync(path.join(d, 'statement.md'), statementMarkdown(st), 'utf8');
    // 题面文本同步回 problems 表，和 statement.md 保持一致（此前 update 只写文件，数据库列停留在旧内容）。
    db.prepare('UPDATE problems SET description=?, input_desc=?, output_desc=?, data_range=?, hint=? WHERE id=?')
      .run(String(st.description || ''), String(st.input_desc || ''), String(st.output_desc || ''), String(st.data_range || ''), String(st.hint || ''), intOr(pid));
    if (patch.sample_in !== undefined || patch.sample_out !== undefined) {
      const { cfg: currentCfg } = loadCaseCfg(pid);
      const sampleInputs = currentCfg.filter(t => t.is_sample).map(t => readCase(pid, t.seq, 'in').text);
      const sampleOutputs = currentCfg.filter(t => t.is_sample).map(t => readCase(pid, t.seq, 'out').text);
      const samples = parseSamples(
        patch.sample_in !== undefined ? patch.sample_in : sampleInputs.join('\n---\n'),
        patch.sample_out !== undefined ? patch.sample_out : sampleOutputs.join('\n---\n'));
      if (samples.length) {
        const { cfg } = loadCaseCfg(pid);
        const rest = cfg.filter(t => !t.is_sample);
        const scfg = samples.map((s, i) => ({ seq: i, is_sample: 1, time_limit: config.time_limit, memory_limit: config.memory_limit, score: 0 }));
        saveCaseCfg(path.join(d, 'testcases.json'), [...scfg, ...rest.map((t, i) => ({ ...t, seq: samples.length + i }))]);
        samples.forEach((s, i) => {
          fs.writeFileSync(path.join(d, 'data', `${i}.in`), s.input, 'utf8');
          fs.writeFileSync(path.join(d, 'data', `${i}.out`), s.output, 'utf8');
        });
      }
    }
  }
  return true;
}

export function deleteProblem(user, pid) {
  const row = db.prepare('SELECT * FROM problems WHERE id=?').get(intOr(pid));
  if (!row) throw new ValueError('题目不存在');
  const [ok, msg] = canEditProblem(user, pid, row.owner_uid);
  if (!ok) throw new ValueError(msg);
  db.prepare('DELETE FROM problems WHERE id=?').run(pid);
  db.prepare('DELETE FROM testcases WHERE problem_id=?').run(pid);
  try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  return true;
}

export function problemView(user, pid, { withCases = false, contestId = 0 } = {}) {
  const row = db.prepare('SELECT * FROM problems WHERE id=?').get(intOr(pid));
  if (!row) throw new ValueError('题目不存在');
  if (!canViewProblem(user, row, { contestId })) {
    throw new ValueError(row.domain === 'contest' ? '该题为比赛赛题，请从对应的比赛页面查看' : '题目不可见');
  }
  const got = readProblemText(pid) || { meta: {}, statement: {}, config: {} };
  const { cfg } = loadCaseCfg(pid);
  const samples = [];
  for (const t of cfg) {
    if (!t.is_sample) continue;
    samples.push({ input: readCase(pid, t.seq, 'in').text, output: readCase(pid, t.seq, 'out').text });
  }
  const files = db.prepare('SELECT id,filename,size,note,uploaded_by,downloads,created_at FROM problem_files WHERE problem_id=? ORDER BY id').all(pid);
  const [editable, editMsg] = canEditProblem(user, pid, row.owner_uid);
  const owner = db.prepare('SELECT username FROM users WHERE uid=?').get(row.owner_uid);
  const sourceTeam = row.source_team_id ? db.prepare('SELECT id,name FROM teams WHERE id=?').get(row.source_team_id) : null;
  // 赛时（及 VP）对非管理成员隐藏算法标签、难度、题解通道等信息。
  const contestHidden = contestHiddenProblemIds(user).has(Number(pid));
  // 题目页右栏「历史分数」：当前用户在这道题上的最高分与是否通过。
  let myScore = null; let mySolved = false;
  if (user) {
    const best = db.prepare('SELECT MAX(score) AS score, MAX(CASE WHEN UPPER(status)=\'AC\' THEN 1 ELSE 0 END) AS ac FROM submissions WHERE uid=? AND problem_id=?').get(user.uid, pid);
    if (best && best.score !== null && best.score !== undefined) myScore = Number(best.score) || 0;
    mySolved = !!(best && best.ac);
  }
  return {
    ...row,
    data_mode: normalizeDataMode(row.data_mode),
    difficulty: contestHidden ? '' : row.difficulty,
    tags: contestHidden ? '' : row.tags,
    allow_solution: contestHidden ? 0 : row.allow_solution,
    contest_hidden: contestHidden,
    owner_name: owner?.username || `UID ${row.owner_uid}`,
    source_team_id: Number(row.source_team_id) || 0,
    source_team_name: sourceTeam?.name || '',
    my_score: myScore, my_solved: mySolved,
    statement: got.statement,
    config: got.config,
    samples,
    case_count: caseCount(pid),
    files,
    editable, edit_msg: editMsg,
    judge_cases: withCases ? cfg.filter(t => !t.is_sample).map(t => ({
      seq: t.seq, input: readCase(pid, t.seq, 'in').text, output: readCase(pid, t.seq, 'out').text,
      time_limit: t.time_limit, memory_limit: t.memory_limit, score: t.score,
      subtask: isValidSubtaskId(t.subtask) ? t.subtask : '',
    })) : undefined,
  };
}

// 难度筛选时把历史/手写写法归到同一档，避免「普及」和「中等」被当成两道不同难度。
export const DIFFICULTY_GROUPS = {
  '暂无评定': ['暂无评定', '未知', '未评定', '无', ''],
  '入门': ['入门', '简单'],
  '普及-': ['普及-', '普及−'],
  '普及': ['普及', '中等', '普及/提高-', '普及/提高'],
  '普及+/提高-': ['普及+/提高-', '普及+/提高', '普及+'],
  '提高': ['提高', '困难'],
  '提高+/省选-': ['提高+/省选-', '提高+', '省选-'],
  '省选/NOI-': ['省选/NOI-', '省选', '特别困难'],
  'NOI/IOI/CTS': ['NOI/IOI/CTS', 'NOI/IOI/CTSC', 'NOI/NOI+', 'NOI', 'NOI-', 'NOI+', 'CTSC', 'CTS', 'IOI'],
  'IOI+': ['IOI+'],
};

export function listProblems(user, { q = '', tag = '', difficulty = '', domain = '', page = 1, size = 20, sort = 'id', scope = '' } = {}) {
  const p = Math.max(1, intOr(page, 1)); const s = Math.min(200, Math.max(1, intOr(size, 20)));
  const where = ['1=1']; const args = [];
  const admin = !!(user && hasPerm(user, 'problem'));
  if (q) { where.push('(p.title LIKE ? OR CAST(p.id AS TEXT)=?)'); args.push(`%${q}%`, q); }
  if (tag) { where.push('p.tags LIKE ?'); args.push(`%${tag}%`); }
  if (difficulty) {
    // 允许传等级号（0~9）或难度名，历史写法一并归一
    const wanted = normalizeDifficulty(difficulty);
    const aliasGroup = DIFFICULTY_GROUPS[wanted] || [wanted];
    where.push(`p.difficulty IN (${aliasGroup.map(() => '?').join(',')})`);
    args.push(...aliasGroup);
  }
  if (domain && hasPerm(user || {}, 'problem')) { where.push('p.domain=?'); args.push(String(domain)); }
  if (scope === 'mine') {
    if (!user) throw new ValueError('请先登录');
    where.push('p.owner_uid=?'); args.push(user.uid);
  } else if (scope === 'all' && admin) {
    // 管理员看全部（含隐藏 / 仅链接），不再限定域
  } else if (scope === 'all' && user) {
    where.push("(p.domain IN ('public','link') OR p.owner_uid=?)"); args.push(user.uid);
  } else {
    // 默认「主题库」：只有公开题目；仅链接、隐藏题不进取题单
    where.push("p.domain='public'");
  }
  const order = sort === 'difficulty' ? `${DIFFICULTY_SQL_CASE.replace(/difficulty/g, 'p.difficulty')},p.id`
    : sort === 'title' ? 'p.title,p.id' : 'p.id';
  // 赛时隐藏相关题目：按标签/难度筛选时不能把隐蔽题目筛出来，否则会泄露元信息。
  const hiddenIds = contestHiddenProblemIds(user);
  if (hiddenIds.size && (tag || difficulty)) {
    where.push(`p.id NOT IN (${[...hiddenIds].map(() => '?').join(',')})`);
    args.push(...hiddenIds);
  }
  const total = db.prepare(`SELECT COUNT(*) n FROM problems p WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db.prepare(`SELECT p.id,p.title,p.difficulty,p.tags,p.domain,p.time_limit,p.memory_limit,
      p.owner_uid,p.allow_solution,p.locked,p.created_at,p.source_team_id, u.username AS owner_name,
      st.name AS source_team_name
    FROM problems p LEFT JOIN users u ON u.uid=p.owner_uid
    LEFT JOIN teams st ON st.id=p.source_team_id
    WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, s, (p - 1) * s);

  // 当前用户在这批题目上的通过情况：v2 列表首列是 ✓ / ✗ / –
  const state = {};
  if (user && rows.length) {
    const ids = rows.map(r => r.id);
    const marks = db.prepare(`SELECT problem_id,
        MAX(CASE WHEN UPPER(status)='AC' THEN 1 ELSE 0 END) AS ac
      FROM submissions WHERE uid=? AND problem_id IN (${ids.map(() => '?').join(',')})
      GROUP BY problem_id`).all(user.uid, ...ids);
    for (const m of marks) state[m.problem_id] = m.ac ? 'ac' : 'wa';
  }
  return { total, page: p, size: s, scope: scope || 'public', problems: rows.map(r => {
    const hidden = hiddenIds.has(Number(r.id));
    return {
      ...r,
      difficulty: hidden ? '' : r.difficulty,
      tags: hidden ? '' : r.tags,
      allow_solution: hidden ? 0 : r.allow_solution,
      contest_hidden: hidden,
      mark: state[r.id] || '',
    };
  }) };
}

export function listTags() { return db.prepare('SELECT id,name,color,sort_order FROM tags ORDER BY sort_order,id').all(); }
export function addTag(name, color = '#3498db') {
  const n = String(name || '').trim();
  if (!n) throw new ValueError('标签名不能为空');
  return Number(db.prepare('INSERT INTO tags(name,color,sort_order) VALUES(?,?,0)').run(n, color).lastInsertRowid);
}
export function deleteTag(id) { db.prepare('DELETE FROM tags WHERE id=?').run(intOr(id)); return true; }
// 标签管理页：带「被多少道题使用」计数，并按颜色分组（颜色顺序按首次出现稳定）。
export function listTagsWithCount() {
  const rows = listTags();
  return rows.map(t => ({
    ...t,
    used: db.prepare('SELECT COUNT(*) n FROM problems WHERE tags LIKE ?').get(`%${t.name}%`).n,
  }));
}
export function updateTag(id, { name, color } = {}) {
  const tag = db.prepare('SELECT * FROM tags WHERE id=?').get(intOr(id));
  if (!tag) throw new ValueError('标签不存在');
  const n = name === undefined ? tag.name : String(name).trim().slice(0, 20);
  if (!n) throw new ValueError('标签名不能为空');
  const c = color === undefined ? tag.color : String(color).trim();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) throw new ValueError('颜色格式不正确');
  if (n !== tag.name) {
    const dup = db.prepare('SELECT id FROM tags WHERE name=? AND id<>?').get(n, tag.id);
    if (dup) throw new ValueError('标签名已存在');
  }
  db.prepare('UPDATE tags SET name=?, color=? WHERE id=?').run(n, c, tag.id);
  return true;
}

export function getCaseView(pid) {
  const { cfg } = loadCaseCfg(pid);
  const row = db.prepare('SELECT data_mode FROM problems WHERE id=?').get(intOr(pid));
  const generatedMode = normalizeDataMode(row?.data_mode) === 'generated';
  // 旧数据的正式测试点分值全为 0 时，展示（与评测）按默认规则回退分配的分值，
  // 这样出题人第一次打开页面就能看到「100 分按点数均分」的实际计分。
  const effectiveScores = effectiveCaseScores(cfg);
  let formalIdx = 0;
  return cfg.map(t => {
    const isGen = generatedMode && !t.is_sample;
    const subtask = t.is_sample ? '' : (isValidSubtaskId(t.subtask) ? t.subtask : '');
    const score = t.is_sample ? 0 : (effectiveScores[formalIdx++] ?? 0);
    if (isGen) {
      return { seq: t.seq, is_sample: false, generated: true, time_limit: t.time_limit, memory_limit: t.memory_limit, score, subtask,
        input: '', output: '', input_size: 0, output_size: 0, input_preview: '', output_preview: '' };
    }
    const i = readCase(pid, t.seq, 'in'); const o = readCase(pid, t.seq, 'out');
    return { seq: t.seq, is_sample: !!t.is_sample, generated: false, time_limit: t.time_limit, memory_limit: t.memory_limit, score: t.is_sample ? 0 : score, subtask,
      input: i.size <= 256 * 1024 ? i.text : '', output: o.size <= 256 * 1024 ? o.text : '',
      input_size: i.size, output_size: o.size,
      input_preview: i.size > 256 * 1024 ? i.text.slice(0, 2000) : '', output_preview: o.size > 256 * 1024 ? o.text.slice(0, 2000) : '' };
  });
}

export function updateCase(pid, seq, patch) {
  const { p, cfg } = loadCaseCfg(pid);
  seq = intOr(seq);
  if (seq < 0 || seq >= cfg.length) throw new ValueError('测试点不存在');
  const row = db.prepare('SELECT data_mode FROM problems WHERE id=?').get(intOr(pid));
  const isGenPoint = normalizeDataMode(row?.data_mode) === 'generated' && !cfg[seq].is_sample;
  if (!isGenPoint) {
    const d = path.join(problemDir(pid), 'data');
    fs.mkdirSync(d, { recursive: true });
    if (patch.input !== undefined) fs.writeFileSync(path.join(d, `${seq}.in`), String(patch.input), 'utf8');
    if (patch.output !== undefined) fs.writeFileSync(path.join(d, `${seq}.out`), String(patch.output), 'utf8');
  }
  // 分值：必须是 0~MAX_CASE_SCORE 的整数；样例点恒为 0 分（不接受设置）。
  let nextScore;
  if (patch.score !== undefined) {
    const sc = parseScoreValue(patch.score);
    if (sc === null) throw new ValueError('测试点分值必须为非负整数');
    nextScore = sc;
  }
  let nextSample;
  if (patch.is_sample !== undefined) nextSample = patch.is_sample ? 1 : 0;
  if (patch.is_sample !== undefined && isGenPoint) nextSample = cfg[seq].is_sample;
  const willBeSample = nextSample !== undefined ? nextSample : cfg[seq].is_sample;
  const turnToSample = nextSample === 1 && !cfg[seq].is_sample;
  if (nextSample !== undefined) cfg[seq].is_sample = nextSample;
  for (const k of ['time_limit', 'memory_limit']) {
    if (patch[k] !== undefined) cfg[seq][k] = intOr(patch[k]);
  }
  if (nextScore !== undefined) {
    // 样例点不能有分值：样例强制 0；正式点转为样例时同样清零。
    if (willBeSample) cfg[seq].score = 0;
    else cfg[seq].score = nextScore;
  } else if (willBeSample) {
    cfg[seq].score = 0;
  }
  if (patch.subtask !== undefined) {
    const sid = parseSubtaskId(patch.subtask);
    // 样例点不参与子任务分组；转为正式点后可重新设置。
    if (cfg[seq].is_sample || !sid) delete cfg[seq].subtask;
    else cfg[seq].subtask = sid;
  } else if (turnToSample) {
    delete cfg[seq].subtask;
  }
  saveCaseCfg(p, cfg);
  return true;
}

// 批量设置正式测试点的分值（一次保存 testcases.json）；样例点跳过，若全是样例则报错。
export function batchSetCaseScore(pid, seqs, score) {
  const { p, cfg } = loadCaseCfg(pid);
  const sc = parseScoreValue(score);
  if (sc === null) throw new ValueError('测试点分值必须为非负整数');
  if (!Array.isArray(seqs) || !seqs.length) throw new ValueError('请至少选择一个测试点');
  if (seqs.length > 2000) throw new ValueError('一次最多批量操作 2000 个测试点');
  const want = [...new Set(seqs.map(v => Number(v)))];
  if (want.some(v => !Number.isInteger(v) || v < 0)) throw new ValueError('测试点序号不合法');
  const targets = [];
  for (const seq of want) {
    const item = cfg[seq];
    if (!item) throw new ValueError(`测试点不存在：${seq + 1}`);
    if (!item.is_sample) targets.push(seq);
  }
  if (!targets.length) throw new ValueError('所选测试点都是样例，无法设置分值');
  for (const seq of targets) cfg[seq].score = sc;
  saveCaseCfg(p, cfg);
  return { updated: targets.length, score: sc };
}

// 重置正式测试点分值为默认规则（floor(100/N) 均摊余数到末尾）。
export function resetDefaultCaseScores(pid) {
  const { p, cfg } = loadCaseCfg(pid);
  assignDefaultScores(cfg);
  saveCaseCfg(p, cfg);
  const formal = cfg.filter(t => !t.is_sample);
  return { count: formal.length, total: defaultFormalSum(cfg) };
}

export function addCase(pid, input = '', output = '', limits = {}) {
  const { p, cfg } = loadCaseCfg(pid);
  const row = db.prepare('SELECT time_limit,memory_limit,data_mode FROM problems WHERE id=?').get(intOr(pid));
  const subtask = parseSubtaskId(limits.subtask);
  const isSample = limits.is_sample ? 1 : 0;
  const explicitScore = parseScoreValue(limits.score);
  const item = {
    seq: cfg.length, is_sample: isSample,
    time_limit: intOr(limits.time_limit, row?.time_limit || 1000),
    memory_limit: intOr(limits.memory_limit, row?.memory_limit || 256 * MB),
    score: 0,
  };
  if (!isSample && subtask) item.subtask = subtask;
  cfg.push(item);
  if (isSample) {
    item.score = 0;
  } else if (explicitScore !== null) {
    item.score = explicitScore;
  } else {
    // 未指定分值：按当前正式点数重新按默认规则分配（新测试点加入后所有正式点重新均分 100）。
    assignDefaultScores(cfg);
  }
  saveCaseCfg(p, cfg);
  const seq = cfg.length - 1;
  // 生成式数据模式下正式测试点只保存元数据，输入输出由生成器实时生成。
  if (normalizeDataMode(row?.data_mode) === 'generated') return seq;
  const d = path.join(problemDir(pid), 'data'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${seq}.in`), String(input), 'utf8');
  fs.writeFileSync(path.join(d, `${seq}.out`), String(output), 'utf8');
  return seq;
}

export function addCases(pid, count) {
  const row = db.prepare('SELECT time_limit,memory_limit,data_mode FROM problems WHERE id=?').get(intOr(pid));
  if (normalizeDataMode(row?.data_mode) !== 'generated') throw new ValueError('批量添加测试点仅在生成式数据模式下可用');
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new ValueError('批量添加数量需在 1 ~ 1000 之间');
  const { p, cfg } = loadCaseCfg(pid);
  const seqs = [];
  for (let i = 0; i < n; i++) {
    const seq = cfg.length;
    // 生成式测试点沿用题目时空限制，输入/答案由生成器按测试点序号与 seed 实时生成。
    cfg.push({ seq, is_sample: 0, time_limit: row?.time_limit || 1000, memory_limit: row?.memory_limit || 256 * MB, score: 0 });
    seqs.push(seq);
  }
  // 新增正式点后按默认规则重新分配全部正式点分值。
  assignDefaultScores(cfg);
  saveCaseCfg(p, cfg);
  return seqs;
}
// 批量设置/清除正式测试点的子任务编号（一次保存 testcases.json）。
export function batchSetCaseSubtask(pid, seqs, subtask) {
  const { p, cfg } = loadCaseCfg(pid);
  const sid = parseSubtaskId(subtask);
  if (!Array.isArray(seqs) || !seqs.length) throw new ValueError('请至少选择一个测试点');
  if (seqs.length > 2000) throw new ValueError('一次最多批量操作 2000 个测试点');
  const want = [...new Set(seqs.map(v => Number(v)))];
  if (want.some(v => !Number.isInteger(v) || v < 0)) throw new ValueError('测试点序号不合法');
  const targets = [];
  for (const seq of want) {
    const item = cfg[seq];
    if (!item) throw new ValueError(`测试点不存在：${seq + 1}`);
    if (!item.is_sample) targets.push(seq);
  }
  if (!targets.length) throw new ValueError('所选测试点都是样例，无法设置子任务编号');
  for (const seq of targets) {
    if (sid) cfg[seq].subtask = sid;
    else delete cfg[seq].subtask;
  }
  saveCaseCfg(p, cfg);
  return { updated: targets.length, subtask: sid };
}

export function deleteCase(pid, seq) {
  const { p, cfg } = loadCaseCfg(pid);
  seq = intOr(seq);
  if (seq < 0 || seq >= cfg.length) throw new ValueError('测试点不存在');
  cfg.splice(seq, 1);
  saveCaseCfg(p, cfg);
  const d = path.join(problemDir(pid), 'data');
  for (const ext of ['in', 'out']) {
    const from = path.join(d, `${cfg.length}.${ext}`);
    if (fs.existsSync(from)) fs.renameSync(from, path.join(d, `${seq}.${ext}`));
  }
  for (let i = 0; i < cfg.length; i++) {
    const dst = path.join(d, `${i}.in`);
    if (!fs.existsSync(dst)) continue;
  }
  return true;
}

export function listAttachments(pid) {
  return db.prepare('SELECT id,filename,size,note,uploaded_by,downloads,created_at FROM problem_files WHERE problem_id=? ORDER BY id').all(intOr(pid));
}

export function addAttachment(pid, file, uid, note = '') {
  const target = path.join(problemDir(pid), 'attach');
  fs.mkdirSync(target, { recursive: true });
  const stored = `${Date.now()}_${Math.random().toString(36).slice(2, 12)}_${String(file.originalname || 'file').replace(/[^\w.\-]/g, '_')}`;
  fs.writeFileSync(path.join(target, stored), file.data);
  const info = db.prepare('INSERT INTO problem_files(problem_id,filename,stored,size,sha256,note,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(intOr(pid), String(file.originalname || 'file').slice(0, 255), stored, file.data.length, '', String(note || '').slice(0, 500), intOr(uid), nowStr());
  return Number(info.lastInsertRowid);
}

export function deleteAttachment(pid, id) {
  const row = db.prepare('SELECT * FROM problem_files WHERE id=? AND problem_id=?').get(intOr(id), intOr(pid));
  if (!row) throw new ValueError('附件不存在');
  try { fs.unlinkSync(path.join(problemDir(pid), 'attach', row.stored)); } catch { /* ignore */ }
  db.prepare('DELETE FROM problem_files WHERE id=?').run(row.id);
  return true;
}

export function attachmentPath(pid, id) {
  const row = db.prepare('SELECT * FROM problem_files WHERE id=? AND problem_id=?').get(intOr(id), intOr(pid));
  if (!row) return null;
  const p = path.join(problemDir(pid), 'attach', row.stored);
  return fs.existsSync(p) ? { path: p, filename: row.filename, row } : null;
}
