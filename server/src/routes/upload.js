import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { ok, fail, needLogin, parseId } from './router.js';
import { UPLOAD_DIR, MAX_UPLOAD_BYTES, IMPORT_MAX_UPLOAD_BYTES, PROBLEMS_DIR, MB } from '../config.js';
import { randomToken, nowStr } from '../util.js';
import { loadCaseCfg, saveCaseCfg, problemDir, canEditProblem, addAttachment } from '../core/problems.js';
import { db } from '../db.js';
import { hasPerm } from '../auth.js';

const uploads = new Map();
const TTL = 2 * 3600 * 1000;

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
      const zip = new AdmZip(merged);
      const entries = zip.getEntries().filter(e => !e.isDirectory);
      const dir = path.join(problemDir(pid), 'data');
      fs.mkdirSync(dir, { recursive: true });
      const parsed = [];
      for (const e of entries) {
        const m = e.entryName.match(/(\d+)\.(in|out)$/);
        if (!m) continue;
        parsed.push({ seq: parseInt(m[1], 10), ext: m[2], data: e.getData() });
      }
      const seqs = [...new Set(parsed.map(x => x.seq))].sort((a, b) => a - b);
      const { cfg: oldCfg } = loadCaseCfg(pid);
      const samples = oldCfg.filter(t => t.is_sample);
      for (const f of fs.readdirSync(dir)) {
        if (/^\d+\.(in|out)$/.test(f)) fs.unlinkSync(path.join(dir, f));
      }
      const cfg = samples.map((t, i) => ({ ...t, seq: i }));
      for (let i = 0; i < seqs.length; i++) {
        const seq = samples.length + i;
        const item = { seq, is_sample: 0, time_limit: p.time_limit, memory_limit: p.memory_limit, score: 0 };
        cfg.push(item);
        for (const ext of ['in', 'out']) {
          const found = parsed.find(x => x.seq === seqs[i] && x.ext === ext);
          fs.writeFileSync(path.join(dir, `${seq}.${ext}`), found?.data ?? Buffer.alloc(0));
        }
      }
      saveCaseCfg(path.join(problemDir(pid), 'testcases.json'), cfg);
      result = { cases: seqs.length };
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
