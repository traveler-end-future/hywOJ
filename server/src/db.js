import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { DB_PATH, DATA, SANDBOX_LOG } from './config.js';
import { maskFromLegacy, maskFromLegacyColumns, LEGACY_BITS, LEGACY_ALL_MASK, LEGACY_COLUMNS, PERM_BITS, SUPERADMIN_BIT, ALL_PERM_MASK, isSuperUser } from './permissions.js';
import { ticketDomainForKind } from './ticketDomain.js';

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('cache_size = -8192');
db.pragma('busy_timeout = 10000');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  uid INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  nickname TEXT DEFAULT '',
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER DEFAULT 0,
  is_banned INTEGER DEFAULT 0,
  banned_at TEXT DEFAULT '',
  self_banned INTEGER DEFAULT 0,
  credit INTEGER DEFAULT 100,
  is_cheater INTEGER DEFAULT 0,
  cheat_reason TEXT DEFAULT '',
  cheated_at TEXT DEFAULT '',
  cheat_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  home_text TEXT DEFAULT '',
  avatar TEXT DEFAULT '',
  perm_problem INTEGER DEFAULT 0,
  perm_contest INTEGER DEFAULT 0,
  perm_discuss INTEGER DEFAULT 0,
  perm_user INTEGER DEFAULT 0,
  perm_submit INTEGER DEFAULT 0,
  perm_ticket INTEGER DEFAULT 0,
  perm_solution INTEGER DEFAULT 0,
  perm_rejudge INTEGER DEFAULT 0,
  perm_backup INTEGER DEFAULT 0,
  perm_grant INTEGER DEFAULT 0,
  perm_mask INTEGER DEFAULT 0,
  is_muted INTEGER DEFAULT 0,
  muted_at TEXT DEFAULT '',
  mute_until TEXT DEFAULT '',
  mute_reason TEXT DEFAULT '',
  rating INTEGER DEFAULT 1500,
  rating_max INTEGER DEFAULT 1500,
  guzhi INTEGER DEFAULT 0,
  guzhi_detail TEXT DEFAULT '',
  guzhi_updated TEXT DEFAULT '',
  guzhi_override INTEGER DEFAULT -1,
  last_ip TEXT DEFAULT '',
  last_ip_lan INTEGER DEFAULT 0,
  last_login_at TEXT DEFAULT '',
  last_ua TEXT DEFAULT '',
  is_senior INTEGER DEFAULT 0,
  username_changed_at TEXT DEFAULT '',
  hide_purple INTEGER DEFAULT 0,
  tag TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS punishments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL, by_uid INTEGER DEFAULT 0, reason TEXT DEFAULT '',
  credit_before INTEGER DEFAULT 100, credit_after INTEGER DEFAULT 100, credit_delta INTEGER DEFAULT 0,
  action TEXT DEFAULT 'punish',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS shards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'add',
  title TEXT DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  days INTEGER DEFAULT 0,
  by_uid INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS shard_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shard_id INTEGER NOT NULL,
  uid INTEGER NOT NULL,
  label TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(shard_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_shards_type ON shards(type, id);
CREATE INDEX IF NOT EXISTS idx_shard_items_shard ON shard_items(shard_id);
CREATE INDEX IF NOT EXISTS idx_shard_items_uid ON shard_items(uid);
CREATE TABLE IF NOT EXISTS uid_reserved (uid INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS judge_nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT DEFAULT '',
  url TEXT NOT NULL,
  token TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  priority INTEGER DEFAULT 0,
  max_concurrent INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  last_check_at TEXT DEFAULT '',
  last_ok_at TEXT DEFAULT '',
  last_latency_ms INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  last_info TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sensitive_words (
  word TEXT PRIMARY KEY,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS ip_bans (
  ip TEXT PRIMARY KEY, reason TEXT DEFAULT '', by_uid INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS ip_rate_limits (
  ip TEXT PRIMARY KEY, limit_per_min INTEGER NOT NULL DEFAULT 0,
  note TEXT DEFAULT '', by_uid INTEGER DEFAULT 0, updated_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS uid_bans (
  id INTEGER PRIMARY KEY AUTOINCREMENT, start_uid INTEGER NOT NULL, end_uid INTEGER NOT NULL,
  reason TEXT DEFAULT '', by_uid INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS polls (
  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, username TEXT DEFAULT '',
  title TEXT DEFAULT '', content TEXT DEFAULT '', multi INTEGER DEFAULT 0,
  status TEXT DEFAULT 'open', ends_at TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS poll_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT, poll_id INTEGER NOT NULL,
  text TEXT DEFAULT '', sort_order INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS poll_votes (
  poll_id INTEGER NOT NULL, uid INTEGER NOT NULL, opt_id INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (poll_id, uid, opt_id)
);
CREATE INDEX IF NOT EXISTS idx_poll_votes ON poll_votes(poll_id, opt_id);
CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, author TEXT DEFAULT '',
  kind TEXT DEFAULT 'saying',
  created_by INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL, url TEXT NOT NULL, sort_order INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS problems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_uid INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
  input_desc TEXT DEFAULT '', output_desc TEXT DEFAULT '', data_range TEXT DEFAULT '',
  hint TEXT DEFAULT '', sample_in TEXT DEFAULT '', sample_out TEXT DEFAULT '',
  time_limit INTEGER DEFAULT 1000, memory_limit INTEGER DEFAULT 268435456,
  difficulty TEXT DEFAULT '简单', tags TEXT DEFAULT '', scoring TEXT DEFAULT 'average',
  domain TEXT DEFAULT 'public', locked INTEGER DEFAULT 0, locked_by INTEGER DEFAULT 0,
  locked_at TEXT DEFAULT '',   allow_solution INTEGER DEFAULT 1, judge_paused INTEGER DEFAULT 0,
  data_mode TEXT DEFAULT 'static',
  binary_judge INTEGER DEFAULT 0, binary_threshold REAL DEFAULT 3,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS testcases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  problem_id INTEGER NOT NULL, seq INTEGER NOT NULL,
  input TEXT NOT NULL, output TEXT NOT NULL,
  time_limit INTEGER DEFAULT 1000, memory_limit INTEGER DEFAULT 268435456,
  score INTEGER DEFAULT 0, is_sample INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS problem_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  problem_id INTEGER NOT NULL, filename TEXT NOT NULL, stored TEXT NOT NULL,
  size INTEGER DEFAULT 0, sha256 TEXT DEFAULT '', note TEXT DEFAULT '',
  uploaded_by INTEGER DEFAULT 0, downloads INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_problem_files_pid ON problem_files(problem_id);
CREATE TABLE IF NOT EXISTS contests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_uid INTEGER NOT NULL, title TEXT NOT NULL, description TEXT DEFAULT '',
  start_time TEXT NOT NULL, end_time TEXT NOT NULL, problem_ids TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  domain TEXT DEFAULT 'public', rule TEXT DEFAULT 'ioi', problem_scores TEXT DEFAULT '',
  freeze_time TEXT DEFAULT '', penalty_min INTEGER DEFAULT 20,
  leduo_decay REAL DEFAULT 0.95, leduo_floor REAL DEFAULT 0.7,
  cf_submit_penalty INTEGER DEFAULT 50, cf_time_penalty INTEGER DEFAULT 250,
  cf_min_ratio REAL DEFAULT 0.3,
  hack_enabled INTEGER DEFAULT 0, hack_success_score INTEGER DEFAULT 100,
  hack_fail_penalty INTEGER DEFAULT 50, hack_open INTEGER DEFAULT 0,
  rated INTEGER DEFAULT 0, rating_done INTEGER DEFAULT 0, judge_paused INTEGER DEFAULT 0,
  invite_only INTEGER DEFAULT 0, invite_code TEXT DEFAULT '', require_signup INTEGER DEFAULT 0,
  allowed_langs TEXT DEFAULT '', flexible INTEGER DEFAULT 0, flexible_minutes INTEGER DEFAULT 0,
  guzhi_counted INTEGER DEFAULT 0, guzhi_settled_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS contest_guzhi_results (
  contest_id INTEGER NOT NULL, uid INTEGER NOT NULL,
  rank INTEGER DEFAULT 0, score REAL DEFAULT 0, total REAL DEFAULT 0,
  participants INTEGER DEFAULT 0, created_at TEXT DEFAULT '',
  PRIMARY KEY (contest_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_contest_guzhi_results_uid ON contest_guzhi_results(uid);
CREATE TABLE IF NOT EXISTS contest_signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contest_id INTEGER NOT NULL, uid INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(contest_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_contest_signups_c ON contest_signups(contest_id);
CREATE TABLE IF NOT EXISTS contest_managers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contest_id INTEGER NOT NULL, uid INTEGER NOT NULL, by_uid INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(contest_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_contest_managers_c ON contest_managers(contest_id);
CREATE TABLE IF NOT EXISTS contest_cheats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contest_id INTEGER NOT NULL, uid INTEGER NOT NULL, score INTEGER DEFAULT -1,
  reason TEXT DEFAULT '', by_uid INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(contest_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_contest_cheats_c ON contest_cheats(contest_id);
CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL, username TEXT NOT NULL, problem_id INTEGER NOT NULL,
  contest_id INTEGER DEFAULT 0, language TEXT NOT NULL, status TEXT NOT NULL,
  o2 INTEGER DEFAULT 0,
  score INTEGER DEFAULT 0, runtime INTEGER DEFAULT 0, detail TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  hacked INTEGER DEFAULT 0, locked INTEGER DEFAULT 0, vp INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS hacks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contest_id INTEGER NOT NULL, problem_id INTEGER NOT NULL, sid INTEGER NOT NULL,
  hacker_uid INTEGER NOT NULL, hacker_name TEXT NOT NULL, input_data TEXT NOT NULL,
  verdict TEXT NOT NULL, jury_status TEXT DEFAULT '', target_status TEXT DEFAULT '',
  delta INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, uid INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')), expires_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS discussions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL, username TEXT NOT NULL,
  board TEXT NOT NULL DEFAULT 'academic', problem_id INTEGER DEFAULT 0,
  title TEXT NOT NULL, content TEXT NOT NULL,
  kind TEXT DEFAULT 'text', poll_id INTEGER DEFAULT 0,
  pinned INTEGER DEFAULT 0, pinned_at TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS discussion_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL,
  uid INTEGER NOT NULL, username TEXT NOT NULL, content TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL,
  color TEXT DEFAULT '#3498db', sort_order INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL, username TEXT NOT NULL, category TEXT NOT NULL,
  problem_id INTEGER DEFAULT 0, title TEXT NOT NULL, content TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime')),
  views INTEGER DEFAULT 0, audit_status TEXT DEFAULT '', audit_uid INTEGER DEFAULT 0,
  audit_note TEXT DEFAULT '', audited_at TEXT DEFAULT '', domain TEXT DEFAULT 'public'
);
CREATE TABLE IF NOT EXISTS article_likes (
  article_id INTEGER NOT NULL, uid INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (article_id, uid)
);
CREATE TABLE IF NOT EXISTS article_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, article_id INTEGER NOT NULL,
  uid INTEGER NOT NULL, username TEXT NOT NULL, content TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_article_comments_article ON article_comments(article_id, id);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL, username TEXT NOT NULL, kind TEXT NOT NULL,
  problem_id INTEGER DEFAULT 0, contest_id INTEGER DEFAULT 0,
  title TEXT NOT NULL, content TEXT NOT NULL, status TEXT DEFAULT 'open',
  domain TEXT DEFAULT 'private',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime')),
  perm_target TEXT DEFAULT '', perm_action TEXT DEFAULT '', perm_items TEXT DEFAULT '',
  improve_item TEXT DEFAULT '', tag_item TEXT DEFAULT '', article_id INTEGER DEFAULT 0, mute_days INTEGER DEFAULT 0,
  parent_id INTEGER DEFAULT 0, problem_ids TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ticket_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL,
  uid INTEGER NOT NULL, username TEXT NOT NULL, is_admin INTEGER DEFAULT 0,
  content TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'system', title TEXT NOT NULL, body TEXT DEFAULT '',
  link TEXT DEFAULT '', actor_uid INTEGER DEFAULT 0, actor_name TEXT DEFAULT '',
  is_read INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notif_uid ON notifications(uid, id);
CREATE TABLE IF NOT EXISTS problem_lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_uid INTEGER NOT NULL, owner_name TEXT NOT NULL,
  title TEXT NOT NULL, description TEXT DEFAULT '', domain TEXT DEFAULT 'public',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS problem_list_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, list_id INTEGER NOT NULL, problem_id INTEGER NOT NULL,
  note TEXT DEFAULT '', sort_order INTEGER DEFAULT 0, UNIQUE(list_id, problem_id)
);
CREATE TABLE IF NOT EXISTS vp_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, contest_id INTEGER NOT NULL, uid INTEGER NOT NULL,
  username TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT NOT NULL,
  status TEXT DEFAULT 'running', created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_vp_contest ON vp_sessions(contest_id, uid);
CREATE TABLE IF NOT EXISTS rating_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, username TEXT NOT NULL,
  contest_id INTEGER NOT NULL, contest_title TEXT DEFAULT '', rank INTEGER DEFAULT 0,
  old_rating INTEGER DEFAULT 1500, new_rating INTEGER DEFAULT 1500, delta INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS private_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_a INTEGER NOT NULL, user_b INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime')),
  last_message TEXT DEFAULT '', last_sender_uid INTEGER DEFAULT 0, UNIQUE(user_a, user_b)
);
CREATE INDEX IF NOT EXISTS idx_pm_conv_users ON private_conversations(user_a, user_b);
CREATE TABLE IF NOT EXISTS private_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL,
  sender_uid INTEGER NOT NULL, receiver_uid INTEGER NOT NULL, content TEXT NOT NULL,
  is_read INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_pm_msg_conv ON private_messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_pm_msg_unread ON private_messages(receiver_uid, is_read);
-- 维护群（私信里的管理成员群聊）
CREATE TABLE IF NOT EXISTS maint_group_members (
  uid INTEGER PRIMARY KEY,
  joined_at TEXT DEFAULT (datetime('now','localtime')),
  last_read_id INTEGER DEFAULT 0,
  by_uid INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS maint_group_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_uid INTEGER NOT NULL DEFAULT 0,
  kind TEXT DEFAULT 'text',
  content TEXT NOT NULL DEFAULT '',
  mentions TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_mg_msg_id ON maint_group_messages(id);
CREATE TABLE IF NOT EXISTS user_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, blocked_uid INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')), UNIQUE(uid, blocked_uid)
);
CREATE INDEX IF NOT EXISTS idx_block_uid ON user_blocks(uid, id);
CREATE TABLE IF NOT EXISTS paint_access_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  access_key TEXT UNIQUE NOT NULL,
  uid INTEGER NOT NULL,
  owner_uid INTEGER NOT NULL,
  kind TEXT DEFAULT 'user',
  revoked INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_paint_key ON paint_access_keys(access_key);
CREATE INDEX IF NOT EXISTS idx_paint_uid ON paint_access_keys(uid, revoked);
CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  description TEXT DEFAULT '',
  owner_uid INTEGER NOT NULL UNIQUE,
  join_mode TEXT DEFAULT 'open',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS team_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL, uid INTEGER NOT NULL,
  role TEXT DEFAULT 'member',
  joined_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(team_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_team_members_team ON team_members(team_id);
CREATE INDEX IF NOT EXISTS idx_team_members_uid ON team_members(uid);
CREATE TABLE IF NOT EXISTS team_problems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL, problem_id INTEGER NOT NULL,
  added_by INTEGER DEFAULT 0, added_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(team_id, problem_id)
);
CREATE INDEX IF NOT EXISTS idx_team_problems_team ON team_problems(team_id);
CREATE TABLE IF NOT EXISTS team_lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL, list_id INTEGER NOT NULL,
  added_by INTEGER DEFAULT 0, added_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(team_id, list_id)
);
CREATE INDEX IF NOT EXISTS idx_team_lists_team ON team_lists(team_id);
CREATE TABLE IF NOT EXISTS team_contests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL, contest_id INTEGER NOT NULL,
  added_by INTEGER DEFAULT 0, added_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(team_id, contest_id)
);
CREATE INDEX IF NOT EXISTS idx_team_contests_team ON team_contests(team_id);
-- 团队讨论：独立于全站 discussions 表，因此不会出现在全站首页、讨论区列表或站内搜索里。
CREATE TABLE IF NOT EXISTS team_discussions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL,
  uid INTEGER NOT NULL, username TEXT NOT NULL,
  title TEXT NOT NULL, content TEXT NOT NULL,
  pinned INTEGER DEFAULT 0, pinned_at TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_team_discussions_team ON team_discussions(team_id, id);
CREATE TABLE IF NOT EXISTS team_discussion_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL,
  uid INTEGER NOT NULL, username TEXT NOT NULL, content TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_team_discussion_replies_post ON team_discussion_replies(post_id, id);
CREATE TABLE IF NOT EXISTS checkins (
  uid INTEGER PRIMARY KEY,
  streak INTEGER NOT NULL DEFAULT 0,
  max_streak INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  last_date TEXT NOT NULL DEFAULT '',
  updated_at TEXT DEFAULT ''
);
`;

const MIGRATIONS = {
  problems: [['data_range', "TEXT DEFAULT ''"], ['hint', "TEXT DEFAULT ''"], ['domain', "TEXT DEFAULT 'public'"], ['pre_contest_domain', "TEXT DEFAULT ''"], ['locked', 'INTEGER DEFAULT 0'], ['locked_by', 'INTEGER DEFAULT 0'], ['locked_at', "TEXT DEFAULT ''"], ['allow_solution', 'INTEGER DEFAULT 1'], ['judge_paused', 'INTEGER DEFAULT 0'], ['data_mode', "TEXT DEFAULT 'static'"], ['binary_judge', 'INTEGER DEFAULT 0'], ['binary_threshold', 'REAL DEFAULT 3'], ['source_team_id', 'INTEGER DEFAULT 0']],
  contests: [['domain', "TEXT DEFAULT 'public'"], ['rule', "TEXT DEFAULT 'ioi'"], ['problem_scores', "TEXT DEFAULT ''"], ['freeze_time', "TEXT DEFAULT ''"], ['penalty_min', 'INTEGER DEFAULT 20'], ['leduo_decay', 'REAL DEFAULT 0.95'], ['leduo_floor', 'REAL DEFAULT 0.7'], ['cf_submit_penalty', 'INTEGER DEFAULT 50'], ['cf_time_penalty', 'INTEGER DEFAULT 250'], ['cf_min_ratio', 'REAL DEFAULT 0.3'], ['hack_enabled', 'INTEGER DEFAULT 0'], ['hack_success_score', 'INTEGER DEFAULT 100'], ['hack_fail_penalty', 'INTEGER DEFAULT 50'], ['hack_open', 'INTEGER DEFAULT 0'], ['rated', 'INTEGER DEFAULT 0'], ['rating_done', 'INTEGER DEFAULT 0'], ['judge_paused', 'INTEGER DEFAULT 0'], ['invite_only', 'INTEGER DEFAULT 0'], ['invite_code', "TEXT DEFAULT ''"], ['require_signup', 'INTEGER DEFAULT 0'], ['allowed_langs', "TEXT DEFAULT ''"], ['flexible', 'INTEGER DEFAULT 0'], ['flexible_minutes', 'INTEGER DEFAULT 0'], ['guzhi_counted', 'INTEGER DEFAULT 0'], ['guzhi_settled_at', "TEXT DEFAULT ''"], ['audit_status', "TEXT DEFAULT ''"], ['audit_uid', 'INTEGER DEFAULT 0'], ['audit_note', "TEXT DEFAULT ''"], ['audited_at', "TEXT DEFAULT ''"], ['source_team_id', 'INTEGER DEFAULT 0']],
  problem_lists: [['source_team_id', 'INTEGER DEFAULT 0']],
  submissions: [['hacked', 'INTEGER DEFAULT 0'], ['locked', 'INTEGER DEFAULT 0'], ['vp', 'INTEGER DEFAULT 0'], ['o2', 'INTEGER DEFAULT 0']],
  users: [['perm_mask', 'INTEGER DEFAULT 0'], ['is_banned', 'INTEGER DEFAULT 0'], ['banned_at', "TEXT DEFAULT ''"], ['self_banned', 'INTEGER DEFAULT 0'], ['home_text', "TEXT DEFAULT ''"], ['avatar', "TEXT DEFAULT ''"], ['perm_problem', 'INTEGER DEFAULT 0'], ['perm_contest', 'INTEGER DEFAULT 0'], ['perm_discuss', 'INTEGER DEFAULT 0'], ['perm_user', 'INTEGER DEFAULT 0'], ['perm_submit', 'INTEGER DEFAULT 0'], ['perm_ticket', 'INTEGER DEFAULT 0'], ['perm_solution', 'INTEGER DEFAULT 0'], ['perm_rejudge', 'INTEGER DEFAULT 0'], ['perm_backup', 'INTEGER DEFAULT 0'], ['perm_grant', 'INTEGER DEFAULT 0'], ['is_muted', 'INTEGER DEFAULT 0'], ['muted_at', "TEXT DEFAULT ''"], ['mute_until', "TEXT DEFAULT ''"], ['mute_reason', "TEXT DEFAULT ''"], ['rating', 'INTEGER DEFAULT 1500'], ['rating_max', 'INTEGER DEFAULT 1500'], ['guzhi', 'INTEGER DEFAULT 0'], ['guzhi_detail', "TEXT DEFAULT ''"], ['guzhi_updated', "TEXT DEFAULT ''"], ['guzhi_override', 'INTEGER DEFAULT -1'], ['credit', 'INTEGER DEFAULT 100'], ['is_cheater', 'INTEGER DEFAULT 0'], ['cheat_reason', "TEXT DEFAULT ''"], ['cheated_at', "TEXT DEFAULT ''"], ['cheat_count', 'INTEGER DEFAULT 0'], ['last_ip', "TEXT DEFAULT ''"], ['last_ip_lan', 'INTEGER DEFAULT 0'], ['last_login_at', "TEXT DEFAULT ''"], ['last_ua', "TEXT DEFAULT ''"], ['is_senior', 'INTEGER DEFAULT 0'], ['username_changed_at', "TEXT DEFAULT ''"], ['pm_off', 'INTEGER DEFAULT 0'], ['hide_purple', 'INTEGER DEFAULT 0'], ['tag', "TEXT DEFAULT ''"], ['public_code', 'INTEGER DEFAULT 1']],
  articles: [['views', 'INTEGER DEFAULT 0'], ['audit_status', "TEXT DEFAULT ''"], ['audit_uid', 'INTEGER DEFAULT 0'], ['audit_note', "TEXT DEFAULT ''"], ['audited_at', "TEXT DEFAULT ''"], ['domain', "TEXT DEFAULT 'public'"]],
  tickets: [['perm_target', "TEXT DEFAULT ''"], ['perm_action', "TEXT DEFAULT ''"], ['perm_items', "TEXT DEFAULT ''"], ['improve_item', "TEXT DEFAULT ''"], ['tag_item', "TEXT DEFAULT ''"], ['article_id', 'INTEGER DEFAULT 0'], ['mute_days', 'INTEGER DEFAULT 0'], ['parent_id', 'INTEGER DEFAULT 0'], ['author_edited_at', "TEXT DEFAULT ''"], ['domain', "TEXT DEFAULT 'private'"], ['problem_ids', "TEXT DEFAULT ''"]],
  discussions: [['pinned', 'INTEGER DEFAULT 0'], ['pinned_at', "TEXT DEFAULT ''"], ['kind', "TEXT DEFAULT 'text'"], ['poll_id', 'INTEGER DEFAULT 0']],
  sessions: [['expires_at', "TEXT DEFAULT ''"]],
  quotes: [['kind', "TEXT DEFAULT 'saying'"]],
};

export function initDb() {
  db.exec(SCHEMA);
  // 阅读量统计已下线，清理旧表（隐藏列 views 不再使用）。
  db.exec('DROP TABLE IF EXISTS article_view_daily');
  for (const [table, cols] of Object.entries(MIGRATIONS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name));
    for (const [col, ddl] of cols) {
      if (!have.has(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
    }
  }
  // One-time migration: after adding bit0=superadmin, all other permission bits shift left by one.
  // Old perm_mask / perm_* values are read with the previous layout and rewritten with the new one.
  const superMigrated = path.join(DATA, '.perm_superadmin_migrated');
  if (!fs.existsSync(superMigrated)) {
    const users = db.prepare('SELECT * FROM users').all();
    const migrate = db.prepare('UPDATE users SET perm_mask=? WHERE uid=?');
    const sync = db.prepare(`UPDATE users SET ${Object.values(LEGACY_COLUMNS).map(c => `${c}=?`).join(',')},is_senior=? WHERE uid=?`);
    for (const u of users) {
      const oldSaved = Number(u.perm_mask) || 0;
      const oldLegacy = maskFromLegacyColumns(u, LEGACY_BITS) & LEGACY_ALL_MASK;
      const oldMask = oldSaved > 0 ? oldSaved : oldLegacy;
      const shifted = ((oldMask << 1) & (ALL_PERM_MASK & ~SUPERADMIN_BIT)) |
        ((Number(u.uid) === 1 || u.is_admin) ? SUPERADMIN_BIT : 0);
      migrate.run(shifted, u.uid);
      const vals = Object.entries(LEGACY_COLUMNS).map(([key]) => (shifted & PERM_BITS[key]) ? 1 : 0);
      sync.run(...vals, (shifted & PERM_BITS.senior) ? 1 : 0, u.uid);
    }
    fs.writeFileSync(superMigrated, '1');
  }
  // Regular sync: perm_mask is authoritative; legacy perm_* columns stay as compatibility mirrors.
  const users = db.prepare('SELECT * FROM users').all();
  const syncMirror = db.prepare(`UPDATE users SET ${Object.values(LEGACY_COLUMNS).map(c => `${c}=?`).join(',')},is_senior=?,is_admin=? WHERE uid=?`);
  const fixMask = db.prepare('UPDATE users SET perm_mask=? WHERE uid=?');
  for (const u of users) {
    const saved = Number(u.perm_mask) || 0;
    const mask = saved > 0 ? saved : maskFromLegacy(u);
    if (u.perm_mask !== mask) fixMask.run(mask, u.uid);
    const vals = Object.entries(LEGACY_COLUMNS).map(([key]) => (mask & PERM_BITS[key]) ? 1 : 0);
    const senior = (mask & PERM_BITS.senior) ? 1 : 0;
    // 旧 is_admin 字段跟随超管位（uid 1 始终为超管），避免撤销权限后遗留管理员身份。
    const admin = (Number(u.uid) === 1 || (mask & SUPERADMIN_BIT) !== 0) ? 1 : 0;
    const oldVals = Object.values(LEGACY_COLUMNS).map(c => u[c] ? 1 : 0);
    if (u.is_senior !== senior || Number(u.is_admin) !== admin || vals.some((v, i) => v !== oldVals[i])) {
      syncMirror.run(...vals, senior, admin, u.uid);
    }
  }
  db.prepare("UPDATE users SET credit=100 WHERE credit IS NULL").run();
  db.prepare("UPDATE sessions SET expires_at=datetime('now','localtime','+30 days') WHERE COALESCE(expires_at,'')=''").run();
  const marker = path.join(DATA, '.articles_audit_migrated');
  if (!fs.existsSync(marker)) {
    db.prepare("UPDATE articles SET audit_status='approved' WHERE audit_status IS NULL OR audit_status=''").run();
    fs.writeFileSync(marker, '1');
  }
  // 历史公开比赛视为已通过公开审核；非公开比赛清除 Rating/咕值标记（只有公开比赛可计入）。
  const contestAuditMarker = path.join(DATA, '.contests_audit_migrated');
  if (!fs.existsSync(contestAuditMarker)) {
    db.prepare(`UPDATE contests SET audit_status='approved',
      audited_at=CASE WHEN COALESCE(audited_at,'')='' THEN COALESCE(created_at,'') ELSE audited_at END
      WHERE COALESCE(domain,'public')='public' AND COALESCE(audit_status,'')=''`).run();
    fs.writeFileSync(contestAuditMarker, '1');
  }
  // 比赛赛题初始化：已加入比赛的非公开（仅链接 / 隐藏）题目自动改为「比赛赛题」，并记录原可见性；
  // 公开题目不受影响。之后新增/移出比赛时由 contests.js 的同步函数实时维护。
  const contestProblemMarker = path.join(DATA, '.contest_problem_domains');
  if (!fs.existsSync(contestProblemMarker)) {
    const pids = new Set();
    for (const c of db.prepare('SELECT problem_ids FROM contests').all()) {
      for (const s of String(c.problem_ids || '').split(',')) {
        const n = Number(String(s).trim());
        if (Number.isInteger(n) && n > 0) pids.add(n);
      }
    }
    const sel = db.prepare('SELECT id,domain,pre_contest_domain FROM problems WHERE id=?');
    const upd = db.prepare("UPDATE problems SET pre_contest_domain=?,domain='contest' WHERE id=?");
    db.transaction(() => {
      for (const pid of pids) {
        const p = sel.get(pid);
        if (!p) continue;
        if (p.domain === 'public' || p.domain === 'contest') continue;
        upd.run(p.pre_contest_domain || p.domain || 'private', pid);
      }
    })();
    try { fs.writeFileSync(contestProblemMarker, '1'); } catch { /* ignore */ }
  }
  db.prepare(`UPDATE contests SET rated=0 WHERE rated=1 AND (
    COALESCE(domain,'public')<>'public' OR COALESCE(audit_status,'')<>'approved')`).run();
  db.prepare(`UPDATE contests SET guzhi_counted=0 WHERE guzhi_counted=1 AND (
    COALESCE(domain,'public')<>'public' OR COALESCE(audit_status,'')<>'approved')`).run();
  // 工单可见性域初始化：审核类、权限变更等敏感工单归为私有，其余普通工单归为公开。
  const ticketDomainMarker = path.join(DATA, '.ticket_domain_migrated');
  if (!fs.existsSync(ticketDomainMarker)) {
    const upd = db.prepare('UPDATE tickets SET domain=? WHERE id=?');
    db.transaction(() => {
      for (const t of db.prepare('SELECT id,kind FROM tickets').all()) upd.run(ticketDomainForKind(t.kind), t.id);
    })();
    fs.writeFileSync(ticketDomainMarker, '1');
  }
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('registration','1')").run();
  // Seed the former hard-coded links once, so existing sites keep their sidebar links.
  const linksMarker = path.join(DATA, '.links_seeded');
  if (!fs.existsSync(linksMarker)) {
    if (!db.prepare('SELECT COUNT(*) n FROM links').get().n) {
      const defaults = [
        ['如形の小站', 'https://ruxing.xyz'],
        ['如形の笔记', 'https://note.ruxing.xyz'],
        ['补水小栈', 'https://bslzzz.cn'],
        ['补水小栈的博客', 'https://blog.bslzzz.cn'],
      ];
      const insLink = db.prepare('INSERT INTO links(title,url,sort_order) VALUES(?,?,?)');
      defaults.forEach(([title, url], i) => insLink.run(title, url, i));
    }
    fs.writeFileSync(linksMarker, '1');
  }
  // 默认算法标签只在首次初始化时种入（与 .links_seeded / .sensitive_words_seeded 相同的一次性标记）。
  // 以前每次 initDb() 都无条件 INSERT OR IGNORE，导致服务重启或快照恢复后，管理页删掉的默认标签又被补回来。
  const tagsMarker = path.join(DATA, '.tags_seeded');
  if (!fs.existsSync(tagsMarker)) {
    const tags = ['动态规划', '贪心', '数学', '字符串', '数据结构', '图论', '搜索', '模拟'];
    const ins = db.prepare('INSERT OR IGNORE INTO tags(name,color,sort_order) VALUES(?,?,?)');
    if (!db.prepare('SELECT COUNT(*) n FROM tags').get().n) tags.forEach((name, i) => ins.run(name, '#3498db', i));
    try { fs.writeFileSync(tagsMarker, '1'); } catch { /* ignore */ }
  }
  db.prepare("UPDATE users SET is_admin=1 WHERE uid=1").run();
  // 独立投票页已并入讨论区：把还没挂到帖子上的旧投票补成一条投票帖（幂等）。
  try {
    const orphans = db.prepare(`SELECT * FROM polls WHERE id NOT IN (SELECT poll_id FROM discussions WHERE poll_id > 0)`).all();
    if (orphans.length) {
      const ins = db.prepare(`INSERT INTO discussions(uid,username,board,problem_id,title,content,kind,poll_id,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`);
      db.transaction(() => {
        for (const p of orphans) {
          ins.run(p.uid, p.username || '', 'academic', 0, p.title || '投票', p.content || '', 'poll', p.id, p.created_at || now());
        }
      })();
    }
  } catch { /* polls 表在旧库首次初始化时可能尚未创建，忽略 */ }
  // 敏感词默认词库仅首次初始化时种子（之后清空/增删以管理面板为准）。
  const sensitiveMarker = path.join(DATA, '.sensitive_words_seeded');
  if (!fs.existsSync(sensitiveMarker)) {
    const defaults = [
      'sex', 'sexy', 'gay', 'lesbian', 'penis', 'vagina', 'pussy', 'porn', 'cock', 'dick',
      'fuck', 'shit', 'bitch', 'whore', 'slut', 'nude', 'naked', 'hentai', 'boobs',
      'nigger', 'faggot', 'cocaine', 'heroin',
      '色情', '约炮', '裸聊', '卖淫', '嫖娼', '迷药', '黄片', '做爱',
    ];
    const insWord = db.prepare('INSERT OR IGNORE INTO sensitive_words(word) VALUES(?)');
    db.transaction(() => { for (const w of defaults) insWord.run(w); })();
    fs.writeFileSync(sensitiveMarker, '1');
  }
}

export function now() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function setting(key, fallback = '') {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return r ? r.value : fallback;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

export function logSandbox(obj) {
  try { fs.appendFileSync(SANDBOX_LOG, JSON.stringify({ t: now(), ...obj }) + '\n'); } catch { /* ignore */ }
}

export default db;
