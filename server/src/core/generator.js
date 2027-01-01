import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PROBLEMS_DIR, RUN_DIR, LANGS, MB, ALLOW_UNSANDBOXED } from '../config.js';
import { ValueError, intOr } from '../util.js';
import { ENABLED, IS_LINUX, run as sandboxRun } from '../sandbox.js';
import { compile } from './runner.js';
import { isValidSubtaskId } from './subtasks.js';
import { effectiveCaseScores } from './problems.js';

// 生成式数据（gen）：
// 题目数据模式为 generated 时，正式测试点不再保存静态 .in/.out 文件，而是在每次评测时
// 由出题人提供的生成器在沙箱内按「测试点序号 + seed」实时生成。
// 协议：执行 `gen <point> <seed>`（point 从 1 开始，seed 为 0~4294967295 的整数），
// 生成器在当前工作目录写出 input.txt 与 output.txt；评测机读取后按传统静态数据流程评测。

export const GEN_LANGS = ['cpp14', 'python3', 'plusc'];
export const GEN_TIMEOUT_SEC = Math.max(1, parseInt(process.env.HYWOJ_GEN_TIMEOUT_SEC || '15', 10) || 15);
export const GEN_MEM_MB = Math.max(64, parseInt(process.env.HYWOJ_GEN_MEM_MB || '256', 10) || 256);
const GEN_MEM_BYTES = GEN_MEM_MB * MB;
// 单个生成文件上限，避免生成器写出超大文件打爆内存/磁盘。
const GEN_MAX_FILE_BYTES = 32 * MB;
export const GEN_SOURCE_MAX = 128 * 1024;

export function normalizeDataMode(v) {
  return String(v || '') === 'generated' ? 'generated' : 'static';
}

export function genDir(pid) {
  return path.join(PROBLEMS_DIR, String(intOr(pid)), 'gen');
}

export function readGenConfig(pid) {
  const dir = genDir(pid);
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'gen.json'), 'utf8')); } catch { /* 还没有配置 */ }
  const language = GEN_LANGS.includes(meta?.language) ? meta.language : 'cpp14';
  const ext = LANGS[language]?.ext || 'cpp';
  let source = '';
  try { source = fs.readFileSync(path.join(dir, `main.${ext}`), 'utf8'); } catch { /* 还没有源码 */ }
  return { language, source, saved: !!(meta && source) };
}

export function saveGenConfig(pid, { language, source } = {}) {
  const lang = String(language || 'cpp14');
  if (!GEN_LANGS.includes(lang)) throw new ValueError('不支持的生成器语言');
  const src = String(source ?? '');
  if (!src.trim()) throw new ValueError('生成器源码不能为空');
  if (src.length > GEN_SOURCE_MAX) throw new ValueError(`生成器源码过长（最多 ${GEN_SOURCE_MAX} 字符）`);
  const dir = genDir(pid);
  fs.mkdirSync(dir, { recursive: true });
  // 切换语言后清掉旧扩展名源码，避免残留。
  for (const f of fs.readdirSync(dir)) {
    if (/^main\.(cpp|cc|cxx|py|cqq|txt)$/i.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
  }
  fs.writeFileSync(path.join(dir, `main.${LANGS[lang]?.ext || 'cpp'}`), src, 'utf8');
  fs.writeFileSync(path.join(dir, 'gen.json'), JSON.stringify({ language: lang, updated_at: new Date().toISOString() }, null, 2), 'utf8');
  return { language: lang, source: src, saved: true };
}

export function clearGenConfig(pid) {
  try { fs.rmSync(genDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
}

export function randomSeed() {
  return crypto.randomBytes(4).readUInt32BE(0);
}

export function parseSeed(value, { allowEmpty = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (allowEmpty) return randomSeed();
    throw new ValueError('seed 必须是 0~4294967295 的整数');
  }
  const s = String(value).trim();
  if (!/^\d{1,10}$/.test(s)) throw new ValueError('seed 必须是 0~4294967295 的整数');
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 0 || n > 0xffffffff) throw new ValueError('seed 必须是 0~4294967295 的整数');
  return n;
}

// 由基础 seed（每次评测/预览一个）与题目 ID、测试点序号确定地派生该测试点 seed。
// 单次评测内固定；同一 (baseSeed, pid, point) 永远得到同一个 32 位无符号整数。
export function derivePointSeed(baseSeed, pid, point) {
  let x = (Number(baseSeed) >>> 0) ^ Math.imul(Number(pid) >>> 0, 0x9e3779b1) ^ Math.imul(Number(point) >>> 0, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function genCaseMeta(pid) {
  let cfg = [];
  try { cfg = JSON.parse(fs.readFileSync(path.join(PROBLEMS_DIR, String(intOr(pid)), 'testcases.json'), 'utf8')); } catch { /* ignore */ }
  if (!Array.isArray(cfg)) cfg = [];
  const rows = cfg.filter(t => t && !t.is_sample);
  const fallback = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(PROBLEMS_DIR, String(intOr(pid)), 'config.json'), 'utf8')); } catch { return {}; }
  })();
  // 旧数据（正式点分值全为 0）按默认规则回退分配，与静态数据模式保持一致。
  const effScores = effectiveCaseScores(rows);
  return rows.map((t, i) => ({
    seq: intOr(t.seq),
    time_limit: intOr(t.time_limit, intOr(fallback.time_limit, 1000)) || 1000,
    memory_limit: intOr(t.memory_limit, intOr(fallback.memory_limit, 256 * MB)) || 256 * MB,
    score: effScores[i] ?? 0,
    subtask: isValidSubtaskId(t.subtask) ? String(t.subtask).trim() : '',
  }));
}

async function compileGenerator(pid, job = {}) {
  if (IS_LINUX && !ENABLED && !ALLOW_UNSANDBOXED) {
    throw new ValueError('服务器未启用评测沙箱，无法运行生成器（fail-closed）。');
  }
  const cfg = readGenConfig(pid);
  if (!cfg.source) throw new ValueError('尚未配置生成器源码');
  const workdir = path.join(RUN_DIR, `gen_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(workdir, { recursive: true });
  try {
    // 生成器源码由出题人/管理员提供，不受提交者的 O2 选项与 ONLINE_JUDGE 限制影响。
    const [ok, msg, runCmd] = await compile(cfg.language, cfg.source, workdir, { sid: job.sid });
    if (!ok) throw new ValueError('生成器编译失败：' + String(msg || '').slice(0, 1000));
    return { workdir, runCmd, language: cfg.language };
  } catch (e) {
    try { fs.rmSync(workdir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw e;
  }
}

async function runGeneratorPoint(workdir, runCmd, point, seed, job = {}) {
  for (const f of ['input.txt', 'output.txt']) {
    try { fs.unlinkSync(path.join(workdir, f)); } catch { /* ignore */ }
  }
  const r = await sandboxRun([...runCmd, String(point), String(seed)], {
    workdir, stdinData: '', timeout: GEN_TIMEOUT_SEC, memBytes: GEN_MEM_BYTES, writable: true,
    token: String(job.sid || ''), guard: true,
  });
  const timedOut = r.anomalies.some(a => a.kind === 'timeout');
  const fatal = r.anomalies.filter(a => a.kind !== 'timeout');
  if (r.memory_exceeded) throw new ValueError(`生成器超出内存限制（${GEN_MEM_MB} MB）`);
  if (timedOut || (r.cpu_ms || 0) > GEN_TIMEOUT_SEC * 1000) throw new ValueError(`生成器运行超时（>${GEN_TIMEOUT_SEC}s）`);
  if (fatal.length) throw new ValueError(`生成器沙箱异常：${fatal[0].kind} ${String(fatal[0].detail || '').slice(0, 200)}`);
  if (r.error) throw new ValueError('生成器运行失败：' + String(r.error).slice(0, 300));
  if (r.returncode !== 0) {
    const err = Buffer.isBuffer(r.stderr) ? r.stderr.toString('utf8') : String(r.stderr || '');
    throw new ValueError(`生成器退出码 ${r.returncode}${err.trim() ? '：' + err.trim().slice(0, 500) : ''}`);
  }
  const inPath = path.join(workdir, 'input.txt');
  const outPath = path.join(workdir, 'output.txt');
  for (const [f, p] of [['input.txt', inPath], ['output.txt', outPath]]) {
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new ValueError(`生成器没有写出 ${f}`);
    if (fs.statSync(p).size > GEN_MAX_FILE_BYTES) throw new ValueError(`${f} 超过 ${Math.round(GEN_MAX_FILE_BYTES / MB)} MB 上限`);
  }
  return {
    input: fs.readFileSync(inPath, 'utf8'),
    output: fs.readFileSync(outPath, 'utf8'),
    runtime: r.cpu_ms || r.runtime || r.elapsed || 0,
    memory_peak: r.memory_peak || 0,
  };
}

// 生成单个测试点的数据（预览/复现用）。
export async function generatePoint(pid, point, seed, job = {}) {
  const pt = intOr(point);
  if (pt < 1 || pt > 100000) throw new ValueError('测试点序号必须是正整数');
  const sd = parseSeed(seed);
  const built = await compileGenerator(pid, job);
  try {
    const res = await runGeneratorPoint(built.workdir, built.runCmd, pt, sd, job);
    return { point: pt, seed: sd, ...res };
  } finally {
    try { fs.rmSync(built.workdir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// 生成一份提交评测所需的全部正式测试点（顺序与 testcases.json 中非样测试点一致）。
export async function generateCases(pid, baseSeed, job = {}) {
  const bs = parseSeed(baseSeed);
  const points = genCaseMeta(pid);
  if (!points.length) throw new ValueError('尚未添加生成式测试点');
  const built = await compileGenerator(pid, job);
  try {
    const cases = [];
    const seeds = [];
    for (let i = 0; i < points.length; i++) {
      const pt = i + 1;
      const seed = derivePointSeed(bs, pid, pt);
      let res;
      try {
        res = await runGeneratorPoint(built.workdir, built.runCmd, pt, seed, job);
      } catch (e) {
        throw new ValueError(`生成第 ${pt} 个测试点失败（seed=${seed}）：${e.message}`);
      }
      const meta = points[i];
      cases.push([res.input, res.output, meta.time_limit, meta.memory_limit, meta.score, meta.subtask || '']);
      seeds.push(seed);
    }
    return { cases, seeds, base_seed: bs };
  } finally {
    try { fs.rmSync(built.workdir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
