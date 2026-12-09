# -*- coding: utf-8 -*-
"""hywOJ 核心：从 GitHub 仓库拉取代码并与服务器现有代码合并（「更新服务」）。

只在站点目录本身是 git 仓库时可用：

    git fetch --no-tags --prune <repo> <branch>      # 公开仓库走 HTTPS，不需要 SSH
    git merge --ff-only FETCH_HEAD                   # 能快进就快进
    git merge --no-edit FETCH_HEAD                   # 有分叉时做三方合并，冲突则回滚

几条硬规矩：
* 只看**已跟踪文件的改动**（--untracked-files=no）——data/、run/ 等运行时目录
  在 .gitignore 里，不会也不该挡住更新；
* 合并失败一定 `git merge --abort`，绝不让仓库停在半合并状态；
* 更新只改代码文件，重启服务后才生效（重启命令由 HYWOJ_RESTART_CMD 指定）。
"""
import os, re, shutil, subprocess, time, threading

from .common import BASE

UPDATE_CONFIRM_WORD = "更新服务"
RESTART_CONFIRM_WORD = "重启服务"

# 仓库地址 / 分支：公开仓库默认走 HTTPS（git fetch 对匿名公开库可用，不需要 SSH 凭据）
UPDATE_REPO = (os.environ.get("HYWOJ_UPDATE_REPO")
               or "https://github.com/traveler-end-future/hywOJ.git").strip()
UPDATE_BRANCH = (os.environ.get("HYWOJ_UPDATE_BRANCH") or "main").strip()
# 更新后重启服务用。留空时面板只提示「请手动重启」，不显示重启按钮。
RESTART_CMD = (os.environ.get("HYWOJ_RESTART_CMD") or "").strip()
GIT_TIMEOUT = int(os.environ.get("HYWOJ_UPDATE_TIMEOUT") or 300)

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


def repo_info():
    """站点目录的 git 状态（给面板展示，任何一步失败都不抛异常）。"""
    info = {"git": bool(_GIT), "git_path": git_path(), "repo": UPDATE_REPO,
            "branch_configured": UPDATE_BRANCH, "base": str(BASE),
            "is_repo": (BASE / ".git").exists(), "branch": "", "head": "",
            "dirty": [], "error": "", "restart_cmd": RESTART_CMD}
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
        raise RuntimeError("本地有 %d 个已跟踪文件被改动过（未提交），为避免覆盖服务器上的手动修改，"
                           "本次更新已取消。请先在服务器上 git status 查看并提交/还原：\n%s"
                           % (len(dirty_lines), _tail("\n".join(dirty_lines[:20]), 600)))
    if not branch or branch == "HEAD":
        raise RuntimeError("当前处于游离 HEAD（detached），无法合并。"
                           "请先在服务器上 git checkout main 再更新。")
    if branch != UPDATE_BRANCH:
        step(10, "注意：当前分支 %s 与更新的分支 %s 不同，仍按当前分支合并" % (branch, UPDATE_BRANCH))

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
        return {"state": "uptodate", "old": old[:10], "new": remote[:10],
                "files": 0, "stat": "", "log": log}

    ff = _git("merge-base", "--is-ancestor", "HEAD", remote, timeout=60)[0] == 0
    if ff:
        step(55, "可以快进，直接快进到远端…")
        rc, out, err = _git("merge", "--ff-only", remote)
    else:
        step(55, "本地与远端有分叉，做三方合并…")
        rc, out, err = _git("merge", "--no-edit", remote)
    if rc != 0:
        # 冲突（或无共同祖先）：先收集冲突文件，再回滚
        _rc, conflicts, _e = _git("diff", "--name-only", "--diff-filter=U", timeout=60)
        _git("merge", "--abort", timeout=60)
        detail = _tail(err or out)
        if conflicts.strip():
            detail = "冲突文件：\n%s\n\n%s" % (_tail(conflicts, 600), detail)
        raise RuntimeError("合并失败，已回滚到更新前的状态（提交 %s）。请在服务器上手动处理：\n%s"
                           % (old[:10], detail))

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
    step(100, "代码已更新，重启服务后生效")
    return {"state": "updated", "old": old[:10], "new": (new or "")[:10],
            "files": n_files, "added": n_ins, "removed": n_del,
            "stat": _tail(stat, 4000), "log": log}


def restart_configured():
    return bool(RESTART_CMD)


def restart_service():
    """在后台延迟 1.5 秒执行重启命令（先让 HTTP 响应发完），返回提示文本。"""
    global _LAST_RESTART
    if not RESTART_CMD:
        raise RuntimeError("没有配置重启命令。请在启动脚本里设置环境变量 "
                           "HYWOJ_RESTART_CMD（例如 systemctl restart hywoj），"
                           "或在服务器上手动重启服务。")
    now = time.time()
    with _RESTART_LOCK:
        if now - _LAST_RESTART < 30:
            return "重启命令刚刚已经发过，请等站点恢复后刷新本页。"
        _LAST_RESTART = now

    def _go():
        time.sleep(1.5)
        try:
            subprocess.Popen(RESTART_CMD, shell=True, start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            pass

    threading.Thread(target=_go, daemon=True).start()
    return "已发出重启命令（%s），几秒后站点会自动恢复；本页稍后可手动刷新。" % RESTART_CMD
