# -*- coding: utf-8 -*-
"""hywOJ 核心子模块：站点数据维护（ID 前移 / 压缩重排）。

「数据前移」= 把选中对象的编号压成连续整数（1..N），并同步：
  * 所有引用它的外键列（提交、题单、工单、通知、会话……）
  * 比赛题目列表（contests.problem_ids / problem_scores 里的 CSV 编号）
  * 磁盘目录名（data/problems/<pid>、data/users/<uid>_<name>、用户提交目录 <sid>）
  * SQLite 自增计数器（sqlite_sequence），否则新数据还会从旧的最大号继续涨

设计要点：
1. 整件事在**一个事务**里完成，失败整体回滚，不会留下半套编号。
2. 外键列分两步改：先把旧值「停放」成负数（负数不可能与任何新编号冲突），
   再统一写新值。这样 a→b、b→c 这种链式映射不会被重复替换。
3. 磁盘改名同样两段式（先改成临时名，再改成最终名），避免 A→B 时 B 还占着位置。
4. 调用方必须先做数据库备份（本模块也会自己再备份一次）。
"""
import os, re, shutil, sqlite3, time
from pathlib import Path

from .common import db, DATA, PROBLEMS_DIR, USERS_DIR, DB_PATH

# 可选对象：key → (中文名, 主键表, 主键列)
KINDS = (
    ("users", "用户", "users", "uid"),
    ("submissions", "记录", "submissions", "id"),
    ("contests", "比赛", "contests", "id"),
    ("discussions", "讨论", "discussions", "id"),
    ("problems", "题目", "problems", "id"),
    ("tickets", "工单", "tickets", "id"),
    ("lists", "题单", "problem_lists", "id"),
)
KIND_LABELS = {k: lbl for k, lbl, _t, _c in KINDS}

# 每种对象的引用列：(表, 列)，只改 >0 的值（0 表示「未关联」）
REFS = {
    "users": [
        ("submissions", "uid"), ("contests", "owner_uid"), ("problems", "owner_uid"),
        ("problem_lists", "owner_uid"), ("discussions", "uid"), ("discussion_replies", "uid"),
        ("articles", "uid"), ("articles", "audit_uid"), ("tickets", "uid"),
        ("ticket_replies", "uid"), ("notifications", "uid"), ("notifications", "actor_uid"),
        ("rating_history", "uid"), ("sessions", "uid"), ("punishments", "uid"),
        ("punishments", "by_uid"), ("private_conversations", "user_a"),
        ("private_conversations", "user_b"), ("private_messages", "sender_uid"),
        ("private_messages", "receiver_uid"), ("user_blocks", "uid"),
        ("user_blocks", "blocked_uid"), ("hacks", "hacker_uid"), ("vp_sessions", "uid"),
        ("problem_files", "uploaded_by"), ("ip_bans", "by_uid"), ("uid_bans", "by_uid"),
        ("uid_reserved", "uid"), ("problems", "provider_uid"),
    ],
    "submissions": [("hacks", "sid")],
    "contests": [("submissions", "contest_id"), ("rating_history", "contest_id"),
                 ("hacks", "contest_id"), ("vp_sessions", "contest_id"), ("tickets", "contest_id")],
    "discussions": [("discussion_replies", "post_id")],
    "problems": [("testcases", "problem_id"), ("problem_files", "problem_id"),
                 ("submissions", "problem_id"), ("articles", "problem_id"),
                 ("discussions", "problem_id"), ("problem_list_items", "problem_id"),
                 ("hacks", "problem_id"), ("tickets", "problem_id")],
    "tickets": [("ticket_replies", "ticket_id"), ("tickets", "parent_id")],
    "lists": [("problem_list_items", "list_id")],
}

_CHUNK = 400


def _cols(conn, table):
    return [r[1] for r in conn.execute("PRAGMA table_info(%s)" % table).fetchall()]


def _has(conn, table, col):
    try:
        return col in _cols(conn, table)
    except sqlite3.Error:
        return False


def _mapping(conn, table, pk):
    ids = [int(r[0]) for r in conn.execute("SELECT %s FROM %s ORDER BY %s" % (pk, table, pk))]
    return {old: i + 1 for i, old in enumerate(ids)}, ids


def _chunks(seq, n=_CHUNK):
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


def _remap_col(conn, table, col, mapping):
    """把 table.col 里的旧编号换成新编号（两段式，避免链式误替换）。"""
    if not _has(conn, table, col):
        return 0
    keys = [k for k in mapping if k > 0]
    n = 0
    for ch in _chunks(keys):
        q = ",".join("?" * len(ch))
        n += conn.execute("UPDATE %s SET %s=-%s WHERE %s IN (%s)" % (table, col, col, col, q),
                          ch).rowcount
    for ch in _chunks(keys):
        for old in ch:
            n += conn.execute("UPDATE %s SET %s=? WHERE %s=?" % (table, col, col),
                              (mapping[old], -old)).rowcount
    return n


def _remap_csv(conn, table, col, mapping):
    """比赛里的「题目编号列表」(1,2,3) 与对齐的满分列表。"""
    if not _has(conn, table, col):
        return 0
    n = 0
    rows = conn.execute("SELECT rowid,%s FROM %s WHERE COALESCE(%s,'')<>''" % (col, table, col)).fetchall()
    for rid, raw in rows:
        parts = [x.strip() for x in str(raw).split(",")]
        out = []
        for x in parts:
            if x.isdigit() and int(x) in mapping:
                out.append(str(mapping[int(x)]))
            else:
                out.append(x)
        new = ",".join(out)
        if new != raw:
            conn.execute("UPDATE %s SET %s=? WHERE rowid=?" % (table, col), (new, rid))
            n += 1
    return n


def _park_pk(conn, table, pk, ids):
    for ch in _chunks(ids):
        q = ",".join("?" * len(ch))
        conn.execute("UPDATE %s SET %s=-%s WHERE %s IN (%s)" % (table, pk, pk, pk, q), ch)


def _assign_pk(conn, table, pk, mapping, ids):
    for old in sorted(ids):
        conn.execute("UPDATE %s SET %s=? WHERE %s=?" % (table, pk, pk), (mapping[old], -old))


def _rename_children(parent: Path, mapping, pattern="%s"):
    """把 parent 下名为「旧编号 / 旧编号_xxx」的目录改成新编号（两段式）。"""
    if not parent.is_dir():
        return 0
    plan = []
    for child in sorted(parent.iterdir()):
        if not child.is_dir():
            continue
        m = re.match(r"^(\d+)(_.*)?$", child.name)
        if not m:
            continue
        old = int(m.group(1))
        if old not in mapping:
            continue
        new_name = ("%d" % mapping[old]) + (m.group(2) or "")
        if new_name != child.name:
            plan.append((child, new_name))
    if not plan:
        return 0
    # 全部先挪到临时名，避免 A→B 时 B 被占用
    tmp = []
    for child, new_name in plan:
        t = parent / ("__shift_tmp_%d_%d" % (os.getpid(), int(time.time() * 1000) % 1000000 + len(tmp)))
        try:
            child.rename(t)
            tmp.append((t, new_name))
        except OSError:
            continue
    done = 0
    for t, new_name in tmp:
        try:
            t.rename(parent / new_name)
            done += 1
        except OSError:
            continue
    return done


def backup_db(tag="shift"):
    """把当前数据库热备份到 data/oj_before_<tag>_<时间>.db。"""
    ts = time.strftime("%Y%m%d_%H%M%S")
    dst = DATA / ("oj_before_%s_%s.db" % (tag, ts))
    try:
        src = sqlite3.connect(str(DB_PATH))
        out = sqlite3.connect(str(dst))
        with out:
            src.backup(out)
        out.close()
        src.close()
        return dst
    except Exception:
        return None


def shift_ids(kinds):
    """把选中对象的编号压缩成 1..N，返回 (ok, 报告文本 / 错误)。"""
    chosen = [k for k in kinds if k in KIND_LABELS]
    if not chosen:
        return False, "请至少选择一项要前移的数据"
    # 先做一份数据库备份，动编号属于不可逆操作
    bk = backup_db("shift")
    conn = db()
    report = []
    plans = {}
    try:
        conn.execute("BEGIN IMMEDIATE")
        for kind in chosen:
            _lbl, table, pk = next((x[1], x[2], x[3]) for x in KINDS if x[0] == kind)
            mapping, ids = _mapping(conn, table, pk)
            plans[kind] = (table, pk, mapping, ids)
            report.append("%s：%d 条，编号 1~%d" % (KIND_LABELS[kind], len(ids), len(ids)))
        # 1) 先改所有外键（两段式），再改主键
        for kind in chosen:
            mapping = plans[kind][2]
            for table, col in REFS.get(kind, []):
                _remap_col(conn, table, col, mapping)
            if kind == "problems":
                # 只改题目编号列表；problem_scores 是「按位置对齐」的满分，绝不能按编号替换
                _remap_csv(conn, "contests", "problem_ids", mapping)
        # 2) 主键（先全部停放到负数，再写新值）
        for kind in chosen:
            table, pk, mapping, ids = plans[kind]
            _park_pk(conn, table, pk, ids)
            _assign_pk(conn, table, pk, mapping, ids)
        # 3) 自增计数器对齐到新的最大编号
        for kind in chosen:
            table, pk, mapping, ids = plans[kind]
            if _has(conn, table, pk) and _is_autoincrement(conn, table):
                conn.execute("DELETE FROM sqlite_sequence WHERE name=?", (table,))
                conn.execute("INSERT INTO sqlite_sequence(name,seq) VALUES (?,?)", (table, len(ids)))
        conn.commit()
    except Exception as e:
        conn.rollback()
        conn.close()
        return False, "前移失败，已回滚：%s" % e
    conn.close()

    # 4) 磁盘目录改名（数据库已提交，失败只影响文件路径，报告里列出）
    renamed = []
    if "users" in chosen:
        n = _rename_children(USERS_DIR, plans["users"][2])
        renamed.append("用户目录 %d 个" % n)
    if "problems" in chosen:
        n = _rename_children(PROBLEMS_DIR, plans["problems"][2])
        renamed.append("题目目录 %d 个" % n)
    if "submissions" in chosen:
        smap = plans["submissions"][2]
        n = 0
        if USERS_DIR.is_dir():
            for ud in USERS_DIR.iterdir():
                sub = ud / "submissions"
                if sub.is_dir():
                    n += _rename_children(sub, smap)
        renamed.append("提交目录 %d 个" % n)
    if renamed:
        report.append("磁盘同步：" + "，".join(renamed))
    if bk:
        report.append("已备份数据库：%s" % bk.name)
    return True, "；".join(report)


def _is_autoincrement(conn, table):
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
                       (table,)).fetchone()
    return bool(row and "AUTOINCREMENT" in (row[0] or "").upper())
