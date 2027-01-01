// Sandbox-only judging core. No database / site imports here so the standalone
// judge node (server/src/judge-node.js) can run with just Node + bubblewrap +
// the compiler toolchain.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, RUN_DIR, JUDGE_WORKERS, LANGS, MB, ALLOW_UNSANDBOXED } from '../config.js';
import { intOr } from '../util.js';
import { run as sandboxRun, runInteractive, ENABLED, IS_LINUX, sandboxReject, sessionEnd } from '../sandbox.js';
import { normalizeBinaryThreshold, runBinaryProbePlan } from './binaryJudge.js';
import { buildSubtaskPlan, runWithSubtasks } from './subtasks.js';

// Submission ids that have been cancelled (by the admin panel). Local and remote
// judges consult this set; judgeCode's finally block clears it after a local run.
export const cancelSet = new Set();

export function normalize(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim();
}

// 去掉 C/C++ 源码里的注释与字符串/字符字面量，再进行安全关键词检查，避免误伤正常字面量。
// 处理前先拼接反斜杠续行（C++ 翻译阶段先于注释/字面量识别），防止用续行拆分关键词绕过。
function stripCppForSafety(source) {
  const s = String(source || '').replace(/\\\r?\n/g, '');
  const n = s.length;
  let out = ''; let i = 0;
  const isIdent = c => /[A-Za-z0-9_]/.test(c || '');
  while (i < n) {
    const ch = s[i]; const nx = s[i + 1];
    if (ch === '/' && nx === '/') {
      i += 2;
      while (i < n && s[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && nx === '*') {
      i += 2;
      while (i + 1 < n && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      out += ' ';
      continue;
    }
    // C++ 原始字符串 R"delim(...)delim"，跳过其中内容（含 u8R/uR/UR/LR 前缀形式）。
    if (ch === 'R' && nx === '"') {
      let j = i + 2; let delim = '';
      while (j < n && s[j] !== '(' && s[j] !== '\n' && delim.length <= 16) { delim += s[j]; j++; }
      if (j < n && s[j] === '(') {
        const endTag = `)${delim}"`;
        const k = s.indexOf(endTag, j + 1);
        if (k !== -1) { i = k + endTag.length; out += '""'; continue; }
      }
    }
    // C++14 数字分隔符 1'000：前一个字符是标识符/数字时不当字符字面量。
    if (ch === '\'' && isIdent(s[i - 1])) { out += ch; i++; continue; }
    if (ch === '"' || ch === '\'') {
      const quote = ch; i++;
      while (i < n) {
        if (s[i] === '\\') { i += 2; continue; }
        if (s[i] === quote) { i++; break; }
        if (s[i] === '\n') break;
        i++;
      }
      out += quote === '"' ? '""' : "''";
      continue;
    }
    out += ch; i++;
  }
  return out;
}

// C++ / ++C 提交禁止手动使用 #pragma、内联汇编、优化属性等绕过评测的手段。
function cppSafetyReason(code) {
  const clean = stripCppForSafety(code).replace(/%:/g, '#');
  if (/^\s*#\s*pragma\b/m.test(clean)) return '出于评测公平，代码中不允许使用 #pragma 预处理指令。';
  if (/\b_Pragma\b/.test(clean)) return '出于评测公平，代码中不允许使用 _Pragma 操作符。';
  // 去掉预处理 include 行后再查汇编关键字，避免 #include <asm/...> 之类的路径误伤。
  const body = clean.replace(/^\s*#\s*include\b[^\n]*/gm, '');
  if (/\b(?:__asm__|__asm|_asm|asm)\b/.test(body)) return '出于评测公平，代码中不允许使用内联汇编（asm / __asm__）。';
  if (/\b__attribute__\s*\(\(\s*(?:_+)?(?:optimize|target|naked)(?:_+)?\b/.test(body)) {
    return '出于评测公平，代码中不允许使用 __attribute__((optimize/target/naked)) 等手动优化属性。';
  }
  return '';
}

export function checkCodeSafety(code, lang) {
  const c = String(code || '');
  if (lang === 'python3' && /(?:^|\n)\s*(?:import\s+os|from\s+os\s+import|__import__\s*\(\s*['"]os)/.test(c)) return [false, '出于安全考虑，提交代码不允许 import os。'];
  if (lang === 'cpp14' || lang === 'plusc') {
    const why = cppSafetyReason(c);
    if (why) return [false, why];
  }
  return [true, ''];
}

// C++14 / ++C 的编译参数：
// - 默认不启用 O2（g++ 默认 -O0；++g 默认 O0），只有提交/自测显式勾选 o2 时才加 -O2。
// - 评测环境（onlineJudge）下给 ++g 传 -DONLINE_JUDGE=hywoi，禁止 #pragma 与手动定义 ONLINE_JUDGE；
//   生成器/内部编译不传 onlineJudge，保持原有能力。
export function compileArgs(lang, file, outFile, job = {}) {
  const wantO2 = !!job.o2;
  if (lang === 'cpp14') {
    const args = ['-std=c++14'];
    if (wantO2) args.push('-O2');
    args.push('-pipe', file, '-o', outFile);
    return args;
  }
  if (lang === 'plusc') {
    const args = [];
    if (wantO2) args.push('-O2');
    if (job.onlineJudge) args.push('-DONLINE_JUDGE=hywoi');
    args.push(file, '-o', outFile);
    return args;
  }
  return null;
}

function gppPath() {
  return process.env.HYWOJ_GPP || (fs.existsSync(path.join('toolchain', 'mingw64', 'bin', 'g++.exe')) ? path.join(BASE, 'toolchain', 'mingw64', 'bin', 'g++.exe') : (process.platform === 'win32' ? 'g++.exe' : 'g++'));
}

// Special Judge 校验器（checker.cpp）：与洛谷一致采用 testlib 格式，编译参数 g++ -fno-asm -std=c++14 -O2。
// 把内置的 testlib.h 复制到工作目录，使 checker.cpp 的 #include "testlib.h" 可直接找到。
export async function compileChecker(source, workdir, job = {}) {
  const src = String(source ?? '');
  if (!src.trim()) return [false, 'checker.cpp 源码为空', null];
  fs.writeFileSync(path.join(workdir, 'checker.cpp'), src, 'utf8');
  try {
    const testlib = fileURLToPath(new URL('./testlib.h', import.meta.url));
    fs.copyFileSync(testlib, path.join(workdir, 'testlib.h'));
  } catch (e) {
    return [false, `缺少 testlib.h：${e && e.message ? e.message : e}`, null];
  }
  const outFile = path.join(workdir, 'checker');
  // testlib.h 体积较大，-O2 编译在低配机器上可能需要十几秒，超时留足余量。
  const r = await awaitRun([gppPath(), '-fno-asm', '-std=c++14', '-O2', path.join(workdir, 'checker.cpp'), '-o', outFile], workdir, 60, job, true);
  if (!r.ok) return [false, decode(r.stderr).slice(0, 4000) || 'checker 编译失败', null];
  return [true, '', [outFile]];
}

// 解析 testlib checker 退出码：
//   0=_ok(AC) 1=_wa(WA) 2=_pe/_unexpected_eof(按 WA+格式错误处理，洛谷不支持 PE)
//   3=_fail(checker 异常) 4=_dirt(按 WA) 7=_points(部分分，stderr 首数字为比例)
//   testlib quitf(_pc(n)) 退出码 n（9~100 视为百分比部分分）
export function parseTestlibExit(rc, stderr = '') {
  const raw = String(stderr || '').trim();
  // testlib 在 stderr 前输出 verdict 前缀（ok / wrong answer / wrong output format / points 等）。
  const strip = s => String(s || '')
    .replace(/^\s*(?:ok|wrong answer|wrong output format|FAIL|points|unexpected eof|partially correct\s*\(\d+\))\s*/i, '')
    .trim();
  const msg = strip(raw);
  if (rc === 0) return { status: 'AC', message: msg };
  if (rc === 1) return { status: 'WA', message: msg };
  if (rc === 2 || rc === 4) return { status: 'WA', format: true, message: msg };
  if (rc === 3) return { status: 'RE', checkerFail: true, message: msg };
  if (rc === 7) {
    const m = /^(-?(?:\d+)(?:\.\d+)?)(?:\s+([\s\S]*))?$/.exec(msg);
    let ratio = m ? Number(m[1]) : 0;
    if (!Number.isFinite(ratio)) ratio = 0;
    if (ratio > 1 && ratio <= 100) ratio /= 100;
    ratio = Math.max(0, Math.min(1, ratio));
    return { status: 'PC', ratio, message: m && m[2] ? String(m[2]).trim() : '' };
  }
  if (rc >= 9 && rc <= 100) {
    return { status: 'PC', ratio: Math.max(0, Math.min(1, rc / 100)), message: msg };
  }
  return { status: 'RE', abnormal: true, message: msg || `退出码 ${rc}` };
}

export async function compile(lang, code, workdir, job = {}) {
  // 评测/自测编译用户代码时再次校验，避免绕过上层入口直接调用 compile 漏检。
  if (job.onlineJudge && (lang === 'cpp14' || lang === 'plusc')) {
    const [safe, reason] = checkCodeSafety(code, lang);
    if (!safe) return [false, reason, null];
  }
  let source = String(code);
  if (job.interactiveLib) {
    // 交互题：交互库像洛谷一样预包含在选手源码之前，选手代码可直接调用交互库中的函数；仅支持 C++14。
    if (lang !== 'cpp14') return [false, '交互题仅支持使用 C++14 语言提交', null];
    fs.writeFileSync(path.join(workdir, 'interactive_lib.cpp'), String(job.interactiveLib), 'utf8');
    source = '#include "interactive_lib.cpp"\n' + source;
  }
  const ext = LANGS[lang]?.ext || 'txt';
  const file = path.join(workdir, `main.${ext}`);
  fs.writeFileSync(file, source, 'utf8');
  const cpp = gppPath();
  const py = process.env.HYWOJ_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const cqq = process.env.HYWOJ_CQQ || path.join(BASE, 'toolchain', process.platform === 'win32' ? '++g.exe' : '++g');
  const outFile = path.join(workdir, 'main');
  if (lang === 'cpp14') {
    const r = await awaitRun([cpp, ...compileArgs(lang, file, outFile, job)], workdir, 20, job, true);
    if (!r.ok) return [false, decode(r.stderr).slice(0, 4000) || '编译失败', null];
    return [true, '', [outFile]];
  }
  if (lang === 'plusc') {
    const r = await awaitRun([cqq, ...compileArgs(lang, file, outFile, job)], workdir, 20, job, true);
    if (!r.ok) return [false, decode(r.stderr).slice(0, 4000) || '++C 编译失败', null];
    return [true, '', [outFile]];
  }
  return [true, '', [py, file]];
}

function decode(b) { return Buffer.isBuffer(b) ? b.toString('utf8') : String(b || ''); }

async function awaitRun(cmd, workdir, timeout, job, writable = false) {
  const r = await sandboxRun(cmd, { workdir, timeout, writable, token: String(job.sid || ''), guard: false });
  return { ok: r.returncode === 0 && !r.error, stderr: r.stderr, stdout: r.stdout, ...r };
}

function rcNote(rc) {
  const signals = { 11: 'SIGSEGV（段错误，通常是数组越界或空指针）', 8: 'SIGFPE（浮点异常，通常是除零）', 6: 'SIGABRT（异常终止）', 9: 'SIGKILL（被强制结束）', 31: 'SIGSYS（触发了沙箱的 syscall 拦截，可能尝试创建进程或提权）' };
  return rc > 128 ? signals[rc - 128] || `进程被信号 ${rc - 128} 终止` : '';
}

function mleText(peak, limit) {
  return `运行内存 ${peak ? (peak / MB).toFixed(1) + ' MB' : '超过限制'}，题目上限 ${(limit / MB).toFixed(1)} MB。`;
}

// 交互题 / 通信题单测试点：同时启动交互器（checker.cpp，registerInteraction）与选手程序，
// 通过 stdin/stdout 管道双向实时交互；判定仍按 testlib 退出码（_ok / _wa / _points 等）。
// 通信题（勾选「通信题」标签）额外允许选手进程 fork（洛谷通信库在 interactive_lib 内以子进程方式依次运行各角色）。
async function judgeInteractiveCase({ checkerCmd, runCmd, index, input, workdir, tl, mem, sc, sid, communication = false }) {
  const i = index;
  const inFile = `hy_${i}.in`;
  const outFile = `/tmp/hy_${i}.out`; // 容器内 /tmp 为独立 tmpfs，可写且不与选手沙箱共享
  const base = { case: i + 1, runtime: 0, memory: 0, limit_ms: tl, limit_mem: mem, interactive: true, spj: true };
  try {
    fs.writeFileSync(path.join(workdir, inFile), input, 'utf8');
  } catch (e) {
    return { ...base, status: 'RE', score: 0, detail: `交互题输入文件写入失败：${e && e.message ? e.message : e}` };
  }
  const playDir = path.dirname(runCmd[0]);
  let pair;
  try {
    pair = await runInteractive(
      { cmd: [checkerCmd, inFile, outFile], options: { workdir, token: String(sid || ''), guard: true, memBytes: Math.max(mem, 256 * MB) } },
      {
        cmd: runCmd,
        options: {
          workdir: playDir, token: String(sid || ''), guard: true, memBytes: mem,
          // 通信题允许选手沙箱内创建子进程（通信库通过 fork + pipe + execve(/proc/self/exe) 运行各角色）。
          ...(communication ? { extraEnv: { HYWOJ_ALLOW_FORK: '1' } } : {}),
        },
      },
      { timeout: Math.max(1, tl / 1000 * 1.5 + 0.5) },
    );
  } finally {
    try { fs.unlinkSync(path.join(workdir, inFile)); } catch { /* ignore */ }
  }
  const cr = pair.a; const pr = pair.b;
  base.runtime = Math.max(0, Math.round(pair.wall || pair.elapsed || 0));
  base.memory = pr.memory_peak || 0;
  if (pair.error) return { ...base, status: 'RE', score: 0, detail: `交互评测启动失败：${pair.error}` };
  if (pair.timedOut) return { ...base, status: 'TLE', score: 0 };
  if (pair.flowExceeded) return { ...base, status: 'OLE', score: 0, detail: '交互输入输出总量超过上限，判为 OLE。' };
  if (cr.error) return { ...base, status: 'RE', score: 0, detail: `交互器启动失败：${cr.error}` };
  if (cr.memory_exceeded) return { ...base, status: 'RE', score: 0, detail: '交互器内存超限，请检查题目 checker.cpp 配置。' };
  if (pr.memory_exceeded || (pr.returncode !== 0 && pr.memory_peak > 0 && pr.memory_peak >= mem * 0.85)) {
    return { ...base, status: 'MLE', score: 0, detail: mleText(pr.memory_peak || 0, mem) };
  }
  if ((Number(pr.cpu_ms) || 0) > tl) return { ...base, status: 'TLE', score: 0 };
  // 选手先于交互器异常退出（崩溃/非零退出）时判 RE；若交互器已先给出判定再关闭管道导致选手非零退出，则按交互器判定。
  const playerEndedFirst = !!pr.exitAt && (!cr.exitAt || pr.exitAt < cr.exitAt);
  if (playerEndedFirst && pr.returncode !== 0 && !pr.killed) {
    const err = decode(pr.stderr).trim().slice(0, 800);
    const note = rcNote(pr.returncode);
    return { ...base, status: 'RE', score: 0, stderr: note ? `${err}\n${note}`.trim() : err, returncode: pr.returncode };
  }
  const verdict = parseTestlibExit(cr.returncode, decode(cr.stderr));
  if (verdict.status === 'AC') {
    return { ...base, status: 'AC', score: sc, ...(verdict.message ? { detail: verdict.message.slice(0, 300) } : {}) };
  }
  if (verdict.status === 'PC') {
    const ratio = Number(verdict.ratio) || 0;
    const earned = sc > 0 ? Math.round(sc * ratio) : 0;
    return { ...base, status: 'PC', score: earned, ratio,
      detail: verdict.message ? verdict.message.slice(0, 300) : `交互器给出部分分 ${Math.round(ratio * 100)}%` };
  }
  if (verdict.status === 'WA') {
    const prefix = verdict.format ? '交互输出格式错误' : '答案错误';
    return { ...base, status: 'WA', score: 0, detail: verdict.message ? `${prefix}：${verdict.message}`.slice(0, 300) : `交互器判定为${prefix}` };
  }
  if (verdict.checkerFail) {
    return { ...base, status: 'RE', score: 0, detail: `交互器异常（_fail）：${(verdict.message || '无错误信息').slice(0, 300)}` };
  }
  return { ...base, status: 'RE', score: 0, detail: `交互器异常退出（退出码 ${cr.returncode}）：${(verdict.message || '无错误信息').slice(0, 300)}` };
}

export async function judgeCode(code, lang, cases, scoring = 'average', job = {}) {
  const sid = intOr(job.sid);
  if (sid && cancelSet.has(sid)) return { status: 'CANCELLED', score: 0, runtime: 0, detail: '本次评测已被管理员中止。' };
  const [safe, reason] = checkCodeSafety(code, lang);
  if (!safe) return { status: 'CE', score: 0, runtime: 0, detail: reason };
  if (IS_LINUX && !ENABLED && !ALLOW_UNSANDBOXED) return { status: 'RE', score: 0, runtime: 0, detail: '服务器未启用评测沙箱，评测已被拒绝（fail-closed）。' };
  const workdir = path.join(RUN_DIR, `judge_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(workdir, { recursive: true });
  let progressTimer = null;
  try {
    // Special Judge：题目勾选了 Special Judge 标签（或远程载荷带 checker）时先编译 checker.cpp。
    const useSpj = !!job.specialJudge || String(job.checker || '').trim() !== '';
    const interactive = !!job.interactive;
    const communication = !!job.communication;
    if (interactive && !useSpj) {
      return { status: sid && cancelSet.has(sid) ? 'CANCELLED' : 'RE', score: 0, runtime: 0,
        detail: '本题是交互题/通信题（勾选了「交互题」或「通信题」标签），还需要同时勾选「Special Judge」标签并配置 checker.cpp 与 interactive_lib.cpp 才能评测。' };
    }
    if (interactive && !String(job.interactiveLib || '').trim()) {
      return { status: sid && cancelSet.has(sid) ? 'CANCELLED' : 'RE', score: 0, runtime: 0,
        detail: '本题是交互题/通信题，但尚未配置 interactive_lib.cpp，无法评测。' };
    }
    let checkerCmd = null;
    if (useSpj) {
      const src = String(job.checker || '');
      if (!src.trim()) {
        return { status: 'RE', score: 0, runtime: 0, detail: '本题勾选了 Special Judge 标签，但尚未配置 checker.cpp，无法评测。' };
      }
      const [cok, cmsg, ccmd] = await compileChecker(src, workdir, job);
      if (!cok) {
        return { status: sid && cancelSet.has(sid) ? 'CANCELLED' : 'RE', score: 0, runtime: 0,
          detail: `Special Judge 校验器（checker.cpp）编译失败：${String(cmsg).split(workdir).join('')}` };
      }
      checkerCmd = ccmd?.[0] || null;
      if (sid && cancelSet.has(sid)) return { status: 'CANCELLED', score: 0, runtime: 0, detail: '本次评测已被管理员中止。' };
    }
    const [ok, msg, runCmdRaw] = await compile(lang, code, workdir, { ...job, onlineJudge: true });
    if (!ok) return { status: sid && cancelSet.has(sid) ? 'CANCELLED' : 'CE', score: 0, runtime: 0, detail: String(msg).split(workdir).join('') };
    if (sid && cancelSet.has(sid)) return { status: 'CANCELLED', score: 0, runtime: 0, detail: '本次评测已被管理员中止。' };
    let runCmd = runCmdRaw;
    if (interactive) {
      // 交互题：选手程序放入独立的只读沙箱目录，仅挂载可执行文件，看不到 checker 与测试点输入文件。
      const playDir = path.join(workdir, 'play');
      try {
        fs.mkdirSync(playDir, { recursive: true });
        const playerBin = path.join(playDir, 'main');
        fs.copyFileSync(runCmd[0], playerBin);
        fs.chmodSync(playerBin, 0o755);
        runCmd = [playerBin, ...runCmd.slice(1)];
      } catch (e) {
        return { status: sid && cancelSet.has(sid) ? 'CANCELLED' : 'RE', score: 0, runtime: 0,
          detail: `交互题运行环境准备失败：${e && e.message ? e.message : e}` };
      }
    }
    // 单个提交内部并行跑测试点的数量；远程节点可通过 job.case_workers 避免与作业并发叠加过载。
    // 交互题 / 通信题固定逐测试点先后评测（单核），避免多方通信进程互相抢占资源与干扰计时。
    const caseWorkers = interactive
      ? 1
      : Math.min(intOr(job.case_workers) || JUDGE_WORKERS, Math.max(1, cases.length));
    let firstAbort = null;
    const results = new Array(cases.length);
    // 评测进度回调（主站用于把已完成的测试点实时写入提交记录）；远程节点不传该回调。
    if (typeof job.onProgress === 'function') {
      let lastKey = '';
      const emit = () => {
        try {
          const done = results.filter(Boolean).map(r => ({ ...r }));
          const key = done.map(r => `${r.case}:${r.status}`).join(',');
          if (key === lastKey) return;
          lastKey = key;
          job.onProgress(done);
        } catch { /* 进度上报失败不影响评测 */ }
      };
      progressTimer = setInterval(emit, 200);
      if (progressTimer.unref) progressTimer.unref();
    }
    // 二分评测：题目启用且阈值合法时生效；否则逐点实测。配置了子任务的题目不做二分外推。
    // 子任务规则（捆绑/依赖跳过）与二分外推互相冲突，此处以子任务规则优先。
    const subtaskPlan = buildSubtaskPlan(cases, job.subtasks);
    let binary = null;
    if (job.binary && job.binary.enabled && !subtaskPlan.active && !interactive) {
      const th = normalizeBinaryThreshold(job.binary.threshold);
      if (th !== null) binary = { threshold: th };
    }
    const runCase = async (i, { probe = false } = {}) => {
      const c = cases[i];
      const input = String(c[0] ?? ''); const expected = String(c[1] ?? '');
      const tl = intOr(c[2], 1000); const mem = intOr(c[3], 256 * MB); const sc = intOr(c[4], 0);
      // 锚点探测时放宽 wall 上限到 阈值×时限，才能观察到“超得离谱”的耗时；
      // 普通测试点仍按原 1.5×+0.5s 的 wall 上限。
      const wall = Math.max(0.5, tl / 1000 * (probe && binary ? Math.max(1.5, binary.threshold) : 1.5) + 0.5);
      const t0 = Date.now();
      try {
        if (interactive) {
          const ir = await judgeInteractiveCase({ checkerCmd, runCmd, index: i, input, workdir, tl, mem, sc, sid, communication });
          if (sid && cancelSet.has(sid)) { firstAbort = { status: 'CANCELLED', score: 0, runtime: 0, detail: '本次评测已被管理员中止。' }; return null; }
          return ir;
        }
        const r = await sandboxRun(runCmd, { workdir, stdinData: input, timeout: wall, memBytes: mem, token: String(sid || ''), guard: true });
        if (sid && cancelSet.has(sid)) { firstAbort = { status: 'CANCELLED', score: 0, runtime: 0, detail: '本次评测已被管理员中止。' }; return null; }
        // wall 超时是正常的 TLE 判定来源，不是沙箱异常；其余异常才中止。
        const timedOut = r.anomalies.some(a => a.kind === 'timeout');
        const fatalAnomalies = r.anomalies.filter(a => a.kind !== 'timeout');
        if (fatalAnomalies.length) { firstAbort = sandboxReject(fatalAnomalies); return null; }
        if (r.truncated) { firstAbort = { status: 'OLE', score: 0, runtime: 0, detail: '输出超过 128MB 上限（stdout），判为 OLE。' }; return null; }
        const cpu = r.cpu_ms || 0; const wallMs = Date.now() - t0;
        const elapsed = cpu >= 5 ? cpu : (wallMs || Date.now() - t0);
        const peak = r.memory_peak || 0;
        const base = { case: i + 1, runtime: elapsed, memory: peak, limit_ms: tl, limit_mem: mem };
        if (r.memory_exceeded || (r.returncode !== 0 && peak >= mem * 0.85)) {
          return { ...base, status: 'MLE', score: 0, detail: mleText(peak, mem) };
        }
        if (timedOut || cpu > tl) return { ...base, status: 'TLE', score: 0 };
        if (r.returncode !== 0) {
          const err = decode(r.stderr).trim().slice(0, 800);
          const note = rcNote(r.returncode);
          return { ...base, status: 'RE', score: 0, stderr: note ? `${err}\n${note}`.trim() : err, returncode: r.returncode };
        }
        const out = decode(r.stdout);
        if (checkerCmd) {
          // 与洛谷一致：checker <输入文件> <选手输出> <标准答案>。
          const spjIn = `spj_${i}.in`; const spjOut = `spj_${i}.out`; const spjAns = `spj_${i}.ans`;
          try {
            fs.writeFileSync(path.join(workdir, spjIn), input, 'utf8');
            fs.writeFileSync(path.join(workdir, spjOut), out, 'utf8');
            fs.writeFileSync(path.join(workdir, spjAns), expected, 'utf8');
          } catch (e) {
            return { ...base, status: 'RE', score: 0, spj: true, detail: `Special Judge 校验文件写入失败：${e && e.message ? e.message : e}` };
          }
          const cr = await sandboxRun([checkerCmd, spjIn, spjOut, spjAns], {
            workdir, timeout: Math.max(2, tl / 1000 * 1.5 + 0.5), memBytes: Math.max(mem, 256 * MB),
            token: String(sid || ''), guard: true,
          });
          for (const f of [spjIn, spjOut, spjAns]) { try { fs.unlinkSync(path.join(workdir, f)); } catch { /* ignore */ } }
          if (sid && cancelSet.has(sid)) { firstAbort = { status: 'CANCELLED', score: 0, runtime: 0, detail: '本次评测已被管理员中止。' }; return null; }
          const cTimedOut = cr.anomalies.some(a => a.kind === 'timeout');
          const cFatal = cr.anomalies.filter(a => a.kind !== 'timeout');
          if (cFatal.length) { firstAbort = sandboxReject(cFatal); return null; }
          if (cr.error || cTimedOut || cr.memory_exceeded || cr.truncated) {
            const why = cr.error ? cr.error : cTimedOut ? '运行超时' : cr.memory_exceeded ? '内存超限' : '输出过长';
            return { ...base, status: 'RE', score: 0, spj: true, detail: `Special Judge 校验器运行异常（${why}）` };
          }
          const verdict = parseTestlibExit(cr.returncode, decode(cr.stderr));
          if (verdict.status === 'AC') {
            return { ...base, status: 'AC', score: sc, spj: true, ...(verdict.message ? { detail: verdict.message.slice(0, 300) } : {}) };
          }
          if (verdict.status === 'PC') {
            const ratio = Number(verdict.ratio) || 0;
            const earned = sc > 0 ? Math.round(sc * ratio) : 0;
            return { ...base, status: 'PC', score: earned, ratio, spj: true,
              detail: verdict.message ? verdict.message.slice(0, 300) : `Special Judge 给出部分分 ${Math.round(ratio * 100)}%` };
          }
          if (verdict.status === 'WA') {
            const prefix = verdict.format ? '输出格式错误' : '答案错误';
            return { ...base, status: 'WA', score: 0, spj: true,
              detail: verdict.message ? `${prefix}：${verdict.message}`.slice(0, 300) : `Special Judge 判定为${prefix}` };
          }
          if (verdict.checkerFail) {
            return { ...base, status: 'RE', score: 0, spj: true,
              detail: `Special Judge 校验器异常（_fail）：${(verdict.message || '无错误信息').slice(0, 300)}` };
          }
          return { ...base, status: 'RE', score: 0, spj: true,
            detail: `Special Judge 校验器异常退出（退出码 ${cr.returncode}）：${(verdict.message || '无错误信息').slice(0, 300)}` };
        }
        if (normalize(out) === normalize(expected)) return { ...base, status: 'AC', score: sc };
        return { ...base, status: 'WA', score: 0, got: out.slice(0, 300), expected: expected.slice(0, 300) };
      } catch (e) {
        return { case: i + 1, status: 'RE', score: 0, runtime: 0, limit_ms: tl, limit_mem: mem, error: String(e) };
      }
    };
    // 先二分探测锚点（只对达到阈值的 TLE 锚点外推更大点），再并行实跑其余测试点。
    let inferredCount = 0;
    let probeCount = 0;
    let subtaskSummary = null;
    if (binary) {
      const probeResults = new Map();
      const plan = await runBinaryProbePlan(cases, binary.threshold, async ci => {
        const r = await runCase(ci, { probe: true });
        if (r) probeResults.set(ci, r);
        return r;
      }, { isCancelled: () => !!(sid && cancelSet.has(sid)) });
      probeCount = plan.probes.length;
      for (const [ci, r] of probeResults) results[ci] = r;
      if (!firstAbort && plan.inferred.length) {
        for (const inf of plan.inferred) {
          const i = inf.index;
          if (results[i]) continue;
          const a = inf.anchor;
          const tl = intOr(cases[i]?.[2], 1000);
          const mem = intOr(cases[i]?.[3], 256 * MB);
          results[i] = {
            case: i + 1, status: 'TLE', score: 0, runtime: 0, limit_ms: tl, limit_mem: mem,
            inferred: true, inferred_by: a.case,
            detail: `二分评测外推：锚点测试点 ${a.case} 实测 ${a.runtime}ms ≥ ${binary.threshold}× 时限（${a.limit_ms}ms），本测试点输入数据更大且时限不更高，预计同样超时，未实际运行；可由管理员完整重测复核。`,
          };
          inferredCount++;
        }
      }
    }
    if (!firstAbort) {
      if (subtaskPlan.active) {
        // 子任务评测：未分组测试点照常并发；捆绑子任务内按序号串行，遇首个非 AC 跳过余点；
        // 依赖子任务未通过时整个子任务跳过（跳过点在 results 中标记 SKIP，得 0 分）。
        const sub = await runWithSubtasks(cases, job.subtasks, i => runCase(i, { probe: false }), {
          workers: caseWorkers,
          isAborted: () => !!firstAbort || !!(sid && cancelSet.has(sid)),
          onResult: (i, r) => { if (r && !results[i]) results[i] = r; },
        });
        for (let i = 0; i < cases.length; i++) {
          if (!results[i] && sub.results[i]) results[i] = sub.results[i];
        }
        subtaskSummary = sub.subtasks;
      } else {
        const pending = [];
        for (let i = 0; i < cases.length; i++) if (!results[i]) pending.push(i);
        let index = 0;
        const runOne = async () => {
          while (index < pending.length && !firstAbort) {
            const i = pending[index++];
            const r = await runCase(i, { probe: false });
            if (r) results[i] = r;
          }
        };
        await Promise.all(Array.from({ length: Math.max(1, Math.min(caseWorkers, pending.length || 1)) }, runOne));
      }
    }
    const rep = sessionEnd(job, workdir);
    if (!firstAbort && rep.anomalies.length) firstAbort = sandboxReject(rep.anomalies);
    if (firstAbort) return firstAbort;
    const clean = results.filter(Boolean);
    const maxScore = cases.reduce((s, c) => s + intOr(c?.[4], 0), 0);
    let totalScore;
    if (scoring === 'average' && maxScore === 0) {
      const earned = clean.reduce((s, x) => s + (x.status === 'AC' ? 1 : x.status === 'PC' ? (Number(x.ratio) || 0) : 0), 0);
      totalScore = clean.length ? Math.round(100 * earned / clean.length) : 0;
    } else {
      totalScore = clean.reduce((s, x) => s + ((x.status === 'AC' || x.status === 'PC') ? (Number(x.score) || 0) : 0), 0);
    }
    const firstFail = clean.find(x => x.status !== 'AC' && x.status !== 'SKIP' && x.status !== 'PC');
    const hasPc = clean.some(x => x.status === 'PC');
    const status = firstFail ? firstFail.status : (hasPc ? 'PC' : (clean.some(x => x.status === 'SKIP') ? 'WA' : 'AC'));
    const averageMode = scoring === 'average' && maxScore === 0;
    const detailObj = { results: clean, max_score: maxScore, score: totalScore };
    if (averageMode) detailObj.scoring = 'average';
    if (useSpj) detailObj.special_judge = true;
    if (subtaskSummary) detailObj.subtasks = subtaskSummary;
    if (binary && (probeCount > 0 || inferredCount > 0)) {
      detailObj.binary = {
        enabled: true, threshold: binary.threshold,
        probed: probeCount, inferred: inferredCount, actual: Math.max(0, clean.length - inferredCount),
      };
    }
    return {
      status, score: totalScore,
      runtime: clean.reduce((m, x) => Math.max(m, Number(x.runtime) || 0), 0),
      detail: JSON.stringify(detailObj),
    };
  } finally {
    if (progressTimer) clearInterval(progressTimer);
    if (sid) cancelSet.delete(sid);
    try { fs.rmSync(workdir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export async function runOnInput(code, lang, input, { tl = 1000, mem = 256 * MB, o2 = false, enforce = false } = {}) {
  // 自测（/api/run）与评测提交使用同样的安全限制；hack/内部调用不传 enforce 保持兼容。
  if (enforce) {
    const [safe, reason] = checkCodeSafety(code, lang);
    if (!safe) return { status: 'CE', output: reason, runtime: 0 };
  }
  const workdir = path.join(RUN_DIR, `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(workdir, { recursive: true });
  try {
    const [ok, msg, runCmd] = await compile(lang, code, workdir, { o2: !!o2, onlineJudge: !!enforce });
    if (!ok) return { status: 'CE', output: String(msg).split(workdir).join(''), runtime: 0 };
    const r = await sandboxRun(runCmd, { workdir, stdinData: String(input || ''), timeout: Math.max(0.5, tl / 1000 * 1.5 + 0.5), memBytes: mem, guard: true });
    if (r.memory_exceeded) return { status: 'MLE', output: mleText(r.memory_peak, mem), runtime: r.elapsed };
    if (r.cpu_ms > tl || r.anomalies.some(a => a.kind === 'timeout')) return { status: 'TLE', output: decode(r.stdout).slice(0, 10000), runtime: r.cpu_ms || r.elapsed };
    if (r.returncode !== 0) return { status: 'RE', output: `${decode(r.stdout)}\n${decode(r.stderr)}`.trim().slice(0, 10000), runtime: r.elapsed };
    return { status: 'OK', output: decode(r.stdout).slice(0, 10000), runtime: r.elapsed || r.cpu_ms, memory: r.memory_peak };
  } finally {
    try { fs.rmSync(workdir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
