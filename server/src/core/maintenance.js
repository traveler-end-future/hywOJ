import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import fsp from 'node:fs/promises';
import AdmZip from 'adm-zip';
import { db, initDb } from '../db.js';
import { writeZip } from './zipstream.js';
import { BASE, DATA, PROBLEMS_DIR, USERS_DIR, SNAPSHOT_DIR } from '../config.js';
import { nowStr, fileStamp, intOr, randomToken, ValueError } from '../util.js';
import { rejudge, judgeQueueStatus, failStalePending } from './judge.js';
import { clearQuickLinkCache } from './links.js';
import { repairPrivateConversations } from './messages.js';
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

export function importTables(srcDbPath, target = db) {
  const src = new Database(srcDbPath, { readonly: true });
  try {
    const srcTables = tableNames(src);
    const dstTables = tableNames(target);
    const common = dstTables.filter(t => srcTables.includes(t));
    target.pragma('foreign_keys = OFF');
    try {
      target.transaction(() => {
        for (const t of [...dstTables].reverse()) {
          try { target.prepare(`DELETE FROM "${t}"`).run(); } catch { /* ignore */ }
        }
        for (const t of common) {
          const dstCols = target.prepare(`PRAGMA table_info("${t}")`).all().map(r => r.name);
          const srcCols = src.prepare(`PRAGMA table_info("${t}")`).all().map(r => r.name);
          const cols = dstCols.filter(c => srcCols.includes(c));
          if (!cols.length) continue;
          const rows = src.prepare(`SELECT ${cols.map(c => `"${c}"`).join(',')} FROM "${t}"`).all();
          if (!rows.length) continue;
          const ins = target.prepare(`INSERT INTO "${t}"(${cols.map(c => `"${c}"`).join(',')}) VALUES(${cols.map(() => '?').join(',')})`);
          for (const row of rows) ins.run(...cols.map(c => row[c]));
        }
        // 自增计数器必须按各表自己的主键列重置：users 的主键是 uid 而不是 id，
        // 写死 MAX(id) 会抛错被吞掉，导致快照导入后 users 序列仍是旧库的值，
        // 新注册用户拿到错大的 UID（甚至与已有 UID 撞车）。
        const autoTables = target.prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE '%AUTOINCREMENT%'").all().map(r => r.name);
        for (const t of autoTables) {
          const pk = target.prepare(`PRAGMA table_info("${t}")`).all().find(c => c.pk)?.name;
          if (!pk) continue;
          const mx = target.prepare(`SELECT COALESCE(MAX("${pk}"),0) n FROM "${t}"`).get().n;
          const upd = target.prepare('UPDATE sqlite_sequence SET seq=? WHERE name=?').run(mx, t);
          if (!upd.changes) target.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)').run(t, mx);
        }
      })();
    } finally { target.pragma('foreign_keys = ON'); }
    return common.length;
  } finally { src.close(); }
}

async function collectSnapshotFiles(rootDir, prefix, out) {
  async function walk(dir, rel) {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of ents) {
      const full = path.join(dir, ent.name);
      const nextRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) { await walk(full, nextRel); continue; }
      if (!ent.isFile()) continue;
      let st;
      try { st = await fsp.stat(full); } catch { continue; }
      if (!st.isFile()) continue;
      out.push({ name: `${prefix}/${nextRel}`, path: full, size: st.size, mtime: st.mtime });
    }
  }
  await walk(rootDir, '');
}

export async function buildSnapshot(jobId) {
  const tmpDb = path.join(SNAPSHOT_DIR, `.snapshot_${jobId}.db`);
  const name = `hywoj_data_${new Date().toISOString().slice(0, 10)}.zip`;
  const out = path.join(SNAPSHOT_DIR, name);
  const tmpOut = path.join(SNAPSHOT_DIR, `.${name}.${jobId}.part`);
  try {
    jobProgress(jobId, 5, '备份数据库…');
    await db.backup(tmpDb);
    jobProgress(jobId, 15, '扫描题目与用户数据…');
    const entries = [{ name: 'data/oj.db', path: tmpDb }];
    if (fs.existsSync(PROBLEMS_DIR)) await collectSnapshotFiles(PROBLEMS_DIR, 'data/problems', entries);
    if (fs.existsSync(USERS_DIR)) await collectSnapshotFiles(USERS_DIR, 'data/users', entries);
    let lastPct = -1;
    const res = await writeZip(tmpOut, entries, {
      level: 1,
      onProgress: ({ index, files, doneBytes, totalBytes }) => {
        // 25 → 92 的进度；只在百分比变化时更新任务文本，避免频繁触发无意义写入。
        const ratio = totalBytes > 0 ? doneBytes / totalBytes : index / Math.max(1, files);
        const pct = 25 + Math.floor(67 * ratio);
        if (pct !== lastPct) {
          lastPct = pct;
          jobProgress(jobId, Math.min(92, pct), `流式打包中 ${index}/${files} 个文件…`);
        }
      },
    });
    await fsp.rename(tmpOut, out);
    jobProgress(jobId, 95, '清理旧快照…');
    const files = fs.readdirSync(SNAPSHOT_DIR).filter(f => /^hywoj_data_.*\.zip$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - 5))) {
      if (path.join(SNAPSHOT_DIR, f) !== out) {
        try { fs.unlinkSync(path.join(SNAPSHOT_DIR, f)); } catch { /* ignore */ }
      }
    }
    return { name, path: out, size: res.size, files: res.files, compressed: res.compressed };
  } catch (e) {
    try { await fsp.unlink(tmpOut); } catch { /* ignore */ }
    throw e;
  } finally {
    try { await fsp.unlink(tmpDb); } catch { /* ignore */ }
  }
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

// Smoke check before hot reload: syntax-check every server source after a forced
// sync. Returns [ok, message]; a failure rolls back to the previous commit and
// skips reload so a bad pull never takes the site down.
function smokeCheck() {
  const src = path.join(BASE, 'server', 'src');
  const files = [];
  const walk = (dir) => {
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { throw e; }
    for (const name of names) {
      const p = path.join(dir, name);
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (name === 'node_modules') continue; walk(p); }
      else if (name.endsWith('.js')) files.push(p);
    }
  };
  try {
    walk(src);
  } catch (e) {
    return [false, '冒烟检查：无法扫描源码目录 ' + (e.message || '')];
  }
  for (const file of files) {
    const r = spawnSync(process.execPath, ['--check', file], { cwd: BASE, encoding: 'utf8', timeout: 30000 });
    if (r.status !== 0) return [false, `冒烟检查失败：${path.relative(BASE, file)} ${(r.stderr || '').slice(0, 400)}`];
  }
  const imp = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./server/src/db.js').then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1)})"], { cwd: BASE, encoding: 'utf8', timeout: 30000 });
  if (imp.status !== 0) return [false, '冒烟检查失败：核心模块导入 ' + (imp.stderr || '').slice(0, 400)];
  return [true, `${files.length} 个源码文件语法检查通过`];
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

  // Safety net: run a smoke check on the synced code. If anything fails, roll
  // back to the previous commit and do NOT hot-reload, so a bad pull cannot
  // take the site down.
  jobProgress(jobId, 72, '同步后冒烟检查…');
  const [smokeOk, smokeMsg] = smokeCheck();
  if (!smokeOk) {
    jobProgress(jobId, 80, '冒烟检查失败，正在回滚…');
    const rb = git(['reset', '--hard', old]);
    const rollbackNote = rb.code === 0 ? '已回滚到更新前的提交' : '回滚失败，请手动 git reset --hard ' + old;
    throw new Error(`${smokeMsg}；${rollbackNote}，未执行热重载`);
  }

  g = git(['diff', '--stat', `${old}..HEAD`], 120000);
  jobProgress(jobId, 85, '代码已更新，准备重载…');
  const reloaded = AUTO_RELOAD && scheduleRestart(4);
  return { state: 'updated', old, new: remote, stat: g.out.slice(0, 4000), reloaded, smoke: smokeMsg };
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
// 可选前移项：key → [key, 中文名, 主键表, 主键列]
export const SHIFT_KINDS = [
  ['users', '用户', 'users', 'uid'],
  ['problems', '题目', 'problems', 'id'],
  ['contests', '比赛', 'contests', 'id'],
  ['submissions', '提交记录', 'submissions', 'id'],
  ['discussions', '讨论', 'discussions', 'id'],
  ['discussion_replies', '讨论回复', 'discussion_replies', 'id'],
  ['articles', '专栏文章', 'articles', 'id'],
  ['article_comments', '文章评论', 'article_comments', 'id'],
  ['tickets', '工单', 'tickets', 'id'],
  ['ticket_replies', '工单回复', 'ticket_replies', 'id'],
  ['notifications', '通知', 'notifications', 'id'],
  ['punishments', '处罚记录', 'punishments', 'id'],
  ['tags', '标签', 'tags', 'id'],
  ['problem_lists', '题单', 'problem_lists', 'id'],
  ['teams', '团队', 'teams', 'id'],
  ['quotes', '名人名言', 'quotes', 'id'],
];
const SHIFT_KIND_MAP = new Map(SHIFT_KINDS.map(k => [k[0], k]));

// 每种对象被引用到的外键列（[表, 列]）。只改能匹配到旧编号的值，0 等哨兵值保持不变。
const SHIFT_REFS = {
  users: [
    ['submissions', 'uid'], ['articles', 'uid'], ['articles', 'audit_uid'],
    ['discussions', 'uid'], ['discussion_replies', 'uid'], ['tickets', 'uid'], ['ticket_replies', 'uid'],
    ['problem_lists', 'owner_uid'], ['notifications', 'uid'], ['notifications', 'actor_uid'],
    ['punishments', 'uid'], ['punishments', 'by_uid'], ['hacks', 'hacker_uid'],
    ['vp_sessions', 'uid'], ['rating_history', 'uid'],
    ['private_conversations', 'user_a'], ['private_conversations', 'user_b'],
    ['private_conversations', 'last_sender_uid'],
    ['private_messages', 'sender_uid'], ['private_messages', 'receiver_uid'],
    ['user_blocks', 'uid'], ['user_blocks', 'blocked_uid'], ['problem_files', 'uploaded_by'],
    ['problem_votes', 'uid'], ['ip_bans', 'by_uid'], ['ip_rate_limits', 'by_uid'],
    ['uid_bans', 'by_uid'], ['uid_bans', 'start_uid'], ['uid_bans', 'end_uid'],
    ['problems', 'owner_uid'], ['problems', 'locked_by'],
    ['contests', 'owner_uid'], ['contest_signups', 'uid'], ['contest_managers', 'uid'],
    ['contest_managers', 'by_uid'], ['contest_cheats', 'uid'], ['contest_cheats', 'by_uid'],
    ['paint_access_keys', 'uid'], ['paint_access_keys', 'owner_uid'], ['teams', 'owner_uid'],
    ['team_members', 'uid'], ['team_problems', 'added_by'], ['team_lists', 'added_by'],
    ['team_contests', 'added_by'], ['polls', 'uid'], ['poll_votes', 'uid'], ['checkins', 'uid'],
    ['uid_reserved', 'uid'], ['sessions', 'uid'], ['quotes', 'created_by'],
    ['article_likes', 'uid'], ['article_comments', 'uid'], ['contest_guzhi_results', 'uid'],
    ['maint_group_members', 'uid'], ['maint_group_members', 'by_uid'], ['maint_group_messages', 'sender_uid'],
  ],
  problems: [
    ['testcases', 'problem_id'], ['problem_files', 'problem_id'], ['submissions', 'problem_id'],
    ['articles', 'problem_id'], ['discussions', 'problem_id'], ['problem_list_items', 'problem_id'],
    ['problem_votes', 'problem_id'], ['hacks', 'problem_id'], ['tickets', 'problem_id'], ['team_problems', 'problem_id'],
  ],
  contests: [
    ['submissions', 'contest_id'], ['rating_history', 'contest_id'], ['hacks', 'contest_id'],
    ['vp_sessions', 'contest_id'], ['tickets', 'contest_id'], ['contest_signups', 'contest_id'],
    ['contest_managers', 'contest_id'], ['contest_cheats', 'contest_id'], ['team_contests', 'contest_id'],
    ['contest_guzhi_results', 'contest_id'],
  ],
  submissions: [['hacks', 'sid']],
  discussions: [['discussion_replies', 'post_id']],
  articles: [['tickets', 'article_id'], ['article_likes', 'article_id'], ['article_comments', 'article_id']],
  tickets: [['ticket_replies', 'ticket_id'], ['tickets', 'parent_id']],
  problem_lists: [['problem_list_items', 'list_id'], ['team_lists', 'list_id']],
  teams: [
    ['team_members', 'team_id'], ['team_problems', 'team_id'],
    ['team_lists', 'team_id'], ['team_contests', 'team_id'],
    ['team_discussions', 'team_id'],
    ['problems', 'source_team_id'], ['contests', 'source_team_id'],
    ['problem_lists', 'source_team_id'], ['articles', 'source_team_id'],
  ],
};

function tableHasColumn(table, col) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().some(r => r.name === col); } catch { return false; }
}

export function remapColumn(table, col, mapping) {
  if (!tableHasColumn(table, col) || !mapping.size) return 0;
  const olds = [...mapping.keys()].filter(old => old > 0);
  if (!olds.length) return 0;
  // 两段式：先把旧编号停放到远离正常编号的负数临时区，再写入新编号。
  // 旧版用 -old 作占位：如果表里本来就有历史遗留的负数占位（例如早期中断过的 checkins 前移），
  // 再次前移时 UPDATE 会因主键冲突中途抛错；之前异常被外层 catch 吞掉，事务照常提交，
  // 结果一半记录被留在负数占位、老数据看起来像被「重置」。现在临时区不会与任何合法/历史负值冲突，
  // 并用 SAVEPOINT 保证单列映射要么完整成功要么回滚，不会留下半截状态。
  const TEMP_BASE = 1000000000;
  let n = 0;
  db.exec('SAVEPOINT remap_column');
  try {
    const stage = db.prepare(`UPDATE ${table} SET ${col}=? WHERE ${col}=?`);
    for (const old of olds) n += stage.run(-(old + TEMP_BASE), old).changes;
    for (const old of olds) n += stage.run(mapping.get(old), -(old + TEMP_BASE)).changes;
    db.exec('RELEASE remap_column');
  } catch (e) {
    try { db.exec('ROLLBACK TO remap_column'); db.exec('RELEASE remap_column'); } catch { /* ignore */ }
    console.error(`[shift] 重映射 ${table}.${col} 失败，已回滚该列：${e.message}`);
    return 0;
  }
  return n;
}

function remapContestProblems(mapping) {
  if (!mapping.size) return;
  for (const ct of db.prepare('SELECT id,problem_ids FROM contests').all()) {
    const raw = String(ct.problem_ids || '');
    if (!raw) continue;
    const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
    const next = parts.map(s => { const n = Number(s); return mapping.has(n) ? String(mapping.get(n)) : s; });
    if (next.join(',') !== parts.join(',')) db.prepare('UPDATE contests SET problem_ids=? WHERE id=?').run(next.join(','), ct.id);
  }
}

// 通用：逗号分隔的编号列（如 tickets.problem_ids）随题目重排同步改写。
function remapIdList(table, col, mapping) {
  if (!mapping.size || !tableHasColumn(table, col)) return;
  for (const row of db.prepare(`SELECT id,${col} FROM ${table}`).all()) {
    const raw = String(row[col] || '');
    if (!raw) continue;
    const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
    const next = parts.map(s => { const n = Number(s); return mapping.has(n) ? String(mapping.get(n)) : s; });
    if (next.join(',') !== parts.join(',')) db.prepare(`UPDATE ${table} SET ${col}=? WHERE id=?`).run(next.join(','), row.id);
  }
}

// ---------- Text references (inline quick links + notification links) ----------
// 内容里的 `?[type](id)` 快捷链接（题目/用户/工单/提交/讨论/文章/题单/比赛）与前移后的编号同步。
const QUICK_LINK_TYPES = {
  problem: 'problems', user: 'users', ticket: 'tickets', record: 'submissions',
  discuss: 'discussions', article: 'articles', list: 'problem_lists', contest: 'contests',
};

const QUICK_LINK_TEXT_TABLES = [
  ['discussions', 'id', ['title', 'content']],
  ['discussion_replies', 'id', ['content']],
  ['articles', 'id', ['title', 'content']],
  ['article_comments', 'id', ['content']],
  ['tickets', 'id', ['title', 'content']],
  ['ticket_replies', 'id', ['content']],
  ['problems', 'id', ['title', 'description', 'input_desc', 'output_desc', 'data_range', 'hint', 'sample_in', 'sample_out']],
  ['problem_lists', 'id', ['title', 'description']],
  ['problem_list_items', 'id', ['note']],
  ['polls', 'id', ['title', 'content']],
  ['poll_options', 'id', ['text']],
  ['users', 'uid', ['home_text']],
  ['private_messages', 'id', ['content']],
  ['contests', 'id', ['title', 'description']],
  ['teams', 'id', ['description']],
];

export function rewriteQuickLinksText(text, maps) {
  if (typeof text !== 'string' || !text.includes('?[')) return text;
  return text.replace(/\?\[([A-Za-z]+)\]\((\d+)\)/g, (whole, type, idStr) => {
    const key = QUICK_LINK_TYPES[String(type).toLowerCase()];
    const mapping = key && maps[key];
    if (!mapping || !mapping.size) return whole;
    const old = Number(idStr);
    if (!mapping.has(old)) return whole;
    const next = mapping.get(old);
    return next === old ? whole : `?[${type}](${next})`;
  });
}

function remapQuickLinks(maps) {
  const active = Object.values(QUICK_LINK_TYPES).some(k => maps[k] && maps[k].size);
  if (!active) return 0;
  let changed = 0;
  for (const [table, pk, cols] of QUICK_LINK_TEXT_TABLES) {
    for (const col of cols) {
      if (!tableHasColumn(table, col) || !tableHasColumn(table, pk)) continue;
      const rows = db.prepare(`SELECT ${pk} AS _pk, ${col} AS _v FROM ${table} WHERE ${col} LIKE '%?[%'`).all();
      for (const row of rows) {
        const next = rewriteQuickLinksText(String(row._v ?? ''), maps);
        if (next !== row._v) {
          db.prepare(`UPDATE ${table} SET ${col}=? WHERE ${pk}=?`).run(next, row._pk);
          changed++;
        }
      }
    }
  }
  // 站点文档等 settings 文本里也可能有快捷链接。
  try {
    const rows = db.prepare("SELECT key,value FROM settings WHERE value LIKE '%?[%'").all();
    for (const row of rows) {
      const next = rewriteQuickLinksText(String(row.value ?? ''), maps);
      if (next !== row.value) {
        db.prepare('UPDATE settings SET value=? WHERE key=?').run(next, row.key);
        changed++;
      }
    }
  } catch { /* 旧库没有 settings 表时忽略 */ }
  return changed;
}

const NOTIF_LINK_RE = /^(\/(problem|user|ticket|result|discuss|discussion|article|list|contest|team)\/)(\d+)(.*)$/;
const NOTIF_LINK_KIND = {
  problem: 'problems', user: 'users', ticket: 'tickets', result: 'submissions',
  discuss: 'discussions', discussion: 'discussions', article: 'articles',
  list: 'problem_lists', contest: 'contests', team: 'teams',
};
const NOTIF_TITLE_REF_RE = /(新工单|工单|提交|题目|比赛|讨论|帖子|文章|题单) ?#(\d+)/g;
const NOTIF_TITLE_KIND = {
  工单: 'tickets', 新工单: 'tickets', 提交: 'submissions', 题目: 'problems', 比赛: 'contests',
  讨论: 'discussions', 帖子: 'discussions', 文章: 'articles', 题单: 'problem_lists',
};

function remapNotifications(maps) {
  if (!tableHasColumn('notifications', 'link')) return 0;
  let changed = 0;
  const rows = db.prepare("SELECT id,title,body,link FROM notifications WHERE link LIKE '/%' OR title LIKE '%#%' OR title LIKE '%?[%' OR body LIKE '%?[%'").all();
  for (const row of rows) {
    let link = String(row.link || '');
    const m = NOTIF_LINK_RE.exec(link);
    if (m) {
      const mapping = maps[NOTIF_LINK_KIND[m[2]]];
      const old = Number(m[3]);
      if (mapping && mapping.has(old) && mapping.get(old) !== old) link = `${m[1]}${mapping.get(old)}${m[4]}`;
    }
    let title = String(row.title || '');
    if (title.includes('#')) {
      title = title.replace(NOTIF_TITLE_REF_RE, (whole, label, idStr) => {
        const mapping = maps[NOTIF_TITLE_KIND[label]];
        const old = Number(idStr);
        if (!mapping || !mapping.has(old)) return whole;
        const next = mapping.get(old);
        return next === old ? whole : `${label} #${next}`;
      });
    }
    title = rewriteQuickLinksText(title, maps);
    const body = rewriteQuickLinksText(String(row.body || ''), maps);
    if (link !== row.link || title !== row.title || body !== row.body) {
      db.prepare('UPDATE notifications SET title=?, body=?, link=? WHERE id=?').run(title, body, link, row.id);
      changed++;
    }
  }
  return changed;
}

export function shiftOptions() {
  return SHIFT_KINDS.map(([key, label, table]) => {
    let count = 0;
    try { count = db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n; } catch { /* ignore */ }
    return { key, label, count };
  });
}

export async function backupBeforeShift() {
  // 统一备份时间戳格式：YYYYMMDD_HHMMSS（与清理/运维备份一致）。
  const dest = path.join(DATA, `oj_before_shift_${fileStamp()}.db`);
  await db.backup(dest);
  return path.basename(dest);
}

export function renumberSelected(kinds) {
  const keys = Array.isArray(kinds) ? [...new Set(kinds.map(k => String(k || '').trim()).filter(Boolean))] : [];
  if (!keys.length) throw new ValueError('请至少选择一项要前移的数据');
  for (const k of keys) if (!SHIFT_KIND_MAP.has(k)) throw new ValueError(`未知的前移项：${k}`);
  const maps = {};
  for (const key of keys) {
    const [, , table, pk] = SHIFT_KIND_MAP.get(key);
    const m = new Map();
    const rows = db.prepare(`SELECT ${pk} id FROM ${table} ORDER BY ${pk}`).all();
    rows.forEach((r, i) => { m.set(Number(r.id), i + 1); });
    maps[key] = m;
  }
  const shifted = {};
  db.transaction(() => {
    // 用户前移前先清掉 checkins 中已不存在的用户的孤儿记录（例如已删除用户遗留的签到），
    // 否则它们占用的编号在压缩后可能与目标编号冲突，导致整列映射回滚。
    if (keys.includes('users')) {
      try { db.prepare('DELETE FROM checkins WHERE uid > 0 AND uid NOT IN (SELECT uid FROM users)').run(); } catch { /* ignore */ }
    }
    // 1) 先改所有受影响的外键引用（映射基于旧主键，因此必须在主键重排前完成）。
    for (const key of keys) {
      const mapping = maps[key];
      for (const [table, col] of (SHIFT_REFS[key] || [])) {
        try { remapColumn(table, col, mapping); } catch { /* table/column may be absent */ }
      }
      if (key === 'problems') {
        try { remapContestProblems(mapping); } catch { /* ignore */ }
        try { remapIdList('tickets', 'problem_ids', mapping); } catch { /* ignore */ }
      }
    }
    // 同步正文中的 `?[type](id)` 快捷链接与通知里的站内链接/编号。
    remapQuickLinks(maps);
    remapNotifications(maps);
    // 2) 主键重排：先 +1000000 暂存，再写回 1..N。
    for (const key of keys) {
      const [, , table, pk] = SHIFT_KIND_MAP.get(key);
      db.prepare(`UPDATE ${table} SET ${pk}=${pk}+1000000`).run();
      for (const [old, next] of maps[key]) {
        db.prepare(`UPDATE ${table} SET ${pk}=? WHERE ${pk}=?`).run(next, old + 1000000);
      }
      shifted[key] = maps[key].size;
    }
    // uid_reserved 只记录真实存在的 UID；历史前移的两段式 remap 偶尔会留下
    // 负数占位（-old），这里兜底清掉，避免再次积累孤儿记录。
    if (keys.includes('users')) {
      try { db.prepare('DELETE FROM uid_reserved WHERE uid<=0').run(); } catch { /* ignore */ }
    }
    // 3) 自增计数器对齐到新的最大编号。
    for (const key of keys) {
      const [, , table, pk] = SHIFT_KIND_MAP.get(key);
      try {
        const mx = db.prepare(`SELECT COALESCE(MAX(${pk}),0) n FROM ${table}`).get().n;
        const upd = db.prepare('UPDATE sqlite_sequence SET seq=? WHERE name=?').run(mx, table);
        if (!upd.changes) db.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)').run(table, mx);
      } catch { /* ignore */ }
    }
  })();
  clearQuickLinkCache();
  renameDataDirs(maps.users || new Map(), maps.problems || new Map(), maps.submissions || new Map());
  syncProblemMetaFiles();
  // 前移后兜底修复因历史负数占位/会话冲突而无法匹配的私信会话。
  try { repairPrivateConversations(); } catch { /* ignore */ }
  return shifted;
}

// 兼容旧调用：默认全部项目。
export function renumberAll() {
  return renumberSelected(SHIFT_KINDS.map(k => k[0]));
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
  // 提交代码目录同样跟随编号前移：新版 <userdir>/<sid>/ 与旧版 <userdir>/submissions/<sid>/。
  // 使用先全部暂存再落位的安全移动，任何目标已存在时保留原目录不覆盖。
  if (subs && subs.size) {
    const sp = [];
    let uDirs = [];
    try { uDirs = fs.existsSync(USERS_DIR) ? fs.readdirSync(USERS_DIR) : []; } catch { uDirs = []; }
    for (const name of uDirs) {
      const base = path.join(USERS_DIR, name);
      let isDir = false;
      try { isDir = fs.statSync(base).isDirectory(); } catch { /* ignore */ }
      if (!isDir) continue;
      for (const subParent of [base, path.join(base, 'submissions')]) {
        let existsParent = false;
        try { existsParent = fs.existsSync(subParent) && fs.statSync(subParent).isDirectory(); } catch { /* ignore */ }
        if (!existsParent) continue;
        let entries = [];
        try { entries = fs.readdirSync(subParent); } catch { entries = []; }
        for (const name of entries) {
          if (!/^\d+$/.test(name)) continue;
          const old = Number(name);
          if (!subs.has(old)) continue;
          const next = subs.get(old);
          if (next === old) continue;
          sp.push([path.join(subParent, name), path.join(subParent, String(next))]);
        }
      }
    }
    const staged = [];
    for (const [src, dst] of sp) {
      if (src === dst) continue;
      const tmp = src + '.rn_tmp';
      try {
        if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
        fs.renameSync(src, tmp);
        staged.push([src, tmp, dst]);
      } catch { /* ignore */ }
    }
    for (const [src, tmp, dst] of staged) {
      try {
        if (fs.existsSync(dst)) { fs.renameSync(tmp, src); continue; }
        fs.renameSync(tmp, dst);
      } catch {
        try { if (fs.existsSync(tmp) && !fs.existsSync(src)) fs.renameSync(tmp, src); } catch { /* ignore */ }
      }
    }
  }
}

// 题目目录内的 meta.json 也保存了 id / owner_uid 等冗余字段；前移后目录改名了，
// 但 meta.json 还是旧编号/旧用户，这里按数据库最新记录统一回写（updateProblem 会沿用这些字段）。
function syncProblemMetaFiles() {
  let rows = [];
  try { rows = db.prepare('SELECT id,owner_uid,title,difficulty,tags,domain,source_team_id FROM problems').all(); } catch { return; }
  for (const p of rows) {
    const file = path.join(PROBLEMS_DIR, String(p.id), 'meta.json');
    try {
      if (!fs.existsSync(file)) continue;
      const meta = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
      const next = {
        ...meta,
        id: p.id,
        owner_uid: p.owner_uid,
        title: p.title,
        difficulty: p.difficulty,
        tags: p.tags,
        domain: p.domain,
        source_team_id: Number(p.source_team_id) || 0,
      };
      if (JSON.stringify(next) !== JSON.stringify(meta)) fs.writeFileSync(file, JSON.stringify(next, null, 2));
    } catch { /* ignore */ }
  }
}

// ---------- Bulk rejudge ----------
export function listRejudgeTargets(kind, target = 0, statusFilter = '', problemId = 0) {
  const where = ['1=1']; const args = [];
  if (kind === 'problem') { where.push('problem_id=?'); args.push(intOr(target)); }
  if (kind === 'user') { where.push('uid=?'); args.push(intOr(target)); }
  if (kind === 'contest') {
    where.push('contest_id=?'); args.push(intOr(target));
    if (intOr(problemId) > 0) { where.push('problem_id=?'); args.push(intOr(problemId)); }
  }
  if (statusFilter) { where.push('status=?'); args.push(statusFilter); }
  return db.prepare(`SELECT id FROM submissions WHERE ${where.join(' AND ')} ORDER BY id`).all(...args).map(r => r.id);
}

export function startRejudgeJob(kind, target, label, statusFilter = '', jobId = '', problemId = 0, o2 = null) {
  const ids = listRejudgeTargets(kind, target, statusFilter, problemId);
  if (!ids.length) return [false, '没有需要重测的提交'];
  const id = jobId || jobCreate('rejudge');
  jobProgress(id, 0, `共 ${ids.length} 条提交`);
  let done = 0;
  for (const sid of ids) {
    try { rejudge(sid, o2 === null || o2 === undefined ? {} : { o2: !!o2 }); } catch { /* one failure does not stop the queue */ }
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
