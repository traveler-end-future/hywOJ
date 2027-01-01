import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { ok, fail, needLogin, parseId } from './router.js';
import { UPLOAD_DIR, MAX_UPLOAD_BYTES, IMPORT_MAX_UPLOAD_BYTES, PROBLEMS_DIR, MB } from '../config.js';
import { randomToken, nowStr } from '../util.js';
import { loadCaseCfg, saveCaseCfg, clearSubtaskCfg, problemDir, canEditProblem, addAttachment, isSpecialJudgeProblem, saveChecker, CHECKER_MAX_BYTES, isInteractiveTag, saveInteractiveLib, INTERACTIVE_LIB_MAX_BYTES, assignDefaultScores } from '../core/problems.js';
import { decodeTextBytes } from '../core/textEncoding.js';
import { db } from '../db.js';
import { hasPerm } from '../auth.js';

const uploads = new Map();
const TTL = 2 * 3600 * 1000;

// 自然排序：数字段按数值比较（2 排在 10 前面），其余按字典序。
// 兼容纯数字文件名，也让 foo/bar 这类名字有稳定顺序。
export function naturalCompare(a, b) {
  const re = /(\d+)|(\D+)/g;
  const ax = String(a).match(re) || [];
  const bx = String(b).match(re) || [];
  for (let i = 0; i < Math.max(ax.length, bx.length); i++) {
    const x = ax[i], y = bx[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d) return d;
      if (x.length !== y.length) return x.length - y.length;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

// 从压缩包条目里按「同名」配对输入与输出：
//   foo.in + foo.out / foo.ans -> 一个测试点
// 同时兼容旧的 1.in / 1.out 数字命名。输出 .out 优先于 .ans；
// 找不到输出时留空，和旧导入行为一致。只取文件名，忽略目录层级。
// 在压缩包内按文件名（不区分目录层级与大小写）查找源码文件并返回源码文本。
function extractSourceByNames(entries, matchName) {
  for (const e of entries || []) {
    if (!e || e.isDirectory) continue;
    const name = path.posix.basename(String(e.entryName || '').replace(/\\/g, '/'));
    if (!matchName(name.toLowerCase())) continue;
    const data = e.data ?? e.getData?.();
    if (!data) continue;
    // 兼容 UTF-8 / UTF-16 / GBK(GB18030) 中文注释，避免上传后乱码。
    return { found: true, source: decodeTextBytes(Buffer.from(data)).replace(/^\uFEFF/, '') };
  }
  return { found: false, source: '' };
}

// 在压缩包内自动寻找 checker.cpp。
export function extractCheckerSource(entries) {
  return extractSourceByNames(entries, name => name === 'checker.cpp');
}

// 在压缩包内自动寻找交互库 interactive_lib.cpp（兼容 .cc / .cxx）。
export function extractInteractiveLibSource(entries) {
  return extractSourceByNames(entries, name => name === 'interactive_lib.cpp' || name === 'interactive_lib.cc' || name === 'interactive_lib.cxx');
}

export function parseCaseFiles(entries) {
  const inputs = new Map();
  const outputs = new Map();
  for (const e of entries) {
    if (e.isDirectory) continue;
    const name = path.posix.basename(String(e.entryName || '').replace(/\\/g, '/'));
    const m = name.match(/^(.+)\.(in|out|ans)$/i);
    if (!m) continue;
    const base = m[1];
    const data = e.data ?? e.getData?.();
    if (!data) continue;
    const ext = m[2].toLowerCase();
    if (ext === 'in') {
      if (!inputs.has(base)) inputs.set(base, data);
    } else if (!outputs.has(base) || ext === 'out') {
      // 同名同时有 .out 和 .ans 时以 .out 为准
      outputs.set(base, data);
    }
  }
  return [...inputs.keys()].sort(naturalCompare).map(name => ({
    name,
    input: inputs.get(name),
    output: outputs.get(name) || Buffer.alloc(0),
    hasOutput: outputs.has(name),
  }));
}

function purge() {
  const now = Date.now();
  for (const [token, rec] of uploads) {
    if (now - rec.ts > TTL) {
      try { fs.rmSync(rec.dir, { recursive: true, force: true }); } catch { /* ignore */ }
      uploads.delete(token);
    }
  }
}

function limitOf(kind) { return kind === 'import' ? (IMPORT_MAX_UPLOAD_BYTES || Infinity) : MAX_UPLOAD_BYTES; }

export function registerUploadRoutes(r) {
  r.post('/api/upload/begin', ctx => {
    const u = needLogin(ctx);
    purge();
    const kind = String(ctx.body.kind || 'data');
    const size = Number(ctx.body.size) || 0;
    if (size > limitOf(kind)) fail('文件超过上传上限', 413);
    const count = u ? [...uploads.values()].filter(x => x.uid === u.uid).length : 0;
    if (count >= 3) fail('同时进行中的上传过多', 429);
    const token = randomToken(16);
    const dir = path.join(UPLOAD_DIR, token);
    fs.mkdirSync(dir, { recursive: true });
    uploads.set(token, { uid: u.uid, kind, size, name: String(ctx.body.name || 'upload'), chunks: Number(ctx.body.chunks) || 1, dir, ts: Date.now() });
    return ok({ token, chunk_size: 4 * MB }, { status: 201 });
  });

  r.post('/api/upload/chunk', ctx => {
    const token = String(ctx.query.token || ctx.body.token || '');
    const rec = uploads.get(token);
    if (!rec) fail('上传会话不存在或已过期', 404);
    if (Number(rec.uid) !== Number(ctx.user?.uid)) fail('没有权限', 403);
    const index = parseInt(ctx.query.index ?? ctx.body.index, 10);
    if (!Number.isInteger(index) || index < 0) fail('分片序号不合法', 400);
    fs.writeFileSync(path.join(rec.dir, `${index}.part`), ctx.rawBody || Buffer.alloc(0));
    rec.ts = Date.now();
    return ok({ ok: true });
  });

  r.post('/api/upload/finish', async ctx => {
    const u = needLogin(ctx);
    const token = String(ctx.body.token || '');
    const rec = uploads.get(token);
    if (!rec) fail('上传会话不存在或已过期', 404);
    if (Number(rec.uid) !== Number(u.uid)) fail('没有权限', 403);
    const merged = path.join(rec.dir, rec.name.replace(/[^\w.\-]/g, '_'));
    const out = fs.createWriteStream(merged);
    for (let i = 0; i < rec.chunks; i++) {
      const p = path.join(rec.dir, `${i}.part`);
      if (!fs.existsSync(p)) { out.destroy(); fail(`缺少分片 ${i}`, 400); }
      out.write(fs.readFileSync(p));
    }
    out.end();
    await new Promise(resolve => out.on('finish', resolve));
    const kind = rec.kind;
    let result = {};
    if (kind === 'data') {
      const pid = parseId({ params: { id: ctx.body.pid }, query: {}, body: {} }, 'id');
      const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
      if (!p) fail('题目不存在', 404);
      const [can, msg] = canEditProblem(u, pid, p.owner_uid);
      if (!can) fail(msg, 403);
      if (String(p.data_mode || 'static') === 'generated') fail('当前题目为生成式数据模式，不能导入传统式测试数据；请先切换为传统式数据', 400);
      let entries;
      try { entries = new AdmZip(merged).getEntries(); }
      catch { fail('压缩包格式错误或已损坏', 400); }
      const pairs = parseCaseFiles(entries);
      const checker = extractCheckerSource(entries);
      const interactiveLib = extractInteractiveLibSource(entries);
      const specialJudge = isSpecialJudgeProblem(p);
      const interactiveTag = isInteractiveTag(p);
      if (checker.found) {
        if (!specialJudge) fail('压缩包内包含 checker.cpp：请先在题目编辑的标签中勾选「Special Judge」标签后再导入', 400);
        if (!checker.source.trim()) fail('压缩包内的 checker.cpp 内容为空', 400);
        if (Buffer.byteLength(checker.source, 'utf8') > CHECKER_MAX_BYTES) fail('压缩包内的 checker.cpp 过大（最多 512KB）', 400);
      }
      if (interactiveLib.found) {
        if (!interactiveTag) fail('压缩包内包含 interactive_lib.cpp：请先在题目编辑的标签中勾选「交互题」或「通信题」与「Special Judge」标签后再导入', 400);
        if (!specialJudge) fail('压缩包内包含 interactive_lib.cpp：交互题/通信题需要同时勾选「Special Judge」标签后再导入', 400);
        if (!interactiveLib.source.trim()) fail('压缩包内的 interactive_lib.cpp 内容为空', 400);
        if (Buffer.byteLength(interactiveLib.source, 'utf8') > INTERACTIVE_LIB_MAX_BYTES) fail('压缩包内的 interactive_lib.cpp 过大（最多 512KB）', 400);
      }
      if (!pairs.length && !checker.found && !interactiveLib.found) fail('压缩包内没有找到测试点数据（需包含 .in/.out 或 .in/.ans 文件）', 400);
      // 仅包含 checker.cpp / interactive_lib.cpp 时只更新对应文件，不清空现有测试数据。
      if (!pairs.length) {
        if (checker.found) saveChecker(pid, checker.source);
        if (interactiveLib.found) saveInteractiveLib(pid, interactiveLib.source);
        result = {
          cases: 0, checker: checker.found, interactive_lib: interactiveLib.found,
          checker_only: checker.found && !interactiveLib.found,
          lib_only: interactiveLib.found && !checker.found,
        };
      } else {
        const dir = path.join(problemDir(pid), 'data');
        fs.mkdirSync(dir, { recursive: true });
        const { cfg: oldCfg } = loadCaseCfg(pid);
        const samples = oldCfg.filter(t => t.is_sample);
        for (const f of fs.readdirSync(dir)) {
          if (/^\d+\.(in|out|ans)$/i.test(f)) fs.unlinkSync(path.join(dir, f));
        }
        const cfg = samples.map((t, i) => ({ ...t, seq: i }));
        pairs.forEach((pair, i) => {
          const seq = samples.length + i;
          cfg.push({ seq, is_sample: 0, time_limit: p.time_limit, memory_limit: p.memory_limit, score: 0 });
          fs.writeFileSync(path.join(dir, `${seq}.in`), pair.input);
          fs.writeFileSync(path.join(dir, `${seq}.out`), pair.output);
        });
        // 导入会替换全部正式测试点，分值按默认规则（floor(100/N)，余数均摊到最后 r 个点）重新分配。
        assignDefaultScores(cfg);
        saveCaseCfg(path.join(problemDir(pid), 'testcases.json'), cfg);
        // 导入会替换全部正式测试点，旧子任务配置随之失效。
        clearSubtaskCfg(pid);
        if (checker.found) saveChecker(pid, checker.source);
        if (interactiveLib.found) saveInteractiveLib(pid, interactiveLib.source);
        result = { cases: pairs.length, checker: checker.found, interactive_lib: interactiveLib.found };
      }
    } else if (kind === 'attach') {
      const pid = parseInt(ctx.body.pid, 10);
      const p = db.prepare('SELECT * FROM problems WHERE id=?').get(pid);
      if (!p) fail('题目不存在', 404);
      const [can, msg] = canEditProblem(u, pid, p.owner_uid);
      if (!can) fail(msg, 403);
      result = { id: addAttachment(pid, { originalname: rec.name, data: fs.readFileSync(merged) }, u.uid, ctx.body.note) };
    } else {
      result = { path: merged, name: rec.name };
    }
    uploads.delete(token);
    return ok(result);
  });
}
