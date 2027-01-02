import fs from 'node:fs';
import path from 'node:path';
import { db, logSandbox } from '../db.js';
import { USERS_DIR, JUDGE_WORKERS, LANGS, MB, SUBMIT_MIN_GAP, PUBLIC_MODE } from '../config.js';
import { nowStr, intOr, ValueError } from '../util.js';
import { hasPerm, isSuperUser } from '../auth.js';
import { readProblemText, loadCaseCfg, readCase, caseCount, caseDataBytes, problemDir, canViewProblem, loadSubtaskCfg, isSpecialJudgeProblem, readChecker, isInteractiveTag, isCommunicationTag, readInteractiveLib, effectiveCaseScores } from './problems.js';
import { normalizeDataMode, randomSeed, parseSeed, derivePointSeed, generateCases } from './generator.js';
import { contestLangAllowed, contestAllowedLangText, contestSignupRequired, contestFlexWindow, contestIsPublic } from './contests.js';
import { binaryConfigFromRow, BINARY_THRESHOLD_DEFAULT } from './binaryJudge.js';
import { buildSubtaskPlan, caseSubtaskId } from './subtasks.js';
import { sandboxInfo, anomalies as sandboxAnomalies, selftest as sandboxSelftest, setAnomalySink } from '../sandbox.js';
import {
  judgeCode, runOnInput, normalize, checkCodeSafety, compile, cancelSet,
} from './runner.js';
import {
  runRemoteJob, hasEnabledJudgeNodes, remoteJudgeCapacity, remoteJudgeSummary,
  cancelRemoteJob, setJudgeNodesChangeHook,
} from './judgeNodes.js';

export { judgeCode, runOnInput, normalize, checkCodeSafety, compile } from './runner.js';

// 主站进程里把沙箱异常写入 data/sandbox_anomalies.log；独立评测节点不注册该 sink。
setAnomalySink(logSandbox);

const RUN_LAST = new Map();
const queue = [];
const runningJobs = new Map();
let running = 0;
const paused = { value: false };
const forced = new Set();

// 本机实际执行评测的并发闸门（远程回退时不能超过本机 JUDGE_WORKERS）。
let localRunning = 0;
const localWaiters = [];
function acquireLocalSlot() {
  return new Promise(resolve => {
    const grant = () => {
      localRunning++;
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        localRunning = Math.max(0, localRunning - 1);
        const next = localWaiters.shift();
        if (next) next();
      });
    };
    if (localRunning < Math.max(1, JUDGE_WORKERS)) grant();
    else localWaiters.push(grant);
  });
}

setJudgeNodesChangeHook(() => setImmediate(pump));

export function statusText(s) {
  return ({ AC: '通过', PC: '部分正确', WA: '答案错误', TLE: '时间超限', MLE: '内存超限', OLE: '输出超限', CE: '编译错误', RE: '运行错误', PENDING: '等待评测', JUDGING: '评测中', CANCELLED: '已中止' })[s] || s;
}

function safeUserDirName(s) { return String(s || '').replace(/[\\/:*?"<>|]/g, '_'); }

// 找到某个用户自己的提交目录：优先精确匹配当前用户名，其次同后缀旧目录，最后准备新建精确目录。
function userDirFor(row) {
  if (!fs.existsSync(USERS_DIR)) return path.join(USERS_DIR, `${row.uid}_${safeUserDirName(row.username)}`);
  const dirs = fs.readdirSync(USERS_DIR).filter(d => d.startsWith(`${row.uid}_`));
  const exact = `${row.uid}_${safeUserDirName(row.username)}`;
  if (dirs.includes(exact)) return path.join(USERS_DIR, exact);
  const suffix = safeUserDirName(row.username);
  const sameName = dirs.find(d => d.split('_').slice(1).join('_') === suffix);
  return path.join(USERS_DIR, sameName || exact);
}

// 提交代码可能存在于新版 <uid>_<name>/<sid>/code.ext，也可能来自旧版的
// <uid>_<name>/submissions/<sid>/code.ext；两处都查，避免数据前移或老数据导致看不到代码。
export function findSubmissionCodePath(row) {
  if (!row) return '';
  const ext = LANGS[row.language]?.ext || 'txt';
  if (!fs.existsSync(USERS_DIR)) return '';
  const uid = intOr(row.uid);
  const dirs = fs.readdirSync(USERS_DIR).filter(d => d.startsWith(`${uid}_`));
  const exact = `${uid}_${safeUserDirName(row.username)}`;
  dirs.sort((a, b) => (b === exact ? 1 : 0) - (a === exact ? 1 : 0));
  for (const d of dirs) {
    const base = path.join(USERS_DIR, d);
    for (const p of [
      path.join(base, String(row.id), `code.${ext}`),
      path.join(base, 'submissions', String(row.id), `code.${ext}`),
    ]) {
      try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
    }
  }
  return '';
}

export function submissionView(row, { withCode = false } = {}) {
  if (!row) return null;
  const out = { ...row, status_text: statusText(row.status) };
  if (withCode) {
    const p = findSubmissionCodePath(row);
    if (p) { try { out.code = fs.readFileSync(p, 'utf8'); } catch { /* ignore */ } }
  }
  try { out.detail_obj = JSON.parse(row.detail || '{}'); } catch { out.detail_obj = {}; }
  return out;
}

export function saveSubmissionCode(row, code) {
  const ext = LANGS[row.language]?.ext || 'txt';
  const dir = path.join(userDirFor(row), String(row.id));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `code.${ext}`), String(code), 'utf8');
}

export function submit(user, data, ip = '') {
  const uid = Number(user.uid) || 0;
  const pid = intOr(data.problem_id);
  const lang = String(data.language || '');
  const code = String(data.code || '');
  if (!LANGS[lang]) throw new ValueError('不支持的语言');
  if (code.length < 10 || code.length > 64 * 1024) throw new ValueError('代码长度需在 10 ~ 65536 字符之间');
  const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
  if (!p) throw new ValueError('题目不存在');
  const contestId = intOr(data.contest_id);
  // view_contest_id 只用于比赛赛题的查看权限判断（例如赛后从比赛页进入题目提交），不把提交计入该比赛。
  const viewContestId = contestId || intOr(data.view_contest_id);
  if (!canViewProblem(user, p, { contestId: viewContestId })) {
    throw new ValueError(p.domain === 'contest' ? '该题为比赛赛题，请从对应的比赛页面查看' : '题目不可见');
  }
  if (paused.value) throw new ValueError('站点已暂停评测（管理员操作），请稍后再提交');
  if (Number(p.judge_paused || 0)) throw new ValueError('这道题的评测已被管理员暂停，请稍后再提交');
  const last = RUN_LAST.get(uid) || 0;
  if (Date.now() - last < (PUBLIC_MODE ? SUBMIT_MIN_GAP : 1) * 1000) throw new ValueError('提交过于频繁，请稍后再试');
  RUN_LAST.set(uid, Date.now());
  let vpId = 0;
  if (contestId) {
    const ct = db.prepare('SELECT * FROM contests WHERE id=?').get(contestId);
    if (!ct) throw new ValueError('比赛不存在');
    const canSeeContest = contestIsPublic(ct) ||
      hasPerm(user, 'contest') || isSuperUser(user) || Number(uid) === Number(ct.owner_uid);
    if (!canSeeContest) throw new ValueError('比赛不可见');
    const pids = String(ct.problem_ids || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!pids.includes(String(pid))) throw new ValueError('该题目不属于本场比赛');
    if (ct.judge_paused) throw new ValueError('本场比赛已暂停评测');
    if (!contestLangAllowed(ct, lang)) throw new ValueError(`本场比赛仅允许提交以下语言：${contestAllowedLangText(ct)}`);
    if (!data.vp) {
      const isMgr = Number(uid) === Number(ct.owner_uid) || !!db.prepare('SELECT 1 FROM contest_managers WHERE contest_id=? AND uid=?').get(contestId, uid);
      if (isMgr) throw new ValueError('你是本场比赛的管理成员，管理组不能参赛');
      const needSignup = contestSignupRequired(ct);
      if (needSignup && !db.prepare('SELECT 1 FROM contest_signups WHERE contest_id=? AND uid=?').get(contestId, uid)) {
        throw new ValueError(intOr(ct.flexible)
          ? '本场比赛为灵活参赛，请先在比赛页面点击“参加比赛”'
          : '本场比赛需要先报名才能提交代码');
      }
      if (intOr(ct.flexible)) {
        const win = contestFlexWindow(ct, uid);
        if (!win) throw new ValueError('本场比赛为灵活参赛，请先参加比赛');
        if (nowStr() > win.deadline) throw new ValueError(`你的灵活参赛时间已结束（截止 ${win.deadline}）`);
      }
      // Hack 锁定：本人已锁定该题某次提交后，本场比赛内不能再提交该题。
      const locked = db.prepare('SELECT 1 FROM submissions WHERE contest_id=? AND uid=? AND problem_id=? AND COALESCE(locked,0)=1 LIMIT 1').get(contestId, uid, pid);
      if (locked) throw new ValueError('该题已锁题，本场比赛内不能再提交');
    }
    if (data.vp) {
      const vp = db.prepare("SELECT * FROM vp_sessions WHERE contest_id=? AND uid=? AND status='running'").get(contestId, uid);
      if (!vp) throw new ValueError('请先开始 VP');
      vpId = vp.id;
    } else {
      const now = nowStr();
      if (now < ct.start_time) throw new ValueError('比赛尚未开始');
      if (now > ct.end_time && !(Number(user.uid) === Number(ct.owner_uid) || hasPerm(user, 'contest'))) throw new ValueError('比赛已结束');
    }
  }
  const wantO2 = data.o2 === true || data.o2 === 1 || data.o2 === '1' || data.o2 === 'true';
  // O2 仅对 C++14 / ++C 生效；其他语言忽略该选项，默认不启用。
  const o2 = (lang === 'cpp14' || lang === 'plusc') && wantO2 ? 1 : 0;
  const info = db.prepare('INSERT INTO submissions(uid,username,problem_id,contest_id,language,o2,status,score,created_at,vp) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(uid, user.username, pid, contestId, lang, o2, 'PENDING', 0, nowStr(), vpId || 0);
  const sid = Number(info.lastInsertRowid);
  saveSubmissionCode({ uid, username: user.username, id: sid, language: lang }, code);
  try {
    db.prepare('UPDATE submissions SET detail=? WHERE id=?')
      .run(JSON.stringify(progressFromProblem(pid)), sid);
  } catch { /* 评测进度结构写入失败不影响提交 */ }
  enqueueJob({ sid, code, language: lang, pid, contestId, scoring: p.scoring || 'average', uid, username: user.username, o2: o2 === 1 });
  return sid;
}

// 测试点输入输出按需读取（惰性 getter）：大题目（数十~数百 MB 数据）如果评测开始时
// 一次性把所有测试点读成字符串保存在内存里，会直接打爆 V8 堆导致主站 OOM 重启循环。
// 这里数组前两项是 getter，每次实际用到（单个测试点评测、二分大小计算）时才读盘，
// 用完即可被 GC 回收；元数据（时限/内存/分值/子任务）保持普通值，调度与进度结构照常使用。
function casesOf(pid) {
  const { cfg } = loadCaseCfg(pid);
  const rows = cfg.filter(t => t && !t.is_sample);
  const effScores = effectiveCaseScores(rows);
  return rows.map((t, i) => {
    const c = [undefined, undefined, t.time_limit || 1000, t.memory_limit || 256 * MB, effScores[i] ?? 0,
      String(t.subtask || '').trim()];
    Object.defineProperty(c, 0, { enumerable: true, get() { return readCase(pid, t.seq, 'in').text; } });
    Object.defineProperty(c, 1, { enumerable: true, get() { return readCase(pid, t.seq, 'out').text; } });
    // 非枚举的输入字节数（stat 得到），供二分评测排序时避免为了量大小而读入整个输入文件。
    Object.defineProperty(c, 'inputBytes', {
      enumerable: false,
      get() {
        for (const ext of ['in']) {
          try { return fs.statSync(path.join(problemDir(pid), 'data', `${t.seq}.${ext}`)).size; } catch { /* ignore */ }
        }
        return 0;
      },
    });
    return c;
  });
}

// 远程评测节点需要把全部测试点随请求体发送；超过该数据量的题目直接走本机逐点读取评测，
// 避免在内存里构造几百 MB 的 JSON / gzip 缓冲。
const REMOTE_CASES_MAX_BYTES = 8 * 1024 * 1024;

// 评测进度对象（写入 submissions.detail，前端据 detail_obj.judging 识别）：
// 先给出全部测试点与子任务结构，评测过程中再逐步补入已完成的 results；
// 未出现在 results 里的测试点由前端显示为「评测中」转圈。
export function buildProgressDetail({ cases, subtasks, gen = null, results = [] } = {}) {
  const list = Array.isArray(cases) ? cases : [];
  const plan = buildSubtaskPlan(list, subtasks || []);
  return {
    judging: true,
    max_score: list.reduce((s, c) => s + intOr(c?.[4], 0), 0),
    cases: list.map((c, i) => ({
      case: i + 1,
      limit_ms: intOr(c?.[2], 1000) || 1000,
      limit_mem: intOr(c?.[3], 256 * MB) || 256 * MB,
      score: intOr(c?.[4], 0),
      subtask: caseSubtaskId(c),
    })),
    subtasks: plan.groups.map(g => ({
      id: g.id, bundled: g.bundled, depends_on: g.depends_on,
      cases: g.indices.map(i => i + 1),
    })),
    results: Array.isArray(results) ? results.filter(Boolean) : [],
    ...(gen ? { gen: { ...gen } } : {}),
  };
}

// 按题目的测试点配置构造进度结构（不读取测试点输入输出内容，静态/生成式题目通用）。
function progressFromProblem(pid) {
  const { cfg } = loadCaseCfg(pid);
  const rows = cfg.filter(t => t && !t.is_sample);
  const effScores = effectiveCaseScores(rows);
  const cases = rows.map((t, i) => [
    null, null, t.time_limit || 1000, t.memory_limit || 256 * MB, effScores[i] ?? 0,
    String(t.subtask || '').trim(),
  ]);
  return buildProgressDetail({ cases, subtasks: loadSubtaskCfg(pid) });
}

export function pump() {
  // 远程节点有独立的并发额度；本机回退由 acquireLocalSlot 单独限流。
  const limit = Math.max(1, JUDGE_WORKERS) + remoteJudgeCapacity();
  while (!paused.value && running < limit && queue.length) {
    const job = queue.shift();
    running++;
    runningJobs.set(job, { ...jobSummary(job), started_at: Date.now() });
    runJob(job).finally(() => { runningJobs.delete(job); running--; setImmediate(pump); });
  }
}

async function runJob(job) {
  // 仅在本次任务执行期间才把 sid 视为可取消：用局部标记记录取消状态，避免把
  // 之前中止遗留的 cancelSet 标记当成当前任务已取消，导致任务直接返回、状态永远停在 PENDING。
  const cancelSid = job.sid;
  if (cancelSid && cancelSet.has(cancelSid)) {
    // 防御：上一个任务异常退出时可能留下 cancelSet 标记，此时直接清理后继续执行。
    cancelSet.delete(cancelSid);
  }
  db.prepare("UPDATE submissions SET status='JUDGING' WHERE id=?").run(job.sid);
  let cases = job.cases;
  let genInfo = null;
  let prepareError = '';
  let pRow = null;
  let casesBytes = 0;
  try {
    pRow = db.prepare('SELECT tags,data_mode,binary_judge,binary_threshold FROM problems WHERE id=?').get(job.pid);
    // 子任务配置（是否捆绑、依赖）在每次评测时读取题目当前 config.json。
    job.subtasks = loadSubtaskCfg(job.pid);
    if (normalizeDataMode(pRow?.data_mode) === 'generated') {
      // 生成式数据：每次评测生成新的随机基础 seed；各点由 (baseSeed, pid, 点号) 确定派生。
      // 生成器在主站沙箱内运行，生成出的用例再按普通用例送本机/远程评测。
      const baseSeed = (job.gen_seed !== undefined && job.gen_seed !== null && job.gen_seed !== '')
        ? parseSeed(job.gen_seed) : randomSeed();
      const built = await generateCases(job.pid, baseSeed, job);
      cases = built.cases;
      genInfo = { mode: 'generated', base_seed: baseSeed, points: built.cases.length };
    } else {
      // 只 stat 计算整题测试数据量，判断是否可以整包发给远程节点；不读取文件内容。
      try { casesBytes = caseDataBytes(job.pid); } catch { casesBytes = 0; }
      if (!cases) cases = casesOf(job.pid);
    }
  } catch (e) {
    prepareError = e instanceof Error ? e.message : String(e);
  }
  if (prepareError) {
    db.prepare("UPDATE submissions SET status='RE',score=0,runtime=0,detail=? WHERE id=?")
      .run('生成式数据生成失败：' + prepareError, job.sid);
    if (job.sid) cancelSet.delete(job.sid);
    return;
  }
  // 二分评测配置：每次评测时读取题目当前设置；完整重测（no_binary）强制关闭。
  job.binary = job.no_binary
    ? { enabled: false, threshold: BINARY_THRESHOLD_DEFAULT }
    : binaryConfigFromRow(pRow);
  // Special Judge：仅当题目勾选了「Special Judge」标签时启用并读取 checker.cpp。
  job.specialJudge = isSpecialJudgeProblem(pRow || {});
  job.checker = job.specialJudge ? readChecker(job.pid) : '';
  // 交互题 / 通信题：勾选「交互题」或「通信题」标签时启用（评测还要求同时勾选 Special Judge 并配置 checker.cpp 与 interactive_lib.cpp）。
  job.interactive = isInteractiveTag(pRow || {});
  job.communication = isCommunicationTag(pRow || {});
  job.interactiveLib = job.interactive ? readInteractiveLib(job.pid) : '';
  // 评测进度：先把全部测试点结构写入 detail，评测中逐步追加已完成的测试点结果。
  // 远程评测节点一次性返回全部结果，期间保持只有结构（全部显示评测中）；本机评测逐点更新。
  const progressBase = buildProgressDetail({ cases, subtasks: job.subtasks, gen: genInfo });
  let lastProgressKey = null;
  const writeProgress = done => {
    if (!job.sid) return;
    try {
      const clean = Array.isArray(done) ? done.filter(Boolean) : [];
      const key = clean.map(r => `${r.case}:${r.status}`).join(',');
      if (key === lastProgressKey) return;
      lastProgressKey = key;
      const payload = JSON.stringify({ ...progressBase, results: clean });
      db.prepare("UPDATE submissions SET detail=? WHERE id=? AND status='JUDGING'").run(payload, job.sid);
    } catch { /* 进度写入失败不影响评测 */ }
  };
  writeProgress([]);
  // normalizeJob guarantees `language`; the inline fallback also protects jobs
  // injected by older callers that still enqueue a raw object.
  const language = String(job.language || job.lang || '');
  try {
    let result = null;
    if (hasEnabledJudgeNodes() && casesBytes <= REMOTE_CASES_MAX_BYTES) {
      // 远程优先：发送前先探测节点健康，异常自动换下一台；全部失败返回 null 回退本机。
      // 测试数据总量超过 REMOTE_CASES_MAX_BYTES 的题目不走远程（见 casesOf / 常量说明）。
      result = await runRemoteJob(job, cases, { isCancelled: () => cancelSet.has(cancelSid) });
    }
    if (!result) {
      const release = await acquireLocalSlot();
      try {
        result = await judgeCode(job.code, language, cases, job.scoring || 'average',
          {
            sid: job.sid, uid: job.uid, username: job.username, lang: language, rejudge: job.rejudge,
            binary: job.binary, subtasks: job.subtasks, o2: !!job.o2,
            specialJudge: !!job.specialJudge, checker: job.checker || '',
            interactive: !!job.interactive, interactiveLib: job.interactiveLib || '',
            communication: !!job.communication,
            onProgress: writeProgress,
          });
      } finally { release(); }
    }
    if (cancelSid && cancelSet.has(cancelSid) && result.status !== 'CANCELLED') {
      result = { status: 'CANCELLED', score: 0, runtime: 0, detail: '本次评测已被管理员中止。' };
    }
    if (genInfo && result && typeof result.detail === 'string') {
      try {
        const d = JSON.parse(result.detail);
        if (d && typeof d === 'object' && !Array.isArray(d)) {
          d.gen = { ...genInfo };
          const fail = Array.isArray(d.results) ? d.results.find(x => x && x.status && x.status !== 'AC') : null;
          if (fail) {
            const ci = intOr(fail.case, 0);
            if (ci >= 1) {
              // 只额外记录首个错误测试点的 seed，便于复现该点数据（<=10 位十进制数字）。
              const ps = derivePointSeed(genInfo.base_seed, job.pid, ci);
              d.gen.first_fail = { case: ci, seed: ps };
              fail.gen_seed = ps;
            }
          }
          result = { ...result, detail: JSON.stringify(d) };
        }
      } catch { /* detail 不是 JSON 时保持原样 */ }
    }
    db.prepare('UPDATE submissions SET status=?,score=?,runtime=?,detail=? WHERE id=?')
      .run(result.status, result.score || 0, result.runtime || 0, result.detail || '', job.sid);
  } catch (e) {
    db.prepare("UPDATE submissions SET status='RE',score=0,detail=? WHERE id=?").run(String(e), job.sid);
  } finally {
    if (cancelSid) cancelSet.delete(cancelSid);
  }
}

export function readSubmissionCode(row) {
  const p = findSubmissionCodePath(row);
  if (!p) return '';
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}

// 批量重测的 O2 选项：未传/空表示保留各记录原有设置；true/false 表示统一启用/关闭并写回记录。
export function parseO2Option(v) {
  if (v === undefined || v === null || v === '') return null;
  return v === true || v === 1 || v === '1' || v === 'true';
}

export function rejudge(sid, { full = false, o2 } = {}) {
  const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(intOr(sid));
  if (!row) throw new ValueError('提交记录不存在');
  const p = db.prepare('SELECT * FROM problems WHERE id=?').get(row.problem_id);
  const code = readSubmissionCode(row);
  if (!code) return false;
  // 重新排队前清除该提交可能残留的取消标记：否则新任务会被当成已取消而直接返回，
  // 状态永远停在 PENDING 且不再参与后续评测。
  cancelSet.delete(row.id);
  // O2 仅对 C++14 / ++C 生效；重测时如指定了 O2 选项，同步更新记录里的 O2 标记。
  const allowsO2 = row.language === 'cpp14' || row.language === 'plusc';
  const override = o2 === undefined || o2 === null ? null : !!o2;
  const nextO2 = override === null ? (allowsO2 && Number(row.o2) ? 1 : 0) : (allowsO2 && override ? 1 : 0);
  let progressJson = '';
  try { progressJson = JSON.stringify(progressFromProblem(row.problem_id)); } catch { /* ignore */ }
  if (override === null) {
    db.prepare("UPDATE submissions SET status='PENDING',score=0,detail=? WHERE id=?").run(progressJson, row.id);
  } else {
    db.prepare("UPDATE submissions SET status='PENDING',score=0,detail=?,o2=? WHERE id=?").run(progressJson, nextO2, row.id);
  }
  enqueueJob({ sid: row.id, pid: row.problem_id, code, language: row.language, scoring: p?.scoring || 'average', uid: row.uid, username: row.username, rejudge: true, no_binary: !!full, o2: nextO2 === 1 });
  return true;
}

// Delete a submission record and its code directory. Directory removal is
// best-effort: an undeletable folder must never turn "record deleted" into a 500.
export function deleteSubmission(sid, { silent = false } = {}) {
  const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(intOr(sid));
  if (!row) { if (silent) return false; throw new ValueError('提交记录不存在'); }
  // Clear references so foreign keys never dangle after the record is gone.
  db.prepare('UPDATE hacks SET sid=0 WHERE sid=?').run(row.id);
  db.prepare('DELETE FROM submissions WHERE id=?').run(row.id);
  try {
    const dirs = fs.existsSync(USERS_DIR) ? fs.readdirSync(USERS_DIR).filter(d => d.startsWith(`${row.uid}_`)) : [];
    for (const dir of dirs) {
      for (const target of [
        path.join(USERS_DIR, dir, String(row.id)),
        path.join(USERS_DIR, dir, 'submissions', String(row.id)),
      ]) {
        try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
  } catch { /* code directory is an attachment; failure must not fail the request */ }
  return true;
}

export function drain() { pump(); }

// Canonical job shape. Both submit() and rejudge() funnel through here so a
// missing/renamed language field can never silently fall through to Python.
export function normalizeJob(raw = {}) {
  const inner = raw.job && typeof raw.job === 'object' ? raw.job : {};
  return {
    sid: intOr(raw.sid ?? inner.sid),
    code: String(raw.code ?? ''),
    language: String(raw.language || raw.lang || inner.language || inner.lang || ''),
    pid: intOr(raw.pid),
    contestId: intOr(raw.contestId),
    scoring: raw.scoring || 'average',
    uid: intOr(raw.uid ?? inner.uid),
    username: String(raw.username || inner.username || ''),
    rejudge: !!raw.rejudge,
    no_binary: !!raw.no_binary,
    o2: !!raw.o2,
    enqueued_at: intOr(raw.enqueued_at) || Date.now(),
    ...(Array.isArray(raw.subtasks) ? { subtasks: raw.subtasks } : {}),
    ...(raw.cases ? { cases: raw.cases } : {}),
  };
}

// 队列条目的可视摘要（不包含代码/用例等大字段）。
function jobSummary(job = {}) {
  return {
    sid: intOr(job.sid), pid: intOr(job.pid), uid: intOr(job.uid),
    username: String(job.username || ''), language: String(job.language || ''),
    rejudge: !!job.rejudge, full: !!job.no_binary,
    o2: !!job.o2,
    scoring: job.scoring || 'average',
    enqueued_at: intOr(job.enqueued_at),
  };
}

export function enqueueJob(job) {
  queue.push(normalizeJob(job));
  setImmediate(pump);
}

export function judgeQueueStatus() {
  const queueItems = queue.map(jobSummary);
  const limit = 300;
  return {
    queued: queue.length, running, paused: paused.value, workers: JUDGE_WORKERS,
    sandbox: sandboxInfo(), remote: remoteJudgeSummary(),
    queue_items: queueItems.slice(0, limit),
    queue_items_truncated: Math.max(0, queueItems.length - limit),
    running_items: Array.from(runningJobs.values()),
  };
}

export function pauseJudge(on) { paused.value = !!on; if (!paused.value) setImmediate(pump); return paused.value; }
export function stopAllJudges() {
  // 所有入队 + 正在执行的任务一并取消：只处理 queue 会漏掉正在执行的任务，
  // 且会把 sid 永久残留在 cancelSet 里，导致之后重测的新任务被误判为已取消。
  const queuedIds = new Set(queue.map(j => j.sid).filter(Boolean));
  const runningIds = new Set(Array.from(runningJobs.keys()).map(j => j.sid).filter(Boolean));
  const ids = new Set([...queuedIds, ...runningIds]);
  queue.length = 0;
  const stmt = db.prepare("UPDATE submissions SET status='CANCELLED',detail='本次评测已被管理员中止。' WHERE id=? AND status IN ('PENDING','JUDGING')");
  for (const sid of ids) {
    if (runningIds.has(sid)) cancelSet.add(sid); // 仅正在执行的任务需要取消标记；runJob 结束时会删除
    cancelRemoteJob(sid);
    stmt.run(sid);
  }
  // 排队中的任务已被清出队列、没有 runJob 去清理标记，确保它们不在 cancelSet 里。
  for (const sid of queuedIds) if (!runningIds.has(sid)) cancelSet.delete(sid);
  return ids.size;
}
export function cancelJudge(sid) {
  const id = intOr(sid);
  const isRunning = Array.from(runningJobs.keys()).some(j => j.sid === id);
  if (isRunning) cancelSet.add(id);
  cancelRemoteJob(id);
  db.prepare("UPDATE submissions SET status='CANCELLED',detail='本次评测已被管理员中止。' WHERE id=? AND status IN ('PENDING','JUDGING')").run(id);
  // 没有运行中的任务消费的取消标记直接清掉，避免残留影响后续重测。
  if (!isRunning) cancelSet.delete(id);
  return true;
}

export function failStalePending() {
  const info = db.prepare("UPDATE submissions SET status='CANCELLED',detail='服务重启，评测已中止' WHERE status IN ('PENDING','JUDGING')").run();
  return info.changes;
}

// 服务重启后恢复中断的评测：提交在入库时已持久化代码文件，这里重新读取并重新入队。
export function resumeStalePending({ enqueue = enqueueJob } = {}) {
  const rows = db.prepare("SELECT * FROM submissions WHERE status IN ('PENDING','JUDGING') ORDER BY id ASC").all();
  let n = 0;
  for (const row of rows) {
    const code = readSubmissionCode(row);
    if (!code) {
      db.prepare("UPDATE submissions SET status='RE',score=0,runtime=0,detail=? WHERE id=?")
        .run('服务重启：提交代码文件缺失，无法恢复评测。', row.id);
      continue;
    }
    const p = db.prepare('SELECT scoring FROM problems WHERE id=?').get(row.problem_id);
    let progressJson = '';
    try { progressJson = JSON.stringify(progressFromProblem(row.problem_id)); } catch { /* ignore */ }
    db.prepare("UPDATE submissions SET status='PENDING',score=0,runtime=0,detail=? WHERE id=?").run(progressJson, row.id);
    enqueue({
      sid: row.id, pid: row.problem_id, code, language: row.language,
      scoring: p?.scoring || 'average', uid: row.uid, username: row.username,
      o2: !!row.o2,
    });
    n++;
  }
  return n;
}

function userPassedProblem(uid, pid) {
  const u = Number(uid) || 0; const p = intOr(pid);
  if (!u || !p) return false;
  return !!db.prepare("SELECT 1 AS x FROM submissions WHERE uid=? AND problem_id=? AND status='AC' LIMIT 1").get(u, p);
}

// 提交者是否开启「公开代码」（默认开启；旧数据列为空时也按开启处理）。
function submitterPublicCode(uid) {
  const row = db.prepare('SELECT public_code FROM users WHERE uid=?').get(Number(uid) || 0);
  if (!row) return false;
  return row.public_code === null || row.public_code === undefined ? true : Number(row.public_code) !== 0;
}

// 该提交所属比赛是否尚未结束（进行中/封榜期间不因「已通过此题」放开他人代码）。
function submissionContestOngoing(row) {
  const cid = intOr(row.contest_id);
  if (!cid) return false;
  const ct = db.prepare('SELECT end_time FROM contests WHERE id=?').get(cid);
  if (!ct || !ct.end_time) return false;
  return String(ct.end_time) >= nowStr();
}

// 哪些人可以查看某条提交的代码与评测详情：
// 本人、超级管理员、题目出题人、题目/比赛管理组成员，以及提交管理/重测管理/对应比赛管理权限；
// 以及「已通过该题」的普通用户（前提是提交者开启了公开代码、且不是进行中的比赛提交）。
export function canViewSubmissionCode(user, row, problem = null) {
  if (!user || !row) return false;
  if (Number(user.uid) === Number(row.uid) || isSuperUser(user)) return true;
  if (hasPerm(user, 'submit') || hasPerm(user, 'rejudge')) return true;
  const p = problem && problem.owner_uid !== undefined
    ? problem : db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(row.problem_id);
  if (p && Number(user.uid) === Number(p.owner_uid)) return true;
  if (hasPerm(user, 'problem')) return true;
  if (intOr(row.contest_id) > 0) {
    if (hasPerm(user, 'contest')) return true;
    const ct = db.prepare('SELECT owner_uid FROM contests WHERE id=?').get(row.contest_id);
    if (ct && Number(user.uid) === Number(ct.owner_uid)) return true;
    if (db.prepare('SELECT 1 AS x FROM contest_managers WHERE contest_id=? AND uid=?').get(row.contest_id, user.uid)) return true;
  }
  const viewerUid = Number(user.uid) || 0;
  if (viewerUid > 0 && userPassedProblem(viewerUid, row.problem_id)
    && submitterPublicCode(row.uid) && !submissionContestOngoing(row)) return true;
  return false;
}

// 无权查看代码的人仍可看到测试点信息，但需要去掉会泄露测试数据的字段（期望输出/实际输出/错误输出/gen_seed）。
const REDACTED_CASE_FIELDS = ['expected', 'got', 'stderr', 'gen_seed'];
export function redactSubmissionDetail(detail) {
  if (!detail || typeof detail !== 'object') return detail;
  const out = { ...detail };
  if (Array.isArray(out.results)) {
    out.results = out.results.map(r => {
      if (!r || typeof r !== 'object') return r;
      const c = { ...r };
      for (const k of REDACTED_CASE_FIELDS) delete c[k];
      return c;
    });
  }
  // 生成式数据不向无权查看代码的人暴露可复现数据的 seed。
  if (out.gen) delete out.gen;
  return out;
}

export function sandboxStatus() {
  return { info: sandboxInfo(), checks: sandboxSelftest(), anomalies: sandboxAnomalies(20) };
}
