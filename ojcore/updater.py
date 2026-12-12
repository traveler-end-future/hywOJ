# -*- coding: utf-8 -*-
"""hywOJ 核心：从 GitHub 仓库拉取代码并同步到服务器（「更新服务」）。

只在站点目录本身是 git 仓库时可用：

    git fetch --no-tags --prune <repo> <branch>      # 公开仓库走 HTTPS，不需要 SSH
    git reset --hard FETCH_HEAD                      # 强制对齐远端（丢弃本地改动）

几条硬规矩：
* **强制同步**：服务器上被手动改过的已跟踪文件一律丢弃，直接对齐远端提交，
  不再因为「本地有改动」就拒绝更新（历史上有过 sudo 误改导致的脏工作区）；
  未跟踪文件（data/、run/ 等运行时目录，都在 .gitignore 里）不会被碰；
* 更新完成后**原地热重载**：用 os.execv 让进程把自己替换成新代码，新代码立刻生效，
  **不需要 sudo、不需要 systemctl**。只有环境变量 HYWOJ_UPDATE_AUTORELOAD=0 时才退回
  「只落盘、等你手动重启」的老行为（此时仍可用 HYWOJ_RESTART_CMD 指定重启命令）；
* 热重载前会等正在跑的评测结束（最多 90 秒），避免打断选手提交；
* 「重启服务」是一个独立功能，任何需要重新加载代码/配置的时候都能单独点。
"""
import os, re, shutil, subprocess, sys, time, threading

from .common import BASE

UPDATE_CONFIRM_WORD = "更新服务"
RESTART_CONFIRM_WORD = "重启服务"

# 仓库地址 / 分支：公开仓库默认走 HTTPS（git fetch 对匿名公开库可用，不需要 SSH 凭据）
UPDATE_REPO = (os.environ.get("HYWOJ_UPDATE_REPO")
               or "https://github.com/traveler-end-future/hywOJ.git").strip()
UPDATE_BRANCH = (os.environ.get("HYWOJ_UPDATE_BRANCH") or "main").strip()
# 可选：外部重启命令（例如 systemctl restart hywoj）。留空时用 os.execv 原地热重载。
RESTART_CMD = (os.environ.get("HYWOJ_RESTART_CMD") or "").strip()
# 更新后是否自动生效（1 = 自动热重载；0 = 只落盘，等你手动点「重启服务」）
AUTO_RELOAD = (os.environ.get("HYWOJ_UPDATE_AUTORELOAD") or "1").strip().lower() \
    not in ("0", "false", "no", "off")
GIT_TIMEOUT = int(os.environ.get("HYWOJ_UPDATE_TIMEOUT") or 300)
# 热重载前最多等多久让在跑的评测结束（秒）
RELOAD_WAIT_JUDGE = int(os.environ.get("HYWOJ_RELOAD_WAIT") or 90)

_GIT = shutil.which("git")
_RESTART_LOCK = threading.Lock()
_LAST_RESTART = 0.0



def git_path():
    return _GIT or ""


def _git(*args, timeout=GIT_TIMEOUT):
    """在站点目录执行一条 git 命令，返回 (returncode, stdout, stderr)。

    GIT_TERMINAL_PROMPT=0：需要账号密码时立刻失败，绝不会把服务线程挂住等输入。
    """
    if not _GIT:
        raise RuntimeError("服务器上没有找到 git 命令，请先安装（Debian/Ubuntu: apt install git，"
                           "CentOS/RHEL: dnf install git）")
    env = dict(os.environ)
    env.update({"GIT_TERMINAL_PROMPT": "0", "GIT_ASKPASS": "echo",
                "LC_ALL": "C.UTF-8", "LANG": "C.UTF-8"})
    p = subprocess.run([_GIT, "-C", str(BASE)] + [str(a) for a in args],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=timeout, env=env)
    return p.returncode, (p.stdout or "").strip(), (p.stderr or "").strip()


def _tail(text, limit=1200):
    text = (text or "").strip()
    return text if len(text) <= limit else "…" + text[-limit:]


def _uptodate(old, log):
    return {"state": "uptodate", "old": old[:10], "new": old[:10],
            "files": 0, "stat": "", "log": log, "reloaded": False}


def _smoke_test():
    """更新落盘后、热重载前的冒烟检查：语法编译 + 冷启动导入。

    前端的「拉取并合并」是在**正在运行的服务里**把代码换掉的，如果新代码本身是坏的，
    一旦 execv 重载就会让整个站点起不来（systemd 会一直重启失败），只能靠 SSH 救。
    所以这里先在一个子进程里把所有 .py 编译一遍，再 `import oj_core`，
    任何一步失败就返回错误文本，由调用方回滚到更新前的提交、**不重载**。
    返回空字符串表示通过。
    """
    py_files = []
    # 只检查站点自己的源码（顶层 .py + ojcore/ + ojweb/ + tests/），
    # data_backup_*、run/、data/ 里的东西一律不碰。
    for root, dirs, files in os.walk(str(BASE)):
        dirs[:] = [d for d in dirs
                   if d in ("ojcore", "ojweb", "tests")]
        for fn in sorted(files):
            if fn.endswith(".py"):
                py_files.append(os.path.join(root, fn))
    for fn in sorted(os.listdir(str(BASE))):
        p = os.path.join(str(BASE), fn)
        if fn.endswith(".py") and os.path.isfile(p):
            py_files.append(p)
    py_files = sorted(set(py_files))
    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    try:
        p = subprocess.run([sys.executable, "-m", "py_compile"] + py_files,
                           cwd=str(BASE), capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=180, env=env)
        if p.returncode != 0:
            return "语法检查未通过：\n" + _tail((p.stderr or p.stdout), 900)
    except Exception as e:
        return "语法检查执行失败：%s" % e
    try:
        p = subprocess.run([sys.executable, "-c", "import oj_core"],
                           cwd=str(BASE), capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=120, env=env)
        if p.returncode != 0:
            return "新代码导入失败（服务会起不来）：\n" + _tail((p.stderr or p.stdout), 900)
    except Exception as e:
        return "导入检查执行失败：%s" % e
    return ""


def repo_info():
    """站点目录的 git 状态（给面板展示，任何一步失败都不抛异常）。"""
    info = {"git": bool(_GIT), "git_path": git_path(), "repo": UPDATE_REPO,
            "branch_configured": UPDATE_BRANCH, "base": str(BASE),
            "is_repo": (BASE / ".git").exists(), "branch": "", "head": "",
            "dirty": [], "error": "", "restart_cmd": RESTART_CMD,
            "restart_mode": "command" if RESTART_CMD else "execv",
            "auto_reload": AUTO_RELOAD}
    if not _GIT:
        info["error"] = "服务器上没有 git 命令"
        return info
    if not info["is_repo"]:
        info["error"] = "站点目录不是 git 仓库（找不到 .git）"
        return info
    try:
        rc, out, err = _git("rev-parse", "--abbrev-ref", "HEAD", timeout=30)
        if rc == 0:
            info["branch"] = out.strip()
        rc, out, err = _git("rev-parse", "--short", "HEAD", timeout=30)
        if rc == 0:
            info["head"] = out.strip()
        rc, out, err = _git("status", "--porcelain", "--untracked-files=no", timeout=60)
        if rc == 0:
            info["dirty"] = [ln for ln in out.splitlines() if ln.strip()]
    except Exception as e:                       # 超时 / git 异常都当成「状态不明」
        info["error"] = "%s" % (e or e.__class__.__name__)
    return info


def normalize_repo(repo=""):
    """校验「更新服务」里填的仓库地址：只接受普通 URL / SSH 地址 / 本地绝对路径。

    绝不接受以 '-' 开头的内容——git 会把它当成命令行选项（例如 --upload-pack），
    这类参数注入在 git 命令里是真实存在的风险。
    """
    r = (repo or UPDATE_REPO or "").strip()
    if not r:
        raise RuntimeError("仓库地址为空")
    if r.startswith("-") or any(c in r for c in "\r\n\t"):
        raise RuntimeError("仓库地址不合法")
    if not re.match(r"^(https?://|ssh://|git://|git@|file://|/[^/]|[A-Za-z]:[\\/])", r):
        raise RuntimeError("仓库地址需以 https:// 、ssh:// 、git@ 或绝对路径开头")
    return r


def run_update(progress=None, repo=""):
    """拉取并合并更新。返回 dict；失败抛 RuntimeError（消息可直接展示给管理员）。

    返回：{"state": "updated" | "uptodate", "old": 短 sha, "new": 短 sha,
           "files": 改动文件数, "stat": git diff --stat 文本, "log": [步骤...]}
    """
    repo = normalize_repo(repo)
    def say(pct, text):
        if progress:
            try:
                progress(int(pct), str(text))
            except Exception:
                pass

    log = []

    def step(pct, text):
        log.append(text)
        say(pct, text)

    step(4, "检查站点目录…")
    if not (BASE / ".git").exists():
        raise RuntimeError("站点目录不是 git 仓库（找不到 .git），无法自动更新。"
                           "请按 README 用 git clone 重新部署，或在服务器上手动解压新版本。")
    rc, _o, err = _git("rev-parse", "--is-inside-work-tree", timeout=30)
    if rc != 0:
        raise RuntimeError("这不是有效的 git 工作区：%s" % _tail(err))

    rc, old, err = _git("rev-parse", "HEAD", timeout=30)
    if rc != 0 or not old:
        raise RuntimeError("读取当前提交失败：%s" % _tail(err))
    rc, branch, err = _git("rev-parse", "--abbrev-ref", "HEAD", timeout=30)
    branch = (branch or "").strip()
    step(8, "当前提交 %s（分支 %s）" % (old[:10], branch or "未知"))

    rc, dirty, err = _git("status", "--porcelain", "--untracked-files=no", timeout=60)
    dirty_lines = [ln for ln in (dirty or "").splitlines() if ln.strip()]
    if dirty_lines:
        # 历史包袱：服务器上的文件曾被 sudo 改过（属主/内容都变），
        # 于是「本地有改动就拒绝更新」会让更新永远卡住。这里改为强制对齐远端。
        step(10, "本地有 %d 个已跟踪文件被改动，更新时会强制覆盖（不保留）"
             % len(dirty_lines))
    if not branch or branch == "HEAD":
        raise RuntimeError("当前处于游离 HEAD（detached），无法对齐远端。"
                           "请先在服务器上 git checkout main 再更新。")
    if branch != UPDATE_BRANCH:
        step(12, "注意：当前分支 %s 与更新的分支 %s 不同，仍按当前分支对齐" % (branch, UPDATE_BRANCH))

    step(18, "从 %s 拉取 %s…" % (repo, UPDATE_BRANCH))
    rc, _o, err = _git("fetch", "--no-tags", "--prune", repo, UPDATE_BRANCH)
    if rc != 0:
        raise RuntimeError("拉取失败（检查服务器能否访问 GitHub；私有仓库需要先在服务器上配置凭据）：\n%s"
                           % _tail(err or _o))
    rc, remote, err = _git("rev-parse", "FETCH_HEAD", timeout=30)
    if rc != 0 or not remote:
        raise RuntimeError("拉取后读不到远端提交：%s" % _tail(err))
    step(34, "远端最新 %s" % remote[:10])

    if remote == old:
        step(100, "已是最新，无需更新")
        return _uptodate(old, log)

    # 强制同步：直接把工作区和 HEAD 都对齐到远端提交。
    # --hard 只影响已跟踪文件；data/、run/ 这些运行时目录在 .gitignore 里，不受影响。
    step(55, "强制同步到远端 %s（丢弃服务器上的本地改动）…" % remote[:10])
    rc, out, err = _git("reset", "--hard", remote)
    if rc != 0:
        raise RuntimeError("强制同步失败（工作区未被改动）：\n%s" % _tail(err or out))

    # 冒烟检查：新代码必须能编译、能 import，否则回滚且绝不热重载
    step(70, "检查新代码能否正常启动（语法 + 导入）…")
    smoke = _smoke_test()
    if smoke:
        _git("reset", "--hard", old, timeout=120)
        step(100, "新代码未通过启动检查，已回滚到 %s，服务未改动" % old[:10])
        raise RuntimeError("远端代码未通过启动检查，已回滚到更新前的提交 %s，服务保持原样（没有重载）。\n\n%s"
                           % (old[:10], smoke))

    rc, new, err = _git("rev-parse", "HEAD", timeout=30)
    new = (new or "").strip()
    rc, stat, err = _git("diff", "--stat", "%s..%s" % (old, new or "HEAD"), timeout=120)
    n_files, n_ins, n_del = 0, 0, 0
    m = re.search(r"(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?",
                  stat or "")
    if m:
        n_files = int(m.group(1))
        n_ins = int(m.group(2) or 0)
        n_del = int(m.group(3) or 0)
    step(80, "已更新到 %s（改动 %d 个文件，+%d/−%d 行）"
         % ((new or "")[:10] or "?", n_files, n_ins, n_del))

    reloaded = False
    if AUTO_RELOAD:
        step(92, "正在原地重载新代码（不需要 sudo / systemctl）…")
        reloaded = schedule_reload(delay=4.0, wait_judge=True)
        step(100, "已提交重载，几秒后新代码生效；页面稍后刷新即可。"
             if reloaded else "重载未能启动，请点「重启服务」或手动重启。")
    else:
        step(100, "代码已更新；自动重载已关闭，请点「重启服务」后生效。")
    return {"state": "updated", "old": old[:10], "new": (new or "")[:10],
            "files": n_files, "added": n_ins, "removed": n_del,
            "stat": _tail(stat, 4000), "log": log, "reloaded": reloaded}


def restart_configured():
    """面板是否显示「重启服务」按钮。现在恒为 True：没有外部命令就用 os.execv 热重载。"""
    return True


def restart_mode():
    """实际的重启方式：command（HYWOJ_RESTART_CMD）或 execv（原地热重载，无需 sudo）。"""
    return "command" if RESTART_CMD else "execv"


def _judge_idle():
    """当前是否没有正在跑的评测/重测（用于挑一个不打断提交的时刻热重载）。"""
    try:
        from .judge import judge_busy
        if judge_busy():
            return False
    except Exception:
        pass
    try:
        from ojweb.jobs import job_snapshot
        if job_snapshot().get("running"):
            return False
    except Exception:
        pass
    return True


def _execv_self():
    """用同一份可执行文件替换当前进程 —— 新代码立即生效，不需要 sudo。"""
    sys.stdout.flush()
    sys.stderr.flush()
    argv = list(sys.argv)
    if argv and not os.path.isabs(argv[0]):
        argv[0] = os.path.abspath(argv[0])
    os.execv(sys.executable, [sys.executable] + argv)


def _do_reload(delay, wait_judge):
    time.sleep(max(0.0, float(delay)))
    if wait_judge:
        deadline = time.time() + max(5, RELOAD_WAIT_JUDGE)
        while time.time() < deadline and not _judge_idle():
            time.sleep(1.5)
    if restart_mode() == "command":
        try:
            subprocess.Popen(RESTART_CMD, shell=True, start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
        except Exception as e:
            print("[reload] 外部重启命令执行失败，改用原地重载：%s" % e, flush=True)
    try:
        _execv_self()
    except Exception as e:
        print("[reload] 原地重载失败（本次更新已落盘，请手动重启服务）：%s" % e, flush=True)


def schedule_reload(delay=1.5, wait_judge=True):
    """在后台延迟 delay 秒重载（先让 HTTP 响应发完）。返回是否已排上。"""
    global _LAST_RESTART
    now = time.time()
    with _RESTART_LOCK:
        if now - _LAST_RESTART < 15:
            return True          # 刚刚已经排过，不重复排
        _LAST_RESTART = now
    threading.Thread(target=_do_reload, args=(delay, wait_judge),
                     daemon=True, name="hot-reload").start()
    return True


def restart_service():
    """「重启服务」按钮：默认原地热重载（无需 sudo），配置了 HYWOJ_RESTART_CMD 则用命令。"""
    schedule_reload(delay=1.5, wait_judge=True)
    if restart_mode() == "command":
        return "已发出重启命令（%s），几秒后站点会自动恢复；本页稍后可手动刷新。" % RESTART_CMD
    return ("已原地重载服务（不需要 sudo），几秒后新代码生效；"
            "正在跑的评测会先跑完再切（最多等 %d 秒）。" % RELOAD_WAIT_JUDGE)
