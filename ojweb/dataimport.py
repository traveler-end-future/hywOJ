# -*- coding: utf-8 -*-
"""hywOJ Web 子模块：管理面板「数据导入」的任务状态与页面片段。

来自 upstream：超管上传数据快照包整体覆写 data/；本模块只负责内存任务状态、
进度轮询与卡片 HTML，真正的解压/替换在 ojcore.dataio。
"""
import os, time, threading

import oj_core as core

from .state import *
from .assets import esc

# ===================== 管理面板 · 数据导入（快照包整体覆写） =====================
IMPORT_CONFIRM_WORD = "覆盖导入"
_IMPORT_JOBS = {}                 # job_id -> {state, text, pct, started, result}
_IMPORT_JOBS_LOCK = threading.Lock()


def import_job_snapshot(job_id):
    with _IMPORT_JOBS_LOCK:
        rec = _IMPORT_JOBS.get(str(job_id or ""))
        if not rec:
            return {"state": "unknown", "text": "任务不存在或服务器已重启", "pct": 0}
        return {"state": rec["state"], "text": rec["text"], "pct": rec["pct"],
                "result": rec.get("result")}


def _import_counts_text(counts):
    names = [("users", "用户"), ("problems", "题目"), ("submissions", "提交"),
             ("problem_lists", "题单"), ("tickets", "工单"), ("discussions", "讨论"),
             ("articles", "专栏"), ("contests", "比赛")]
    parts = [f"{label} {counts[k]}" for k, label in names if isinstance(counts.get(k), int) and counts[k] >= 0]
    return " · ".join(parts)


def _run_import_job(job_id, zip_path, keep_source=False):
    """后台线程：解压校验并把 data/ 整体换掉。前端轮询 /admin/import_status 看进度。

    keep_source=True 时不清掉源文件——直接把服务器 run/snapshots/ 里的快照拿来导入时，
    那份包要留着继续可下载 / 可再次导入。
    """
    def progress(pct, text):
        with _IMPORT_JOBS_LOCK:
            rec = _IMPORT_JOBS.get(job_id)
            if rec:
                rec["pct"] = max(0, min(99, int(pct)))
                rec["text"] = text

    state, msg, result = "error", "", None
    try:
        stats = core.import_data_package(zip_path, progress=progress)
        counts = stats.get("counts") or {}
        msg = (f"导入完成：解压 {stats['files']} 个文件（{stats['unzip_mb']:.0f} MB），"
               f"已整体替换现有数据。{_import_counts_text(counts)}")
        if stats.get("backup"):
            msg += f"；旧数据备份在 {stats['backup']}（仅保留最近一份，确认无误后可手动删除）"
        state, result = "done", stats
    except Exception as e:
        msg = f"导入失败：{e or e.__class__.__name__}（现有数据保持原样）"
    finally:
        core.IMPORT_FLAG.clear()
        if not keep_source:
            try:
                os.unlink(str(zip_path))
            except OSError:
                pass
    with _IMPORT_JOBS_LOCK:
        rec = _IMPORT_JOBS.get(job_id)
        if rec:
            rec.update({"state": state, "text": msg, "pct": 100, "result": result})


_IMPORT_CARD_BODY = """<div class="card"><h2>数据导入（整体覆写）</h2>
<p class="meta">上传本站导出的数据快照包（<code>.zip</code>，内含 <code>data/oj.db</code>、
<code>data/problems/</code>、<code>data/users/</code>）。服务器会先解压到临时目录并校验数据库，
通过后把整个 <code>data/</code> 目录替换掉——数据库、题目与测试数据、用户目录一次到位。</p>
<div class="rulebox danger">
<span class="rule-badge danger">危险操作</span>导入成功后本站现有的账号、提交、题目、工单、题单等<b>全部按包内数据为准</b>，
现有内容会被搬走并删除（只保留最近一份 <code>data_backup_*</code> 备份目录，确认无误后可手动删掉）。
导入期间站点会短暂显示「正在导入数据」并拒绝其它操作。</div>
<p class="meta">包内结构（与「导出数据」一致）：<code>data/oj.db</code> +
<code>data/problems/&lt;id&gt;/…</code> + <code>data/users/&lt;uid&gt;_&lt;用户名&gt;/…</code>；
也接受把 <code>oj.db</code>、<code>problems/</code>、<code>users/</code> 直接放在压缩包根目录。</p>
<form method="post" action="/admin/import_data" enctype="multipart/form-data" data-big-upload
      data-confirm="确定用包内数据整体覆写现有数据？现有账号与提交会被替换，旧数据只保留一份备份。">
<label>数据快照包（.zip）</label>
<input type="file" name="datafile" accept=".zip,application/zip" required>
<label style="margin-top:10px">确认口令（请输入 <code>覆盖导入</code> 四个字）</label>
<input name="confirm" required autocomplete="off" placeholder="覆盖导入">
<div style="margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
<button class="btn red" type="submit">开始导入并覆写</button>
<span class="up-status meta"></span></div>
</form>
<p class="meta" style="margin-top:6px">选中文件即自动分片上传（每片 4 MB、失败自动重试），
总大小 __MAXTXT__；解压后总量也不设上限（按服务器磁盘剩余空间）。
需要限制时可用 <code>HYWOJ_IMPORT_MAX_MB</code> / <code>HYWOJ_IMPORT_MAX_GB</code> 收紧。</p>
</div>"""

_IMPORT_JOB_CARD = """<div class="card"><h2>导入进度</h2>
<div id="importPhase" class="meta">准备中…</div>
<div style="height:10px;background:#e6eef8;border-radius:6px;overflow:hidden;margin:10px 0">
<div id="importBar" style="height:100%;width:0%;background:#2f6db5;transition:width .3s"></div></div>
<div id="importOut"></div></div>
<script>
(function(){
  var job = "__JOB__";
  var bar = document.getElementById('importBar');
  var ph = document.getElementById('importPhase');
  var out = document.getElementById('importOut');
  function done(ok, text){
    bar.style.background = ok ? '#1f9d55' : '#c0392b';
    out.innerHTML = (ok ? '<div class="flash">' : '<div class="err">') + text + '</div>';
  }
  function tick(){
    fetch('/admin/import_status?job=' + encodeURIComponent(job), {credentials:'same-origin'})
      .then(function(r){ return r.json(); })
      .then(function(j){
        if (j.state === 'unknown') { ph.textContent = j.text; bar.style.background = '#94a3b8'; return; }
        ph.textContent = j.text || '';
        bar.style.width = (j.pct || 0) + '%';
        if (j.state === 'done') { done(true, j.text); return; }
        if (j.state === 'error') { done(false, j.text); return; }
        setTimeout(tick, 1200);
      })
      .catch(function(){ setTimeout(tick, 2500); });
  }
  tick();
})();
</script>"""


_SERVER_SNAP_HEAD = """<div class="card"><h2>用服务器上的快照导入</h2>
<p class="meta">「保存快照」生成的数据包会留在服务器 <code>run/snapshots/</code>
（只保留最近 __KEEP__ 份）。直接选一份就地导入，不必先下载到本地再上传，
适合「试了改动、发现不对，退回刚才那份备份」的场景。</p>"""

_SERVER_SNAP_FORM = """<form method="post" action="/admin/import_data"
      data-confirm="用选中的服务器快照整体覆写现有数据？现有账号与提交会被替换，旧数据只保留一份备份。">
<label>选择服务器上的快照</label>
<select name="server_name" required>__OPTIONS__</select>
<label style="margin-top:10px">确认口令（请输入 <code>覆盖导入</code> 四个字）</label>
<input name="confirm" required autocomplete="off" placeholder="覆盖导入" style="max-width:220px">
<div style="margin-top:12px"><button class="btn red" type="submit">用这份快照导入</button></div>
</form></div>"""

_SERVER_SNAP_EMPTY = """<p class="meta">服务器上还没有快照。先在「保存快照」生成一份，
生成后这里就能直接选择导入。</p>
<p><a class="btn grey sm" href="/manage?tab=snapshot">去生成快照</a></p></div>"""


def _server_snapshots_card():
    """列出 run/snapshots/ 里现有的快照，并给出「就地导入」表单。"""
    rows, options, items = "", "", []
    try:
        d = core.SNAPSHOT_DIR
        if d.exists():
            items = sorted([p for p in d.glob("hywoj_data_*.zip") if p.is_file()],
                           key=lambda x: x.stat().st_mtime, reverse=True)
    except OSError:
        items = []
    for p in items:
        try:
            st = p.stat()
        except OSError:
            continue
        when = time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime))
        mb = st.st_size / 1048576.0
        size = ("%.1f MB" % mb) if mb < 1024 else ("%.2f GB" % (mb / 1024.0))
        rows += ('<tr><td><code>%s</code></td><td class="nowrap">%s</td>'
                 '<td class="nowrap">%s</td></tr>' % (esc(p.name), when, size))
        options += ('<option value="%s">%s · %s · %s</option>'
                    % (esc(p.name), esc(p.name), when, size))
    if not items:
        return _SERVER_SNAP_HEAD.replace("__KEEP__", str(core.SNAPSHOT_KEEP)) + _SERVER_SNAP_EMPTY
    head = _SERVER_SNAP_HEAD.replace("__KEEP__", str(core.SNAPSHOT_KEEP))
    table = ('<table><tr><th>文件</th><th>生成时间</th><th>大小</th></tr>%s</table>' % rows)
    return head + table + _SERVER_SNAP_FORM.replace("__OPTIONS__", options)


def import_card_html(job_id=""):
    maxtxt = ("不限大小" if not IMPORT_MAX_UPLOAD_BYTES
              else "上限 " + human_size(IMPORT_MAX_UPLOAD_BYTES))
    body = _IMPORT_CARD_BODY.replace("__MAXTXT__", maxtxt)
    job_id = str(job_id or "").strip()
    if job_id:
        body += _IMPORT_JOB_CARD.replace("__JOB__", esc(job_id))
    return body + _server_snapshots_card()


# 导入期间的占位页：完全静态，不碰数据库（此刻 data/ 可能正被换掉）
_IMPORT_WAIT_HTML = """<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="4"><title>正在导入数据 - hywOJ</title>
<style>body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#f6f9fd;
color:#222;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.box{background:#fff;border:1px solid #dbe6f5;border-radius:8px;padding:28px 32px;max-width:540px;
box-shadow:0 2px 10px rgba(16,35,63,.06)}h1{margin:0 0 10px;font-size:20px;color:#10233f}
p{margin:6px 0;color:#475569;font-size:14px;line-height:1.7}</style>
</head><body><div class="box"><h1>正在导入数据…</h1>
<p>服务器正在用上传的快照整体替换数据库、题目数据与用户目录，通常几十秒到一两分钟。</p>
<p>本页每 4 秒自动刷新，完成后即可正常访问。</p></div></body></html>"""
