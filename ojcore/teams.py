# -*- coding: utf-8 -*-
"""hywOJ 核心子模块：团队（成员 / 题库 / 题单 / 比赛）。

团队是用户自发组织：每个用户最多创建一个团队，可以加入多个团队。
团队本身公开可浏览，但关联的隐藏题目/比赛仍按各自的域可见性过滤。
"""
import sqlite3

from .common import *
from .common import MAX_TITLE_LEN


TEAM_NAME_MIN = 2
TEAM_NAME_MAX = 30
TEAM_DESC_MAX = 5000
TEAM_ROLES = ("owner", "admin", "member")
TEAM_ROLE_LABELS = {"owner": "团长", "admin": "管理员", "member": "成员"}
TEAM_JOIN_MODES = (("open", "开放加入"), ("closed", "仅限邀请/管理员添加"))


def _clean_team_name(name):
    name = (name or "").strip()
    if not name:
        return None, "团队名称不能为空"
    if len(name) < TEAM_NAME_MIN or len(name) > TEAM_NAME_MAX:
        return None, "团队名称长度需为 %d~%d 个字符" % (TEAM_NAME_MIN, TEAM_NAME_MAX)
    if any(ch in name for ch in "\r\n\t"):
        return None, "团队名称不能包含换行或制表符"
    return name, ""


def team_by_id(tid):
    conn = db()
    row = conn.execute("""SELECT t.*,u.username AS owner_name,u.nickname AS owner_nickname
        FROM teams t LEFT JOIN users u ON u.uid=t.owner_uid
        WHERE t.id=?""", (int(tid or 0),)).fetchone()
    conn.close()
    return row


def team_of_owner(uid):
    conn = db()
    row = conn.execute("SELECT * FROM teams WHERE owner_uid=?", (int(uid or 0),)).fetchone()
    conn.close()
    return row


def team_member(team_id, uid):
    conn = db()
    row = conn.execute("SELECT * FROM team_members WHERE team_id=? AND uid=?",
                       (int(team_id or 0), int(uid or 0))).fetchone()
    conn.close()
    return row


def team_role(team_id, uid):
    row = team_member(team_id, uid)
    return row["role"] if row else ""


def team_is_member(team_id, uid):
    return bool(team_member(team_id, uid))


def team_is_owner(team, user):
    if not team or not user:
        return False
    try:
        return int(team["owner_uid"]) == int(user.get("uid") or 0)
    except (TypeError, ValueError):
        return False


def team_can_manage(team, user):
    """团长与团队管理员可以维护题库/题单/比赛和普通成员。"""
    if not team or not user:
        return False
    if team_is_owner(team, user):
        return True
    return team_role(team["id"], user.get("uid")) == "admin"


def team_members(team_id):
    conn = db()
    rows = conn.execute("""SELECT u.*,m.role AS team_role,m.joined_at AS joined_at
        FROM team_members m LEFT JOIN users u ON u.uid=m.uid
        WHERE m.team_id=?
        ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.id""",
                        (int(team_id or 0),)).fetchall()
    conn.close()
    return rows


def team_member_count(team_id):
    conn = db()
    n = conn.execute("SELECT COUNT(*) FROM team_members WHERE team_id=?",
                     (int(team_id or 0),)).fetchone()[0]
    conn.close()
    return int(n or 0)


def team_counts(team_id):
    tid = int(team_id or 0)
    conn = db()
    out = {
        "members": conn.execute("SELECT COUNT(*) FROM team_members WHERE team_id=?", (tid,)).fetchone()[0],
        "problems": conn.execute("SELECT COUNT(*) FROM team_problems WHERE team_id=?", (tid,)).fetchone()[0],
        "lists": conn.execute("SELECT COUNT(*) FROM team_lists WHERE team_id=?", (tid,)).fetchone()[0],
        "contests": conn.execute("SELECT COUNT(*) FROM team_contests WHERE team_id=?", (tid,)).fetchone()[0],
    }
    conn.close()
    return {k: int(v or 0) for k, v in out.items()}


def list_teams():
    conn = db()
    rows = conn.execute("""SELECT t.*,u.username AS owner_name,u.nickname AS owner_nickname,
            (SELECT COUNT(*) FROM team_members m WHERE m.team_id=t.id) AS members,
            (SELECT COUNT(*) FROM team_problems p WHERE p.team_id=t.id) AS problems,
            (SELECT COUNT(*) FROM team_lists l WHERE l.team_id=t.id) AS lists,
            (SELECT COUNT(*) FROM team_contests ct WHERE ct.team_id=t.id) AS contests
        FROM teams t LEFT JOIN users u ON u.uid=t.owner_uid
        ORDER BY t.id DESC""").fetchall()
    conn.close()
    return rows


def create_team(uid, name, description="", join_mode="open"):
    uid = int(uid or 0)
    if uid <= 0:
        return None, "请先登录"
    name, err = _clean_team_name(name)
    if not name:
        return None, err
    description = (description or "").strip()
    if len(description) > TEAM_DESC_MAX:
        return None, "团队简介不能超过 %d 个字符" % TEAM_DESC_MAX
    join_mode = join_mode if join_mode in dict(TEAM_JOIN_MODES) else "open"
    conn = db()
    if conn.execute("SELECT 1 FROM teams WHERE owner_uid=?", (uid,)).fetchone():
        conn.close()
        return None, "每个用户只能创建一个团队"
    try:
        cur = conn.execute("INSERT INTO teams (name,description,owner_uid,join_mode) VALUES (?,?,?,?)",
                           (name, description, uid, join_mode))
        tid = cur.lastrowid
        conn.execute("INSERT INTO team_members (team_id,uid,role) VALUES (?,?, 'owner')", (tid, uid))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.rollback()
        conn.close()
        return None, "团队名称已被使用，请换一个"
    conn.close()
    return tid, ""


def update_team(team_id, actor, name, description, join_mode):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以修改团队资料"
    name, err = _clean_team_name(name)
    if not name:
        return False, err
    description = (description or "").strip()
    if len(description) > TEAM_DESC_MAX:
        return False, "团队简介不能超过 %d 个字符" % TEAM_DESC_MAX
    join_mode = join_mode if join_mode in dict(TEAM_JOIN_MODES) else team["join_mode"]
    conn = db()
    try:
        conn.execute("UPDATE teams SET name=?,description=?,join_mode=? WHERE id=?",
                     (name, description, join_mode, int(team_id)))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.rollback()
        conn.close()
        return False, "团队名称已被使用，请换一个"
    conn.close()
    return True, ""


def join_team(team_id, uid):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    uid = int(uid or 0)
    if uid <= 0:
        return False, "请先登录"
    if team_member(team_id, uid):
        return False, "你已经是该团队成员"
    if team["join_mode"] != "open":
        return False, "该团队未开放自由加入，请联系团长或管理员添加"
    conn = db()
    try:
        conn.execute("INSERT INTO team_members (team_id,uid,role) VALUES (?,?,'member')",
                     (int(team_id), uid))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.close()
        return False, "你已经是该团队成员"
    conn.close()
    return True, ""


def leave_team(team_id, uid):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if team_is_owner(team, {"uid": uid}):
        return False, "团长不能退出团队；如不再使用可以联系管理员处理"
    conn = db()
    cur = conn.execute("DELETE FROM team_members WHERE team_id=? AND uid=?",
                       (int(team_id), int(uid or 0)))
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return False, "你不在该团队中"
    return True, ""


def add_team_member(team_id, actor, identifier):
    """团长/管理员按用户名或 UID 添加成员（适用于关闭自由加入的团队）。"""
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以添加成员"
    identifier = (identifier or "").strip()
    if not identifier:
        return False, "请输入用户名或 UID"
    conn = db()
    u = conn.execute("SELECT uid,username,is_banned FROM users WHERE username=? OR CAST(uid AS TEXT)=?",
                     (identifier, identifier)).fetchone()
    if not u:
        conn.close()
        return False, "找不到该用户"
    if int(u["is_banned"] or 0):
        conn.close()
        return False, "该用户已被封禁"
    if conn.execute("SELECT 1 FROM team_members WHERE team_id=? AND uid=?",
                    (int(team_id), u["uid"])).fetchone():
        conn.close()
        return False, "该用户已经在团队中"
    conn.execute("INSERT INTO team_members (team_id,uid,role) VALUES (?,?,'member')",
                 (int(team_id), u["uid"]))
    conn.commit()
    conn.close()
    return True, ""


def remove_team_member(team_id, actor, target_uid):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以移除成员"
    target = team_member(team_id, target_uid)
    if not target:
        return False, "该用户不在团队中"
    if target["role"] == "owner":
        return False, "不能移除团长"
    if target["role"] == "admin" and not team_is_owner(team, actor):
        return False, "只有团长可以移除团队管理员"
    conn = db()
    conn.execute("DELETE FROM team_members WHERE team_id=? AND uid=?",
                 (int(team_id), int(target_uid or 0)))
    conn.commit()
    conn.close()
    return True, ""


def set_team_member_role(team_id, actor, target_uid, role):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_is_owner(team, actor):
        return False, "只有团长可以设置管理员"
    if role not in ("admin", "member"):
        return False, "未知的团队角色"
    target = team_member(team_id, target_uid)
    if not target:
        return False, "该用户不在团队中"
    if target["role"] == "owner":
        return False, "不能修改团长的角色"
    conn = db()
    conn.execute("UPDATE team_members SET role=? WHERE team_id=? AND uid=?",
                 (role, int(team_id), int(target_uid or 0)))
    conn.commit()
    conn.close()
    return True, ""


# ---------- 团队题库 / 题单 / 比赛 ----------
def list_team_problems(team_id, viewer=None):
    conn = db()
    rows = conn.execute("""SELECT p.*,tp.added_by,tp.added_at
        FROM team_problems tp JOIN problems p ON p.id=tp.problem_id
        WHERE tp.team_id=? ORDER BY tp.id DESC""", (int(team_id or 0),)).fetchall()
    conn.close()
    return [r for r in rows if can_see_row(viewer, r, "problem")]


def add_team_problem(team_id, pid, actor):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以添加题目"
    conn = db()
    p = conn.execute("SELECT * FROM problems WHERE id=?", (int(pid or 0),)).fetchone()
    if not p or not can_see_row(actor, p, "problem"):
        conn.close()
        return False, "题目不存在或你无权查看"
    try:
        cur = conn.execute("INSERT OR IGNORE INTO team_problems (team_id,problem_id,added_by) "
                           "VALUES (?,?,?)", (int(team_id), p["id"], actor.get("uid", 0)))
        conn.commit()
    finally:
        conn.close()
    if cur.rowcount == 0:
        return False, "该题目已经在团队题库中"
    return True, ""


def remove_team_problem(team_id, pid, actor):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以移除题目"
    conn = db()
    cur = conn.execute("DELETE FROM team_problems WHERE team_id=? AND problem_id=?",
                       (int(team_id), int(pid or 0)))
    conn.commit()
    conn.close()
    return (True, "") if cur.rowcount else (False, "该题目不在团队题库中")


def list_team_lists(team_id, viewer=None):
    conn = db()
    rows = conn.execute("""SELECT l.*,tl.added_by,tl.added_at,
            (SELECT COUNT(*) FROM problem_list_items i WHERE i.list_id=l.id) AS problem_count
        FROM team_lists tl JOIN problem_lists l ON l.id=tl.list_id
        WHERE tl.team_id=? ORDER BY tl.id DESC""", (int(team_id or 0),)).fetchall()
    conn.close()
    return [r for r in rows if can_see_row(viewer, r)]


def add_team_list(team_id, lid, actor):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以添加题单"
    conn = db()
    row = conn.execute("SELECT * FROM problem_lists WHERE id=?", (int(lid or 0),)).fetchone()
    if not row or not can_see_row(actor, row):
        conn.close()
        return False, "题单不存在或你无权查看"
    try:
        cur = conn.execute("INSERT OR IGNORE INTO team_lists (team_id,list_id,added_by) "
                           "VALUES (?,?,?)", (int(team_id), row["id"], actor.get("uid", 0)))
        conn.commit()
    finally:
        conn.close()
    if cur.rowcount == 0:
        return False, "该题单已经在团队题单中"
    return True, ""


def remove_team_list(team_id, lid, actor):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以移除题单"
    conn = db()
    cur = conn.execute("DELETE FROM team_lists WHERE team_id=? AND list_id=?",
                       (int(team_id), int(lid or 0)))
    conn.commit()
    conn.close()
    return (True, "") if cur.rowcount else (False, "该题单不在团队题单中")


def list_team_contests(team_id, viewer=None):
    conn = db()
    rows = conn.execute("""SELECT ct.*,tc.added_by,tc.added_at
        FROM team_contests tc JOIN contests ct ON ct.id=tc.contest_id
        WHERE tc.team_id=? ORDER BY tc.id DESC""", (int(team_id or 0),)).fetchall()
    conn.close()
    return [r for r in rows if can_see_row(viewer, r, "contest")]


def add_team_contest(team_id, cid, actor):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以添加比赛"
    conn = db()
    row = conn.execute("SELECT * FROM contests WHERE id=?", (int(cid or 0),)).fetchone()
    if not row or not can_see_row(actor, row, "contest"):
        conn.close()
        return False, "比赛不存在或你无权查看"
    try:
        cur = conn.execute("INSERT OR IGNORE INTO team_contests (team_id,contest_id,added_by) "
                           "VALUES (?,?,?)", (int(team_id), row["id"], actor.get("uid", 0)))
        conn.commit()
    finally:
        conn.close()
    if cur.rowcount == 0:
        return False, "该比赛已经在团队比赛中"
    return True, ""


def remove_team_contest(team_id, cid, actor):
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以移除比赛"
    conn = db()
    cur = conn.execute("DELETE FROM team_contests WHERE team_id=? AND contest_id=?",
                       (int(team_id), int(cid or 0)))
    conn.commit()
    conn.close()
    return (True, "") if cur.rowcount else (False, "该比赛不在团队比赛中")


def team_contest_pending_ticket(contest_id):
    """该比赛正在处理中的「申请公开」工单（若存在）。"""
    conn = db()
    row = conn.execute("""SELECT id,status,created_at FROM tickets
        WHERE kind='contest' AND contest_id=? AND status IN ('open','processing')
        ORDER BY id DESC LIMIT 1""", (int(contest_id or 0),)).fetchone()
    conn.close()
    return row


def apply_team_contest_public(team_id, contest_id, actor):
    """团队比赛通过工单申请公开：返回 (ok, msg_or_ticket_id)。

    只允许团队团长/管理员操作；同一比赛已有处理中的申请时不会重复建单。
    """
    team = team_by_id(team_id)
    if not team:
        return False, "团队不存在"
    if not team_can_manage(team, actor):
        return False, "只有团长或团队管理员可以申请公开团队比赛"
    conn = db()
    rel = conn.execute("SELECT 1 FROM team_contests WHERE team_id=? AND contest_id=?",
                       (int(team_id), int(contest_id or 0))).fetchone()
    ct = conn.execute("SELECT * FROM contests WHERE id=?", (int(contest_id or 0),)).fetchone()
    conn.close()
    if not rel:
        return False, "该比赛不在团队比赛中"
    if not ct or not can_see_row(actor, ct, "contest"):
        return False, "比赛不存在或你无权查看"
    if normalize_domain(ct["domain"]) == "public":
        return False, "该比赛已经是公开比赛"
    pending = team_contest_pending_ticket(contest_id)
    if pending:
        return False, "已提交过公开申请（工单 #%d），请等待管理员处理" % int(pending["id"])
    from .content import create_ticket
    title = "申请将团队比赛《%s》设为公开赛" % (ct["title"] or ("#%d" % int(contest_id)))
    content = (f"团队：{team['name']}（团队 #{team['id']}）\n\n"
               f"比赛：#{contest_id}《{ct['title']}》\n\n"
               "希望将该团队比赛设为公开赛，进入公开比赛列表。")
    tid, err = create_ticket(actor["uid"], actor["username"], "contest", title, content,
                             contest_id=int(contest_id))
    if not tid:
        return False, err or "提交工单失败"
    return True, str(tid)
