# -*- coding: utf-8 -*-
"""hywOJ 回归自测：每条断言“攻击被拦截 / 正常功能仍可用”。

用法：python tests/verify_fixes.py
- 自动把当前源码复制到 run/verify_env，用空数据库在 8124 端口启动隔离实例；
- 全程不读写真实 data/，跑完自动关闭实例；
- 证据写入 run/verify_evidence/（含 results.json 与 server.log）。
Windows 开发机用 HYWOJ_ALLOW_UNSANDBOXED=1 允许无 bwrap 评测；Linux 有沙箱时可去掉。
"""
import http.client, urllib.parse, sqlite3, os, re, json, shutil, sys, time, subprocess, html, socket, atexit, threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV = os.path.join(ROOT, "run", "verify_env")
EVID = os.path.join(ROOT, "run", "verify_evidence")
DB = os.path.join(ENV, "data", "oj.db")
HOST, PORT = "127.0.0.1", 8124
os.makedirs(EVID, exist_ok=True)

RESULTS = []
SERVER = None
_SERVER_LOG = None
_GIT = shutil.which("git")
_UPSTREAM = os.path.join(ROOT, "run", "verify_upstream.git")   # 「更新服务」用的假上游仓库
_GIT_READY = [False]


def _port_open():
    try:
        socket.create_connection((HOST, PORT), timeout=0.5).close()
        return True
    except OSError:
        return False


def _gitrun(cwd, *args):
    """在指定目录跑一条 git 命令，返回 (rc, stdout, stderr)。"""
    p = subprocess.run([_GIT, "-C", cwd] + list(args), capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    return p.returncode, (p.stdout or "").strip(), (p.stderr or "").strip()


def _init_env_git():
    """把隔离实例的源码目录变成一个 git 仓库（模拟服务器上 git clone 部署），
    并把首个提交推到假上游仓库，供 V61 验证「更新服务」。"""
    if not _GIT:
        return False
    try:
        with open(os.path.join(ENV, ".gitignore"), "w", encoding="utf-8") as f:
            f.write("data/\nrun/\n__pycache__/\n*.pyc\ntoolchain/++g\ntoolchain/++g.exe\n"
                    "toolchain/ojruns\ntoolchain/ojruns.exe\n")
        rc, _o, _e = _gitrun(ENV, "init", "-b", "main")
        if rc != 0:
            return False
        _gitrun(ENV, "add", "-A")
        rc, _o, _e = _gitrun(ENV, "-c", "user.name=verify", "-c", "user.email=v@example.com",
                             "commit", "-m", "baseline")
        if rc != 0:
            return False
        rc, _o, err = _gitrun(ENV, "push", _UPSTREAM, "main")
        return rc == 0
    except OSError:
        return False


def _move_aside(path, tag):
    """把旧目录改名挪到 run/_old/ 而不是直接删除。

    回归环境里有几百个文件，一次性 rmtree 可能触发宿主机的批量删除保护
    （删到一半被拦下会让测试脚本直接退出）；改名既快又不会误删数据。
    """
    if not os.path.exists(path):
        return ""
    root = os.path.join(ROOT, "run", "_old")
    try:
        os.makedirs(root, exist_ok=True)
        dest = os.path.join(root, "%s_%s_%d" % (tag, time.strftime("%H%M%S"), os.getpid()))
        os.rename(path, dest)
        return dest
    except OSError:
        return ""


def _start_isolated_server():
    """在当前源码的副本上启动空库实例，确保测的是工作区代码且不碰真实数据。"""
    global SERVER, _SERVER_LOG
    if _port_open():
        raise SystemExit("端口 %d 已被占用，请先停掉旧实例再运行" % PORT)
    _move_aside(ENV, "env")
    os.makedirs(os.path.join(ENV, "run"), exist_ok=True)
    for name in ("oj_server.py", "oj_core.py", "oj_sandbox.py", "ojcore", "ojweb",
                 "static", "toolchain"):
        src = os.path.join(ROOT, name)
        dst = os.path.join(ENV, name)
        if not os.path.exists(src):
            continue
        if os.path.isdir(src):
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)
    env = dict(os.environ, HYWOJ_PORT=str(PORT), HYWOJ_ALLOW_UNSANDBOXED="1",
               # 回归脚本从 127.0.0.1 连续发几百个请求，会触发「每 IP 每秒 10 次」的
               # 生产限流；限流本身用独立实例单独验证，这里关掉以免误伤其它断言。
               HYWOJ_RATE_LIMIT="0",
               PYTHONIOENCODING="utf-8")
    if _GIT:
        # 假上游：空裸仓库 + 指向它的 HYWOJ_UPDATE_REPO
        _move_aside(_UPSTREAM, "upstream")
        os.makedirs(os.path.dirname(_UPSTREAM), exist_ok=True)
        subprocess.run([_GIT, "init", "--bare", "-b", "main", _UPSTREAM],
                       capture_output=True)
        env["HYWOJ_UPDATE_REPO"] = _UPSTREAM
    # 重启命令写成无害的 echo，用来验证「重启服务」按钮真的会执行配置的命令
    env["HYWOJ_RESTART_CMD"] = "echo restarted> run/restart_ok.txt"
    _SERVER_LOG = open(os.path.join(EVID, "server.log"), "w", encoding="utf-8")
    SERVER = subprocess.Popen([sys.executable, "oj_server.py"], cwd=ENV, env=env,
                              stdout=_SERVER_LOG, stderr=subprocess.STDOUT)
    for _ in range(100):
        if _port_open():
            if _GIT:
                _GIT_READY[0] = _init_env_git()
            return
        time.sleep(0.2)
    SERVER.terminate()
    raise SystemExit("隔离实例启动失败，见 run/verify_evidence/server.log")


def _stop_isolated_server():
    global SERVER
    if SERVER is not None:
        SERVER.terminate()
        try:
            SERVER.wait(timeout=10)
        except subprocess.TimeoutExpired:
            SERVER.kill()
        SERVER = None
    if _SERVER_LOG is not None:
        _SERVER_LOG.flush()


atexit.register(_stop_isolated_server)
_start_isolated_server()


def record(tid, name, ok, detail="", evidence=None):
    RESULTS.append({"id": tid, "name": name, "ok": bool(ok),
                    "detail": str(detail)[:500], "evidence": evidence or []})
    print(("PASS " if ok else "FAIL ") + tid + " " + name + ((" | " + str(detail)[:150]) if detail else ""))


def save(name, data):
    path = os.path.join(EVID, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, indent=2))
    return os.path.basename(path)


class Client:
    def __init__(self):
        self.cookie = ""
        self.headers = {}

    def req(self, method, path, body=None, ctype="application/x-www-form-urlencoded",
            headers=None, timeout=300):
        conn = http.client.HTTPConnection(HOST, PORT, timeout=timeout)
        hd = dict(self.headers)
        hd.update(headers or {})
        data = None
        if body is not None:
            data = body.encode("utf-8") if isinstance(body, str) else body
            hd.setdefault("Content-Type", ctype)
            hd["Content-Length"] = str(len(data))
        if self.cookie:
            hd["Cookie"] = self.cookie
        try:
            conn.request(method, path, body=data, headers=hd)
            r = conn.getresponse()
            raw = r.read().decode("utf-8", "replace")
            self.last_headers = dict(r.getheaders())
            sc = r.getheader("Set-Cookie")
            if sc:
                m = re.match(r"(oj_token=[^;]+)", sc)
                if m:
                    self.cookie = m.group(1)
            status = r.status
        except ConnectionError as e:
            # 服务端在读取大 body 前主动断开（413 后 close），属预期拦截
            status, raw, self.last_headers = 0, "connection-aborted: %s" % e, {}
        finally:
            conn.close()
        return status, raw, self.last_headers

    def get(self, path, headers=None, timeout=300):
        return self.req("GET", path, None, headers=headers, timeout=timeout)

    def post(self, path, fields, headers=None):
        return self.req("POST", path, urllib.parse.urlencode(fields, doseq=True), headers=headers)


def dbq(sql, args=()):
    conn = sqlite3.connect(DB, timeout=30)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(sql, args).fetchall()
    conn.close()
    return rows


def dbx(sql, args=()):
    conn = sqlite3.connect(DB, timeout=30)
    conn.execute(sql, args)
    conn.commit()
    conn.close()


def db_insert(sql, args=()):
    """插入一行并返回 lastrowid（造测试数据用，不落真实代码目录）。"""
    conn = sqlite3.connect(DB, timeout=30)
    cur = conn.execute(sql, args)
    rid = cur.lastrowid
    conn.commit()
    conn.close()
    return rid


def loc_id(h, pat):
    m = re.search(pat, h.get("Location", ""))
    return int(m.group(1)) if m else 0


def create_problem(c, title, domain="public", allow_solution=True):
    fields = {"title": title, "description": "d", "difficulty": "入门",
              "time_limit": "1000", "memory_limit": "256", "scoring": "average",
              "sample_in": "1 2\n", "sample_out": "3\n"}
    if allow_solution:
        fields["allow_solution"] = "1"
    if domain:
        fields["domain"] = domain
    st, body, h = c.post("/create_problem", fields)
    pid = loc_id(h, r"/problem/(\d+)")
    if pid:
        c.post("/problem/%d/data/add" % pid, {"input": "5 7\n", "output": "12\n"})
    return pid, st


def create_contest(c, title, rule="ioi", domain="public", **extra):
    fields = {"title": title, "description": "d", "rule": rule,
              "start_time": "2020-01-01 00:00:00", "end_time": "2099-12-31 23:59:59"}
    if domain:
        fields["domain"] = domain
    fields.update(extra)
    st, body, h = c.post("/create_contest", fields)
    return loc_id(h, r"/contest/(\d+)/edit"), st


def submit(c, pid, code, contest_id=0):
    """提交一次。同一用户两次提交有 SUBMIT_MIN_GAP（默认 5 秒）的间隔限制，
    整套回归跑得快时会撞上 429——这里等一会儿重试，避免用例因速度而随机失败。"""
    f = {"problem_id": str(pid), "language": "python3", "code": code}
    if contest_id:
        f["contest_id"] = str(contest_id)
    st, body, h = 0, "", {}
    for _ in range(8):
        st, body, h = c.post("/submit", f)
        sid = loc_id(h, r"/result/(\d+)")
        if sid or "提交过于频繁" not in (body or ""):
            return sid, st, body, h
        time.sleep(1.2)
    return loc_id(h, r"/result/(\d+)"), st, body, h


admin, u1, u2, anon = Client(), Client(), Client(), Client()

# ===================== V00 账号与基础数据 =====================
for name, c in (("auditadmin", admin), ("neguser1", u1), ("neguser2", u2)):
    c.post("/register", {"username": name, "password": "Passw0rd!x", "nickname": name})
rows = dbq("SELECT uid,username,is_admin FROM users ORDER BY uid")
uid1 = rows[0]["uid"]
uid2 = rows[1]["uid"]
uid3 = rows[2]["uid"]
record("V00", "register 3 users; first is admin",
       len(rows) == 3 and rows[0]["is_admin"] == 1, [dict(r) for r in rows])

P, st = create_problem(admin, "fix-problem-XYZ")
HP, st2 = create_problem(admin, "fix-hidden-XYZ", domain="hidden")
D1, _ = create_problem(admin, "del-one")
D2, _ = create_problem(admin, "del-two")
record("V01", "create problems incl. hidden", all([P, HP, D1, D2]), {"P": P, "HP": HP})

sid_ac, st, _, _ = submit(u1, P, "a,b=map(int,input().split())\nprint(a+b)\n")
ac_row = dbq("SELECT status FROM submissions WHERE id=?", (sid_ac,))
record("V02", "normal judging still works (dev mode)", st == 303 and ac_row and ac_row[0]["status"] == "AC",
       {"sid": sid_ac, "status": ac_row[0]["status"] if ac_row else None})

# ===================== V03 大 body 在读取前被拒绝 =====================
# 只发 headers，声明 50MB Content-Length；服务端必须在读取 body 前直接回 413
import socket
sock = socket.create_connection((HOST, PORT), timeout=30)
sock.sendall(("POST /login HTTP/1.1\r\nHost: %s:%d\r\nContent-Type: application/x-www-form-urlencoded\r\n"
              "Content-Length: %d\r\nConnection: close\r\n\r\n" % (HOST, PORT, 50 * 1024 * 1024)).encode())
head = sock.recv(4096).decode("utf-8", "replace").split("\r\n")[0]
sock.close()
record("V03", "P0-2 50MB declared Content-Length rejected before read (413)",
       " 413 " in head, {"status_line": head})

# ===================== V04 bulk unban 越权被拒 =====================
admin.post("/admin/ban_user", {"uid": str(uid3)})
st, body, h = u1.post("/admin/bulk_user", {"action": "unban", "uids": str(uid3)})
still = dbq("SELECT is_banned FROM users WHERE uid=?", (uid3,))[0]["is_banned"]
st_login, _, _ = u2.post("/login", {"username": "neguser2", "password": "Passw0rd!x"})
record("V04", "P1-1 normal user cannot bulk-unban", st == 403 and still == 1,
       {"http": st, "is_banned": still})
admin.post("/admin/unban_user", {"uid": str(uid3)})
u2.post("/login", {"username": "neguser2", "password": "Passw0rd!x"})

# ===================== V05 工单自助提权被拒 =====================
admin.post("/admin/set_perms", {"uid": str(uid2), "p_ticket": "1"})
st, body, h = u1.post("/tickets/new", {"kind": "perm", "perm_target": "contest",
                                       "perm_action": "grant", "title": "self", "content": "self"})
tid = loc_id(h, r"/ticket/(\d+)")
st_self, body_self, _ = u1.post("/ticket/%d/approve_perm" % tid, {})
perms_after_self = dbq("SELECT perm_contest FROM users WHERE uid=?", (uid2,))[0]["perm_contest"]
st_admin, _, _ = admin.post("/ticket/%d/approve_perm" % tid, {})
perms_after_admin = dbq("SELECT perm_contest FROM users WHERE uid=?", (uid2,))[0]["perm_contest"]
save("V05_ticket.html", body_self)
record("V05", "P1-2 self-approval blocked, other admin can still approve",
       perms_after_self == 0 and perms_after_admin == 1
       and ("不能审批自己" in body_self or st_self != 303),
       {"self_http": st_self, "after_self": perms_after_self, "admin_http": st_admin,
        "after_admin": perms_after_admin})
admin.post("/admin/set_perms", {"uid": str(uid2)})   # 复位

# ===================== V06 文章自审被拒 =====================
admin.post("/admin/set_perms", {"uid": str(uid2), "p_ticket": "1"})
st, body, h = u1.post("/articles/new", {"title": "self-audit-XYZ", "category": "personal", "content": "c"})
aid = loc_id(h, r"/article/(\d+)")
u1.post("/article/%d/request_audit" % aid, {})
trow = dbq("SELECT id FROM tickets WHERE kind='article' AND article_id=? ORDER BY id DESC LIMIT 1", (aid,))
st_a, body_a, _ = u1.post("/ticket/%d/article_audit" % (trow[0]["id"] if trow else 0),
                          {"status": "approved", "note": "self"})
arow = dbq("SELECT audit_status FROM articles WHERE id=?", (aid,))[0]
save("V06_article_audit.html", body_a)
record("V06", "P1-2 self article audit blocked", arow["audit_status"] != "approved",
       {"http": st_a, "status": arow["audit_status"]})
admin.post("/admin/set_perms", {"uid": str(uid2)})

# ===================== V07 XSS：删除确认改为 data 属性 =====================
payload = "x',alert(document.domain),'y"
st, body, h = u1.post("/create_contest", {"title": payload, "description": "d", "rule": "ioi",
                                          "start_time": "2020-01-01 00:00:00",
                                          "end_time": "2099-12-31 23:59:59"})
cid_x = loc_id(h, r"/contest/(\d+)/edit")
st, page, h = admin.get("/contest/%d" % cid_x)
bad_handler = re.search(r'(?<![\w-])on\w+="[^"]*alert\(document\.domain\)', page)
good_data = "data-confirm=" in page
save("V07_contest_page.html", page)
record("V07", "P1-3 contest title no longer lands in an inline JS handler",
       not bad_handler and good_data, {"bad_handler": bool(bad_handler), "data_confirm": good_data})

# 文章删除
st, body, h = u1.post("/articles/new", {"title": "art" + payload, "category": "personal", "content": "x"})
aid_x = loc_id(h, r"/article/(\d+)")
st, apage, h = admin.get("/article/%d" % aid_x)
bad_a = re.search(r'(?<![\w-])on\w+="[^"]*alert\(document\.domain\)', apage)
record("V07b", "P1-3 article title no longer lands in inline JS", not bad_a,
       {"bad_handler": bool(bad_a)})
save("V07b_article_page.html", apage)

# 改名 prompt
rename_payload = "x'),alert(9),('y"
admin.post("/admin/rename_user", {"uid": str(uid3), "username": rename_payload})
st, mpage, h = admin.get("/manage?tab=users")
bad_r = re.search(r'(?<![\w-])on\w+="[^"]*alert\(9\)', mpage)
good_r = 'data-rename-name=' in mpage
save("V07c_manage.html", mpage)
record("V07c", "P1-3 rename prompt uses data attributes, no inline JS payload",
       not bad_r and good_r, {"bad_handler": bool(bad_r), "data_rename": good_r})
admin.post("/admin/rename_user", {"uid": str(uid3), "username": "neguser2"})

# 标签删除确认
payload_tag = "tag',alert(7),'x"
admin.post("/tags/add", {"name": payload_tag, "color": "#123456"})
st, tpage, h = admin.get("/tags")
bad_t = re.search(r'(?<![\w-])on\w+="[^"]*alert\(7\)', tpage)
good_t = "data-confirm=" in tpage
save("V07d_tags.html", tpage)
record("V07d", "P1-3 tag delete confirm no inline JS", not bad_t and good_t,
       {"bad_handler": bool(bad_t), "data_confirm": good_t})

# ===================== V08 代码安全正则 =====================
sys.path.insert(0, ROOT)
os.environ["HYWOJ_ALLOW_UNSANDBOXED"] = "1"
import oj_core as core_root
checks = {
    "cpp_basic": core_root.check_code_safety('std::basic_ifstream<char> f("x");', "cpp14")[0],
    "cpp_ifstream": core_root.check_code_safety('std::ifstream f;', "cpp14")[0],
    "py_fileio": core_root.check_code_safety('import io\nio.FileIO("x")', "python3")[0],
    "py_open": core_root.check_code_safety('print(open("x").read())', "python3")[0],
}
record("V08", "P1-4 basic_ifstream / io.FileIO now blocked by safety policy",
       (not checks["cpp_basic"]) and (not checks["cpp_ifstream"])
       and (not checks["py_fileio"]) and (not checks["py_open"]), checks)

# ===================== V09 沙箱缺失时 fail-closed（子进程） =====================
code = ("import sys, tempfile; sys.path.insert(0, %r); import oj_core; "
        "r = oj_core._sb_run([sys.executable, '-c', 'print(1)'], workdir=tempfile.mkdtemp(), phase='run'); "
        "print('RC=', r.returncode)") % ROOT
env2 = dict(os.environ)
env2.pop("HYWOJ_ALLOW_UNSANDBOXED", None)
rp = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env2)
save("V09_failclosed.txt", rp.stdout + "\n" + rp.stderr[-500:])
record("V09", "P0-1/_sb_run fail-closed when sandbox missing", "RC= 126" in rp.stdout,
       rp.stdout.strip()[-80:])

# ===================== V10 Hack 运行确实走 _sb_run =====================
calls = []


class _FakeR:
    returncode = 0
    stdout = b"ok"
    stderr = b""
    anomalies = []
    truncated = False
    memory_peak = 0
    memory_exceeded = False
    cpu_ms = 0


def _fake_sb(cmd, **kw):
    calls.append(kw)
    return _FakeR()


import importlib
_impl_mod = importlib.import_module(core_root.run_on_input.__module__)
_orig_sb = _impl_mod._sb_run
_impl_mod._sb_run = _fake_sb
try:
    status, out = core_root.run_on_input("print(1)", "python3", "", job={})
finally:
    _impl_mod._sb_run = _orig_sb
record("V10", "P0-1 run_on_input goes through _sb_run (Hack path sandboxed)",
       status == "AC" and calls and calls[0].get("phase") == "run",
       {"status": status, "calls": len(calls)})

# ===================== V11 未审核题解不公开 =====================
st, body, h = u1.post("/articles/new", {"title": "pending-sol-XYZ", "category": "solution",
                                        "problem_id": str(P), "content": "pending body"})
aid_sol = loc_id(h, r"/article/(\d+)")
st, spage, h = anon.get("/problem/%d/solutions" % P)
arow = dbq("SELECT audit_status FROM articles WHERE id=?", (aid_sol,))[0]
record("V11", "P2-1 pending solution hidden from public solutions page",
       arow["audit_status"] == "pending" and "pending-sol-XYZ" not in spage,
       {"status": arow["audit_status"], "aid": aid_sol})

# ===================== V12 rule_box 不泄露隐藏题 =====================
CR, _ = create_contest(admin, "rulebox", rule="ioi", domain="public")
admin.post("/contest/%d/add_problem" % CR, {"problem_id": str(HP)})
st, cpage, h = anon.get("/contest/%d" % CR)
leak = ("%d 题 100 分" % HP) in cpage or "fix-hidden-XYZ" in cpage
record("V12", "P2-2 rule_box / contest page no longer leak hidden problem", not leak,
       {"hidden_id_in_page": leak})
save("V12_contest.html", cpage)

# ===================== V13 封榜不再被提交页绕过 =====================
CF, _ = create_contest(admin, "freeze", rule="icpc", domain="public",
                       freeze_time="2020-01-02 00:00:00")
admin.post("/contest/%d/add_problem" % CF, {"problem_id": str(P)})
admin.post("/contest/%d/add_problem" % CF, {"problem_id": str(HP)})
submit(u2, P, "a,b=map(int,input().split())\nprint(a+b)\n", contest_id=CF)
submit(admin, HP, "a,b=map(int,input().split())\nprint(a+b)\n", contest_id=CF)
st_rank, rank_page, h = anon.get("/contest/%d?tab=rank" % CF)
st_sub, sub_page, h = anon.get("/contest/%d/submissions" % CF)
record("V13", "P2-3 frozen contest submissions page hides post-freeze rows and hidden title",
       "封榜" in rank_page and 'class="st AC"' not in sub_page
       and "fix-hidden-XYZ" not in sub_page,
       {"frozen": "封榜" in rank_page, "ac": 'class="st AC"' in sub_page,
        "hidden_title": "fix-hidden-XYZ" in sub_page})
save("V13_submissions.html", sub_page)

# ===================== V14 OI 源码访问控制 =====================
CO, _ = create_contest(admin, "oi-source", rule="oi", domain="public")
admin.post("/contest/%d/add_problem" % CO, {"problem_id": str(P)})
o_sid, st_o, _, _ = submit(u2, P, "a,b=map(int,input().split())\nprint(a+b)\n", contest_id=CO)
st_anon, _, _ = anon.get("/result/%d/code" % o_sid)
st_owner, own_code, _ = u2.get("/result/%d/code" % o_sid)
st_admin, admin_code, _ = admin.get("/result/%d/code" % o_sid)
record("V14", "P2-4 OI source: anon blocked, owner/admin allowed",
       st_anon == 403 and st_owner == 200 and "input().split()" in own_code
       and st_admin == 200,
       {"anon": st_anon, "owner": st_owner, "admin": st_admin})

# ===================== V15 隐藏域讨论不泄漏 =====================
st, body, h = u1.post("/discuss/new", {"board": "problem", "problem_id": str(HP),
                                       "title": "hidden-post-XYZ", "content": "hi"})
st_d, dpage, h = anon.get("/discuss")
st_home, home_page, h = anon.get("/")
record("V15", "P2-5 hidden problem discussion hidden from /discuss and home",
       "hidden-post-XYZ" not in dpage and "hidden-post-XYZ" not in home_page,
       {"post_http": st, "discuss": "hidden-post-XYZ" in dpage,
        "home": "hidden-post-XYZ" in home_page})

# ===================== V16 删题分值对齐 + 悬空引用清理 =====================
CS, _ = create_contest(admin, "score-fix", rule="ioi", domain="public")
admin.post("/contest/%d/add_problem" % CS, {"problem_id": str(D1)})
admin.post("/contest/%d/add_problem" % CS, {"problem_id": str(D2)})
admin.post("/contest/%d/edit" % CS, {"title": "score-fix", "description": "d", "rule": "ioi",
                                     "start_time": "2020-01-01 00:00:00",
                                     "end_time": "2099-12-31 23:59:59",
                                     "score_%d" % D1: "30", "score_%d" % D2: "70"})
st, body, h = u1.post("/articles/new", {"title": "stale-ref-XYZ", "category": "solution",
                                        "problem_id": str(D1), "content": "c"})
stale_aid = loc_id(h, r"/article/(\d+)")
admin.post("/admin/delete_problem", {"pid": str(D1)})
crow = dbq("SELECT problem_ids,problem_scores FROM contests WHERE id=?", (CS,))[0]
srow = dbq("SELECT problem_id FROM articles WHERE id=?", (stale_aid,))[0]
record("V16", "P2-6 delete problem rebuilds scores and clears stale article ref",
       crow["problem_ids"] == str(D2) and crow["problem_scores"] == "70"
       and int(srow["problem_id"] or 0) == 0,
       {"ids": crow["problem_ids"], "scores": crow["problem_scores"],
        "article_problem_id": srow["problem_id"]})

# ===================== V17 重测缺源码不再卡 PENDING =====================
rj_sid, st, _, _ = submit(u1, P, "a,b=map(int,input().split())\nprint(a+b)\n")
_before_row = dbq("SELECT status FROM submissions WHERE id=?", (rj_sid,))
before = _before_row[0]["status"] if _before_row else ""
rj_dir = os.path.join(ENV, "data", "users", "%d_neguser1" % uid2, "submissions", str(rj_sid))
if os.path.isdir(rj_dir):
    shutil.rmtree(rj_dir)
admin.post("/admin/rejudge_one", {"sid": str(rj_sid)})
_after_row = dbq("SELECT status FROM submissions WHERE id=?", (rj_sid,))
after = _after_row[0]["status"] if _after_row else ""
record("V17", "P2-7 rejudge with missing source keeps previous status",
       before == "AC" and after == "AC", {"before": before, "after": after})

# ===================== V18 编辑题目限额仍生效 =====================
st, body, h = u1.post("/create_problem", {"title": "limit-fix", "description": "d",
                                          "difficulty": "入门", "time_limit": "1000",
                                          "memory_limit": "256", "scoring": "average",
                                          "sample_in": "1 2\n", "sample_out": "3\n"})
EP = loc_id(h, r"/problem/(\d+)")
u1.post("/problem/%d/data/add" % EP, {"input": "5 7\n", "output": "12\n"})
st, body, h = u1.post("/problem/%d/edit" % EP, {"title": "limit-fix", "description": "d",
                                                "difficulty": "入门", "time_limit": "999999999",
                                                "memory_limit": "999999"})
erow = dbq("SELECT time_limit,memory_limit FROM problems WHERE id=?", (EP,))[0]
st2, body2, h = u1.post("/problem/%d/data/1" % EP, {"time_limit": "999999999", "memory_limit": "999999"})
record("V18", "P2-8 edit problem/data rejects over-limit values",
       st == 400 and st2 == 400 and erow["time_limit"] == 1000,
       {"edit_http": st, "case_http": st2, "db_tl": erow["time_limit"]})

# ===================== V19 普通用户不能设 rated/Hack =====================
RE, _ = create_contest(u1, "rated-fix", rule="ioi", domain="public",
                       rated="1", hack_enabled="1")
rrow = dbq("SELECT rated,hack_enabled FROM contests WHERE id=?", (RE,))[0]
record("V19", "P2-9 normal user rated/hack switches forced off",
       rrow["rated"] == 0 and rrow["hack_enabled"] == 0, dict(rrow))

# ===================== V20 会话/CSRF =====================
login = Client()
st, body, h = login.post("/login", {"username": "neguser1", "password": "Passw0rd!x"})
ck = h.get("Set-Cookie", "")
# CSRF：跨站 Origin 被拒
st_csrf, _, _ = login.post("/list/new", {"title": "csrf-test", "description": ""},
                           headers={"Origin": "http://evil.example"})
# 手动过期
tok = (re.match(r"oj_token=([^;]+)", ck).group(1) if re.match(r"oj_token=([^;]+)", ck) else "")
if tok:
    dbx("UPDATE sessions SET expires_at='2020-01-01 00:00:00' WHERE token=?", (tok,))
c2 = Client()
c2.cookie = "oj_token=" + tok
st_home, home_body, h = c2.get("/")
record("V20", "P2-10 SameSite cookie, CSRF origin check and session expiry work",
       "SameSite=Lax" in ck and st_csrf == 403 and "登录" in home_body
       and "neguser1" not in home_body,
       {"cookie": ck, "csrf_http": st_csrf, "expired_home": st_home})
u1.post("/login", {"username": "neguser1", "password": "Passw0rd!x"})

# ===================== V21 /api/run 需登录且限速 =====================
st_anon, body_anon, h = anon.post("/api/run", {"language": "python3", "code": "print(42)", "input": ""})
st_run, body_run, h = u1.post("/api/run", {"language": "python3", "code": "print(42)", "input": ""})
# 限流窗口是「距上次请求开始 < 1 秒」。单次自测在慢机器上本身就要跑 1~2 秒，
# 所以顺序发第二个请求天然落在窗口外（放行是正确行为，不是缺陷）。
# 这里并发打两枪：后台线程先占位，主线程 0.2 秒后补打 —— 两枪必须恰好一枪 429。
_burst = {}
def _burst_hit():
    try:
        _burst["code"], _, _ = u1.post("/api/run", {"language": "python3", "code": "print(42)",
                                                    "input": ""})
    except Exception as e:                     # 线程内异常要带出来，否则 join 后看不到
        _burst["code"] = "ERR:%s" % e
_codes = []
for _try in range(3):
    time.sleep(1.2)                            # 先让限流窗口空出来，避免上一轮残留
    _burst.clear()
    _th = threading.Thread(target=_burst_hit, daemon=True)
    _th.start()
    time.sleep(0.2)
    st_rate, body_rate, h = u1.post("/api/run", {"language": "python3", "code": "print(42)",
                                                 "input": ""})
    _th.join(timeout=120)
    _codes = [st_rate, _burst.get("code")]
    if sorted(_codes) == [200, 429]:
        break
record("V21", "P2-11 /api/run requires login and rate-limits",
       st_anon == 403 and st_run == 200 and "42" in body_run and sorted(_codes) == [200, 429],
       {"anon": st_anon, "run": st_run, "burst": _codes, "tries": _try + 1})
time.sleep(1.1)

# ===================== V22 set_domain 权限修复 =====================
admin.post("/admin/set_perms", {"uid": str(uid2), "p_contest": "1"})
st, body, h = u1.post("/admin/set_domain", {"kind": "contest", "id": str(CR), "domain": "public"})
admin.post("/admin/set_perms", {"uid": str(uid2)})
record("V22", "P2-12 perm_contest can set contest domain", st == 303, {"http": st})

# ===================== V23 开放重定向修复 =====================
st, body, h = u1.post("/list/new", {"title": "redirect-fix", "description": ""})
lid = loc_id(h, r"/list/(\d+)")
st, body, h = u1.post("/list/%d/delete" % lid, {"back": "//evil.example/x"})
loc = h.get("Location", "")
record("V23", "P2-13 back=//evil.example no longer redirects off-site",
       not loc.startswith("//evil.example"), loc)

# ===================== V24 工单通知超级管理员 =====================
before_n = dbq("SELECT COUNT(*) n FROM notifications WHERE uid=?", (uid1,))[0]["n"]
st, body, h = u2.post("/tickets/new", {"kind": "consult", "title": "notify-fix-XYZ",
                                       "content": "please"})
newtid = loc_id(h, r"/ticket/(\d+)")
after_n = dbq("SELECT COUNT(*) n FROM notifications WHERE uid=?", (uid1,))[0]["n"]
linked = dbq("SELECT COUNT(*) n FROM notifications WHERE uid=? AND link=?",
             (uid1, "/ticket/%d" % newtid))[0]["n"]
record("V24", "P2-14 new ticket notifies uid1", after_n == before_n + 1 and linked == 1,
       {"before": before_n, "after": after_n, "linked": linked})

# ===================== V25 到期禁言不再显示 =====================
dbx("UPDATE users SET is_muted=1, muted_at='2020-01-01 00:00:00', "
    "mute_until='2020-01-01 00:00:00', mute_reason='expired' WHERE uid=?", (uid3,))
st, mpage, h = admin.get("/manage?tab=users")
shown = "禁言至 2020-01-01 00:00:00" in mpage
save("V25_manage.html", mpage)
dbx("UPDATE users SET is_muted=0, muted_at='', mute_until='', mute_reason='' WHERE uid=?", (uid3,))
record("V25", "P2-15 expired mute no longer shown in manage panel", not shown,
       {"expired_tag": shown})

# ===================== V26 超长内容被拒 =====================
big = "A" * 200000
st, body, h = u1.post("/discuss/new", {"board": "academic", "problem_id": "0",
                                       "title": "long-fix", "content": big})
crow = dbq("SELECT COUNT(*) n FROM discussions WHERE title='long-fix'")[0]["n"]
record("V26", "P3-5 200KB discussion rejected", st == 200 and crow == 0
       and ("不能超过" in body or "提交失败" in body),
       {"http": st, "rows": crow})

# ===================== V27 非法比赛时间被拒 =====================
IT, _ = create_contest(u1, "time-fix", rule="ioi", domain=None)
before_t = dbq("SELECT start_time,end_time FROM contests WHERE id=?", (IT,))[0]
st, body, h = u1.post("/contest/%d/edit" % IT, {"title": "time-fix", "description": "d",
                                                "rule": "ioi", "start_time": "not-a-time",
                                                "end_time": "2099-99-99 99:99:99"})
after_t = dbq("SELECT start_time,end_time FROM contests WHERE id=?", (IT,))[0]
record("V27", "P3-6 invalid contest time rejected", st == 400
       and dict(after_t) == dict(before_t),
       {"http": st, "before": dict(before_t), "after": dict(after_t)})

# ===================== V28 README/实现一致 =====================
readme = open(os.path.join(ROOT, "README.md"), encoding="utf-8").read()
srv = (open(os.path.join(ROOT, "oj_server.py"), encoding="utf-8").read()
       + open(os.path.join(ROOT, "ojweb", "state.py"), encoding="utf-8").read())
ok_readme = ("1 GB" in readme) and ("4 MB" in readme) and ("4m" in readme)
ok_code = ('"HYWOJ_MAX_UPLOAD_MB", "1024"' in srv) and ("CHUNK_SIZE = 4 * 1024 * 1024" in srv)
record("V28", "P3-4 README upload/chunk values match code", ok_readme and ok_code,
       {"readme": ok_readme, "code": ok_code})

# ===================== V29 管理员仍可创建 Hack 赛（功能保留） =====================
CH, st = create_contest(admin, "hack-ok", rule="icpc", domain="public", hack_enabled="1")
hrow = dbq("SELECT hack_enabled FROM contests WHERE id=?", (CH,))[0]
record("V29", "admin can still create Hack-enabled contest (feature kept)",
       st == 303 and hrow["hack_enabled"] == 1, dict(hrow))

# ===================== V30 全站主要页面冒烟（拆分回归） =====================
smoke_urls = [
    "/", "/problems", "/problem/1", "/problem/1/solutions", "/contests",
    "/contest/%d" % cid_x, "/contest/%d?tab=rank" % cid_x, "/contest/%d?tab=vp" % cid_x,
    "/contest/%d/submissions" % cid_x, "/submissions", "/discuss", "/articles",
    "/article/%d" % aid_x, "/lists", "/guzhi", "/rating", "/manage", "/manage?tab=users",
    "/tags", "/settings", "/notifications", "/tickets", "/ticket/%d" % tid,
    "/submit", "/admin/rejudge_status",
]
smoke_bad = []
for u in smoke_urls:
    st, body, _ = admin.get(u)
    if st != 200:
        smoke_bad.append({"url": u, "http": st, "snippet": body[:120]})
save("V30_smoke.json", smoke_bad)
record("V30", "GET smoke: %d main pages all 200" % len(smoke_urls),
       not smoke_bad, {"bad": smoke_bad[:5]})

# ===================== V31 支持 UID 登录 =====================
c_uid = Client()
c_uid.post("/register", {"username": "uiduser", "password": "Passw0rd!x", "nickname": "uiduser"})
uid_new = dbq("SELECT uid FROM users WHERE username='uiduser'")[0]["uid"]
c_uid2 = Client()
st_uid, _, _ = c_uid2.post("/login", {"username": "UID %d" % uid_new, "password": "Passw0rd!x"})
home_uid, home_body, _ = c_uid2.get("/")
c_bad = Client()
st_bad, bad_body, _ = c_bad.post("/login", {"username": "UID %d" % uid_new, "password": "wrong-pass"})
record("V31", "login by UID works and wrong password is rejected",
       st_uid == 303 and "uiduser" in home_body and st_bad == 200 and "UID 或密码错误" in bad_body,
       {"login": st_uid, "home": home_uid, "bad_login": st_bad})

# ===================== V32 自助改名 30 天冷却 =====================
c_ren = Client()
c_ren.post("/register", {"username": "renuser", "password": "Passw0rd!x", "nickname": "renuser"})
st_r1, _, _ = c_ren.post("/settings/username", {"username": "renuser2", "password": "Passw0rd!x"})
name1 = dbq("SELECT username FROM users WHERE uid=(SELECT uid FROM users WHERE username='renuser2')")
st_r2, _, _ = c_ren.post("/settings/username", {"username": "renuser3", "password": "Passw0rd!x"})
name2 = dbq("SELECT username FROM users WHERE username IN ('renuser2','renuser3')")
st_set, settings_page, _ = c_ren.get("/settings")
c_relogin = Client()
st_relogin, _, _ = c_relogin.post("/login", {"username": "renuser2", "password": "Passw0rd!x"})
st_manage, manage_page, _ = admin.get("/manage?tab=users")
cooldown_hint = ("还需" in settings_page) and ("30 天" in settings_page)
admin_hint = ("不受用户 30 天改名限制" in manage_page)
record("V32", "self rename once works, second rename blocked for 30 days",
       st_r1 == 303 and len(name1) == 1 and st_r2 == 303 and [r["username"] for r in name2] == ["renuser2"]
       and st_relogin == 303 and cooldown_hint,
       {"first": st_r1, "second": st_r2, "relogin": st_relogin, "cooldown_hint": cooldown_hint})
record("V32b", "admin rename confirm explains session/cooldown behavior", admin_hint,
       {"http": st_manage, "hint": admin_hint})

# ===================== V33 数据导入（upstream 功能）：超管专属 + 口令 + zip 路径防护 =====================
st_imp, imp_page, _ = admin.get("/manage?tab=import")
imp_ui = ("数据导入" in imp_page) and ('action="/admin/import_data"' in imp_page)
st_anon_imp, _, _ = anon.post("/admin/import_data", {"confirm": "覆盖导入"})
st_u1_imp, _, _ = u1.post("/admin/import_data", {"confirm": "覆盖导入"})
st_bad_word, _, _ = admin.post("/admin/import_data", {"confirm": "wrong"})
traversal_ok = (core_root._import_relname("../evil") is None
                and core_root._import_relname("C:/Windows/x") is None
                and core_root._import_relname("/etc/passwd") is None
                and core_root._import_relname("data/oj.db") == "data/oj.db")
missing_zip_rejected = False
try:
    core_root._import_members([])
except ValueError:
    missing_zip_rejected = True
record("V33", "data-import UI is super-admin only; confirm word and zip paths guarded",
       st_imp == 200 and imp_ui and st_anon_imp == 403 and st_u1_imp == 403
       and st_bad_word == 400 and traversal_ok and missing_zip_rejected,
       {"ui": st_imp, "anon": st_anon_imp, "normal": st_u1_imp, "bad_word": st_bad_word,
        "traversal": traversal_ok, "missing_zip": missing_zip_rejected})


# ===================== V34 保存 OJ 快照：超管专属 + 生成 + 下载 =====================
st_snap_ui, snap_page, _ = admin.get("/manage?tab=snapshot")
snap_ui = ("保存 OJ 快照" in snap_page) and ('action="/admin/snapshot"' in snap_page)
st_anon_snap, _, _ = anon.post("/admin/snapshot", {})
st_u1_snap, _, _ = u1.post("/admin/snapshot", {})
st_anon_dl, _, _ = anon.get("/admin/snapshot_download?f=hywoj_data_2000-01-01.zip")
st_snap_go, _, snap_h = admin.post("/admin/snapshot", {})
snap_loc = (snap_h or {}).get("Location", "")
snap_job = ""
if "job=" in snap_loc:
    snap_job = urllib.parse.parse_qs(urllib.parse.urlparse(snap_loc).query).get("job", [""])[0]
snap_info, snap_state = {}, ""
_deadline = time.time() + 120
while snap_job and time.time() < _deadline:
    st_sj, snap_body, _ = admin.get("/admin/snapshot_status?job=" + urllib.parse.quote(snap_job))
    try:
        snap_info = json.loads(snap_body)
    except ValueError:
        snap_info = {"state": "error", "text": snap_body[:120]}
    snap_state = snap_info.get("state", "")
    if snap_state in ("done", "error"):
        break
    time.sleep(0.4)
snap_name = snap_info.get("filename", "")
snap_path = os.path.join(ENV, "run", "snapshots", snap_name) if snap_name else ""
snap_ok = False
snap_detail = {"state": snap_state, "name": snap_name, "text": snap_info.get("text", "")}
if snap_state == "done" and os.path.isfile(snap_path):
    import zipfile as _zf
    with _zf.ZipFile(snap_path) as z:
        names = z.namelist()
        with z.open("data/oj.db") as f:
            db_bytes = f.read()
    names_ok = ("data/oj.db" in names
                and any(n.startswith("data/problems/") for n in names)
                and not any(n.endswith(("-wal", "-shm")) for n in names))
    _tmp = os.path.join(ENV, "run", "snap_check.db")
    with open(_tmp, "wb") as f:
        f.write(db_bytes)
    _c = sqlite3.connect(_tmp)
    _q = _c.execute("PRAGMA quick_check").fetchone()[0]
    _n_users = _c.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    _c.close()
    try:
        os.unlink(_tmp)
    except OSError:
        pass
    snap_ok = names_ok and str(_q).lower() == "ok" and _n_users > 0
    snap_detail.update({"entries": len(names), "quick_check": _q, "users": _n_users})
st_snap_head, _, snap_head_h = admin.req("HEAD", "/admin/snapshot_download?job=" +
                                         urllib.parse.quote(snap_job or ""))
snap_disp = (snap_head_h or {}).get("Content-Disposition", "")
st_snap_by_name, _, _ = admin.req("HEAD", "/admin/snapshot_download?f=" +
                                 urllib.parse.quote(snap_name or "x.zip"))
st_snap_trav, _, _ = admin.get("/admin/snapshot_download?f=..%2Fdata%2Foj.db")
record("V34", "snapshot tab is super-admin only and generates a downloadable data zip",
       st_snap_ui == 200 and snap_ui and st_anon_snap == 403 and st_u1_snap == 403
       and st_anon_dl == 403 and st_snap_go == 303 and snap_ok
       and st_snap_head == 200 and "attachment" in snap_disp and "hywoj_data_" in snap_disp
       and st_snap_by_name == 200 and st_snap_trav == 404,
       dict(snap_detail, ui=st_snap_ui, anon_post=st_anon_snap, user_post=st_u1_snap,
            anon_dl=st_anon_dl, head=st_snap_head, by_name=st_snap_by_name,
            traversal=st_snap_trav, disposition=snap_disp))


# ===================== V35 Markdown 实时预览：登录校验 + 与正式渲染一致 + XSS 拦截 =====================
pv_src = ("## 标题\n\n**粗体** 与 $x^2$ 与 `code`\n\n"
          "| a | b |\n|---|---|\n| 1 | 2 |\n\n```cpp\nint main(){return 0;}\n```\n")
st_pv_anon, body_pv_anon, _ = anon.post("/md_preview", {"text": pv_src})
st_pv, body_pv, hdr_pv = admin.post("/md_preview", {"text": pv_src})
try:
    pv_json = json.loads(body_pv)
except ValueError:
    pv_json = {}
pv_html = pv_json.get("html", "") if isinstance(pv_json, dict) else ""
pv_ctype = str((hdr_pv or {}).get("Content-Type", ""))
pv_ok = (st_pv == 200 and bool(pv_json.get("ok")) and pv_ctype.startswith("application/json")
         and "<h2>" in pv_html and "<strong>" in pv_html
         and 'class="math-inline"' in pv_html and "<code>" in pv_html and "md-table" in pv_html)
st_xss, body_xss, _ = admin.post("/md_preview", {
    "text": '<script>alert(1)</script>[click](javascript:alert(1))<img src=x onerror=alert(1)>'})
try:
    xss_html = json.loads(body_xss).get("html", "")
except ValueError:
    xss_html = ""
xss_low = xss_html.lower()
xss_ok = ("<script>" not in xss_low and "&lt;script&gt;" in xss_html
          and 'href="javascript:' not in xss_low and "<img" not in xss_low
          and "data:text/html" not in xss_low)
st_big, body_big, _ = admin.post("/md_preview", {"text": "x" * 210000})
try:
    big_json = json.loads(body_big)
except ValueError:
    big_json = {}
big_ok = st_big == 200 and big_json.get("cut") is True and big_json.get("limit") == 200000

_edit, edit_html, _ = admin.get("/problem/%d/edit" % P)
_newdisc, disc_html, _ = admin.get("/discuss/new")
_newart, art_html, _ = admin.get("/articles/new")
_newticket, ticket_html, _ = admin.get("/tickets/new")
_newlist, list_html, _ = admin.get("/list/new")
_home, home_html, _ = admin.get("/user/%d" % uid1)
marks = {"problem_edit": edit_html.count("data-md-preview>"),
         "discuss_new": disc_html.count("data-md-preview>"),
         "article_new": art_html.count("data-md-preview>"),
         "ticket_new": ticket_html.count("data-md-preview>"),
         "list_new": list_html.count("data-md-preview>"),
         "home_edit": home_html.count("data-md-preview>")}
ui_ok = (marks["problem_edit"] == 5 and marks["discuss_new"] == 1 and marks["article_new"] == 1
         and marks["ticket_new"] == 1 and marks["list_new"] == 1 and marks["home_edit"] == 1
         and "md-pv-toggle" in edit_html and "ojMdPreviewInit" in edit_html
         and "/md_preview" in edit_html)
record("V35", "markdown preview: login-only, renders like published content, escapes XSS",
       st_pv_anon == 403 and pv_ok and xss_ok and big_ok and ui_ok,
       {"anon": st_pv_anon, "ok": pv_json.get("ok"), "ctype": pv_ctype,
        "xss_status": st_xss, "xss_ok": xss_ok, "big": {"status": st_big,
        "cut": big_json.get("cut"), "limit": big_json.get("limit")}, "marks": marks,
        "sample_html": pv_html[:200]})

# ===================== V36 部署稳定性：单请求 body 上限 / 进程限制 / 无致命 systemd 项 =====================
def _declared_only(path, nbytes, wait=1.0, cookie=""):
    """只发请求头 + 声明 Content-Length，不发 body：看服务端是否在读取前就拒绝。"""
    sk = socket.create_connection((HOST, PORT), timeout=20)
    ch = ("Cookie: %s\r\n" % cookie) if cookie else ""
    sk.sendall(("POST %s HTTP/1.1\r\nHost: %s:%d\r\nContent-Type: application/x-www-form-urlencoded\r\n"
                "Content-Length: %d\r\nConnection: close\r\n%s\r\n"
                % (path, HOST, PORT, nbytes, ch)).encode())
    sk.settimeout(wait)
    try:
        raw = sk.recv(4096).decode("utf-8", "replace")
    except socket.timeout:
        raw = ""          # 服务端在等 body（说明这个大小是被接受的），主动断开即可
    sk.close()
    return raw.split("\r\n")[0] if raw else "(no-response)"

big_create = _declared_only("/create_problem", 200 * 1024 * 1024, cookie=admin.cookie)
big_chunk = _declared_only("/upload/chunk?token=x&index=0", 64 * 1024 * 1024, cookie=admin.cookie)
ok_chunk = _declared_only("/upload/chunk?token=x&index=0", 4 * 1024 * 1024, wait=0.6,
                          cookie=admin.cookie)
big_form = _declared_only("/problem/%d/edit" % P, 64 * 1024 * 1024, cookie=admin.cookie)
src_base = open(os.path.join(ROOT, "ojweb", "base.py"), encoding="utf-8").read()
src_state = open(os.path.join(ROOT, "ojweb", "state.py"), encoding="utf-8").read()
src_srv = open(os.path.join(ROOT, "oj_server.py"), encoding="utf-8").read()
body_ok = ("413" in big_create and "413" in big_chunk and "413" in big_form
           and "413" not in ok_chunk)
limits_ok = ('HYWOJ_MAX_UPLOAD_MB", "1024"' in src_state)
bounded_ok = ("class BoundedHTTPServer" in src_base and "BoundedHTTPServer((" in src_srv
              and "timeout = 120" in src_base)
deploy_txt = ""
for cand in (os.path.join(ROOT, "deploy.sh"),
             os.path.join(ROOT, "migrate", "deploy.sh"),
             os.path.join(ROOT, "..", "hywoj-public", "deploy.sh")):
    if os.path.isfile(cand):
        dtxt = open(cand, encoding="utf-8", errors="replace").read()
        deploy_txt += dtxt
        # 只看真正生效的指令行（# 开头的是注释，注释里出现 LimitCPU 是正常的提醒）
        for line in dtxt.splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            if s.startswith(("LimitCPU=", "LimitAS=", "LimitDATA=", "LimitNPROC=")):
                deploy_txt += "\n###FOUND-BAD### " + s + "\n"
        if "LimitNOFILE=" in dtxt or "hywoj.service" in dtxt:
            deploy_txt += "\n###HAS-SERVICE###\n"
deploy_ok = ("###FOUND-BAD###" not in deploy_txt and "###HAS-SERVICE###" in deploy_txt)
import oj_core as _core
try:
    _limit_warns = _core.check_process_limits()
    has_check = callable(_core.check_process_limits)
except Exception as _e:
    _limit_warns, has_check = ["ERR: %s" % _e], False
record("V36", "deploy hardening: body caps, bounded connections, no RLIMIT_CPU in service unit",
       body_ok and limits_ok and bounded_ok and deploy_ok and has_check,
       {"create_200mb": big_create, "chunk_64mb": big_chunk, "chunk_4mb": ok_chunk,
        "form_64mb": big_form, "body_ok": body_ok, "limits_ok": limits_ok,
        "bounded_ok": bounded_ok, "deploy_ok": deploy_ok, "rlimit_warns": _limit_warns})

# ===================== V37 题目附件：上传 / 展示 / 下载 / 权限 / 删除 =====================
def _mp_upload(c, path, field, filename, content, extra=None):
    boundary = "----hywojV37"
    chunks = []
    for k, v in (extra or {}).items():
        chunks.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                       % (boundary, k, v)).encode("utf-8"))
    body = b"".join(chunks)
    body += ("--%s\r\nContent-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\n"
             "Content-Type: application/octet-stream\r\n\r\n"
             % (boundary, field, filename)).encode("utf-8")
    body += content + ("\r\n--%s--\r\n" % boundary).encode("utf-8")
    return c.req("POST", path, body, ctype="multipart/form-data; boundary=%s" % boundary)

payload = b"hello attachment \xe4\xb8\xad\xe6\x96\x87\n" * 100
CN_NAME = "\u9644\u4ef6-\u6837\u4f8b\u5305.pdf"
st_an, _, _ = _mp_upload(anon, "/problem/%d/attach/upload" % P, "attfile", "anon.txt", b"x")
st_other, _, _ = _mp_upload(u1, "/problem/%d/attach/upload" % P, "attfile", "other.txt", b"x")
st_up, _, h_up = _mp_upload(admin, "/problem/%d/attach/upload" % P, "attfile", CN_NAME,
                            payload, {"note": "V37 test"})
att_rows = dbq("SELECT * FROM problem_files WHERE problem_id=?", (P,))
fid = att_rows[0]["id"] if att_rows else 0
stored_ok = False
if att_rows:
    ap = os.path.join(ENV, "data", "problems", str(P), "attach", att_rows[0]["stored"])
    stored_ok = os.path.isfile(ap) and open(ap, "rb").read() == payload
_page, page_html, _ = admin.get("/problem/%d" % P)
_edit, edit_html2, _ = admin.get("/problem/%d/edit" % P)
show_ok = ("题目附件" in page_html and ("/problem/%d/attach/%d" % (P, fid)) in page_html
           and "V37 test" in page_html)
manage_ok = (('action="/problem/%d/attach/upload"' % P) in edit_html2
             and "data-big-upload" in edit_html2 and "上传 / 删除" in edit_html2)
st_dl, dl_body, dl_h = anon.get("/problem/%d/attach/%d" % (P, fid))
disp = (dl_h or {}).get("Content-Disposition", "")
dl_ok = (st_dl == 200 and "attachment" in disp and "filename*=UTF-8" in disp
         and payload[:8].decode("utf-8", "ignore") in dl_body)
# 隐藏题的附件：外人不可见，作者（管理员）可见
st_hup, _, _ = _mp_upload(admin, "/problem/%d/attach/upload" % HP, "attfile", "hidden.txt", b"h")
hrow = dbq("SELECT id FROM problem_files WHERE problem_id=?", (HP,))
h_fid = hrow[0]["id"] if hrow else 0
st_hidden_anon, _, _ = anon.get("/problem/%d/attach/%d" % (HP, h_fid))
st_hidden_owner, _, _ = admin.get("/problem/%d/attach/%d" % (HP, h_fid))
# 文件名穿越：上传带 ../ 的名字，落盘展示名必须被清理掉路径
_mp_upload(admin, "/problem/%d/attach/upload" % P, "attfile", "../../evil.txt", b"evil")
tra_names = [r["filename"] for r in dbq("SELECT filename FROM problem_files WHERE problem_id=?", (P,))]
BS = chr(92)
trav_ok = ("evil.txt" in tra_names
           and not any(("/" in n) or (BS in n) or (".." in n) for n in tra_names))
st_del_other, _, _ = u1.post("/problem/%d/attach/%d/delete" % (P, fid), {})
st_del, _, _ = admin.post("/problem/%d/attach/%d/delete" % (P, fid), {})
gone = dbq("SELECT 1 FROM problem_files WHERE id=?", (fid,))
st_gone, _, _ = anon.get("/problem/%d/attach/%d" % (P, fid))
record("V37", "problem attachments: owner-only upload, public download, hidden-problem isolation, delete",
       st_an == 403 and st_other == 403 and st_up == 303 and bool(fid) and stored_ok
       and show_ok and manage_ok and st_dl == 200 and dl_ok
       and st_hup == 303 and st_hidden_anon == 404 and st_hidden_owner == 200
       and trav_ok and st_del_other == 403 and st_del == 303 and not gone and st_gone == 404,
       {"anon": st_an, "other": st_other, "upload": st_up, "fid": fid, "stored_ok": stored_ok,
        "show_ok": show_ok, "manage_ok": manage_ok, "download": st_dl, "disp": disp,
        "dl_ok": bool(dl_ok), "hidden_anon": st_hidden_anon, "hidden_owner": st_hidden_owner,
        "trav_ok": trav_ok, "names": tra_names, "del_other": st_del_other,
        "del": st_del, "after_delete": st_gone})

# ===================== V38 重测权限独立：题管/赛管不再自带，超管可单独分配 ==============
c_rj = Client()
c_rj.post("/register", {"username": "rjuser", "password": "Passw0rd!x", "nickname": "rjuser"})
rj_uid = dbq("SELECT uid FROM users WHERE username='rjuser'")[0]["uid"]
# 只给题目+比赛管理：这两个权限不该再附带重测能力
admin.post("/admin/set_perms", {"uid": str(rj_uid), "p_problem": "1", "p_contest": "1"})
st_pc_prob, _, _ = c_rj.post("/admin/rejudge_problem", {"pid": str(P)})
st_pc_one, _, _ = c_rj.post("/admin/rejudge_one", {"sid": str(sid_ac)})
st_pc_all, _, _ = c_rj.post("/admin/rejudge_all", {"kind": "problem", "target": str(P)})
_m_pc, rj_pc_page, _ = c_rj.get("/manage?tab=judge")
pc_no_button = ('action="/admin/rejudge_all"' not in rj_pc_page
                and "重测（单题 / 单场 / 全站）" not in rj_pc_page)
# 超管单独分配「重测管理」
admin.post("/admin/set_perms", {"uid": str(rj_uid), "p_rejudge": "1"})
rj_perm = dbq("SELECT perm_problem,perm_contest,perm_rejudge,perm_submit FROM users WHERE uid=?",
              (rj_uid,))[0]
st_rj_ok, _, _ = c_rj.post("/admin/rejudge_problem", {"pid": str(P)})
_m_ok, rj_ok_page, _ = c_rj.get("/manage?tab=judge")
rj_button = ('action="/admin/rejudge_all"' in rj_ok_page
             and "重测（单题 / 单场 / 全站）" in rj_ok_page)
_m_pm, perm_page, _ = admin.get("/manage?tab=perms")
perm_ui = ("重测管理" in perm_page) and ('name="p_rejudge"' in perm_page)
# perm_submit 现在是独立的「提交管理」：既不代表重测，也不会被 rejudge 覆盖
legacy_ok = (not core_root.has_perm({"uid": 9, "perm_rejudge": 0, "perm_submit": 1}, "rejudge")
             and core_root.has_perm({"uid": 9, "perm_rejudge": 1}, "rejudge")
             and core_root.has_perm({"uid": 9, "perm_rejudge": 0, "perm_submit": 1}, "submit")
             and not core_root.has_perm({"uid": 9, "perm_rejudge": 1}, "submit")
             and not core_root.has_perm({"uid": 9, "perm_rejudge": 0, "perm_submit": 0}, "rejudge"))
admin.post("/admin/set_perms", {"uid": str(rj_uid)})
rj_revoked = dbq("SELECT perm_rejudge,perm_submit FROM users WHERE uid=?", (rj_uid,))[0]
st_after_revoke, _, _ = c_rj.post("/admin/rejudge_problem", {"pid": str(P)})
record("V42", "rejudge is its own permission: problem/contest perms no longer imply it",
       st_pc_prob == 403 and st_pc_one == 403 and st_pc_all == 403 and pc_no_button
       and rj_perm["perm_rejudge"] == 1 and rj_perm["perm_problem"] == 0
       and rj_perm["perm_submit"] == 0 and st_rj_ok == 303 and rj_button and perm_ui
       and legacy_ok and rj_revoked["perm_rejudge"] == 0 and rj_revoked["perm_submit"] == 0
       and st_after_revoke == 403,
       {"with_problem_perm": [st_pc_prob, st_pc_one, st_pc_all], "no_button": pc_no_button,
        "perm_row": dict(rj_perm), "granted_rejudge": st_rj_ok, "button": rj_button,
        "perm_ui": perm_ui, "legacy": legacy_ok, "revoked": dict(rj_revoked),
        "after_revoke": st_after_revoke})


# ===================== V39 重测队列：多任务排队，不再互相顶掉 =====================
def _rj_status():
    _s, _b, _ = admin.get("/admin/rejudge_status")
    try:
        return json.loads(_b)
    except ValueError:
        return {}


def _wait_rj_idle(timeout=180):
    _deadline = time.time() + timeout
    last = {}
    while time.time() < _deadline:
        last = _rj_status()
        if last and not last.get("running") and last.get("queued", 0) == 0:
            return last
        time.sleep(0.25)
    return last


_wait_rj_idle(180)                       # 先等 V42 触发的那次跑完
_st1, _, _h1 = admin.post("/admin/rejudge_problem", {"pid": str(P)})
_st2, _, _h2 = admin.post("/admin/rejudge_problem", {"pid": str(P)})
_st3, _, _h3 = admin.post("/admin/rejudge_all", {"kind": "problem", "target": str(P)})
_loc2 = urllib.parse.unquote((_h2 or {}).get("Location", ""))
_loc3 = urllib.parse.unquote((_h3 or {}).get("Location", ""))
_queued_msg = ("已加入重测队列" in _loc2) and ("已加入重测队列" in _loc3)
_snap_mid = _rj_status()
_multi = int(_snap_mid.get("task_count", 0)) >= 3 and _snap_mid.get("queued", 0) > 0
_snap_end = _wait_rj_idle(240)
_tasks = _snap_end.get("tasks", [])[:3]
_all_done = bool(_tasks) and len(_tasks) >= 3 and all(
    t["finished"] and t["done"] == t["total"] for t in _tasks)
_none_blocked = all("已有重测任务在运行" not in urllib.parse.unquote((_h or {}).get("Location", ""))
                    for _h in (_h1, _h2, _h3))
_st_clear, _, _h_clear = admin.post("/admin/rejudge_clear", {})
record("V39", "rejudge queue accepts multiple tasks and drains them all in order",
       _st1 == 303 and _st2 == 303 and _st3 == 303 and _queued_msg and _none_blocked
       and _multi and _all_done and _st_clear == 303,
       {"http": [_st1, _st2, _st3], "msg": [_loc2[:40], _loc3[:40]], "mid": {
           "task_count": _snap_mid.get("task_count"), "queued": _snap_mid.get("queued")},
        "end_tasks": [{"label": t["label"], "done": t["done"], "total": t["total"],
                       "ok": t["ok"], "failed": t["failed"], "finished": t["finished"]}
                      for t in _tasks], "clear": _st_clear})


# ===================== V40 全站重测：后台静默，不刷「评测中」 =====================
_ac_total = dbq("SELECT COUNT(*) AS n FROM submissions WHERE status='AC'")[0]["n"]
_n_total = dbq("SELECT COUNT(*) AS n FROM submissions")[0]["n"]
_st_silent, _, _h_silent = admin.post("/admin/rejudge_all", {"kind": "all", "only": "ac"})
_silent_task = None
_saw_pending = 0
_deadline = time.time() + 240
while time.time() < _deadline:
    _s = _rj_status()
    for t in _s.get("tasks", []):
        if t["label"].startswith("全站"):
            _silent_task = t
    _saw_pending = max(_saw_pending, dbq(
        "SELECT COUNT(*) AS n FROM submissions WHERE status='PENDING'")[0]["n"])
    if _silent_task and _silent_task["finished"]:
        break
    time.sleep(0.2)
_all_ok = (_ac_total > 0 and bool(_silent_task) and _silent_task["total"] == _ac_total
           and _ac_total <= _n_total)
_silent_ok = (bool(_silent_task) and _silent_task["silent"] and _silent_task["finished"]
              and _silent_task["done"] == _silent_task["total"]
              and _saw_pending == 0)
_ac_after = dbq("SELECT status FROM submissions WHERE id=?", (sid_ac,))[0]["status"]
record("V40", "site-wide rejudge runs silently in background without marking everything PENDING",
       _all_ok and _st_silent == 303 and _silent_ok and _ac_after == "AC",
       {"ac_selected": _ac_total, "all_submissions": _n_total, "post": _st_silent,
        "task": ({"label": _silent_task["label"], "silent": _silent_task["silent"],
                  "done": _silent_task["done"], "total": _silent_task["total"],
                  "ok": _silent_task["ok"], "failed": _silent_task["failed"]}
                 if _silent_task else None),
        "pending_seen": _saw_pending, "ac_after": _ac_after})


# ===================== V41 并发额度：正常评测优先，重测只吃空闲核 + 额外 1 核 =====================
_P = core_root._SlotPool(4, 1)          # 模拟 8 核：正常评测 4，重测额外 1
_n4 = [_P.acquire() for _ in range(4)]
_r_extra = _P.acquire(rejudge=True, timeout=0.3)     # 评测占满 4 时，重测拿到额外那 1 个
_r_over = _P.acquire(rejudge=True, timeout=0.2)      # 总额度 5 满了，再要就拿不到
_P.release()                                          # 评测跑完一个测试点
_r_freed = _P.acquire(rejudge=True, timeout=0.3)     # 腾出来的核给重测
_n_prio = _P.acquire()                               # 但评测随时能优先拿回自己的额度
_stats = _P.stats()
for _ in range(4):
    _P.release()
for _ in range(2):
    _P.release(rejudge=True)
_Q = core_root._SlotPool(1, 0)          # 核数 < 3：不额外开
_q_a = _Q.acquire()
_q_b = _Q.acquire(rejudge=True, timeout=0.2)
_Q.release()
_q_c = _Q.acquire(rejudge=True, timeout=0.2)
_Q.release(rejudge=True)
_live = core_root.slot_stats()
record("V41", "rejudge runs below normal judging, with exactly one extra core (not when <3 cores)",
       all(_n4) and _r_extra and not _r_over and _r_freed and _n_prio
       and _stats["capacity"] == 5 and _q_a and not _q_b and _q_c
       and _live["extra"] == (1 if _live["cores"] >= 3 else 0),
       {"normal4": _n4, "extra": _r_extra, "overflow": _r_over, "freed": _r_freed,
        "priority": _n_prio, "capacity": _stats["capacity"],
        "small_box": [_q_a, _q_b, _q_c], "live": _live})
# ===================== V43 首页友链 =====================
st_fl_home, fl_home, _ = anon.get("/")
fl_ok = (st_fl_home == 200
         and 'href="https://www.rusin7.com"' in fl_home and "如形の小站" in fl_home
         and 'href="https://note.rusin7.com"' in fl_home and "如形の笔记" in fl_home)
st_fl_ui, fl_ui, _ = admin.get("/manage?tab=links")
fl_no_ui = st_fl_ui == 200 and 'friend_links' not in fl_ui and "首页友链" not in fl_ui
st_fl_post, _, _ = admin.post("/admin/friend_links", {"friend_links": "x|https://x.example"})
record("V43", "homepage friend links are hardcoded, with no admin config endpoint",
       fl_ok and fl_no_ui and st_fl_post == 404,
       {"home": st_fl_home, "links_visible": fl_ok, "manage_ui": st_fl_ui,
        "no_config_ui": fl_no_ui, "post": st_fl_post})

# ===================== V44 登录持久化 / gzip / 静态资源缓存 =====================
_c44 = Client()
_st44, _b44, _h44 = _c44.post("/login", {"username": "auditadmin", "password": "Passw0rd!x"})
_ck44 = _h44.get("Set-Cookie", "") or ""
ck_persist = ("Max-Age=2592000" in _ck44) and ("HttpOnly" in _ck44)
_st_gz, _b_gz, _h_gz = admin.get("/", headers={"Accept-Encoding": "gzip"})
gz_on = _h_gz.get("Content-Encoding") == "gzip"
_st_pl, _b_pl, _h_pl = admin.get("/")
gz_off = _h_pl.get("Content-Encoding") is None      # 没声明 gzip 时不能偷偷压
_m_css = re.search(r'href="/static/app\.css\?v=([0-9a-f]{8,})"', _b_pl)
_st_css, _b_css, _h_css = anon.get("/static/app.css?v=1")
css_immut = "immutable" in (_h_css.get("Cache-Control") or "")
_etag44 = _h_css.get("ETag", "")
_st_304, _b_304, _ = anon.get("/static/app.css?v=1", headers={"If-None-Match": _etag44})
_st_k, _b_k, _h_k = anon.get("/static/katex/katex.min.js")
_k_etag = _h_k.get("ETag", "")
_st_k304, _b_k304, _ = anon.get("/static/katex/katex.min.js", headers={"If-None-Match": _k_etag})
record("V44", "persistent login cookie, gzip responses, long-cached static assets",
       ck_persist and gz_on and gz_off and bool(_m_css) and _st_css == 200 and css_immut
       and _st_304 == 304 and _b_304 == "" and _st_k == 200 and _st_k304 == 304,
       {"cookie": _ck44.replace(_c44.cookie, "oj_token=***") if _c44.cookie else _ck44,
        "gzip": gz_on, "plain_uncompressed": gz_off,
        "css_ver": (_m_css.group(1) if _m_css else ""), "inline_style_left": "<style>" in _b_pl[:2000],
        "css": _st_css, "immutable": css_immut, "css_304": _st_304,
        "katex": _st_k, "katex_kb": round(len(_b_k) / 1024, 1), "katex_304": _st_k304})

# ===================== V45 所有上传统一走分片 =====================
_st_b, _b_b, _ = admin.post("/upload/begin", {"total": "2048"})
_tok45 = ""
try:
    _tok45 = json.loads(_b_b).get("token", "")
except Exception:
    pass
_st_c, _b_c, _ = admin.req("POST", "/upload/chunk?token=%s&index=0" % urllib.parse.quote(_tok45),
                           b"y" * 2048, ctype="application/octet-stream")
_st_f, _b_f, _ = admin.req("POST", "/upload/finish?token=%s" % urllib.parse.quote(_tok45))
try:
    chunk_ok = bool(json.loads(_b_c).get("ok")) and bool(json.loads(_b_f).get("ok"))
except Exception:
    chunk_ok = False
_st_pg, _b_pg, _ = admin.get("/create_problem")
js_unified = ("var picked = fi" in _b_pg) and ("size > CHUNK" not in _b_pg)
record("V45", "every upload goes through the chunked pipeline (no small-file direct path)",
       _st_b == 200 and chunk_ok and js_unified,
       {"begin": _st_b, "chunk": _st_c, "finish": _st_f, "pipeline": chunk_ok,
        "js_unified": js_unified})

# ===================== V46 「备份」「分配权限」可下放，但不可二次分配 =====================
c_grant, c_vict = Client(), Client()
c_grant.post("/register", {"username": "grantor", "password": "Passw0rd!x", "nickname": "grantor"})
c_vict.post("/register", {"username": "victim", "password": "Passw0rd!x", "nickname": "victim"})
gid = dbq("SELECT uid FROM users WHERE username='grantor'")[0]["uid"]
vid = dbq("SELECT uid FROM users WHERE username='victim'")[0]["uid"]
_st_nog, _, _ = c_grant.post("/admin/set_perms", {"uid": str(vid), "p_problem": "1"})
_p0 = dbq("SELECT perm_problem,perm_backup,perm_grant FROM users WHERE uid=?", (vid,))[0]
no_grant_denied = _st_nog == 403 and _p0["perm_problem"] == 0

admin.post("/admin/set_perms", {"uid": str(gid), "p_grant": "1"})
_granted = dbq("SELECT perm_grant FROM users WHERE uid=?", (gid,))[0]["perm_grant"] == 1
# 持有 grant 的人可以给他人分配常规管理权限
_st_ok, _, _ = c_grant.post("/admin/set_perms", {"uid": str(vid), "p_problem": "1"})
_p1 = dbq("SELECT perm_problem FROM users WHERE uid=?", (vid,))[0]
can_grant_normal = _st_ok == 303 and _p1["perm_problem"] == 1
# 但不能把 backup / grant 授予他人
c_grant.post("/admin/set_perms", {"uid": str(vid), "p_problem": "1",
                                  "p_backup": "1", "p_grant": "1"})
_p2 = dbq("SELECT perm_backup,perm_grant FROM users WHERE uid=?", (vid,))[0]
no_second_grant = _p2["perm_backup"] == 0 and _p2["perm_grant"] == 0
# 也不能给自己加
c_grant.post("/admin/set_perms", {"uid": str(gid), "p_grant": "1", "p_backup": "1"})
_p3 = dbq("SELECT perm_backup FROM users WHERE uid=?", (gid,))[0]
no_self_grant = _p3["perm_backup"] == 0
# 超管可以授予，且 grant 持有者不能把它撤销
admin.post("/admin/set_perms", {"uid": str(gid), "p_backup": "1"})
c_grant.post("/admin/set_perms", {"uid": str(gid), "p_grant": "1"})    # 试图撤掉 backup
_p4 = dbq("SELECT perm_backup FROM users WHERE uid=?", (gid,))[0]
super_grants = _p4["perm_backup"] == 1
# 有 backup 的人能用快照，但仍然打不开数据导入
_st_snap, _b_snap, _ = c_grant.get("/manage?tab=snapshot")
snap_ok = _st_snap == 200 and 'action="/admin/snapshot"' in _b_snap
_st_st2, _b_st2, _ = c_grant.get("/admin/snapshot_status")
status_ok = _st_st2 == 200
_st_imp, _b_imp, _ = c_grant.get("/manage?tab=import")
import_blocked = _st_imp == 200 and 'action="/admin/import_data"' not in _b_imp
record("V46", "backup/grant perms are delegable by super admin but never re-delegable",
       no_grant_denied and _granted and can_grant_normal and no_second_grant
       and no_self_grant and super_grants and snap_ok and status_ok and import_blocked,
       {"no_grant_denied": no_grant_denied, "granted": _granted,
        "can_grant_normal": can_grant_normal, "no_second_grant": no_second_grant,
        "no_self_grant": no_self_grant, "super_grants": super_grants,
        "snapshot_ui": snap_ok, "status": status_ok, "import_blocked": import_blocked})

# ===================== V47 上传体积：数据文件 1GB / 数据导入不限 =====================
_GB = 1024 ** 3


def _begin_upload(total, kind="data"):
    """只做 /upload/begin（不真传），拿到 token 立刻 abort，不留临时文件。"""
    st, body, _ = admin.post("/upload/begin", {"total": str(total), "kind": kind})
    try:
        j = json.loads(body)
    except Exception:
        j = {}
    if j.get("token"):
        admin.post("/upload/abort?token=" + urllib.parse.quote(j["token"]), {})
    return st, j


_st_g1, _j_g1 = _begin_upload(_GB)                    # 正好 1GB：允许
_st_g2, _j_g2 = _begin_upload(_GB + 1)                # 多 1 字节：拒绝
_st_imp, _j_imp = _begin_upload(50 * _GB, kind="import")   # 导入包：不限
_size_consts = (core_root.CASE_MAX_FILE == _GB and core_root.CASE_MAX_TOTAL == 0
                and core_root.ATTACH_MAX_BYTES == _GB and core_root.ATTACH_MAX_TOTAL == 0
                and core_root.IMPORT_MAX_UNZIP == 0)
record("V47", "upload limits: data files 1GB, data-import package unlimited",
       bool(_j_g1.get("ok")) and not _j_g2.get("ok") and bool(_j_imp.get("ok")) and _size_consts,
       {"begin_1gb": bool(_j_g1.get("ok")), "begin_1gb_plus_1": bool(_j_g2.get("ok")),
        "begin_import_50gb": bool(_j_imp.get("ok")),
        "msg_over": _j_g2.get("msg", ""), "consts_ok": _size_consts})

# ===================== V48 评测结果：洛谷式方块 + 悬浮气泡 =====================
# 旧的「每个测试点一行 <h3>」长列表会把页面拉得很长、还要往下翻；现在方块阵一眼看完，
# 用时/内存/首个差异/错误信息全塞进 hover 气泡。
sid_wa, _st_wa, _, _ = submit(u2, P, "print(0)  # 故意输出错误答案\n")
_wrow = dbq("SELECT status, detail FROM submissions WHERE id=?", (sid_wa,))
_wa_st = _wrow[0]["status"] if _wrow else ""
try:
    _wd = json.loads(_wrow[0]["detail"]) if _wrow else {}
except Exception:
    _wd = {}
_wres = _wd.get("results") or []
_r0 = _wres[0] if _wres else {}
st_ac, body_ac, _ = u1.get("/result/%d" % sid_ac)
st_wa, body_wa, _ = u1.get("/result/%d" % sid_wa)
_ui_ok = ('class="case-grid"' in body_ac and "case-box c-AC" in body_ac
           and 'class="case-tip"' in body_ac and "ct-row" in body_ac
           and "<h3>测试点 " not in body_ac)
_wa_tip_ok = ("case-box c-WA" in body_wa and "期望" in body_wa and "实际" in body_wa
              and "答案错误" in body_wa)
_detail_ok = ("limit_ms" in _r0 and "limit_mem" in _r0 and "memory" in _r0)
_js_ok = "tip-below" in body_ac and "case-box" in body_ac      # 气泡定位脚本已随页面注入
record("V48", "result page shows Luogu-style case squares with hover tooltips (no long list)",
       st_ac == 200 and st_wa == 200 and _wa_st == "WA" and _ui_ok and _wa_tip_ok
       and _detail_ok and _js_ok,
       {"ac_http": st_ac, "wa_status": _wa_st, "squares": _ui_ok, "wa_tip": _wa_tip_ok,
        "detail_keys": sorted(_r0.keys()), "tip_js": _js_ok})

# ===================== V49 复制题面 Markdown：题目背景在最前 =====================
# 以前 statement.md 把「## 题目背景」追加在文件末尾，复制出去背景跑到最下面
# （题面页却是第一块）；老数据现在也要能按规范顺序复制。
def _md_order_ok(md):
    a, b, c = md.find("## 题目背景"), md.find("## 题目描述"), md.find("## 输入格式")
    return 0 <= a < b < c


pid_md, _st_md = create_problem(admin, "md-order-XYZ")
admin.post("/problem/%d/edit" % pid_md, {
    "title": "md-order-XYZ", "background": "BG-LINE", "description": "DESC-LINE",
    "input_desc": "IN-LINE", "output_desc": "OUT-LINE", "data_range": "RANGE-LINE",
    "difficulty": "入门", "time_limit": "1000", "memory_limit": "256", "scoring": "average"})
_st_src, md_new, _ = admin.get("/problem/%d/src" % pid_md)
# 「提示」只有建题时能写（编辑页不带这个字段），单独建一道验证它不再被丢掉
_st_h, _hbody, _hh = admin.post("/create_problem", {
    "title": "md-hint-XYZ", "description": "D", "hint": "HINT-LINE",
    "difficulty": "入门", "time_limit": "1000", "memory_limit": "256", "scoring": "average"})
pid_hint = loc_id(_hh, r"/problem/(\d+)")
_st_h2, md_hint, _ = admin.get("/problem/%d/src" % pid_hint)
_new_ok = (_md_order_ok(md_new) and "BG-LINE" in md_new and "DESC-LINE" in md_new
           and "## 提示" in md_hint and "HINT-LINE" in md_hint)
# 再模拟一份「历史格式」的题面（背景写在文件末尾），复制接口要把它重排过来
_old_md = ("# 题目描述\nOLD-DESC\n\n## 输入格式\nOLD-IN\n\n## 输出格式\nOLD-OUT\n"
           "\n## 数据范围\nOLD-RANGE\n\n## 题目背景\nOLD-BG\n")
_md_path = os.path.join(ENV, "data", "problems", str(pid_md), "statement.md")
with open(_md_path, "w", encoding="utf-8") as _f:
    _f.write(_old_md)
_st_old, md_old, _ = admin.get("/problem/%d/src" % pid_md)
_old_ok = _md_order_ok(md_old) and "OLD-BG" in md_old and "OLD-DESC" in md_old
# 老格式仍要能正确解析到各段（页面展示不受影响）
_pg_st, _pg_body, _ = admin.get("/problem/%d" % pid_md)
_pg_ok = _pg_st == 200 and "OLD-DESC" in _pg_body and "OLD-BG" in _pg_body
record("V49", "copied statement Markdown puts 题目背景 first (old files reordered too)",
       _st_src == 200 and _new_ok and _old_ok and _pg_ok,
       {"new_ok": _new_ok, "old_ok": _old_ok, "render_ok": _pg_ok,
        "new_head": md_new[:60].replace("\n", "⏎")})

# ===================== V50 评测不再因 leftover 未定义而全语言 CE =====================
import shutil as _sh
_gpp = _sh.which("g++") or _sh.which("g++.exe")
_v50 = {"cpp_compiler": _gpp, "py_status": ac_row[0]["status"] if ac_row else None}
_v50_ok = bool(ac_row and ac_row[0]["status"] == "AC")
if _gpp:
    sid_cpp, st_cpp, _b, _h = submit(u1, P, "#include <cstdio>\nint main(){int a,b;scanf(\"%d%d\",&a,&b);printf(\"%d\",a+b);}\n")
    # submit() 固定用 python3；这里换语言需要单独发一次
    st_c, _b, h_c = u1.post("/submit", {"problem_id": str(P), "language": "cpp14",
                                        "code": "#include <cstdio>\nint main(){int a,b;scanf(\"%d%d\",&a,&b);printf(\"%d\",a+b);}\n"})
    sid_c = loc_id(h_c, r"/result/(\d+)")
    _deadline = time.time() + 120
    row_c = None
    while time.time() < _deadline:
        r_ = dbq("SELECT status,detail FROM submissions WHERE id=?", (sid_c,))
        if r_ and r_[0]["status"] not in ("PENDING",):
            row_c = r_[0]
            break
        time.sleep(0.5)
    _v50["cpp_status"] = row_c["status"] if row_c else "PENDING"
    _v50["cpp_detail"] = (row_c["detail"] or "")[:120] if row_c else ""
    _v50_ok = _v50_ok and bool(row_c and row_c["status"] == "AC")
else:
    _v50["cpp_status"] = "skip(no compiler)"
record("V50", "judging works for py/cpp (leftover NameError regression)",
       _v50_ok, _v50)

# ===================== V51 首页随机名言（后台可增删、支持署名） =====================
_qtxt = "V51-TEST-QUOTE-路漫漫其修远兮"
admin.post("/admin/quote_add", {"text": _qtxt, "author": "屈原"})
_home_st, home_body, _ = anon.get("/")
_quote_in = (_qtxt in home_body and "屈原" in home_body)
_qrows = dbq("SELECT id FROM quotes WHERE text=?", (_qtxt,))
_qid = _qrows[0]["id"] if _qrows else 0
admin.post("/admin/quote_del", {"qid": str(_qid)})
_, home_body2, _ = anon.get("/")
record("V51", "random quote on homepage, add/delete from admin, author shown",
       _home_st == 200 and _quote_in and bool(_qid) and _qtxt not in home_body2,
       {"in_home": _quote_in, "qid": _qid, "gone": _qtxt not in home_body2})

# ===================== V52 讨论置顶 / 撤销置顶，公告项已下线 =====================
u1.post("/discuss/new", {"board": "academic", "title": "V52-pin-target", "content": "pin me"})
_did = dbq("SELECT id FROM discussions WHERE title='V52-pin-target' ORDER BY id DESC LIMIT 1")
_did = _did[0]["id"] if _did else 0
_st_pin, _b, _ = admin.post("/discuss/%d/pin" % _did, {"on": "1"})
_pinned = dbq("SELECT pinned FROM discussions WHERE id=?", (_did,))[0]["pinned"]
_lst_body = anon.get("/discuss")[1]
_pos = _lst_body.find("V52-pin-target")
admin.post("/discuss/%d/pin" % _did, {"on": "0"})
_pinned2 = dbq("SELECT pinned FROM discussions WHERE id=?", (_did,))[0]["pinned"]
_home = anon.get("/")[1]
record("V52", "discussion pin/unpin (置顶 shown first), 公告 removed from home",
       _st_pin == 303 and _pinned == 1 and "置顶" in _lst_body and _pos >= 0
       and "站务公告" not in _home and _pinned2 == 0,
       {"pinned": _pinned, "unpinned": _pinned2, "home_notice": "站务公告" in _home})

# ===================== V53 普通用户建题默认隐藏，公开需工单审批 =====================
u2.post("/login", {"username": "neguser2", "password": "Passw0rd!x"})
_pid_hide, _st_hide = create_problem(u2, "V53-hidden-by-default")
_dom = dbq("SELECT domain FROM problems WHERE id=?", (_pid_hide,))[0]["domain"] if _pid_hide else "?"
_st_other = u1.get("/problem/%d" % _pid_hide)[0]
_st_own = u2.get("/problem/%d" % _pid_hide)[0]
_st_t, _b_t, _h_t = u2.post("/tickets/new", {"kind": "publish", "problem_id": str(_pid_hide),
                                             "title": "V53-publish", "content": "please publish"})
_tid_pub = loc_id(_h_t, r"/ticket/(\d+)")
admin.post("/ticket/%d/approve_publish" % _tid_pub, {})
_dom2 = dbq("SELECT domain FROM problems WHERE id=?", (_pid_hide,))[0]["domain"]
_st_other2 = u1.get("/problem/%d" % _pid_hide)[0]
record("V53", "user-created problem hidden by default, publish requires ticket approval",
       _dom == "hidden" and _st_other == 404 and _st_own == 200 and bool(_tid_pub)
       and _dom2 == "public" and _st_other2 == 200,
       {"domain": _dom, "other_before": _st_other, "own": _st_own, "tid": _tid_pub,
        "domain_after": _dom2, "other_after": _st_other2})

# ===================== V54 权限变更工单：一次多项、每天 1 个 =====================
admin.post("/admin/set_perms", {"uid": str(uid3)})          # 复位
admin.post("/admin/unmute_user", {"uid": str(uid3)})
_st_pm, _b_pm, _h_pm = u2.post("/tickets/new", {
    "kind": "perm", "perm_items": "problem:grant,contest:revoke",
    "title": "V54-multi-perm", "content": "want problem, drop contest"})
_tid_pm = loc_id(_h_pm, r"/ticket/(\d+)")
_items = dbq("SELECT perm_items FROM tickets WHERE id=?", (_tid_pm,))
_st_appr, _, _ = admin.post("/ticket/%d/approve_perm" % _tid_pm, {})
_prow = dbq("SELECT perm_problem,perm_contest FROM users WHERE uid=?", (uid3,))[0]
_st_again, _b_again, _h_again = u2.post("/tickets/new", {
    "kind": "perm", "perm_items": "rejudge:grant", "title": "V54-second", "content": "second today"})
_tid2 = loc_id(_h_again, r"/ticket/(\d+)")
record("V54", "perm ticket: multi items in one, max 1 per user per day",
       bool(_tid_pm) and _items and "problem" in (_items[0]["perm_items"] or "")
       and _prow["perm_problem"] == 1 and _prow["perm_contest"] == 0
       and _tid2 == 0 and "每天只能提交 1 个" in _b_again,
       {"tid": _tid_pm, "items": _items[0]["perm_items"] if _items else None,
        "perms": dict(_prow), "second_tid": _tid2,
        "second_msg": "每天只能提交 1 个" in _b_again})

# ===================== V55 按 UID / UID 区间封禁（防脚本） =====================
_next_uid = dbq("SELECT MAX(uid) AS m FROM users")[0]["m"] + 1
_st_ub, _b_ub, _ = admin.post("/admin/uid_ban", {"spec": str(_next_uid), "reason": "V55 script"})
_c_script = Client()
_st_rb, _b_rb, _h_rb = _c_script.post("/register", {"username": "v55script", "password": "Passw0rd!x"})
_row_b = dbq("SELECT uid,is_banned FROM users WHERE username='v55script'")
_banned_ok = bool(_row_b and _row_b[0]["is_banned"] == 1 and _row_b[0]["uid"] == _next_uid)
_bid = dbq("SELECT id FROM uid_bans ORDER BY id DESC LIMIT 1")
admin.post("/admin/uid_unban", {"id": str(_bid[0]["id"] if _bid else 0)})
_st_rb2, _b_rb2, _h_rb2 = _c_script.post("/register", {"username": "v55after", "password": "Passw0rd!x"})
_after_ok = dbq("SELECT COUNT(*) AS n FROM users WHERE username='v55after' AND is_banned=0")[0]["n"] == 1
record("V55", "ban by UID range blocks scripted registration, unban restores it",
       _st_ub == 303 and _banned_ok and _after_ok,
       {"spec": _next_uid, "reg_http": _st_rb, "banned_row": [dict(r) for r in _row_b],
        "after_unban": _after_ok})

# ===================== V56 内网 IP 单独标注 =====================
dbx("UPDATE users SET last_ip=?,last_ip_lan=1 WHERE uid=?", ("192.168.31.7", uid2))
dbx("UPDATE users SET last_ip=?,last_ip_lan=0 WHERE uid=?", ("203.0.113.77", uid3))
_um = admin.get("/manage?tab=users")[1]
_ipm = admin.get("/manage?tab=security")[1]
record("V56", "private (LAN) login IP is labelled in user management / security",
       "192.168.31.7" in _um and "内网" in _um and "192.168.31.7" in _ipm,
       {"in_users": "192.168.31.7" in _um, "badge": "内网" in _um,
        "lan_flag": dbq("SELECT last_ip_lan FROM users WHERE uid=?", (uid2,))[0]["last_ip_lan"],
        "wan_flag": dbq("SELECT last_ip_lan FROM users WHERE uid=?", (uid3,))[0]["last_ip_lan"]})

# ===================== V57 被封 IP：仅首页/登录，管理员豁免 =====================
_evil_ip = "203.0.113.99"
admin.post("/admin/set_perms", {"uid": str(uid2)})   # 确保 u1 没有任何管理权限
admin.post("/admin/ip_ban", {"ip": _evil_ip, "reason": "V57"})
_ipc = Client()
_ipc.headers["X-Real-IP"] = _evil_ip
_st_home_b, _hb, _ = _ipc.get("/")
_st_prob_b, _pb, _ = _ipc.get("/problems")
_st_reg_g, _rb, _ = _ipc.get("/register")
_st_reg_p, _rp, _ = _ipc.post("/register", {"username": "v57reg", "password": "Passw0rd!x"})
_st_login_b, _lb, _ = _ipc.get("/login")
_u1b = Client(); _u1b.cookie = u1.cookie; _u1b.headers["X-Real-IP"] = _evil_ip
_st_u1_b, _u1b_body, _ = _u1b.get("/problems")
_admb = Client(); _admb.cookie = admin.cookie; _admb.headers["X-Real-IP"] = _evil_ip
_st_adm_b, _adm_body, _ = _admb.get("/problems")
admin.post("/admin/ip_unban", {"ip": _evil_ip})
_st_free, _fb, _ = _ipc.get("/problems")
record("V57", "banned IP: homepage+login only, no register; admins exempt",
       _st_home_b == 200 and _st_login_b == 200 and _st_prob_b == 403
       and _st_reg_g == 403 and _st_reg_p == 403 and _st_u1_b == 403
       and _st_adm_b == 200 and _st_free == 200,
       {"home": _st_home_b, "login": _st_login_b, "problems": _st_prob_b,
        "reg_get": _st_reg_g, "reg_post": _st_reg_p, "user": _st_u1_b,
        "admin": _st_adm_b, "after_unban": _st_free})

# ===================== V58 高级管理：删号 / 安全页 / 重测 / 导入 =====================
admin.post("/admin/set_perms", {"uid": str(uid3), "p_ticket": "1", "p_problem": "1", "p_user": "1"})
_norm_users = u2.get("/manage?tab=users")[1]
_norm_sec = u2.get("/manage?tab=security")[1]
_norm_judge = u2.get("/manage?tab=judge")[1]
admin.post("/admin/set_perms", {"uid": str(uid3), "p_ticket": "1", "p_problem": "1", "p_user": "1",
                                "p_backup": "1", "is_senior": "1"})
_sen_row = dbq("SELECT is_senior FROM users WHERE uid=?", (uid3,))[0]["is_senior"]
_sen_users = u2.get("/manage?tab=users")[1]
_sen_sec = u2.get("/manage?tab=security")[1]
_sen_imp = u2.get("/manage?tab=import")[1]
_sen_judge = u2.get("/manage?tab=judge")[1]
admin.post("/admin/set_perms", {"uid": str(uid3), "p_ticket": "1"})
_after_sec = u2.get("/manage?tab=security")[1]
record("V58", "senior admin: bulk delete, IP/ban page, rejudge via submit perm, import with backup",
       _sen_row == 1 and "高级管理" in _sen_users and 'value="delete"' in _sen_users
       and 'value="delete"' not in _norm_users and "登录 IP" not in _norm_sec
       and "登录 IP" in _sen_sec and "数据导入" in _sen_imp
       and "重测队列" in _sen_judge and "重测队列" not in _norm_judge
       and "登录 IP" not in _after_sec,
       {"senior": _sen_row, "norm_has_delete": 'value="delete"' in _norm_users,
        "sen_has_delete": 'value="delete"' in _sen_users,
        "norm_sec": "登录 IP" in _norm_sec, "sen_sec": "登录 IP" in _sen_sec,
        "sen_import": "数据导入" in _sen_imp, "sen_rejudge": "重测队列" in _sen_judge,
        "norm_rejudge": "重测队列" in _norm_judge})
admin.post("/admin/set_perms", {"uid": str(uid3)})

# ===================== V59 数据前移：编号压缩 + 计数器对齐 + 引用同步 =====================
_ids0 = [r["id"] for r in dbq("SELECT id FROM problems ORDER BY id")]
admin.post("/admin/delete_problem", {"pid": str(HP)})       # 人为制造空号
_ids1 = [r["id"] for r in dbq("SELECT id FROM problems ORDER BY id")]
_c1 = _ids1[0] if _ids1 else 0
_c2 = _ids1[1] if len(_ids1) > 1 else _c1
dbx("INSERT INTO contests (owner_uid,title,start_time,end_time,problem_ids) VALUES (?,?,?,?,?)",
    (uid1, "V59-shift-contest", "2020-01-01 00:00:00", "2099-12-31 23:59:59", "%d,%d" % (_c1, _c2)))
_st_sh, _b_sh, _ = admin.post("/admin/shift_ids", {"kinds": ["problems"], "confirm": "1"})
_ids2 = [r["id"] for r in dbq("SELECT id FROM problems ORDER BY id")]
_contig = _ids2 == list(range(1, len(_ids2) + 1))
_seq = dbq("SELECT seq FROM sqlite_sequence WHERE name='problems'")
_seq_ok = bool(_seq and _seq[0]["seq"] == len(_ids2))
_orph_tc = dbq("SELECT COUNT(*) AS n FROM testcases WHERE problem_id NOT IN (SELECT id FROM problems)")[0]["n"]
_orph_sub = dbq("SELECT COUNT(*) AS n FROM submissions WHERE problem_id NOT IN (SELECT id FROM problems)")[0]["n"]
_ct = dbq("SELECT problem_ids FROM contests WHERE title='V59-shift-contest'")
_ct_ok = bool(_ct and _ct[0]["problem_ids"] == "1,2")
_dir_ok = all(os.path.isdir(os.path.join(ENV, "data", "problems", str(i))) for i in _ids2)
_page_ok = admin.get("/problem/%d" % _ids2[0])[0] == 200 if _ids2 else False
record("V59", "data shift compacts IDs, syncs refs/dirs and resets AUTOINCREMENT",
       _st_sh == 303 and _contig and _seq_ok and _orph_tc == 0 and _orph_sub == 0
       and _ct_ok and _dir_ok and _page_ok,
       {"before": _ids1, "after": _ids2, "seq": _seq[0]["seq"] if _seq else None,
        "contig": _contig, "orphan_tc": _orph_tc, "orphan_sub": _orph_sub,
        "contest_ids": _ct[0]["problem_ids"] if _ct else None, "dirs": _dir_ok,
        "msg": _b_sh[:0] if isinstance(_b_sh, str) else ""})

# ===================== V60 直接用服务器上已有的快照导入（不必本地上传） =====================
_st_s3, _b_s3, _h_s3 = admin.post("/admin/snapshot", {})
_s3_loc = (_h_s3 or {}).get("Location", "")
_s3_job = (urllib.parse.parse_qs(urllib.parse.urlparse(_s3_loc).query).get("job", [""])[0]
           if "job=" in _s3_loc else "")
_s3_info, _s3_state = {}, ""
_deadline = time.time() + 180
while _s3_job and time.time() < _deadline:
    _st, _bd, _ = admin.get("/admin/snapshot_status?job=" + urllib.parse.quote(_s3_job))
    try:
        _s3_info = json.loads(_bd)
    except ValueError:
        _s3_info = {"state": "error", "text": _bd[:120]}
    _s3_state = _s3_info.get("state", "")
    if _s3_state in ("done", "error"):
        break
    time.sleep(0.4)
_s3_name = _s3_info.get("filename", "") or snap_name
_s3_path = os.path.join(ENV, "run", "snapshots", _s3_name) if _s3_name else ""
_imp_tab = admin.get("/manage?tab=import")[1]
_card_ok = ("用服务器上的快照导入" in _imp_tab and 'name="server_name"' in _imp_tab
            and bool(_s3_name) and _s3_name in _imp_tab and "更新服务" in _imp_tab)
_st_bad, _bd_bad, _ = admin.post("/admin/import_data",
                                 {"server_name": "hywoj_data_1999-01-01.zip",
                                  "confirm": "覆盖导入"})
_bad_ok = _st_bad == 400 and "找不到" in _bd_bad
_st_go, _bd_go, _h_go = admin.post("/admin/import_data",
                                   {"server_name": _s3_name, "confirm": "覆盖导入"})
_go_loc = (_h_go or {}).get("Location", "")
_imp_job = (urllib.parse.parse_qs(urllib.parse.urlparse(_go_loc).query).get("job", [""])[0]
            if "job=" in _go_loc else "")
_imp_state, _imp_text = "", ""
_deadline = time.time() + 300
while _imp_job and time.time() < _deadline:
    _st, _bd, _ = admin.get("/admin/import_status?job=" + urllib.parse.quote(_imp_job))
    try:
        _ij = json.loads(_bd)
    except ValueError:
        _ij = {"state": "error", "text": _bd[:120]}
    _imp_state, _imp_text = _ij.get("state", ""), _ij.get("text", "")
    if _imp_state in ("done", "error"):
        break
    time.sleep(0.5)
_src_kept = bool(_s3_path) and os.path.isfile(_s3_path)   # 源快照不能被导入流程删掉
_users_ok = dbq("SELECT COUNT(*) AS n FROM users")[0]["n"] >= 3
_st_after, _bd_after, _ = admin.get("/problems")
record("V60", "import directly from a snapshot stored on the server (no local upload)",
       _st_go == 303 and _imp_state == "done" and _card_ok and _bad_ok
       and _src_kept and _users_ok and _st_after == 200,
       {"snapshot": _s3_name, "state": _imp_state, "text": _imp_text[:160],
        "card": _card_ok, "bad": _st_bad, "src_kept": _src_kept,
        "users": dbq("SELECT COUNT(*) AS n FROM users")[0]["n"],
        "problems_page": _st_after})

# ===================== V61 更新服务：从仓库拉取并与服务器代码合并 + 重启 =====================
_up_tab = admin.get("/manage?tab=import")[1]
_up_ui_ok = ("更新服务" in _up_tab and 'action="/admin/update_service"' in _up_tab
             and 'action="/admin/restart_service"' in _up_tab)
_st_up_anon, _, _ = anon.post("/admin/update_service", {"confirm": "更新服务"})
_st_up_u1, _, _ = u1.post("/admin/update_service", {"confirm": "更新服务"})
_st_up_bad, _bd_up_bad, _ = admin.post("/admin/update_service", {"confirm": "错误口令"})
_bad_ok = _st_up_bad == 400 and "更新服务" in _bd_up_bad
_up_state, _up_text, _up_new_file = "", "", False
_old_head = _new_head = ""
if _GIT_READY[0]:
    # 在假上游仓库上再压一个提交（模拟 GitHub 上出现了新代码）
    _work = os.path.join(ROOT, "run", "verify_upstream_work_%d" % int(time.time()))
    _rc, _o, _e = _gitrun(ROOT, "clone", "-q", _UPSTREAM, _work)
    if _rc == 0:
        with open(os.path.join(_work, "UPSTREAM_TEST.md"), "w", encoding="utf-8") as f:
            f.write("V61 upstream change\n")
        _gitrun(_work, "add", "-A")
        _gitrun(_work, "-c", "user.name=verify", "-c", "user.email=v@example.com",
                "commit", "-m", "V61 upstream change")
        _gitrun(_work, "push", "-q", "origin", "main")
    _rc, _old_head, _e = _gitrun(ENV, "rev-parse", "--short", "HEAD")
    _st_up, _bd_up, _h_up = admin.post("/admin/update_service", {"confirm": "更新服务"})
    _up_loc = (_h_up or {}).get("Location", "")
    _up_job = (urllib.parse.parse_qs(urllib.parse.urlparse(_up_loc).query).get("upjob", [""])[0]
               if "upjob=" in _up_loc else "")
    _deadline = time.time() + 240
    while _up_job and time.time() < _deadline:
        _st, _bd, _ = admin.get("/admin/update_status?job=" + urllib.parse.quote(_up_job))
        try:
            _uj = json.loads(_bd)
        except ValueError:
            _uj = {"state": "error", "text": _bd[:120]}
        _up_state, _up_text = _uj.get("state", ""), _uj.get("text", "")
        if _up_state in ("done", "error"):
            break
        time.sleep(0.6)
    _up_new_file = os.path.isfile(os.path.join(ENV, "UPSTREAM_TEST.md"))
    _rc, _new_head, _e = _gitrun(ENV, "rev-parse", "--short", "HEAD")
_st_rs_bad, _, _ = admin.post("/admin/restart_service", {"confirm": "nope"})
_st_rs, _bd_rs, _ = admin.post("/admin/restart_service", {"confirm": "重启服务"})
# 重启会先等在跑的评测结束（最多 90 秒），所以这里轮询而不是固定 sleep
_rs_file = os.path.join(ENV, "run", "restart_ok.txt")
_restart_ok = False
_rs_deadline = time.time() + 70
while time.time() < _rs_deadline:
    if os.path.isfile(_rs_file) and os.path.getsize(_rs_file) > 0:
        _restart_ok = True
        break
    time.sleep(1.0)
record("V61", "service update pulls from repo, merges, and can restart the service",
       _up_ui_ok and _st_up_anon == 403 and _st_up_u1 == 403 and _bad_ok
       and (_up_state == "done" and _up_new_file and _new_head and _new_head != _old_head
            if _GIT_READY[0] else True)
       and _st_rs_bad == 400 and _st_rs == 200 and _restart_ok,
       {"git": bool(_GIT), "git_ready": _GIT_READY[0], "old": _old_head, "new": _new_head,
        "state": _up_state, "text": _up_text[:160], "new_file": _up_new_file,
        "ui": _up_ui_ok, "perm": (_st_up_anon, _st_up_u1), "restart": _st_rs})

# ===================== V62 UID 区间三种操作：封禁 / 解封 / 彻底删除 =====================
_c62a, _c62b = Client(), Client()
_c62a.post("/register", {"username": "v62alpha", "password": "Passw0rd!x"})
_c62b.post("/register", {"username": "v62beta", "password": "Passw0rd!x"})
_r62 = dbq("SELECT uid FROM users WHERE username IN ('v62alpha','v62beta') ORDER BY uid")
_u62a = _r62[0]["uid"] if len(_r62) == 2 else 0
_u62b = _r62[1]["uid"] if len(_r62) == 2 else 0
_spec62 = "%d-%d" % (_u62a, _u62b)
_st_v62b, _, _ = admin.post("/admin/uid_bulk", {"op": "ban", "spec": _spec62, "reason": "V62"})
_ban62 = dbq("SELECT is_banned FROM users WHERE uid BETWEEN ? AND ?", (_u62a, _u62b))
_ban62_ok = len(_ban62) == 2 and all(r["is_banned"] == 1 for r in _ban62)
_rule62 = dbq("SELECT COUNT(*) AS n FROM uid_bans WHERE start_uid<=? AND end_uid>=?",
              (_u62b, _u62a))[0]["n"]
_st_v62u, _, _ = admin.post("/admin/uid_bulk", {"op": "unban", "spec": _spec62})
_un62 = dbq("SELECT is_banned FROM users WHERE uid BETWEEN ? AND ?", (_u62a, _u62b))
_un62_ok = len(_un62) == 2 and all(r["is_banned"] == 0 for r in _un62)
_rule62_after = dbq("SELECT COUNT(*) AS n FROM uid_bans WHERE start_uid<=? AND end_uid>=?",
                    (_u62b, _u62a))[0]["n"]
# 删除：没有口令必须拒绝；带「删除」才执行
_st_v62d0, _b_v62d0, _ = admin.post("/admin/uid_bulk", {"op": "delete", "spec": _spec62})
_n62_still = dbq("SELECT COUNT(*) AS n FROM users WHERE uid BETWEEN ? AND ?", (_u62a, _u62b))[0]["n"]
_st_v62d, _b_v62d, _ = admin.post("/admin/uid_bulk",
                                 {"op": "delete", "spec": _spec62, "confirm": "删除"})
_n62_gone = dbq("SELECT COUNT(*) AS n FROM users WHERE uid BETWEEN ? AND ?", (_u62a, _u62b))[0]["n"]
# 区间含 UID 1 时必须跳过超管
admin.post("/admin/uid_bulk", {"op": "ban", "spec": "1-2"})
_super62 = dbq("SELECT is_banned FROM users WHERE uid=1")[0]["is_banned"]
admin.post("/admin/uid_bulk", {"op": "unban", "spec": "1-2"})
record("V62", "UID range supports ban / unban / purge (confirm word + UID 1 guard)",
       _ban62_ok and _rule62 >= 1 and _un62_ok and _rule62_after == 0
       and _n62_still == 2 and _n62_gone == 0 and not _super62,
       {"spec": _spec62, "ban_http": _st_v62b, "banned": _ban62_ok, "rule": _rule62,
        "unban_http": _st_v62u, "unbanned": _un62_ok, "rule_after": _rule62_after,
        "no_confirm_left": _n62_still, "deleted_left": _n62_gone,
        "super_banned": _super62, "msg": _b_v62d[:120]})

# ===================== V63 题单创建者上色 + 标签横向滚动 =====================
_u2_name = dbq("SELECT username FROM users WHERE uid=?", (uid2,))[0]["username"]
dbx("INSERT INTO problem_lists (owner_uid,owner_name,title,description,domain) VALUES (?,?,?,?,?)",
    (uid2, _u2_name, "V63-list", "d", "public"))
_lid63 = dbq("SELECT id FROM problem_lists WHERE title='V63-list' ORDER BY id DESC LIMIT 1")[0]["id"]
dbx("INSERT INTO problem_list_items (list_id,problem_id,sort_order) VALUES (?,?,?)",
    (_lid63, P, 0))
dbx("UPDATE problems SET tags=? WHERE id=?", ("动态规划 图论", P))
_st_l63, _b_l63, _ = admin.get("/list/%d" % _lid63)
_st_p63, _b_p63, _ = admin.get("/problems")
_color63 = 'class="uname level-' in _b_l63
_scroll63 = 'class="tag-scroll"' in _b_p63
record("V63", "list owner name coloured by level/rating; problem tags scroll instead of wrap",
       _st_l63 == 200 and _st_p63 == 200 and _color63 and _scroll63,
       {"list_http": _st_l63, "color": _color63, "scroll": _scroll63,
        "owner_hint": "uname level-" in _b_l63})


def edit_problem(c, pid, **extra):
    """按题面编辑表单提交（只改传入字段，样例与数据不动）。"""
    f = {"title": "edit-title", "difficulty": "入门", "time_limit": "1000",
         "memory_limit": "256", "description": "d", "input_desc": "",
         "output_desc": "", "data_range": "", "background": ""}
    f.update({k: str(v) for k, v in extra.items()})
    return c.post("/problem/%d/edit" % pid, f)


# ===================== V64 管理链：只允许「高」管「低」 =====================
_v64 = {}
for _n in ("v64senior", "v64two", "v64one", "v64four"):
    _c = Client()
    _c.post("/register", {"username": _n, "password": "Passw0rd!x"})
    _v64[_n] = _c
_r64 = {r["username"]: r["uid"] for r in
        dbq("SELECT uid,username FROM users WHERE username LIKE 'v64%'")}
_s64 = _r64.get("v64senior", 0)     # (3,1) 高级管理
_t64 = _r64.get("v64two", 0)        # (4,0) 普通管理但管理项更多
_o64 = _r64.get("v64one", 0)        # (3,0) 与 v64senior 同数量但不是高级管理
_f64 = _r64.get("v64four", 0)       # (4,0) 与 v64two 完全同级
# 排位注意：管理项数量是八项 PERMISSIONS 的总数，且 has_perm("rejudge") 对
# 「高级管理 + 任一提交类权限」会额外放行，所以高级管理实际会多算一项：
#   v64senior (3,1)：problem+ticket（+senior 带来的 rejudge） = 3 项
#   v64two    (4,0)：problem+ticket+discuss+solution
#   v64one    (3,0)：problem+ticket+discuss（数量与 senior 相同）
#   v64four   (4,0)：与 v64two 完全同级
admin.post("/admin/set_perms", {"uid": str(_s64), "p_problem": "1", "p_ticket": "1",
                                "is_senior": "1"})
admin.post("/admin/set_perms", {"uid": str(_t64), "p_problem": "1", "p_ticket": "1",
                                "p_discuss": "1", "p_solution": "1"})
admin.post("/admin/set_perms", {"uid": str(_o64), "p_problem": "1", "p_ticket": "1",
                                "p_discuss": "1"})
admin.post("/admin/set_perms", {"uid": str(_f64), "p_problem": "1", "p_ticket": "1",
                                "p_discuss": "1", "p_solution": "1"})
_c64s, _c64t = _v64["v64senior"], _v64["v64two"]
_c64o, _c64f = _v64["v64one"], _v64["v64four"]


def _ban64(uid):
    return dbq("SELECT is_banned FROM users WHERE uid=?", (uid,))[0]["is_banned"]


# a) 低一级的高管（3 项）不能管高一级的普通管理（4 项）
_c64s.post("/admin/ban_user", {"uid": str(_t64)})
_a64 = _ban64(_t64) == 0
# b) 管理项相同（3=3）时，高级管理可以管非高级管理
_c64s.post("/admin/ban_user", {"uid": str(_o64)})
_b64 = _ban64(_o64) == 1
admin.post("/admin/unban_user", {"uid": str(_o64)})
# c) 管理项更多的普通管理可以管管理项更少的高级管理
_c64t.post("/admin/ban_user", {"uid": str(_s64)})
_c64ok = _ban64(_s64) == 1
admin.post("/admin/unban_user", {"uid": str(_s64)})
# d) 完全同级（4=4，都不是高级管理）不能互相改权限
_st64d, _b64d, _ = _c64t.post("/admin/set_perms", {"uid": str(_f64), "p_problem": "0"})
_f64_perms = dbq("SELECT perm_problem,perm_ticket,perm_discuss,perm_solution FROM users "
                 "WHERE uid=?", (_f64,))[0]
_d64 = (dict(_f64_perms) == {"perm_problem": 1, "perm_ticket": 1,
                            "perm_discuss": 1, "perm_solution": 1})
# e) 核心层兜底：直接调用也会被拦住
_db64 = dbq("SELECT perm_problem FROM users WHERE uid=?", (_f64,))[0]["perm_problem"]
record("V64", "management chain: only strictly higher rank can manage / share perms",
       _a64 and _b64 and _c64ok and _d64 and _db64 == 1,
       {"senior_rank": [3, 1], "two_rank": [4, 0], "deny_lower": _a64,
        "tiebreak_senior": _b64, "higher_count_wins": _c64ok,
        "equal_denied": _d64, "msg": _b64d[:100]})
# 上面被封过的账号（b/c）已被 ban_user 踢下线（核心层删除 sessions），
# 解封后必须重新登录，否则后面的用例会以未登录身份发请求。
for _n in ("v64senior", "v64two", "v64one", "v64four"):
    _v64[_n].post("/login", {"username": _n, "password": "Passw0rd!x"})

# ===================== V65 题目锁定：低级别管理员不可改、出题人可改 =====================
# 超管锁定自己创建的 P，v64one（题目管理，级别低）必须被挡住
edit_problem(admin, P, lock_form=1, locked=1, title="locked-p")
_st65a, _b65a, _ = _c64o.get("/problem/%d/edit" % P)
_st65b, _b65b, _ = edit_problem(_c64o, P, title="hacked-by-low-admin")
_p65_locked = dbq("SELECT locked,locked_by FROM problems WHERE id=?", (P,))[0]
# 超管解锁后，低级别管理员恢复可编辑
edit_problem(admin, P, lock_form=1, title="unlocked-p")
_st65c, _b65c, _ = _c64o.get("/problem/%d/edit" % P)
# 出题人本人不受锁定影响（可以改，也可以解锁）
_pid65, _ = create_problem(_c64o, "v65-owner-problem", domain="hidden")
edit_problem(admin, _pid65, lock_form=1, locked=1, title="v65-locked-owner")
_st65d, _b65d, _ = _c64o.get("/problem/%d/edit" % _pid65)
_st65e, _b65e, _ = edit_problem(_c64o, _pid65, title="v65-owner-edited", unlock=1)
_p65_owner = dbq("SELECT locked,title FROM problems WHERE id=?", (_pid65,))[0]
record("V65", "locked problem: lower admin blocked, owner & higher admin can edit/unlock",
       _st65a == 403 and "锁定" in _b65a and _p65_locked["locked"] == 1
       and _st65c == 200 and _st65d == 200 and _st65e == 303
       and _p65_owner["locked"] == 0 and _p65_owner["title"] == "v65-owner-edited",
       {"low_get_http": _st65a, "low_post_http": _st65b, "after_unlock": _st65c,
        "owner_get": _st65d, "owner_edit": _st65e,
        "owner_state": dict(_p65_owner)})

# ===================== V66 用户自建题：不进主题库，仅链接可凭 URL 访问 =====================
# 用「没有任何管理权限」的普通用户，避免题管建题本来就可以直接公开
_c66 = Client()
_c66.post("/register", {"username": "v66user", "password": "Passw0rd!x"})
_r66 = dbq("SELECT uid FROM users WHERE username='v66user'")
_u66 = _r66[0]["uid"] if _r66 else 0
_pid66_link, _ = create_problem(_c66, "v66-link-problem", domain="link")
_pid66_pub, _ = create_problem(_c66, "v66-self-public", domain="public")
_dom66_link = dbq("SELECT domain FROM problems WHERE id=?", (_pid66_link,))[0]["domain"]
_dom66_pub = dbq("SELECT domain FROM problems WHERE id=?", (_pid66_pub,))[0]["domain"]
_st66_a, _b66_a, _ = anon.get("/problem/%d" % _pid66_link)
_st66_l, _b66_l, _ = anon.get("/problems")
_st66_h, _b66_h, _ = anon.get("/problem/%d" % _pid66_pub)
_in66 = ("v66-link-problem" in _b66_l)
# 题管把「仅链接」提到主题库后，列表里才出现
admin.post("/admin/set_domain", {"kind": "problem", "id": str(_pid66_link), "domain": "public"})
_st66_l2, _b66_l2, _ = anon.get("/problems")
_in66_after = ("v66-link-problem" in _b66_l2)
record("V66", "user-created problem: only-link is URL-accessible but never listed; self-'public' downgraded to hidden",
       _dom66_link == "link" and _dom66_pub == "hidden" and _st66_a == 200
       and not _in66 and _st66_h == 404 and _in66_after,
       {"link_domain": _dom66_link, "self_public_domain": _dom66_pub,
        "url_http": _st66_a, "listed_before": _in66, "hidden_http": _st66_h,
        "listed_after_admin": _in66_after})

# ===================== V67 出题人可改 + 申请进入主题库工单 =====================
_st67, _b67, _ = edit_problem(admin, _pid66_pub, owner="v64four")
_own67 = dbq("SELECT owner_uid FROM problems WHERE id=?", (_pid66_pub,))[0]["owner_uid"]
# 低级别题管不能把出题人改成超管（也不能改自己的题给别人）
_st67b, _b67b, _ = edit_problem(_c64o, _pid66_link, owner="auditadmin")
_own67b = dbq("SELECT owner_uid FROM problems WHERE id=?", (_pid66_link,))[0]["owner_uid"]
_st67e, _b67e, _ = edit_problem(_c64o, _pid66_link, owner="v66user")
_st67t, _b67t, _h67t = _c64f.post("/tickets/new",
                                 {"kind": "publish", "title": "申请进入主题库",
                                  "content": "题目已完善", "problem_id": str(_pid66_pub)})
_tid67 = loc_id(_h67t, r"/ticket/(\d+)")
_st67a, _b67a, _ = admin.post("/ticket/%d/approve_publish" % _tid67, {})
_dom67 = dbq("SELECT domain FROM problems WHERE id=?", (_pid66_pub,))[0]["domain"]
record("V67", "problem author is reassignable by problem admin (chain-checked); publish ticket moves it into library",
       _own67 == _f64 and _own67b == _u66 and _st67e == 303 and _dom67 == "public",
       {"new_owner": _own67, "denied_escalation_owner": _own67b,
        "ticket": _tid67, "domain_after_approve": _dom67, "msg": _b67[:80]})

# ===================== V68 专栏：公开但不推荐 = 仅链接 =====================
_aid68 = 0
_st68, _b68, _h68 = admin.post("/articles/new",
                               {"category": "personal", "title": "v68-link-article",
                                "content": "正文内容", "domain": "link", "problem_id": "0"})
_aid68 = loc_id(_h68, r"/article/(\d+)")
_st68a, _b68a, _ = anon.get("/article/%d" % _aid68)
_st68l, _b68l, _ = anon.get("/articles")
record("V68", "article can be public-but-unlisted: reachable by URL, absent from column list",
       _aid68 > 0 and _st68a == 200 and "v68-link-article" not in _b68l,
       {"aid": _aid68, "article_http": _st68a, "listed": "v68-link-article" in _b68l})


# ===================== V69 全站注册开关：超管与高级管理可关闭 =====================
_c69 = Client()
_c69.post("/register", {"username": "v69senior", "password": "Passw0rd!x"})
_u69 = dbq("SELECT uid FROM users WHERE username='v69senior'")[0]["uid"]
_c69n = Client()
_c69n.post("/register", {"username": "v69normaladmin", "password": "Passw0rd!x"})
_u69n = dbq("SELECT uid FROM users WHERE username='v69normaladmin'")[0]["uid"]
admin.post("/admin/set_senior", {"uid": str(_u69), "on": "1"})
admin.post("/admin/set_perms", {"uid": str(_u69n), "p_problem": "1"})
_st69_manage, _b69_manage, _ = _c69.get("/manage?tab=sitecfg")
_st69_close, _, _ = admin.post("/admin/toggle_register", {"on": "0"})
_st69_reg_get, _b69_reg_get, _ = anon.get("/register")
_st69_login, _b69_login, _ = anon.get("/login")
_st69_home, _b69_home, _ = anon.get("/")
_c69new = Client()
_st69_reg_post, _b69_reg_post, _ = _c69new.post(
    "/register", {"username": "v69blocked", "password": "Passw0rd!x"})
_n69_blocked = dbq("SELECT COUNT(*) AS n FROM users WHERE username='v69blocked'")[0]["n"]
_st69_norm, _, _ = _c69n.post("/admin/toggle_register", {"on": "1"})
_st69_senior, _, _ = _c69.post("/admin/toggle_register", {"on": "1"})
_c69ok = Client()
_st69_reg_ok, _, _ = _c69ok.post(
    "/register", {"username": "v69allowed", "password": "Passw0rd!x"})
_n69_ok = dbq("SELECT COUNT(*) AS n FROM users WHERE username='v69allowed'")[0]["n"]
_st69_reg_open, _b69_reg_open, _ = anon.get("/register")
record("V69", "registration can be disabled by super/senior admin and re-enabled; entries hidden",
       _st69_manage == 200 and "注册开关" in _b69_manage
       and _st69_close == 303
       and _st69_reg_get == 403 and 'action="/register"' not in _b69_reg_get
       and 'href="/register"' not in _b69_login and 'href="/register"' not in _b69_home
       and _st69_reg_post == 403 and _n69_blocked == 0
       and _st69_norm == 403
       and _st69_senior == 303 and _st69_reg_ok == 303 and _n69_ok == 1
       and _st69_reg_open == 200 and 'action="/register"' in _b69_reg_open,
       {"senior_manage": _st69_manage, "close": _st69_close,
        "closed_get": _st69_reg_get, "closed_post": _st69_reg_post,
        "blocked_created": _n69_blocked, "normal_admin": _st69_norm,
        "senior_reopen": _st69_senior, "open_post": _st69_reg_ok,
        "allowed_created": _n69_ok, "open_get": _st69_reg_open})

# ===================== V70 长文章预览：截断处浮出「查看完整文章」 =====================
_c70_long = "这是用于测试文章预览截断的长段落。" * 30
_st70, _b70, _h70 = admin.post("/articles/new", {
    "category": "personal", "title": "v70-long-article", "content": _c70_long,
    "domain": "public", "problem_id": "0"})
_aid70 = loc_id(_h70, r"/article/(\d+)")
_st70s, _b70s, _h70s = admin.post("/articles/new", {
    "category": "personal", "title": "v70-short-article", "content": "短文章内容",
    "domain": "public", "problem_id": "0"})
_aid70s = loc_id(_h70s, r"/article/(\d+)")
_st70_list, _b70_list, _ = admin.get("/articles?uid=1")
_st70_full, _b70_full, _ = anon.get("/article/%d" % _aid70)
_more_btn = re.search(
    r'<a class="article-more" href="/article/%d"><span class="article-more-arrow"[^>]*>↓</span>'
    r'<span>查看完整文章</span></a>' % _aid70, _b70_list)
record("V70", "long article preview fades at cut and floats a 'view full article' button",
       _st70 == 303 and _aid70 > 0 and _st70s == 303 and _aid70s > 0
       and _st70_list == 200 and bool(_more_btn)
       and _b70_list.count('class="article-more"') == 1
       and "v70-long-article" in _b70_list and "v70-short-article" in _b70_list
       and _st70_full == 200 and _c70_long in _b70_full,
       {"create": _st70, "aid": _aid70, "short": _aid70s,
        "list_http": _st70_list, "more_button": bool(_more_btn),
        "more_count": _b70_list.count('class="article-more"'),
        "full_http": _st70_full})

# ===================== V71 子工单：关联、状态与关单留言同步 =====================
# 后面的数据导入/前移等用例可能让早期会话失效，这里显式重新登录两个普通用户
u1.post("/login", {"username": "neguser1", "password": "Passw0rd!x"})
u2.post("/login", {"username": "neguser2", "password": "Passw0rd!x"})
_st71p, _b71p, _h71p = u1.post("/tickets/new", {
    "kind": "consult", "title": "v71-parent-ticket", "content": "parent body",
    "problem_id": "0", "contest_id": "0"})
_ptid = loc_id(_h71p, r"/ticket/(\d+)")
_st71c, _b71c, _h71c = u2.post("/tickets/new", {
    "kind": "consult", "title": "v71-child-ticket", "content": "child body",
    "problem_id": "0", "contest_id": "0"})
_ctid = loc_id(_h71c, r"/ticket/(\d+)")
# 普通用户不能把别人的工单挂到自己工单下
_st71_cross, _b71_cross, _ = u1.post("/ticket/%d/link_child" % _ptid, {"child_id": str(_ctid)})
# 管理员关联：子工单记录母工单号，双方作者都收到提醒
_st71_link, _b71_link, _ = admin.post("/ticket/%d/link_child" % _ptid,
                                      {"child_id": str(_ctid)})
_row71c = dbq("SELECT parent_id,status FROM tickets WHERE id=?", (_ctid,))[0]
_n71_parent = dbq("SELECT COUNT(*) AS n FROM notifications WHERE uid=? AND title LIKE '%关联%'",
                  (uid2,))[0]["n"]
_n71_child = dbq("SELECT COUNT(*) AS n FROM notifications WHERE uid=? AND title LIKE '%关联%'",
                 (uid3,))[0]["n"]
_st71_pp, _b71_pp, _ = admin.get("/ticket/%d" % _ptid)
_st71_cp, _b71_cp, _ = admin.get("/ticket/%d" % _ctid)
# 从母工单关单：整棵树状态同步，关单留言写进每个工单，双方作者都收到通知
_st71_close, _b71_close, _ = admin.post("/ticket/%d/status" % _ptid,
                                        {"status": "closed", "note": "v71-close-note"})
_s71p = dbq("SELECT status FROM tickets WHERE id=?", (_ptid,))[0]["status"]
_s71c = dbq("SELECT status FROM tickets WHERE id=?", (_ctid,))[0]["status"]
_r71p = dbq("SELECT COUNT(*) AS n FROM ticket_replies WHERE ticket_id=? AND content=?",
            (_ptid, "v71-close-note"))[0]["n"]
_r71c = dbq("SELECT COUNT(*) AS n FROM ticket_replies WHERE ticket_id=? AND content=?",
            (_ctid, "v71-close-note"))[0]["n"]
_n71_close = dbq("SELECT COUNT(*) AS n FROM notifications WHERE uid=? "
                 "AND title LIKE '%状态变更%' AND body LIKE '%v71-close-note%'", (uid3,))[0]["n"]
_st71_pp2, _b71_pp2, _ = admin.get("/ticket/%d" % _ptid)
_st71_cp2, _b71_cp2, _ = admin.get("/ticket/%d" % _ctid)
# 从子工单改状态，母工单也同步
_st71_reopen, _b71_reopen, _ = admin.post("/ticket/%d/status" % _ctid,
                                          {"status": "processing", "note": ""})
_s71p2 = dbq("SELECT status FROM tickets WHERE id=?", (_ptid,))[0]["status"]
_s71c2 = dbq("SELECT status FROM tickets WHERE id=?", (_ctid,))[0]["status"]
# 防止成环：不能把母工单反过来挂到子工单下
_st71_cycle, _b71_cycle, _ = admin.post("/ticket/%d/link_child" % _ctid,
                                        {"child_id": str(_ptid)})
_p71parent = dbq("SELECT parent_id FROM tickets WHERE id=?", (_ptid,))[0]["parent_id"]
# 解除关联
_st71_unlink, _b71_unlink, _ = admin.post("/ticket/%d/unlink_child" % _ptid,
                                          {"child_id": str(_ctid)})
_p71unlinked = dbq("SELECT parent_id FROM tickets WHERE id=?", (_ctid,))[0]["parent_id"]
record("V71", "child tickets link both ways, sync status/close note, and notify both authors",
       _ptid > 0 and _ctid > 0
       and _st71_cross == 403
       and _st71_link == 303 and int(_row71c["parent_id"]) == _ptid
       and _n71_parent >= 1 and _n71_child >= 1
       and _st71_pp == 200 and ('href="/ticket/%d"' % _ctid) in _b71_pp
       and _st71_cp == 200 and ('href="/ticket/%d"' % _ptid) in _b71_cp
       and _st71_close == 303 and _s71p == "closed" and _s71c == "closed"
       and _r71p == 1 and _r71c == 1 and _n71_close >= 1
       and "v71-close-note" in _b71_pp2 and "v71-close-note" in _b71_cp2
       and _st71_reopen == 303 and _s71p2 == "processing" and _s71c2 == "processing"
       and _st71_cycle == 200 and int(_p71parent) == 0
       and _st71_unlink == 303 and int(_p71unlinked) == 0,
       {"parent": _ptid, "child": _ctid, "cross": _st71_cross, "link": _st71_link,
        "child_parent": _row71c["parent_id"], "notify_parent": _n71_parent,
        "notify_child": _n71_child, "close": _st71_close,
        "statuses": [_s71p, _s71c], "notes": [_r71p, _r71c],
        "notify_close": _n71_close, "reopen": _st71_reopen,
        "statuses2": [_s71p2, _s71c2], "cycle": _st71_cycle,
        "cycle_parent": _p71parent, "unlink": _st71_unlink,
        "unlinked_parent": _p71unlinked})

# ===================== V72 工单/讨论区 @用户：彩色用户名 + 主页链接 =====================
_u72_2 = dbq("SELECT uid FROM users WHERE username='neguser2'")[0]["uid"]
_st72d, _b72d, _h72d = u1.post("/discuss/new", {
    "board": "academic", "title": "v72-mention-discussion",
    "content": "你好 @neguser2 和 @auditadmin\n\n`@neguser2`\n\n```\n@neguser2\n```"})
_pid72 = loc_id(_h72d, r"/discuss/(\d+)")
_st72dp, _b72dp, _ = u1.get("/discuss/%d" % _pid72)
_link72_user = ('<a href="/user/%d" class="uname level-user"' % _u72_2) in _b72dp
_link72_super = ('<a href="/user/1" class="uname level-super"') in _b72dp
_inline72 = "<code>@neguser2</code>" in _b72dp
_count72_user = _b72dp.count('href="/user/%d"' % _u72_2)
_st72t, _b72t, _h72t = u1.post("/tickets/new", {
    "kind": "consult", "title": "v72-mention-ticket",
    "content": "工单正文提到 @neguser2", "problem_id": "0", "contest_id": "0"})
_tid72 = loc_id(_h72t, r"/ticket/(\d+)")
u2.post("/ticket/%d/reply" % _tid72, {"content": "回复里提到 @auditadmin"})
_st72tp, _b72tp, _ = u1.get("/ticket/%d" % _tid72)
_ticket72_user = ('<a href="/user/%d" class="uname level-user"' % _u72_2) in _b72tp
_ticket72_super = ('<a href="/user/1" class="uname level-super"') in _b72tp
# 实时预览也按上下文渲染 @用户（只有讨论/工单输入框带 data-md-mentions）
_pv72 = json.loads(u1.post("/md_preview", {"text": "预览 @neguser2", "mentions": "1"})[1] or "{}")
_pv72_plain = json.loads(u1.post("/md_preview", {"text": "预览 @neguser2"})[1] or "{}")
_pv72_ok = (bool(_pv72.get("ok"))
            and ('href="/user/%d"' % _u72_2) in (_pv72.get("html") or ""))
_pv72_plain_ok = ('href="/user/%d"' % _u72_2) not in (_pv72_plain.get("html") or "")
record("V72", "ticket/discussion @mentions render coloured usernames with profile links",
       _pid72 > 0 and _st72dp == 200
       and _link72_user and _link72_super and _inline72 and _count72_user == 1
       and _tid72 > 0 and _st72tp == 200
       and _ticket72_user and _ticket72_super
       and _pv72_ok and _pv72_plain_ok,
       {"discuss": _pid72, "discuss_http": _st72dp, "user_link": _link72_user,
        "super_link": _link72_super, "inline_code_kept": _inline72,
        "user_link_count": _count72_user, "ticket": _tid72,
        "ticket_http": _st72tp, "ticket_user_link": _ticket72_user,
        "ticket_super_link": _ticket72_super, "preview_mentions": _pv72_ok,
        "preview_plain": _pv72_plain_ok})

# ===================== V73 站务版：仅管理员发帖、默认不置顶、删除受管理链限制 =====================
_c73a, _c73p, _c73h = Client(), Client(), Client()
for _n73, _c73 in (("v73author", _c73a), ("v73peer", _c73p), ("v73high", _c73h)):
    _c73.post("/register", {"username": _n73, "password": "Passw0rd!x"})
_u73a = dbq("SELECT uid FROM users WHERE username='v73author'")[0]["uid"]
_u73p = dbq("SELECT uid FROM users WHERE username='v73peer'")[0]["uid"]
_u73h = dbq("SELECT uid FROM users WHERE username='v73high'")[0]["uid"]
admin.post("/admin/set_perms", {"uid": str(_u73a), "p_problem": "1"})
admin.post("/admin/set_perms", {"uid": str(_u73p), "p_problem": "1"})
admin.post("/admin/set_perms", {"uid": str(_u73h), "p_problem": "1", "p_ticket": "1"})
# 普通用户直接 POST 站务版被拒，且不会落库
_st73_deny, _b73_deny, _h73_deny = u1.post("/discuss/new", {
    "board": "notice", "title": "v73-ordinary-denied", "content": "普通用户不该能发"})
_n73_deny = dbq("SELECT COUNT(*) AS n FROM discussions WHERE title='v73-ordinary-denied'")[0]["n"]
# 管理员发站务帖：默认不置顶
_st73_new, _b73_new, _h73_new = _c73a.post("/discuss/new", {
    "board": "notice", "title": "v73-notice-post", "content": "站务公告正文"})
_pid73 = loc_id(_h73_new, r"/discuss/(\d+)")
_row73 = dbq("SELECT board,pinned FROM discussions WHERE id=?", (_pid73,))
# 发帖者本人可以删除：详情页有删除按钮，另发一帖验证作者自删
_st73_page, _b73_page, _ = _c73a.get("/discuss/%d" % _pid73)
_author_del_btn = ('/discuss/%d/delete' % _pid73) in _b73_page
_author_pin_btn = ('/discuss/%d/pin' % _pid73) in _b73_page
_st73_self_new, _b73_self_new, _h73_self_new = _c73a.post("/discuss/new", {
    "board": "notice", "title": "v73-self-delete", "content": "作者可以删掉自己这条"})
_pid73_self = loc_id(_h73_self_new, r"/discuss/(\d+)")
_st73_self_del, _b73_self_del, _ = _c73a.post("/discuss/%d/delete" % _pid73_self, {})
_n73_self_gone = dbq("SELECT COUNT(*) AS n FROM discussions WHERE id=?", (_pid73_self,))[0]["n"]
# 同级别管理员和普通用户都不能删除别人的站务帖
_st73_peer_del, _b73_peer_del, _ = _c73p.post("/discuss/%d/delete" % _pid73, {})
_st73_ordinary_del, _b73_ordinary_del, _ = u1.post("/discuss/%d/delete" % _pid73, {})
_n73_still = dbq("SELECT COUNT(*) AS n FROM discussions WHERE id=?", (_pid73,))[0]["n"]
# 任意管理员（这里没有讨论管理权限）都可以手动置顶
_st73_pin, _b73_pin, _ = _c73p.post("/discuss/%d/pin" % _pid73, {"on": "1"})
_pinned73 = dbq("SELECT pinned FROM discussions WHERE id=?", (_pid73,))[0]["pinned"]
_st73_list, _b73_list, _ = _c73p.get("/discuss?board=notice")
_list73_ok = ("v73-notice-post" in _b73_list and "站务版" in _b73_list
              and 'value="notice"' in _b73_list)
# 级别更高的管理员可以删除
_st73_high, _b73_high, _ = _c73h.post("/discuss/%d/delete" % _pid73, {})
_n73_gone = dbq("SELECT COUNT(*) AS n FROM discussions WHERE id=?", (_pid73,))[0]["n"]
record("V73", "notice board: admins only, unpinned by default, manual pin, author/higher-level delete",
       _st73_deny == 403 and _n73_deny == 0
       and _st73_new == 303 and _pid73 > 0
       and _row73 and _row73[0]["board"] == "notice" and int(_row73[0]["pinned"] or 0) == 0
       and _st73_page == 200 and _author_pin_btn and _author_del_btn
       and _st73_self_new == 303 and _pid73_self > 0
       and _st73_self_del == 303 and _n73_self_gone == 0
       and _st73_peer_del == 403 and _st73_ordinary_del == 403 and _n73_still == 1
       and _st73_pin == 303 and int(_pinned73 or 0) == 1
       and _st73_list == 200 and _list73_ok
       and _st73_high == 303 and _n73_gone == 0,
       {"ordinary": _st73_deny, "denied_rows": _n73_deny, "create": _st73_new,
        "post": _pid73, "board": _row73[0]["board"] if _row73 else None,
        "pinned_default": _row73[0]["pinned"] if _row73 else None,
        "author_pin_btn": _author_pin_btn, "author_del_btn": _author_del_btn,
        "self_post": _pid73_self, "self_delete": _st73_self_del,
        "self_gone": _n73_self_gone, "peer_delete": _st73_peer_del,
        "ordinary_delete": _st73_ordinary_del,
        "still": _n73_still, "pin": _st73_pin, "pinned_after": _pinned73,
        "list_ok": _list73_ok, "high_delete": _st73_high, "gone": _n73_gone})


# ===================== V74 管理面板操作讨论后留在管理面板 =====================
_c74 = Client()
_c74.post("/register", {"username": "v74author", "password": "Passw0rd!x"})
_st74n, _b74n, _h74n = _c74.post("/discuss/new", {
    "board": "academic", "title": "v74-back-post", "content": "管理面板操作回跳测试正文"})
_did74 = loc_id(_h74n, r"/discuss/(\d+)")
_st74p, _b74p, _h74p = admin.post("/discuss/%d/pin" % _did74,
                                  {"on": "1", "back": "/manage?tab=discuss"})
_loc74p = (_h74p or {}).get("Location", "")
_st74b, _b74b, _h74b = admin.post("/discuss/%d/board" % _did74,
                                  {"board": "academic", "back": "/manage?tab=discuss"})
_loc74b = (_h74b or {}).get("Location", "")
# 不带 back 时仍然回帖子页（讨论区里的按钮行为不变）
_st74plain, _b74plain, _h74plain = admin.post("/discuss/%d/pin" % _did74, {"on": "0"})
_loc74plain = (_h74plain or {}).get("Location", "")
_st74d, _b74d, _h74d = admin.post("/discuss/%d/delete" % _did74,
                                  {"back": "/manage?tab=discuss"})
_loc74d = (_h74d or {}).get("Location", "")
# 外站地址必须被忽略，不能变成任意跳转
_st74evil, _b74evil, _h74evil = _c74.post("/discuss/new", {
    "board": "academic", "title": "v74-evil-post", "content": "外跳白名单测试"})
_did74e = loc_id(_h74evil, r"/discuss/(\d+)")
_st74x, _b74x, _h74x = admin.post("/discuss/%d/delete" % _did74e,
                                  {"back": "https://evil.example.com/x"})
_loc74x = (_h74x or {}).get("Location", "")
record("V74", "discussion actions from the admin panel stay on /manage instead of jumping away",
       _did74 > 0
       and _st74p == 303 and _loc74p.startswith("/manage?tab=discuss")
       and _st74b == 303 and _loc74b.startswith("/manage?tab=discuss")
       and _st74plain == 303 and _loc74plain == "/discuss/%d" % _did74
       and _st74d == 303 and _loc74d.startswith("/manage?tab=discuss")
       and _st74x == 303 and _loc74x == "/discuss",
       {"post": _did74, "pin": [_st74p, _loc74p], "board": [_st74b, _loc74b],
        "no_back": [_st74plain, _loc74plain], "delete": [_st74d, _loc74d],
        "evil_back": [_st74x, _loc74x]})

# ===================== V75 讨论帖可以改版块（学术 / 题目 / 站务） =====================
_c75 = Client()
_c75.post("/register", {"username": "v75author", "password": "Passw0rd!x"})
_pid75, _ = create_problem(admin, "v75-board-problem")
_st75n, _b75n, _h75n = _c75.post("/discuss/new", {
    "board": "academic", "title": "v75-board-post", "content": "改版块测试正文"})
_did75 = loc_id(_h75n, r"/discuss/(\d+)")
# 普通用户（即便是作者）不能改版块
_st75u, _b75u, _ = _c75.post("/discuss/%d/board" % _did75, {"board": "notice"})
# 管理员改到站务版
_st75n2, _b75n2, _ = admin.post("/discuss/%d/board" % _did75, {"board": "notice"})
_row75n = dbq("SELECT board,problem_id FROM discussions WHERE id=?", (_did75,))
# 再改到题目版（必须带题号）
_st75p, _b75p, _ = admin.post("/discuss/%d/board" % _did75,
                              {"board": "problem", "problem_id": str(_pid75)})
_row75p = dbq("SELECT board,problem_id FROM discussions WHERE id=?", (_did75,))
# 题目版不给题号 → 失败，不改库
_st75bad, _b75bad, _ = admin.post("/discuss/%d/board" % _did75,
                                  {"board": "problem", "problem_id": "0"})
_row75bad = dbq("SELECT board,problem_id FROM discussions WHERE id=?", (_did75,))
# 改回学术版时题目号必须清零
_st75a, _b75a, _ = admin.post("/discuss/%d/board" % _did75, {"board": "academic"})
_row75a = dbq("SELECT board,problem_id FROM discussions WHERE id=?", (_did75,))
# 管理面板的讨论表格里确实有版块下拉
_st75m, _b75m, _ = admin.get("/manage?tab=discuss")
_select75 = ('action="/discuss/%d/board"' % _did75) in _b75m
record("V75", "admin can move a discussion between academic/problem/notice boards",
       _did75 > 0 and _st75u == 403
       and _st75n2 == 303 and _row75n[0]["board"] == "notice"
       and _st75p == 303 and _row75p[0]["board"] == "problem"
       and int(_row75p[0]["problem_id"]) == _pid75
       and _st75bad == 200 and _row75bad[0]["board"] == "problem"
       and _st75a == 303 and _row75a[0]["board"] == "academic"
       and int(_row75a[0]["problem_id"]) == 0
       and _st75m == 200 and _select75,
       {"post": _did75, "ordinary": _st75u, "notice": list(_row75n[0]),
        "problem": [list(_row75p[0]), _pid75], "missing_pid": _st75bad,
        "after_bad": list(_row75bad[0]), "academic": list(_row75a[0]),
        "panel_has_select": _select75})

# ===================== V76 删讨论：作者本人 + 讨论管理（提交管理不算） =====================
_c76a, _c76p, _c76s, _c76d = Client(), Client(), Client(), Client()
for _n76, _c76 in (("v76author", _c76a), ("v76peer", _c76p),
                   ("v76sub", _c76s), ("v76disc", _c76d)):
    _c76.post("/register", {"username": _n76, "password": "Passw0rd!x"})
_u76 = {r["username"]: r["uid"] for r in
        dbq("SELECT uid,username FROM users WHERE username LIKE 'v76%'")}
# 一个只有「提交管理」、一个只有「讨论管理」
admin.post("/admin/set_perms", {"uid": str(_u76.get("v76sub", 0)), "p_submit": "1"})
admin.post("/admin/set_perms", {"uid": str(_u76.get("v76disc", 0)), "p_discuss": "1"})
# 作者删自己的帖子
_st76n, _b76n, _h76n = _c76a.post("/discuss/new", {
    "board": "academic", "title": "v76-self-delete", "content": "作者自删测试"})
_d76self = loc_id(_h76n, r"/discuss/(\d+)")
_st76self, _b76self, _ = _c76a.post("/discuss/%d/delete" % _d76self, {})
_n76self = dbq("SELECT COUNT(*) AS n FROM discussions WHERE id=?", (_d76self,))[0]["n"]
# 别人的帖子：同级普通用户不行，「提交管理」也不行，「讨论管理」可以
_st76n2, _b76n2, _h76n2 = _c76a.post("/discuss/new", {
    "board": "academic", "title": "v76-other-delete", "content": "他人删除测试"})
_d76other = loc_id(_h76n2, r"/discuss/(\d+)")
_st76peer, _b76peer, _ = _c76p.post("/discuss/%d/delete" % _d76other, {})
_st76sub, _b76sub, _ = _c76s.post("/discuss/%d/delete" % _d76other, {})
_n76still = dbq("SELECT COUNT(*) AS n FROM discussions WHERE id=?", (_d76other,))[0]["n"]
_st76disc, _b76disc, _ = _c76d.post("/discuss/%d/delete" % _d76other, {})
_n76gone = dbq("SELECT COUNT(*) AS n FROM discussions WHERE id=?", (_d76other,))[0]["n"]
# 管理面板里作者也能看到删除按钮
_st76m, _b76m, _ = admin.get("/manage?tab=discuss")
record("V76", "discussion delete: author and discuss admin only (submit admin has no say here)",
       _d76self > 0 and _st76self == 303 and _n76self == 0
       and _st76peer == 403
       and _st76sub == 403 and _n76still == 1
       and _st76disc == 303 and _n76gone == 0
       and _st76m == 200,
       {"self": [_st76self, _n76self], "peer": [_st76peer, _n76still],
        "submit_admin": [_st76sub, _n76still],
        "discuss_admin": [_st76disc, _n76gone],
        "perms": [dbq("SELECT perm_rejudge,perm_submit,perm_discuss FROM users WHERE uid=?",
                      (_u76.get("v76sub", 0),))[0][:],
                  dbq("SELECT perm_discuss FROM users WHERE uid=?",
                      (_u76.get("v76disc", 0),))[0][:]]})

# ===================== V77 删评论：作者删自己的，管理删他人的 =====================
_c77a, _c77p = Client(), Client()
for _n77, _c77 in (("v77author", _c77a), ("v77peer", _c77p)):
    _c77.post("/register", {"username": _n77, "password": "Passw0rd!x"})
_st77n, _b77n, _h77n = _c77a.post("/discuss/new", {
    "board": "academic", "title": "v77-reply-delete", "content": "评论删除测试正文"})
_did77 = loc_id(_h77n, r"/discuss/(\d+)")
_c77p.post("/discuss/%d/reply" % _did77, {"content": "这是 peer 的评论"})
_r77peer = dbq("SELECT id FROM discussion_replies WHERE post_id=? ORDER BY id DESC LIMIT 1",
               (_did77,))[0]["id"]
# 普通用户不能删别人的评论
_st77cross, _b77cross, _ = _c77a.post("/discuss/%d/reply/%d/delete" % (_did77, _r77peer), {})
_n77peer = dbq("SELECT COUNT(*) AS n FROM discussion_replies WHERE id=?", (_r77peer,))[0]["n"]
# 自己删自己的评论
_st77own, _b77own, _ = _c77p.post("/discuss/%d/reply/%d/delete" % (_did77, _r77peer), {})
_n77own = dbq("SELECT COUNT(*) AS n FROM discussion_replies WHERE id=?", (_r77peer,))[0]["n"]
# 管理员删别人的评论
_c77a.post("/discuss/%d/reply" % _did77, {"content": "作者自己的评论，稍后由管理员删除"})
_r77auth = dbq("SELECT id FROM discussion_replies WHERE post_id=? ORDER BY id DESC LIMIT 1",
               (_did77,))[0]["id"]
_st77adm, _b77adm, _ = admin.post("/discuss/%d/reply/%d/delete" % (_did77, _r77auth), {})
_n77adm = dbq("SELECT COUNT(*) AS n FROM discussion_replies WHERE id=?", (_r77auth,))[0]["n"]
# 详情页给作者显示删除按钮
_c77a.post("/discuss/%d/reply" % _did77, {"content": "作者再评一条，检查按钮"})
_r77btn = dbq("SELECT id FROM discussion_replies WHERE post_id=? ORDER BY id DESC LIMIT 1",
              (_did77,))[0]["id"]
_st77page, _b77page, _ = _c77a.get("/discuss/%d" % _did77)
_btn77 = ('/discuss/%d/reply/%d/delete' % (_did77, _r77btn)) in _b77page
record("V77", "reply delete: author deletes own reply, admin deletes any, others are refused",
       _did77 > 0
       and _st77cross == 403 and _n77peer == 1
       and _st77own == 303 and _n77own == 0
       and _st77adm == 303 and _n77adm == 0
       and _st77page == 200 and _btn77,
       {"post": _did77, "cross": [_st77cross, _n77peer], "own": [_st77own, _n77own],
        "admin": [_st77adm, _n77adm], "button": _btn77})

# ===================== V78 Markdown 渲染不再卡死（折叠框/嵌套列表） =====================
_r78_cases = [
    "::::info[A]{open}\n内容\n::::\n残留的 ::::\n",
    "::::info[A]{open}\n::::info[B]{open}\nx\n::::\n::::\n正文\n",
    "- a\n  - b\n- c\n",
    "::::info[%s]{open}\nline\n" % ("未闭合" * 3),
    "::cute-table{tuack}\n|a|b|\n|---|---|\n|1|2|\n::\n",
]
_r78_code = ("import json,sys,time\n"
             "from ojcore.content import md_render\n"
             "cases=json.loads(sys.stdin.read())\n"
             "t=time.time()\n"
             "outs=[md_render(c) for c in cases]\n"
             "assert all(outs)\n"
             "print(json.dumps({'ms':int((time.time()-t)*1000),'outs':outs}))\n")
_r78_ok, _r78_ms, _r78_err = False, -1, ""
try:
    _p78 = subprocess.run([sys.executable, "-c", _r78_code], input=json.dumps(_r78_cases),
                          capture_output=True, text=True, timeout=30, cwd=ENV,
                          env=dict(os.environ, PYTHONPATH=ENV))
    if _p78.returncode == 0:
        _j78 = json.loads((_p78.stdout or "{}").strip() or "{}")
        _r78_ms = int(_j78.get("ms", -1))
        _outs78 = _j78.get("outs") or []
        _r78_ok = (len(_outs78) == len(_r78_cases)
                   and _r78_ms >= 0 and _r78_ms < 5000
                   and "<details" in _outs78[0]
                   and "<details" in _outs78[1]
                   and _outs78[2].count("<ul>") == 2      # 嵌套列表产生两层 ul
                   and "cute-table" in _outs78[4])
    else:
        _r78_err = (_p78.stderr or "")[-400:]
except subprocess.TimeoutExpired:
    _r78_err = "timeout（渲染卡死）"
record("V78", "markdown renderer survives stray :::: and nested folding boxes without hanging",
       _r78_ok, {"ms": _r78_ms, "err": _r78_err})

# ===================== V79 提交代码长度上下限 =====================
_st79s, _b79s, _ = u1.post("/submit", {
    "problem_id": str(P), "language": "python3", "code": "x=1"})
_st79l, _b79l, _ = u1.post("/submit", {
    "problem_id": str(P), "language": "python3", "code": "# pad\n" * 12000})
_st79ok, _b79ok, _ = u1.post("/submit", {
    "problem_id": str(P), "language": "python3",
    "code": "a,b=map(int,input().split())\nprint(a+b)\n"})
record("V79", "submit rejects too-short and oversized source but accepts normal code",
       _st79s == 400 and "太短" in (_b79s or "")
       and _st79l == 400 and "超过上限" in (_b79l or "")
       and _st79ok in (303, 429),
       {"short": _st79s, "long": _st79l, "normal": _st79ok,
        "short_msg": (_b79s or "")[:60]})

# ===================== V80 普通用户「整题总时限 ≤ 60s」，不是单点 =====================
_c80 = Client()
_c80.post("/register", {"username": "v80user", "password": "Passw0rd!x"})
_pid80, _ = create_problem(_c80, "v80-total-time")
_c80.post("/problem/%d/data/add" % _pid80, {"input": "3 4\n", "output": "7\n"})   # 变成 2 个点
_st80bad, _b80bad, _ = edit_problem(_c80, _pid80, time_limit="35000")  # 2×35s = 70s
_st80ok, _b80ok, _ = edit_problem(_c80, _pid80, time_limit="30000")   # 2×30s = 60s（正好上限）
_st80adm, _b80adm, _ = edit_problem(admin, _pid80, time_limit="35000")  # 管理员不受限
record("V80", "ordinary users are limited by TOTAL time limit (sum of all cases), not per case",
       _pid80 > 0 and _st80bad == 400 and "总时限" in (_b80bad or "")
       and _st80ok == 303
       and _st80adm == 303,
       {"problem": _pid80, "over": _st80bad, "at_limit": _st80ok,
        "admin_over": _st80adm, "msg": (_b80bad or "")[:100]})

# ===================== V81 「提交管理」：只删提交记录，与重测/讨论解耦 =====================
_c81s, _c81r, _c81n = Client(), Client(), Client()
for _n81, _c81 in (("v81sub", _c81s), ("v81rej", _c81r), ("v81none", _c81n)):
    _c81.post("/register", {"username": _n81, "password": "Passw0rd!x"})
_u81 = {r["username"]: r["uid"] for r in
        dbq("SELECT uid,username FROM users WHERE username LIKE 'v81%'")}
admin.post("/admin/set_perms", {"uid": str(_u81.get("v81sub", 0)), "p_submit": "1"})
admin.post("/admin/set_perms", {"uid": str(_u81.get("v81rej", 0)), "p_rejudge": "1"})
_p81 = dbq("SELECT perm_submit,perm_rejudge,perm_discuss FROM users WHERE uid=?",
           (_u81.get("v81sub", 0),))[0]
_r81 = dbq("SELECT perm_submit,perm_rejudge FROM users WHERE uid=?",
           (_u81.get("v81rej", 0),))[0]
_sid81 = db_insert("""INSERT INTO submissions (uid,username,problem_id,language,status,detail)
                      VALUES (?,?,?,?,?,?)""",
                   (uid2, "neguser1", P, "python3", "AC", '{"text":""}'))# 无权限、只有重测：都不能删提交
_st81n, _b81n, _ = _c81n.post("/admin/delete_submission", {"sid": str(_sid81)})
_st81r, _b81r, _ = _c81r.post("/admin/delete_submission", {"sid": str(_sid81)})
_n81still = dbq("SELECT COUNT(*) AS n FROM submissions WHERE id=?", (_sid81,))[0]["n"]
# 提交管理可以删
_st81s, _b81s, _ = _c81s.post("/admin/delete_submission",
                              {"sid": str(_sid81), "back": "/manage?tab=submit"})
_n81gone = dbq("SELECT COUNT(*) AS n FROM submissions WHERE id=?", (_sid81,))[0]["n"]
# 提交管理不能删别人的讨论（讨论归讨论管理）
_st81d, _b81d, _h81d = u1.post("/discuss/new", {
    "board": "academic", "title": "v81-not-submit-business", "content": "提交管理不该能删这个帖"})
_d81 = loc_id(_h81d, r"/discuss/(\d+)")
_st81deld, _b81deld, _ = _c81s.post("/discuss/%d/delete" % _d81, {})
_n81d = dbq("SELECT COUNT(*) AS n FROM discussions WHERE id=?", (_d81,))[0]["n"]
record("V81", "submit permission deletes submissions only: no rejudge, no discussion rights",
       _sid81 > 0
       and list(_p81) == [1, 0, 0]          # 提交管理=1，重测=0，讨论=0
       and list(_r81) == [0, 1]             # 授予重测不会带出提交管理
       and _st81n == 403 and _st81r == 403 and _n81still == 1
       and _st81s == 303 and _n81gone == 0
       and _st81deld == 403 and _n81d == 1,
       {"sid": _sid81, "submit_user_perms": list(_p81), "rejudge_user_perms": list(_r81),
        "no_perm_delete": _st81n, "rejudge_delete": _st81r, "still": _n81still,
        "submit_delete": _st81s, "gone": _n81gone,
        "discuss_delete_by_submit_admin": _st81deld})

# ===================== V82 管理面板「提交记录」：列表 + 一键批量删除 =====================
_c82 = Client()
_c82.post("/register", {"username": "v82sub", "password": "Passw0rd!x"})
_u82 = dbq("SELECT uid FROM users WHERE username='v82sub'")[0]["uid"]
admin.post("/admin/set_perms", {"uid": str(_u82), "p_submit": "1"})
_s82a = db_insert("""INSERT INTO submissions (uid,username,problem_id,language,status,detail)
                     VALUES (?,?,?,?,?,?)""",
                  (uid2, "neguser1", P, "python3", "WA", '{"text":""}'))
_s82b = db_insert("""INSERT INTO submissions (uid,username,problem_id,language,status,detail)
                     VALUES (?,?,?,?,?,?)""",
                  (uid3, "neguser2", P, "python3", "WA", '{"text":""}'))
_st82page, _b82page, _ = _c82.get("/manage?tab=submit")
_page_ok = ("提交记录管理" in _b82page) and ('value="%d"' % _s82a in _b82page)
_st82del, _b82del, _ = _c82.post("/admin/bulk_delete", {
    "kind": "submission", "ids": [str(_s82a), str(_s82b)], "back": "/manage?tab=submit"})
_n82 = dbq("SELECT COUNT(*) AS n FROM submissions WHERE id IN (?,?)", (_s82a, _s82b))[0]["n"]
# 没有提交管理权限的普通用户打不开这个选项卡
_st82n, _b82n, _ = _c81n.get("/manage?tab=submit")
record("V82", "admin panel lists submissions and bulk-deletes them in one click",
       _s82a > 0 and _s82b > 0 and _st82page == 200 and _page_ok
       and _st82del == 303 and _n82 == 0
       and _st82n == 403,
       {"subs": [_s82a, _s82b], "panel": [_st82page, _page_ok],
        "bulk_delete": _st82del, "left": _n82, "plain_user_panel": _st82n})

# ===================== V83 站务版帖子：高级管理/超管可修改他人公告 =====================
_c83a, _c83b, _c83c = Client(), Client(), Client()
for _n83, _c83 in (("v83senior1", _c83a), ("v83senior2", _c83b), ("v83plain", _c83c)):
    _c83.post("/register", {"username": _n83, "password": "Passw0rd!x"})
_u83 = {r["username"]: r["uid"] for r in dbq("SELECT uid,username FROM users WHERE username LIKE 'v83%'")}
dbx("UPDATE users SET is_senior=1 WHERE uid=?", (_u83["v83senior1"],))
dbx("UPDATE users SET is_senior=1 WHERE uid=?", (_u83["v83senior2"],))
_st83new, _b83new, _h83new = _c83a.post("/discuss/new", {
    "board": "notice", "title": "v83-original-notice", "content": "original"})
_p83 = loc_id(_h83new, r"/discuss/(\d+)")
# 另一个高级管理可以改，超管也可以改
_st83other, _b83other, _ = _c83b.post("/discuss/%d/edit" % _p83,
                                      {"title": "v83-edited-by-senior", "content": "edit1"})
_t83a = dbq("SELECT title FROM discussions WHERE id=?", (_p83,))[0]["title"]
_st83super, _b83super, _ = admin.post("/discuss/%d/edit" % _p83,
                                      {"title": "v83-edited-by-super", "content": "edit2"})
_t83b = dbq("SELECT title FROM discussions WHERE id=?", (_p83,))[0]["title"]
# 普通用户仍然不能改
_st83plain, _b83plain, _ = _c83c.post("/discuss/%d/edit" % _p83,
                                      {"title": "v83-hijack", "content": "x"})
_t83c = dbq("SELECT title FROM discussions WHERE id=?", (_p83,))[0]["title"]
record("V83", "senior/super can edit any notice-board post; ordinary users cannot",
       _p83 > 0 and _st83other == 303 and _t83a == "v83-edited-by-senior"
       and _st83super == 303 and _t83b == "v83-edited-by-super"
       and _st83plain == 403 and _t83c == "v83-edited-by-super",
       {"post": _p83, "senior": [_st83other, _t83a], "super": [_st83super, _t83b],
        "plain": [_st83plain, _t83c]})

# ===================== V84 工单发布者：每张工单每天可修改一次 =====================
_c84a, _c84b = Client(), Client()
for _n84, _c84 in (("v84author", _c84a), ("v84other", _c84b)):
    _c84.post("/register", {"username": _n84, "password": "Passw0rd!x"})
_st84new, _b84new, _h84new = _c84a.post("/tickets/new", {
    "kind": "consult", "title": "v84-ticket-old", "content": "old body"})
_tid84 = loc_id(_h84new, r"/ticket/(\d+)")
_st84edit, _b84edit, _h84edit = _c84a.post("/ticket/%d/edit" % _tid84,
                                           {"title": "v84-ticket-new", "content": "new body"})
_r84a = dbq("SELECT title,content,author_edited_at FROM tickets WHERE id=?", (_tid84,))[0]
_st84again, _b84again, _ = _c84a.post("/ticket/%d/edit" % _tid84,
                                      {"title": "v84-ticket-second", "content": "x"})
_r84b = dbq("SELECT title FROM tickets WHERE id=?", (_tid84,))[0]["title"]
_st84other, _b84other, _ = _c84b.post("/ticket/%d/edit" % _tid84,
                                      {"title": "v84-hijack", "content": "x"})
# 把时间改到昨天 → 新的一天可以再改一次
dbx("UPDATE tickets SET author_edited_at=datetime('now','localtime','-1 day') WHERE id=?", (_tid84,))
_st84next, _b84next, _ = _c84a.post("/ticket/%d/edit" % _tid84,
                                    {"title": "v84-ticket-next-day", "content": "next day"})
_r84c = dbq("SELECT title FROM tickets WHERE id=?", (_tid84,))[0]["title"]
record("V84", "ticket author can edit own ticket once per day (per ticket)",
       _tid84 > 0 and _st84edit == 303 and _r84a["title"] == "v84-ticket-new"
       and bool(_r84a["author_edited_at"]) and _st84again == 200
       and "每天只能修改一次" in (_b84again or "") and _r84b == "v84-ticket-new"
       and _st84other == 403 and _st84next == 303 and _r84c == "v84-ticket-next-day",
       {"ticket": _tid84, "first": _st84edit, "second": [_st84again, _r84b],
        "other": _st84other, "next_day": [_st84next, _r84c]})

# ===================== V85 高级管理 / 超管可删除任意评论 =====================
_c85s, _c85n = Client(), Client()
for _n85, _c85 in (("v85senior", _c85s), ("v85plain", _c85n)):
    _c85.post("/register", {"username": _n85, "password": "Passw0rd!x"})
_u85s = dbq("SELECT uid FROM users WHERE username='v85senior'")[0]["uid"]
dbx("UPDATE users SET is_senior=1 WHERE uid=?", (_u85s,))
_st85post, _b85post, _h85post = admin.post("/discuss/new", {
    "board": "academic", "title": "v85-comment-post", "content": "body"})
_p85 = loc_id(_h85post, r"/discuss/(\d+)")
# 超管的评论 → 高级管理能删
_st85r1, _b85r1, _ = admin.post("/discuss/%d/reply" % _p85, {"content": "v85-super-comment"})
_r85a = dbq("SELECT MAX(id) AS id FROM discussion_replies WHERE post_id=?", (_p85,))[0]["id"]
_st85del_senior, _b85del_senior, _ = _c85s.post(
    "/discuss/%d/reply/%d/delete" % (_p85, _r85a), {})
_n85a = dbq("SELECT COUNT(*) AS n FROM discussion_replies WHERE id=?", (_r85a,))[0]["n"]
# 高级管理的评论 → 超管能删
_st85r2, _b85r2, _ = _c85s.post("/discuss/%d/reply" % _p85, {"content": "v85-senior-comment"})
_r85b = dbq("SELECT MAX(id) AS id FROM discussion_replies WHERE post_id=?", (_p85,))[0]["id"]
_st85del_super, _b85del_super, _ = admin.post(
    "/discuss/%d/reply/%d/delete" % (_p85, _r85b), {})
_n85b = dbq("SELECT COUNT(*) AS n FROM discussion_replies WHERE id=?", (_r85b,))[0]["n"]
# 普通用户删不掉高级管理的评论
_st85r3, _b85r3, _ = _c85s.post("/discuss/%d/reply" % _p85, {"content": "v85-senior-comment2"})
_r85c = dbq("SELECT MAX(id) AS id FROM discussion_replies WHERE post_id=?", (_p85,))[0]["id"]
_st85del_plain, _b85del_plain, _ = _c85n.post(
    "/discuss/%d/reply/%d/delete" % (_p85, _r85c), {})
_n85c = dbq("SELECT COUNT(*) AS n FROM discussion_replies WHERE id=?", (_r85c,))[0]["n"]
record("V85", "senior and super admins can delete any comment; ordinary users cannot",
       _p85 > 0 and _st85del_senior == 303 and _n85a == 0
       and _st85del_super == 303 and _n85b == 0
       and _st85del_plain == 403 and _n85c == 1,
       {"post": _p85, "senior_delete": [_st85del_senior, _n85a],
        "super_delete": [_st85del_super, _n85b],
        "plain_delete": [_st85del_plain, _n85c]})

# ===================== V86 团队：五个页面 + 工单申请公开赛 =====================
_c86o, _c86m = Client(), Client()
for _n86, _c86 in (("v86owner", _c86o), ("v86member", _c86m)):
    _c86.post("/register", {"username": _n86, "password": "Passw0rd!x"})
_u86o = dbq("SELECT uid FROM users WHERE username='v86owner'")[0]["uid"]
_u86m = dbq("SELECT uid FROM users WHERE username='v86member'")[0]["uid"]
_st86new, _b86new, _h86new = _c86o.post("/teams/new", {
    "name": "v86team", "description": "team desc", "join_mode": "open"})
_t86 = loc_id(_h86new, r"/team/(\d+)")
# 同一用户只能创建一个团队：再次创建回到自己的团队
_st86dup, _b86dup, _h86dup = _c86o.post("/teams/new", {
    "name": "v86team-second", "join_mode": "open"})
_pages86 = {}
for _tab86 in ("", "/members", "/problems", "/lists", "/contests"):
    _pages86[_tab86 or "home"] = _c86o.get("/team/%d%s" % (_t86, _tab86))[0]
# 列表页可见
_st86list, _b86list, _ = _c86m.get("/teams")
# 普通用户加入团队
_st86join, _b86join, _ = _c86m.post("/team/%d/join" % _t86, {})
_role86 = (dbq("SELECT role FROM team_members WHERE team_id=? AND uid=?", (_t86, _u86m))
           or [{"role": ""}])[0]["role"]
_st86members, _b86members, _ = _c86o.get("/team/%d/members" % _t86)
# 普通成员不能往团队题库加题；团长可以
_p86, _ = create_problem(admin, "v86-team-problem")
_st86addm, _b86addm, _ = _c86m.post("/team/%d/problems/add" % _t86,
                                    {"problem_id": str(_p86)})
_n86m = dbq("SELECT COUNT(*) AS n FROM team_problems WHERE team_id=? AND problem_id=?",
            (_t86, _p86))[0]["n"]
_st86addp, _b86addp, _ = _c86o.post("/team/%d/problems/add" % _t86,
                                    {"problem_id": str(_p86)})
_n86p = dbq("SELECT COUNT(*) AS n FROM team_problems WHERE team_id=? AND problem_id=?",
            (_t86, _p86))[0]["n"]
# 题单
_l86 = db_insert("INSERT INTO problem_lists (owner_uid,owner_name,title,description,domain) "
                 "VALUES (?,?,?,?,?)", (uid1, "admin", "v86-team-list", "d", "public"))
_st86addl, _b86addl, _ = _c86o.post("/team/%d/lists/add" % _t86, {"list_id": str(_l86)})
_n86l = dbq("SELECT COUNT(*) AS n FROM team_lists WHERE team_id=? AND list_id=?",
            (_t86, _l86))[0]["n"]
# 比赛 + 工单申请公开（用团队自己的隐藏比赛，作者本人才看得见）
_c86ct, _ = create_contest(_c86o, "v86-team-contest", domain="hidden")
_st86addc, _b86addc, _ = _c86o.post("/team/%d/contests/add" % _t86,
                                    {"contest_id": str(_c86ct)})
_n86c = dbq("SELECT COUNT(*) AS n FROM team_contests WHERE team_id=? AND contest_id=?",
            (_t86, _c86ct))[0]["n"]
_st86apply, _b86apply, _h86apply = _c86o.post(
    "/team/%d/contests/%d/apply_public" % (_t86, _c86ct), {})
_tk86 = loc_id(_h86apply, r"/ticket/(\d+)")
_trow86 = dbq("SELECT kind,contest_id,uid FROM tickets WHERE id=?", (_tk86,))
_trow86 = _trow86[0] if _trow86 else {"kind": "", "contest_id": 0, "uid": 0}
# 重复申请不会重复开单
_st86apply2, _b86apply2, _h86apply2 = _c86o.post(
    "/team/%d/contests/%d/apply_public" % (_t86, _c86ct), {})
_n86t = dbq("SELECT COUNT(*) AS n FROM tickets WHERE kind='contest' AND contest_id=?",
            (_c86ct,))[0]["n"]
# 超管审批后公开
_st86pub, _b86pub, _ = admin.post("/ticket/%d/make_public" % _tk86,
                                  {"contest_id": str(_c86ct)})
_dom86 = dbq("SELECT domain FROM contests WHERE id=?", (_c86ct,))[0]["domain"]
_st86cpage, _b86cpage, _ = _c86o.get("/team/%d/contests" % _t86)
record("V86", "teams have home/members/problems/lists/contests pages and can request public contests via ticket",
       _t86 > 0 and _st86new == 303
       and _st86dup == 303 and (_h86dup.get("Location") or "").startswith("/team/%d" % _t86)
       and all(s == 200 for s in _pages86.values())
       and _st86list == 200 and "v86team" in _b86list
       and _st86join == 303 and _role86 == "member" and "v86member" in _b86members
       and _st86addm == 303 and _n86m == 0
       and _st86addp == 303 and _n86p == 1
       and _st86addl == 303 and _n86l == 1
       and _st86addc == 303 and _n86c == 1
       and _tk86 > 0 and _trow86["kind"] == "contest"
       and int(_trow86["contest_id"]) == _c86ct and int(_trow86["uid"]) == _u86o
       and _n86t == 1
       and _st86pub == 303 and _dom86 == "public"
       and _st86cpage == 200 and "公开赛" in _b86cpage,
       {"team": _t86, "pages": _pages86, "dup": _st86dup,
        "join": [_st86join, _role86], "member_add": [_st86addm, _n86m],
        "owner_add": [_st86addp, _n86p], "list": [_st86addl, _n86l],
        "contest": [_st86addc, _n86c], "ticket": [_tk86, dict(_trow86)],
        "ticket_count": _n86t, "publish": [_st86pub, _dom86],
        "contest_page_ok": ("公开赛" in _b86cpage)})

summary = {"total": len(RESULTS), "pass": sum(1 for r in RESULTS if r["ok"]),           "fail": sum(1 for r in RESULTS if not r["ok"]), "results": RESULTS}
save("results.json", summary)
print("\nSUMMARY: %d/%d passed" % (summary["pass"], summary["total"]))
for r in RESULTS:
    if not r["ok"]:
        print("FAILED:", r["id"], r["name"], "|", r["detail"])
