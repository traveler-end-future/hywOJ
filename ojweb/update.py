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
            msg = "已是最新版本（%s），没有需要合并的改动。" % result.get("new", "")
        else:
            msg = ("更新完成：%s → %s，共改动 %d 个文件（+%d/−%d 行）。"
                   % (result.get("old", "?"), result.get("new", "?"),
                      result.get("files", 0), result.get("added", 0), result.get("removed", 0)))
            msg += (" 代码已落盘，需要重启服务才会生效："
                    + ("点下面的「重启服务」即可。" if core.restart_configured()
                       else "请在服务器上执行重启（或设置 HYWOJ_RESTART_CMD 后这里会出现重启按钮）。"))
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
            rows += row("本地改动", '<span class="err">%d 个已跟踪文件被改过（更新会被拒绝）</span>'
                                    % len(dirty))
        else:
            rows += row("本地改动", "无")
        rows += row("站点目录", "<code>%s</code>" % esc(info.get("base") or ""))
    else:
        rows += row("站点目录", '<code>%s</code>' % esc(info.get("base") or "")
                    + ' <span class="err">不是 git 仓库</span>')
    restart = info.get("restart_cmd") or ""
    rows += row("重启命令", ("<code>%s</code>" % esc(restart)) if restart
                else '<span class="meta">未配置（设 HYWOJ_RESTART_CMD 后可一键重启）</span>')
    return '<table>%s</table>' % rows


_CARD = """<div class="card"><h2>更新服务（从 GitHub 拉取合并）</h2>
<p class="meta">在服务器的站点目录里执行 <code>git fetch</code> +
<code>merge</code>，把 GitHub 上的最新代码合并进来：能快进就快进，有分叉就做三方合并，
冲突时自动回滚、不动现有代码。公开仓库走 HTTPS，<b>不需要 SSH 凭据</b>；
如果是私有仓库，请先在服务器上配好凭据（或把 <code>HYWOJ_UPDATE_REPO</code> 改成 SSH 地址），
否则会在「拉取」这一步报认证失败。</p>
__STATE__
<div class="rulebox"><b>说明</b>：只更新代码文件，<code>data/</code>（数据库、题目、用户目录）
与 <code>run/</code> 不会被碰；本地有未提交改动时会拒绝更新，避免覆盖服务器上的手动修改。
更新完成后<b>必须重启服务</b>才会生效。</div>
<form method="post" action="/admin/update_service" style="margin-top:10px">
<label>仓库地址</label>
<input name="repo" value="__REPO__" spellcheck="false" autocomplete="off">
<label style="margin-top:10px">确认口令（请输入 <code>__WORD__</code> 四个字）</label>
<input name="confirm" required autocomplete="off" placeholder="__WORD__" style="max-width:220px">
<div style="margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
<button class="btn blue" type="submit"
  onclick="return confirm('从 GitHub 拉取并合并到服务器现有代码？更新后需要重启服务才生效。')">拉取并合并更新</button>
</div></form>
</div>"""

_RESTART_BOX = """<div class="card"><h2>重启服务</h2>
<p class="meta">重启后新代码才会生效。命令由环境变量 <code>HYWOJ_RESTART_CMD</code> 提供
（例如 <code>systemctl restart hywoj</code>），这里只负责触发，不会改动任何数据。</p>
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
