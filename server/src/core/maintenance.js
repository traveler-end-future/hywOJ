import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import AdmZip from 'adm-zip';
import { db, initDb } from '../db.js';
import { BASE, DATA, PROBLEMS_DIR, USERS_DIR, SNAPSHOT_DIR } from '../config.js';
import { nowStr, intOr, randomToken } from '../util.js';
import { rejudge, judgeQueueStatus, failStalePending } from './judge.js';
import { sandboxInfo, selftest, anomalies } from '../sandbox.js';

// ---------- Background job status ----------
const jobs = new Map();
export function jobCreate(kind) {
  const id = randomToken(12);
  jobs.set(id, { id, kind, state: 'running', pct: 0, text: '准备中…', result: null, started: Date.now() });
  return id;
}
export function jobProgress(id, pct, text) {
  const j = jobs.get(id);
  if (j) { j.pct = Math.max(0, Math.min(99, intOr(pct))); j.text = String(text || ''); }
}
export function jobFinish(id, state, text, result = null) {
  const j = jobs.get(id);
  if (j) Object.assign(j, { state, pct: 100, text: String(text || ''), result, finished: Date.now() });
}
export function jobSnapshot(id) {
  const j = jobs.get(String(id || ''));
  if (!j) return { state: 'unknown', text: '任务不存在或服务器已重启', pct: 0 };
  const out = { state: j.state, text: j.text, pct: j.pct, kind: j.kind };
  if (j.result) out.result = j.result;
  return out;
}
export function jobBusy(kind) {
  return [...jobs.values()].some(j => j.kind === kind && j.state === 'running');
}

// ---------- Data snapshots ----------
function safeRel(name) {
  let s = String(name || '').replace(/\\/g, '/');
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.includes('\0')) return null;
  const parts = s.split('/').filter(p => p && p !== '.');
  if (parts.some(p => p === '..')) return null;
  return parts.join('/');
}

function tableNames(target) {
  return target.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
}

function importTables(srcDbPath) {
  const src = new Database(srcDbPath, { readonly: true });
  try {
    const srcTables = tableNames(src);
    const dstTables = tableNames(db);
    const common = dstTables.filter(t => srcTables.includes(t));
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        for (const t of [...dstTables].reverse()) {
          try { db.prepare(`DELETE FROM ${t}`).run(); } catch { /* ignore */ }
        }
        for (const t of common) {
          const dstCols = db.prepare(`PRAGMA table_info(${t})`).all().map(r => r.name);
          const srcCols = src.prepare(`PRAGMA table_info(${t})`).all().map(r => r.name);
          const cols = dstCols.filter(c => srcCols.includes(c));
          if (!cols.length) continue;
          const rows = src.prepare(`SELECT ${cols.map(c => `"${c}"`).join(',')} FROM ${t}`).all();
          if (!rows.length) continue;
          const ins = db.prepare(`INSERT INTO ${t}(${cols.map(c => `"${c}"`).join(',')}) VALUES(${cols.map(() => '?').join(',')})`);
          for (const row of rows) ins.run(...cols.map(c => row[c]));
        }
        for (const t of dstTables) {
          try {
            const mx = db.prepare(`SELECT COALESCE(MAX(id),0) n FROM ${t}`).get().n;
            db.prepare('UPDATE sqlite_sequence SET seq=? WHERE name=?').run(mx, t);
          } catch { /* no autoincrement column */ }
        }
      })();
    } finally { db.pragma('foreign_keys = ON'); }
    return common.length;
  } finally { src.close(); }
}

export async function buildSnapshot(jobId) {
  const stamp = nowStr().replace(/[-: ]/g, '_');
  const tmpDb = path.join(SNAPSHOT_DIR, `.snapshot_${jobId}.db`);
  jobProgress(jobId, 5, '备份数据库…');
  await db.backup(tmpDb);
  jobProgress(jobId, 25, '打包题目与用户数据…');
  const zip = new AdmZip();
  zip.addLocalFile(tmpDb, 'data', 'oj.db');
  for (const [dir, zipDir] of [[PROBLEMS_DIR, 'data/problems'], [USERS_DIR, 'data/users']]) {
    if (fs.existsSync(dir)) zip.addLocalFolder(dir, zipDir);
  }
  const name = `hywoj_data_${new Date().toISOString().slice(0, 10)}.zip`;
  const out = path.join(SNAPSHOT_DIR, name);
  jobProgress(jobId, 75, '写入压缩包…');
  zip.writeZip(out);
  try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  jobProgress(jobId, 95, '清理旧快照…');
  const files = fs.readdirSync(SNAPSHOT_DIR).filter(f => /^hywoj_data_.*\.zip$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - 5))) {
    if (path.join(SNAPSHOT_DIR, f) !== out) {
      try { fs.unlinkSync(path.join(SNAPSHOT_DIR, f)); } catch { /* ignore */ }
    }
  }
  const size = fs.statSync(out).size;
  return { name, path: out, size };
}

export function importSnapshot(zipPath, jobId, deleteSource = false) {
  if (!zipPath || !fs.existsSync(zipPath)) throw new Error('快照文件不存在');
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries().filter(e => !e.isDirectory);
  const rels = entries.map(e => [e, safeRel(e.entryName)]).filter(x => x[1]);
  const dbEntry = rels.find(([, rel]) => rel === 'oj.db' || rel.endsWith('/oj.db'));
  if (!dbEntry) throw new Error('压缩包里没有 oj.db，不像是本站的数据快照');
  const prefix = dbEntry[1] === 'oj.db' ? '' : dbEntry[1].slice(0, -'oj.db'.length);
  const staging = path.join(BASE, `.import_${jobId || randomToken(8)}`);
  const dataDir = path.join(staging, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  let count = 0;
  const members = [];
  for (const [entry, rel0] of rels) {
    if (prefix && !rel0.startsWith(prefix)) continue;
    const rel = prefix ? rel0.slice(prefix.length) : rel0;
    if (!rel || rel === 'oj.db') { members.push([entry, 'oj.db']); continue; }
    const top = rel.split('/')[0];
    if (!['problems', 'users'].includes(top)) continue;
    members.push([entry, rel]);
  }
  jobProgress(jobId, 10, `解压 ${members.length} 个文件…`);
  for (const [entry, rel] of members) {
    const target = path.join(dataDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
    count++;
    if (count % 50 === 0) jobProgress(jobId, 10 + Math.floor(50 * count / Math.max(1, members.length)), `解压中 ${count}/${members.length}`);
  }
  const stagedDb = path.join(dataDir, 'oj.db');
  if (!fs.existsSync(stagedDb)) throw new Error('压缩包里缺少 oj.db');
  jobProgress(jobId, 65, '校验数据库…');
  const check = new Database(stagedDb, { readonly: true });
  try {
    const result = check.prepare('PRAGMA quick_check').get();
    if (!result || String(Object.values(result)[0]).toLowerCase() !== 'ok') throw new Error('快照数据库完整性校验失败');
    const tables = tableNames(check);
    for (const t of ['users', 'problems', 'submissions']) if (!tables.includes(t)) throw new Error(`快照缺少关键表 ${t}`);
  } finally { check.close(); }
  jobProgress(jobId, 75, '替换数据库与题目数据…');
  importTables(stagedDb);
  for (const [src, dest] of [[path.join(dataDir, 'problems'), PROBLEMS_DIR], [path.join(dataDir, 'users'), USERS_DIR]]) {
    if (!fs.existsSync(src)) continue;
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(src, dest, { recursive: true, force: true });
  }
  try { initDb(); } catch { /* compatibility with old snapshots */ }
  fs.rmSync(staging, { recursive: true, force: true });
  if (deleteSource) { try { fs.unlinkSync(zipPath); } catch { /* ignore */ } }
  jobProgress(jobId, 95, '刷新评测状态…');
  failStalePending();
  return { files: count, tables: tableNames(db).length };
}

// ---------- Online update / restart ----------
const UPDATE_REPO = process.env.HYWOJ_UPDATE_REPO || 'https://github.com/YANGRENRUIYRR/hywOJ.git';
const UPDATE_BRANCH = process.env.HYWOJ_UPDATE_BRANCH || 'main';
const RESTART_CMD = process.env.HYWOJ_RESTART_CMD || '';
const AUTO_RELOAD = !['0', 'false', 'no', 'off'].includes(String(process.env.HYWOJ_UPDATE_AUTORELOAD || '1').toLowerCase());

export function normalizeRepo(repo = '') {
  const r = String(repo || UPDATE_REPO).trim();
  if (!r || r.startsWith('-') || /[\r\n\t]/.test(r)) throw new Error('仓库地址不合法');
  if (!/^(https?:\/\/|ssh:\/\/|git:\/\/|git@|file:\/\/|\/|[A-Za-z]:[\\/])/.test(r)) throw new Error('仓库地址需以 https:// 、ssh:// 、git@ 或绝对路径开头');
  return r;
}

function git(args, timeout = 300000) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' };
  const res = spawnSync('git', ['-C', BASE, ...args], { encoding: 'utf8', env, timeout, windowsHide: true });
  return { code: res.status ?? -1, out: String(res.stdout || '').trim(), err: String(res.stderr || '').trim() };
}

export function repoInfo() {
  const info = { repo: UPDATE_REPO, branch: UPDATE_BRANCH, base: BASE, is_repo: fs.existsSync(path.join(BASE, '.git')) };
  if (!info.is_repo) { info.error = '站点目录不是 git 仓库'; return info; }
  let r = git(['rev-parse', '--abbrev-ref', 'HEAD'], 30000); info.branch = r.out;
  r = git(['rev-parse', '--short', 'HEAD'], 30000); info.head = r.out;
  r = git(['status', '--porcelain', '--untracked-files=no'], 60000);
  info.dirty = r.out ? r.out.split('\n').filter(Boolean).length : 0;
  info.restart_mode = RESTART_CMD ? 'command' : 'execv';
  info.auto_reload = AUTO_RELOAD;
  return info;
}

export function runUpdate(repo = '', jobId = '') {
  const r = normalizeRepo(repo);
  jobProgress(jobId, 5, '检查站点目录…');
  if (!fs.existsSync(path.join(BASE, '.git'))) throw new Error('站点目录不是 git 仓库，无法在线更新');
  let g = git(['rev-parse', '--short', 'HEAD'], 30000);
  const old = g.out;
  jobProgress(jobId, 15, `当前提交 ${old}`);
  jobProgress(jobId, 30, `从 ${r} 拉取 ${UPDATE_BRANCH}…`);
  g = git(['fetch', '--no-tags', '--prune', r, UPDATE_BRANCH]);
  if (g.code !== 0) throw new Error('拉取失败：' + (g.err || g.out).slice(0, 1200));
  g = git(['rev-parse', '--short', 'FETCH_HEAD'], 30000);
  const remote = g.out;
  if (remote === old) return { state: 'uptodate', old, new: remote, reloaded: false };
  jobProgress(jobId, 60, '强制同步到远端提交…');
  g = git(['reset', '--hard', 'FETCH_HEAD']);
  if (g.code !== 0) throw new Error('强制同步失败：' + (g.err || g.out).slice(0, 1200));
  g = git(['diff', '--stat', `${old}..HEAD`], 120000);
  jobProgress(jobId, 85, '代码已更新，准备重载…');
  const reloaded = AUTO_RELOAD && scheduleRestart(4);
  return { state: 'updated', old, new: remote, stat: g.out.slice(0, 4000), reloaded };
}

export function scheduleRestart(delay = 3) {
  setTimeout(() => {
    try {
      if (RESTART_CMD) {
        spawn(RESTART_CMD, { shell: true, detached: true, stdio: 'ignore' }).unref();
      } else {
        const args = process.argv.slice(1);
        const child = spawn(process.execPath, args, { cwd: BASE, detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
      }
      setTimeout(() => process.exit(0), 1200);
    } catch { /* keep the current process if reload fails */ }
  }, Math.max(0, delay) * 1000);
  return true;
}

// ---------- ID renumbering ----------
const SHIFT_MAP = [
  ['submissions', 'uid', 'users', 'uid'], ['submissions', 'problem_id', 'problems', 'id'],
  ['submissions', 'contest_id', 'contests', 'id'], ['articles', 'uid', 'users', 'uid'],
  ['articles', 'problem_id', 'problems', 'id'], ['discussions', 'uid', 'users', 'uid'],
  ['discussions', 'problem_id', 'problems', 'id'], ['discussion_replies', 'uid', 'users', 'uid'],
  ['tickets', 'uid', 'users', 'uid'], ['tickets', 'problem_id', 'problems', 'id'],
  ['tickets', 'article_id', 'articles', 'id'], ['ticket_replies', 'uid', 'users', 'uid'],
  ['notifications', 'uid', 'users', 'uid'], ['problem_lists', 'owner_uid', 'users', 'uid'],
  ['problem_list_items', 'problem_id', 'problems', 'id'], ['testcases', 'problem_id', 'problems', 'id'],
  ['problem_files', 'problem_id', 'problems', 'id'], ['hacks', 'uid', 'users', 'uid'],
  ['vp_sessions', 'uid', 'users', 'uid'], ['rating_history', 'uid', 'users', 'uid'],
];

function mapping(table, key) {
  const m = new Map();
  for (const r of db.prepare(`SELECT ${key} id FROM ${table} ORDER BY ${key}`).all()) {
    if (!m.has(Number(r.id))) m.set(Number(r.id), m.size + 1);
  }
  return m;
}

export function renumberAll() {
  const primary = [
    ['users', 'uid'], ['problems', 'id'], ['contests', 'id'], ['submissions', 'id'],
    ['discussions', 'id'], ['articles', 'id'], ['tickets', 'id'], ['notifications', 'id'],
    ['punishments', 'id'], ['tags', 'id'], ['problem_lists', 'id'],
  ];
  const maps = {};
  const shifted = {};
  db.transaction(() => {
    for (const [table, key] of primary) {
      maps[table] = mapping(table, key);
      const tmp = table + '_rn_tmp';
      db.prepare(`UPDATE ${table} SET ${key}=${key}+1000000`).run();
      for (const [old, next] of maps[table]) db.prepare(`UPDATE ${table} SET ${key}=? WHERE ${key}=?`).run(next, old + 1000000);
      shifted[table] = maps[table].size;
      void tmp;
    }
    for (const [table, col, refTable, refKey] of SHIFT_MAP) {
      const m = maps[refTable];
      if (!m) continue;
      for (const [old, next] of m) {
        try { db.prepare(`UPDATE ${table} SET ${col}=? WHERE ${col}=?`).run(next, old); } catch { /* ignore */ }
      }
    }
    for (const ct of db.prepare('SELECT id,problem_ids FROM contests').all()) {
      const pm = maps.problems;
      const ids = String(ct.problem_ids || '').split(',').map(s => s.trim()).filter(Boolean)
        .map(s => pm.get(Number(s))).filter(Boolean);
      db.prepare('UPDATE contests SET problem_ids=? WHERE id=?').run(ids.join(','), ct.id);
    }
    for (const table of primary.map(p => p[0])) {
      try {
        const key = table === 'users' ? 'uid' : 'id';
        const mx = db.prepare(`SELECT COALESCE(MAX(${key}),0) n FROM ${table}`).get().n;
        db.prepare('UPDATE sqlite_sequence SET seq=? WHERE name=?').run(mx, table);
      } catch { /* ignore */ }
    }
  })();
  renameDataDirs(maps.users, maps.problems, maps.submissions);
  return shifted;
}

function renameDataDirs(users, problems, subs) {
  const twoPhase = pairs => {
    const staged = [];
    for (const [src, dst] of pairs) {
      if (!fs.existsSync(src) || src === dst) continue;
      const tmp = src + '.rn_tmp';
      try { if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true }); fs.renameSync(src, tmp); staged.push([tmp, dst]); } catch { /* ignore */ }
    }
    for (const [tmp, dst] of staged) {
      try { if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true }); fs.renameSync(tmp, dst); } catch { /* ignore */ }
    }
  };
  const up = [];
  for (const [old, next] of users) {
    if (old === next) continue;
    for (const name of fs.readdirSync(USERS_DIR).filter(n => n.startsWith(`${old}_`))) {
      up.push([path.join(USERS_DIR, name), path.join(USERS_DIR, `${next}_${name.split('_').slice(1).join('_')}`)]);
    }
  }
  twoPhase(up);
  const pp = [];
  for (const [old, next] of problems) if (old !== next) pp.push([path.join(PROBLEMS_DIR, String(old)), path.join(PROBLEMS_DIR, String(next))]);
  twoPhase(pp);
}

// ---------- Bulk rejudge ----------
export function listRejudgeTargets(kind, target = 0, statusFilter = '') {
  const where = ['1=1']; const args = [];
  if (kind === 'problem') { where.push('problem_id=?'); args.push(intOr(target)); }
  if (kind === 'user') { where.push('uid=?'); args.push(intOr(target)); }
  if (kind === 'contest') { where.push('contest_id=?'); args.push(intOr(target)); }
  if (statusFilter) { where.push('status=?'); args.push(statusFilter); }
  return db.prepare(`SELECT id FROM submissions WHERE ${where.join(' AND ')} ORDER BY id`).all(...args).map(r => r.id);
}

export function startRejudgeJob(kind, target, label, statusFilter = '', jobId = '') {
  const ids = listRejudgeTargets(kind, target, statusFilter);
  if (!ids.length) return [false, '没有需要重测的提交'];
  const id = jobId || jobCreate('rejudge');
  jobProgress(id, 0, `共 ${ids.length} 条提交`);
  let done = 0;
  for (const sid of ids) {
    try { rejudge(sid); } catch { /* one failure does not stop the queue */ }
    done++;
    if (done % 20 === 0) jobProgress(id, Math.floor(50 * done / ids.length), `已排队 ${done}/${ids.length}`);
  }
  jobFinish(id, 'done', `已将 ${ids.length} 条提交加入评测队列`, { count: ids.length });
  return [true, { job: id, count: ids.length }];
}

// ---------- Sandbox self-check ----------
export function sandboxBench() {
  const info = sandboxInfo();
  const checks = selftest();
  return { info, checks, anomalies: anomalies(20), queue: judgeQueueStatus() };
}
