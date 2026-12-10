# -*- coding: utf-8 -*-
"""hywOJ Web 子模块：管理面板「更新服务」的任务状态与页面片段。

真正的 git fetch/merge 在 ojcore.updater；这里只做后台任务、进度轮询与卡片 HTML。
面板入口在「数据导入」页，与导入共用「超管，或高级管理 + 备份权限」的门槛。
"""
import time, threading, secrets, urllib.parse

import oj_core as core

from .state import *
from .assets import esc

UPDATE_CONFIRM_WORD = core.UPDATE_CONFIRM_WORD          # 更新服务
RESTART_CONFIRM_WORD = core.RESTART_CONFIRM_WORD        # 重启服务

_UPDATE_JOBS = {}                 # job_id -> {state,text,pct,started,result}
_UPDATE_LOCK = threading.Lock()
_UPDATE_BUSY = False


def update_busy():
    return _UPDATE_BUSY


def update_job_snapshot(job_id):
    with _UPDATE_LOCK:
        rec = _UPDATE_JOBS.get(str(job_id or ""))
        if not rec:
            return {"state": "unknown", "text": "任务不存在或服务器已重启", "pct": 0}
        out = {"state": rec["state"], "text": rec["text"], "pct": rec["pct"]}
        if rec.get("result"):
            out["result"] = rec["result"]
        return out


def start_update_job(repo=""):
    """开一个后台更新任务，返回 (job_id, 错误信息)。repo 留空则用配置里的默认仓库。"""
    global _UPDATE_BUSY
    if core.IMPORT_FLAG.is_set():
        return "", "正在导入数据，等导入结束后再更新代码"
    try:
        repo = core.normalize_repo(repo)
    except Exception as e:
        return "", "%s" % (e or e.__class__.__name__)
    with _UPDATE_LOCK:
        if _UPDATE_BUSY:
            return "", "已有一个更新任务在进行，请等它完成"
        now = time.time()
        for k in [k for k, v in _UPDATE_JOBS.items() if now - v.get("started", now) > 86400]:
            _UPDATE_JOBS.pop(k, None)
        job_id = secrets.token_urlsafe(12)
        _UPDATE_JOBS[job_id] = {"state": "running", "text": "准备中…", "pct": 0,
                                "started": now, "result": None, "repo": repo}
        _UPDATE_BUSY = True
    threading.Thread(target=_run_update_job, args=(job_id, repo), daemon=True).start()
    return job_id, ""


def _run_update_job(job_id, repo=""):
    global _UPDATE_BUSY

    def progress(pct, text):
        with _UPDATE_LOCK:
            rec = _UPDATE_JOBS.get(job_id)
            if rec:
                rec["pct"] = max(0, min(99, int(pct)))
                rec["text"] = text

    state, msg, result = "error", "", None
    try:
        result = core.run_update(progress=progress, repo=repo)
        if result.get("state") == "uptodate":
            msg = "已是最新版本（%s），没有需要同步的改动。" % result.get("new", "")
        else:
            msg = ("更新完成：%s → %s，共改动 %d 个文件（+%d/−%d 行）。"
                   % (result.get("old", "?"), result.get("new", "?"),
                      result.get("files", 0), result.get("added", 0), result.get("removed", 0)))
            if result.get("reloaded"):
                msg += " 已原地重载新代码（不需要 sudo），几秒后生效。"
            else:
                msg += " 代码已落盘；自动重载被关闭，请点下面的「重启服务」生效。"
        state = "done"
    except Exception as e:
        msg = "更新失败：%s" % (e or e.__class__.__name__)
    finally:
        with _UPDATE_LOCK:
            rec = _UPDATE_JOBS.get(job_id)
            if rec:
                rec.update({"state": state, "text": msg, "pct": 100, "result": result})
            _UPDATE_BUSY = False


def _state_rows(info):
    """当前仓库状态：仓库 / 分支 / 提交 / 本地改动 / 重启命令。"""
    def row(k, v, cls=""):
        return ('<tr><th style="width:130px">%s</th><td%s>%s</td></tr>'
                % (esc(k), (' class="%s"' % cls) if cls else "", v))

    rows = row("仓库地址", '<code>%s</code>' % esc(info.get("repo") or "—"))
    if info.get("git"):
        rows += row("git", '<code>%s</code>' % esc(info.get("git_path") or "git"))
    else:
        rows += row("git", '<span class="err">未安装</span>（先执行 apt install git / dnf install git）')
    if info.get("is_repo"):
        rows += row("当前分支", "<code>%s</code>" % esc(info.get("branch") or "—"))
        rows += row("当前提交", "<code>%s</code>" % esc(info.get("head") or "—"))
        dirty = info.get("dirty") or []
        if dirty:
            rows += row("本地改动", '<span class="err">%d 个已跟踪文件被改过（更新时会被强制覆盖）</span>'
                                    % len(dirty))
        else:
            rows += row("本地改动", "无")
        rows += row("站点目录", "<code>%s</code>" % esc(info.get("base") or ""))
    else:
        rows += row("站点目录", '<code>%s</code>' % esc(info.get("base") or "")
                    + ' <span class="err">不是 git 仓库</span>')
    mode = info.get("restart_mode") or "execv"
    if mode == "command":
        rows += row("重启方式", "外部命令 <code>%s</code>" % esc(info.get("restart_cmd") or ""))
    else:
        rows += row("重启方式", "原地热重载（<code>os.execv</code>，<b>不需要 sudo</b>）")
    rows += row("更新后自动生效", "是" if info.get("auto_reload") else
                '<span class="err">否</span>（<code>HYWOJ_UPDATE_AUTORELOAD=0</code>）')
    return '<table>%s</table>' % rows


_CARD = """<div class="card"><h2>更新服务（从 GitHub 拉取同步）</h2>
<p class="meta">在服务器的站点目录里执行 <code>git fetch</code> +
<code>reset --hard</code>，直接把工作区对齐到 GitHub 上的最新提交：<b>本地被手动改过的
已跟踪文件会被强制覆盖</b>（服务器上曾经 sudo 误改留下的脏文件不会再挡住更新）。
公开仓库走 HTTPS，<b>不需要 SSH 凭据</b>；私有仓库请先在服务器上配好凭据
（或把 <code>HYWOJ_UPDATE_REPO</code> 改成 SSH 地址）。</p>
__STATE__
<div class="rulebox"><b>说明</b>：只动代码文件，<code>data/</code>（数据库、题目、用户目录）
与 <code>run/</code> 不会被碰（它们在 <code>.gitignore</code> 里）。
更新完成后<b>自动原地重载</b>，新代码几秒内生效，<b>不需要 sudo、不需要 systemctl</b>；
正在跑的评测会先跑完再切换。「重启服务」是一个独立功能，随时可以单独用。</div>
<form method="post" action="/admin/update_service" style="margin-top:10px">
<label>仓库地址</label>
<input name="repo" value="__REPO__" spellcheck="false" autocomplete="off">
<label style="margin-top:10px">确认口令（请输入 <code>__WORD__</code> 四个字）</label>
<input name="confirm" required autocomplete="off" placeholder="__WORD__" style="max-width:220px">
<div style="margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
<button class="btn blue" type="submit"
  onclick="return confirm('从 GitHub 拉取并强制同步到服务器？服务器上被改过的代码文件会被覆盖，更新后自动重载生效。')">拉取并同步更新</button>
</div></form>
</div>"""

_RESTART_BOX = """<div class="card"><h2>重启服务</h2>
<p class="meta">重新加载代码（默认用 <code>os.execv</code> 原地热重载，<b>不需要 sudo</b>；
配置了 <code>HYWOJ_RESTART_CMD</code> 则改用该命令）。只重启进程，不会改动任何数据，
正在跑的评测会先跑完再切。</p>
<form method="post" action="/admin/restart_service">
<label>确认口令（请输入 <code>__WORD__</code> 四个字）</label>
<input name="confirm" required autocomplete="off" placeholder="__WORD__" style="max-width:220px">
<div style="margin-top:12px"><button class="btn red" type="submit"
  onclick="return confirm('现在重启服务？站点会中断几秒。')">立即重启</button></div>
</form></div>"""

_JOB_CARD = """<div class="card"><h2>更新进度</h2>
<div id="upPhase" class="meta">准备中…</div>
<div style="height:10px;background:#e6eef8;border-radius:6px;overflow:hidden;margin:10px 0">
<div id="upBar" style="height:100%;width:0%;background:#2f6db5;transition:width .3s"></div></div>
<div id="upOut" class="meta"></div></div>
<script>
(function(){
  var job = "__JOB__";
  var bar = document.getElementById('upBar');
  var ph = document.getElementById('upPhase');
  var out = document.getElementById('upOut');
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function tick(){
    fetch('/admin/update_status?job=' + encodeURIComponent(job), {credentials:'same-origin'})
      .then(function(r){ return r.json(); })
      .then(function(j){
        if (j.state === 'unknown') { ph.textContent = j.text; bar.style.background = '#94a3b8'; return; }
        ph.textContent = j.text || '';
        bar.style.width = (j.pct || 0) + '%';
        if (j.state === 'done') {
          bar.style.background = '#1f9d55';
          var html = '<div class="flash">' + esc(j.text) + '</div>';
          if (j.result && j.result.stat) {
            html += '<pre style="margin-top:8px;max-height:260px;overflow:auto">'
                  + esc(j.result.stat) + '</pre>';
          }
          html += '<div style="margin-top:8px"><a class="btn grey sm" href="/manage?tab=import">刷新页面</a></div>';
          out.innerHTML = html;
          return;
        }
        if (j.state === 'error') {
          bar.style.background = '#c0392b';
          out.innerHTML = '<div class="err">' + esc(j.text) + '</div>';
          return;
        }
        setTimeout(tick, 1200);
      })
      .catch(function(){ setTimeout(tick, 2500); });
  }
  tick();
})();
</script>"""


def update_card_html(job_id="", msg=""):
    """「更新服务」卡：仓库状态 + 口令确认 + （可选）重启按钮 + 进度块。"""
    info = core.repo_info()
    flash = '<div class="flash">%s</div>' % esc(msg) if msg else ""
    body = _CARD.replace("__STATE__", _state_rows(info) + flash) \
                 .replace("__REPO__", esc(info.get("repo") or "")) \
                 .replace("__WORD__", UPDATE_CONFIRM_WORD)
    # 不是 git 仓库 / 没有 git：后端照样会给出精确报错，这里先提示原因
    if not info.get("is_repo") or not info.get("git"):
        body = body.replace("拉取并合并更新", "尝试更新（会提示原因）")
    if core.restart_configured():
        body += _RESTART_BOX.replace("__WORD__", RESTART_CONFIRM_WORD)
    job_id = str(job_id or "").strip()
    if job_id:
        body += _JOB_CARD.replace("__JOB__", esc(job_id))
    return body
