# -*- coding: utf-8 -*-
"""hywOJ Web 子模块：GET 路由。

由原 oj_server.py 按页面资产 / 路由 / 上传 / 基础 Handler 拆分，行为不变。
"""

import os, sys, json, html, urllib.parse, re, time, threading, secrets, shutil
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime

import oj_core as core

from .state import *
from .assets import *
from .assets import _first_diff
from .jobs import *





class GetSiteRoutesMixin:
    def _get_site(self, path, user, conn, c):
        if path == "/":
            quote = core.random_quote()
            quote_card = ""
            if quote:
                qauth = ('<div class="qauth">%s</div>' % esc(quote["author"])) if quote.get("author") else ""
                quote_card = ('<div class="card quote-card"><div class="qmark">&ldquo;</div>'
                              '<div style="flex:1"><div class="qtext">%s</div>%s</div></div>'
                              % (esc(quote["text"]), qauth))
            posts = self.visible_posts(user, core.list_posts(limit=10), c)
            items = ""
            for p in posts:
                tag = self.board_tag(p)
                pin = '<span class="pin-badge">置顶</span>' if ("pinned" in p.keys() and p["pinned"]) else ""
                items += f"""<div class="post-item">{pin}{tag}
<a class="post-title" href="/discuss/{p['id']}">{esc(p['title'])}</a>
<div class="meta">{self.shown(p)} · {esc(p['created_at'])} · 回复 {p['replies']}</div></div>"""
            new_tab = ('<a class="tab" href="/discuss/new">发表讨论</a>' if user else "")
            # 首页展示最近创建的 3 场比赛（隐藏域比赛只对作者/赛管可见）
            now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            latest_contests = [r for r in c.execute(
                "SELECT ct.*,u.nickname FROM contests ct JOIN users u ON ct.owner_uid=u.uid "
                "ORDER BY ct.id DESC LIMIT 50").fetchall()
                if core.can_see_row(user, r, "contest")][:3]
            contest_items = ""
            for r in latest_contests:
                state = ("进行中" if r["start_time"] <= now <= r["end_time"]
                         else ("未开始" if now < r["start_time"] else "已结束"))
                contest_items += f"""<div class="post-item"><span class="tag">{state}</span>
<a class="post-title" href="/contest/{r['id']}">{esc(r['title'])}</a>
<div class="meta">{esc(r['start_time'])} ~ {esc(r['end_time'])} · 举办者 {self.shown(r, 'nickname', 'owner_uid')}</div></div>"""
            contest_card = f"""<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
<h2 style="margin:0">最新比赛</h2><a class="meta" href="/contests">全部比赛 »</a></div>
{contest_items or '<p class="meta">暂无比赛</p>'}</div>"""
            friends = core.FRIEND_LINKS
            friend_html = "".join(
                f'<a class="tag" href="{esc(l["url"])}" target="_blank" '
                f'rel="noopener noreferrer">{esc(l["name"])}</a>' for l in friends)
            friend_card = ('<div class="card"><h2>友链</h2>'
                           f'<div class="btnline">{friend_html}</div></div>') if friends else ""
            body = f"""<div class="tabs"><a class="tab sel" href="/">最新讨论</a>
<a class="tab" href="/discuss">全部讨论</a>{new_tab}</div>
{quote_card}
<div class="card"><h1>最新讨论</h1>
{items or '<p class="meta">还没有讨论，来发第一条吧。</p>'}</div>
{contest_card}
{friend_card}"""
            conn.close()
            return self.send(200, page("首页", body, user, "home"))

        # ---------- 全局搜索 ----------
        if path == "/search":
            q = self.params().get("q", "").strip()[:80]
            search_form = f"""<div class="card"><form method="get" action="/search" class="row" style="align-items:end">
<div style="flex:3"><label>全局搜索</label><input name="q" value="{esc(q)}"
 placeholder="用户名 / UID / 专栏标题 / 题号 / 讨论关键字"></div>
<div style="flex:0 0 auto"><button class="btn" type="submit">搜索</button>
<a href="/search" class="btn grey">清空</a></div></form>
<p class="meta" style="margin:8px 0 0">同时搜索用户、专栏、题目和讨论。</p></div>"""
            if not q:
                body = f"""<h1>全局搜索</h1>{search_form}
<div class="card"><h2>可以搜什么</h2>
<p>输入 <b>用户名 / 昵称 / UID</b> 查找用户，输入 <b>标题或正文关键字</b> 查找专栏和讨论，
输入 <b>题号、标题或标签</b> 查找题目。</p></div>"""
                conn.close()
                return self.send(200, page("搜索", body, user))

            kw = "%" + q + "%"
            users = c.execute("""SELECT uid,username,nickname,rating FROM users
                WHERE username LIKE ? OR nickname LIKE ? OR CAST(uid AS TEXT)=?
                ORDER BY uid LIMIT 10""", (kw, kw, q)).fetchall()
            articles = [a for a in c.execute(
                "SELECT * FROM articles WHERE title LIKE ? OR content LIKE ? ORDER BY id DESC LIMIT 200",
                (kw, kw)).fetchall() if core.article_listable(a, user)][:10]
            problems = c.execute("""SELECT * FROM problems
                WHERE domain='public' AND (title LIKE ? OR tags LIKE ? OR CAST(id AS TEXT) LIKE ?)
                ORDER BY id DESC LIMIT 10""", (kw, kw, kw)).fetchall()
            posts = c.execute("""SELECT d.*,(SELECT COUNT(*) FROM discussion_replies r
                    WHERE r.post_id=d.id) AS replies
                FROM discussions d WHERE d.title LIKE ? OR d.content LIKE ?
                ORDER BY d.id DESC LIMIT 300""", (kw, kw)).fetchall()
            posts = self.visible_posts(user, posts, c)[:10]

            user_items = ""
            for u in users:
                nick = u["nickname"] or ""
                nick_txt = (f' · 昵称 {esc(nick)}' if nick and nick != u["username"] else "")
                user_items += f"""<div class="post-item">
<a class="post-title" href="/user/{u['uid']}">{self.shown(u)}</a>
<div class="meta">UID {u['uid']}{nick_txt} · Rating {self.rating_badge(u['rating'])}</div></div>"""
            article_items = ""
            for a in articles:
                label = core.ARTICLE_CATEGORY_LABELS.get(a["category"], a["category"])
                article_items += f"""<div class="post-item"><span class="tag">{esc(label)}</span>
<a class="post-title" href="/article/{a['id']}">{esc(a['title'])}</a>
<div class="meta">{self.shown(a)} · {esc(a['created_at'])}</div></div>"""
            problem_items = ""
            for p in problems:
                problem_items += f"""<div class="post-item"><span class="meta">#{p['id']}</span>
<a class="post-title" href="/problem/{p['id']}">{esc(p['title'])}</a>
<div class="meta">{self.diff_badge(p['difficulty'])} {self.tag_badges(p['tags'])}</div></div>"""
            post_items = ""
            for p in posts:
                tag = self.board_tag(p)
                pin = '<span class="pin-badge">置顶</span>' if ("pinned" in p.keys() and p["pinned"]) else ""
                post_items += f"""<div class="post-item">{pin}{tag}
<a class="post-title" href="/discuss/{p['id']}">{esc(p['title'])}</a>
<div class="meta">{self.shown(p)} · {esc(p['created_at'])} · 回复 {p['replies']}</div></div>"""

            body = f"""<h1>全局搜索</h1>{search_form}
<p class="meta">关键字：<b>{esc(q)}</b>（每类最多显示 10 条）</p>
<div class="card"><h2>用户</h2>{user_items or '<p class="meta">没有匹配的用户</p>'}</div>
<div class="card"><h2>专栏</h2>{article_items or '<p class="meta">没有匹配的专栏文章</p>'}</div>
<div class="card"><h2>题目</h2>{problem_items or '<p class="meta">没有匹配的题目</p>'}</div>
<div class="card"><h2>讨论</h2>{post_items or '<p class="meta">没有匹配的讨论</p>'}</div>"""
            conn.close()
            return self.send(200, page("搜索", body, user))

        # ---------- 讨论区 ----------
        if path == "/discuss" or path.startswith("/discuss?"):
            q = self.params()
            board = q.get("board", "").strip()
            pid_filter = q.get("problem_id", "").strip()
            if not pid_filter.isdigit():      # 非法题号直接忽略筛选，不抛异常
                pid_filter = ""
            posts = core.list_posts(board if board in core.DISCUSSION_BOARD_LABELS else None,
                                    pid_filter or None, limit=1000000)
            posts = self.visible_posts(user, posts, c)
            posts, pager = self.paginate(posts)
            items = ""
            for p in posts:
                tag = self.board_tag(p)
                pin = '<span class="pin-badge">置顶</span>' if ("pinned" in p.keys() and p["pinned"]) else ""
                items += f"""<div class="post-item">{pin}{tag}
<a class="post-title" href="/discuss/{p['id']}">{esc(p['title'])}</a>
<div class="meta">{self.shown(p)} · {esc(p['created_at'])} · 回复 {p['replies']}</div></div>"""
            bsel = "".join(f'<option value="{v}" {"selected" if v==board else ""}>{n}</option>'
                           for v, n in (("", "全部"),) + core.DISCUSSION_BOARDS)
            new_tab = ('<a class="tab" href="/discuss/new">+ 发表讨论</a>' if user else "")
            body = f"""<div class="tabs"><a class="tab sel" href="/discuss">讨论区</a>{new_tab}</div>
<div class="card"><form method="get" action="/discuss" class="row" style="align-items:end">
<div><label>版块</label><select name="board">{bsel}</select></div>
<div><label>题目编号（题目版）</label><input name="problem_id" value="{esc(pid_filter)}" placeholder="如 4"></div>
<div style="flex:0 0 auto"><button class="btn" type="submit">筛选</button><a href="/discuss" class="btn grey">重置</a></div></form></div>
<div class="card">{items or '<p class="meta">暂无讨论</p>'}{pager}</div>"""
            conn.close()
            return self.send(200, page("讨论区", body, user, "discuss"))

        if path == "/discuss/new":
            if self.need_login(user):
                conn.close()
                return
            rows = c.execute("SELECT id,title,domain,owner_uid FROM problems ORDER BY id").fetchall()
            opts = "".join(f'<option value="{r["id"]}">{r["id"]}. {esc(r["title"])}</option>'
                           for r in rows if core.can_see_row(user, r, "problem"))
            notice_opt = ('<option value="notice">站务版（仅管理员，需手动置顶）</option>'
                          if core.user_level(user) != "user" else "")
            if core.is_muted(user):
                body = (f'<h1>发表讨论</h1><div class="mutebox"><b>你当前处于禁言状态（{esc(core.mute_left_text(user))}）</b>'
                        f'<br>禁言期间无法发布讨论与回复。如需解除，请提交「权限变更」工单说明情况。</div>'
                        f'<div class="card"><a class="btn" href="/tickets/new?kind=perm">提交权限变更工单</a> '
                        f'<a class="btn grey" href="/discuss">返回讨论区</a></div>')
                conn.close()
                return self.send(200, page("发表讨论", body, user, "discuss"))
            body = f"""<h1>发表讨论</h1>
<div class="card"><form method="post" action="/discuss/new">
<label>版块</label><select name="board" id="boardSel" onchange="document.getElementById('pidRow').style.display=this.value==='problem'?'':'none'">
{notice_opt}<option value="academic">学术版（其他问题）</option><option value="problem">题目版（绑定题号）</option></select>
<div id="pidRow" style="display:none"><label>题目编号</label><select name="problem_id">{opts}</select></div>
<label>标题</label><input name="title" required>
<label>内容（支持 Markdown）</label><textarea name="content" rows="10" placeholder="支持 Markdown；用 @用户名 可以让对方收到通知" required data-md-mentions data-md-preview></textarea>
<div style="margin-top:14px"><button class="btn" type="submit">发布</button>
<a href="/discuss" class="btn grey">取消</a></div></form></div>"""
            conn.close()
            return self.send(200, page("发表讨论", body, user, "discuss"))

        m = re.fullmatch(r"/discuss/(\d+)", path)
        if m:
            pid = int(m.group(1))
            post = core.get_post(pid)
            if not post:
                conn.close()
                return self.send(404, page("404", "<div class='card'>讨论不存在</div>", user))
            if post["board"] == "problem" and not self.visible(user, "problem", post["problem_id"]):
                conn.close()
                return self.hidden_404(user, "讨论")
            tag = self.board_tag(post)
            is_pin = bool("pinned" in post.keys() and post["pinned"])
            pin_badge = '<span class="pin-badge">置顶</span>' if is_pin else ""
            replies = core.list_replies(pid)
            rhtml = ""
            for r in replies:
                # 评论删除：作者本人恒可删自己的评论，讨论/提交管理可删他人评论
                rdel = ""
                if user and core.can_delete_reply(user, r):
                    rdel = (f'<form class="inline" method="post" '
                            f'action="/discuss/{pid}/reply/{r["id"]}/delete" '
                            f"onsubmit=\"return confirm('删除这条评论？')\">"
                            f'<button class="btn red sm" type="submit">删除</button></form>')
                rhtml += (f'<div class="post-item"><b>{self.shown(r)}</b> '
                          f'<span class="meta">{esc(r["created_at"])}</span> {rdel}'
                          f'<div class="post-body">{self.md_mentions(r["content"])}</div></div>')
            admin_del = ""
            if core.can_pin_post(user, post):
                admin_del += (f'<form class="inline" method="post" action="/discuss/{pid}/pin">'
                              f'<input type="hidden" name="on" value="{0 if is_pin else 1}">'
                              f'<button class="btn blue sm" type="submit">'
                              f'{"撤销置顶" if is_pin else "置顶"}</button></form>')
            if core.can_edit_post(user, post):
                admin_del += (f'<a class="btn sm" href="/discuss/{pid}/edit">编辑</a>')
            if core.can_delete_post(user, post):
                admin_del += (f'<form class="inline" method="post" action="/discuss/{pid}/delete" '
                              f'onsubmit="return confirm(\'删除该讨论？\')">'
                              f'<button class="btn red sm" type="submit">删除</button></form>')
            reply_form = ""
            if user:
                if core.is_muted(user):
                    reply_form = (f'<div class="mutebox">你当前处于禁言状态（{esc(core.mute_left_text(user))}），无法回复讨论。'
                                  f'<a href="/tickets/new?kind=perm">提交权限变更工单申请解除 →</a></div>')
                else:
                    reply_form = (f"""<div class="card"><h3>回复</h3><form method="post" action="/discuss/{pid}/reply">
<textarea name="content" rows="4" placeholder="支持 Markdown，可用 @用户名 通知对方" required data-md-mentions data-md-preview></textarea>
<div style="margin-top:10px"><button class="btn" type="submit">回复</button></div></form></div>""")
            body = f"""<div class="tabs"><a class="tab" href="/discuss">← 返回讨论区</a></div>
<div class="card">{pin_badge}{tag}<h1>{esc(post['title'])}</h1>
<p class="meta">{self.shown(post)} · {esc(post['created_at'])}</p>
<div class="post-body">{self.md_mentions(post['content'])}</div><div style="margin-top:12px">{admin_del}</div></div>
{reply_form}
<div class="card"><h2>回复（{len(replies)}）</h2>{rhtml or '<p class="meta">暂无回复</p>'}</div>"""
            conn.close()
            return self.send(200, page(post["title"], body, user, "discuss"))

        m = re.fullmatch(r"/discuss/(\d+)/edit", path)
        if m:
            pid = int(m.group(1))
            post = core.get_post(pid)
            if not post:
                conn.close()
                return self.send(404, page("404", "<div class='card'>讨论不存在</div>", user))
            if not core.can_edit_post(user, post):
                conn.close()
                return self.send(403, page("403",
                    "<div class='card'><h1>无权限</h1>"
                    "<p>只有高级管理或超级管理员可以修改站务版帖子。</p>"
                    f"<a class='btn grey' href='/discuss/{pid}'>返回帖子</a></div>", user))
            body = f"""<h1>编辑站务帖</h1>
<div class="card"><form method="post" action="/discuss/{pid}/edit">
<label>标题</label><input name="title" value="{esc(post['title'])}" required maxlength="{core.MAX_TITLE_LEN}">
<label>内容（支持 Markdown）</label><textarea name="content" rows="14" required data-md-mentions data-md-preview>{esc(post['content'])}</textarea>
<div style="margin-top:14px"><button class="btn" type="submit">保存修改</button>
<a href="/discuss/{pid}" class="btn grey">取消</a></div></form></div>"""
            conn.close()
            return self.send(200, page("编辑站务帖", body, user, "discuss"))

        if path == "/login":
            if user:
                conn.close()
                return self.send(303, "", headers=[("Location", "/")])
            reg_btn = ('<a href="/register" class="btn grey">注册</a>'
                       if core.registration_open() else "")
            body = f"""<div class="card" style="max-width:440px;margin:40px auto"><h1>登录</h1>
<form method="post" action="/login"><label>用户名或 UID</label>
<input name="username" required autofocus placeholder="用户名，或 UID（如 3 / UID 3）">
<p class="meta" style="margin:-4px 0 10px">支持用户名与 UID 两种写法，忘记用户名时可直接用 UID 登录。</p>
<label>密码</label><input name="password" type="password" required>
<div style="margin-top:16px"><button class="btn" type="submit">登录</button>
{reg_btn}</div></form></div>"""
            conn.close()
            return self.send(200, page("登录", body, user, ""))

        if path == "/register":
            if user:
                conn.close()
                return self.send(303, "", headers=[("Location", "/")])
            if not core.registration_open():
                body = """<div class="card" style="max-width:460px;margin:40px auto">
<h1>注册已关闭</h1>
<p>本站当前已关闭新用户注册，已有账号仍可正常登录与使用。</p>
<p class="meta">如需注册，请联系本站管理员。</p>
<div style="margin-top:16px"><a class="btn" href="/login">登录</a>
<a class="btn grey" href="/">返回首页</a></div></div>"""
                conn.close()
                return self.send(403, page("注册已关闭", body, user, ""))
            # 公网与内网均开放自助注册（用户要求）
            body = """<div class="card" style="max-width:460px;margin:40px auto"><h1>注册</h1>
<form method="post" action="/register">
<label>用户名</label><input name="username" required pattern="[A-Za-z0-9_.\\-]{2,24}"
  title="只能包含英文字母、数字、下划线、短横线、点，长度 2~24 位">
<p class="meta" style="margin:-4px 0 10px">只能包含英文字母、数字、下划线、短横线、点，长度 2~24 位；不能含中文或 / \\ ? ! 等特殊字符（会影响文件路径）。</p>
<label>昵称</label><input name="nickname" maxlength="24">
<p class="meta" style="margin:-4px 0 10px">可选，显示用，可用中文。留空则与用户名相同。</p>
<label>密码</label><input name="password" type="password" required minlength="6" maxlength="64"
  title="6~64 位，可用字母、数字与 . - ? ! 等特殊字符，不能有空格或中文">
<p class="meta" style="margin:-4px 0 10px">长度 6~64 位，可用英文字母、数字与 <code>. - ? ! @ # $ %</code> 等特殊字符；不能含空格或中文。</p>
<div style="margin-top:16px"><button class="btn" type="submit">注册</button></div></form></div>"""
            conn.close()
            return self.send(200, page("注册", body, user, ""))

        if path == "/logout":
            token = self._token()
            if token:
                core.delete_session(token)
            conn.close()
            return self.send(303, "", headers=[("Location", "/"),
                                               ("Set-Cookie", self._cookie_header("", clear=True))])

        # ===================== 通知 =====================
        if path == "/notifications":
            if self.need_login(user):
                conn.close()
                return
            only = self.params().get("unread", "")
            rows = core.list_notifications(user["uid"], limit=200, unread_only=(only == "1"))
            rows, pager = self.paginate(rows, per_page=30)
            items = ""
            for n in rows:
                unread_cls = "" if n["is_read"] else " unread"
                link = n["link"] or "/notifications"
                body = f'<div class="nbody">{esc(n["body"])}</div>' if n["body"] else ""
                items += (f'<div class="notif{unread_cls}"><div class="dot"></div><div style="flex:1">'
                          f'<a class="ntitle" href="/notifications/{n["id"]}">{esc(n["title"])}</a>'
                          f'{body}<div class="nmeta">{esc(n["created_at"])}'
                          f'{(" · " + esc(n["actor_name"])) if n["actor_name"] else ""}'
                          f'</div></div></div>')
            total_unread = core.unread_count(user["uid"])
            body = f"""<div class="tabs"><a class="tab sel" href="/notifications">通知中心</a>
<a class="tab" href="/notifications?unread=1">只看未读（{total_unread}）</a></div>
<div class="card" style="padding:0">
<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-bottom:1px solid #eef2f5">
<b>共 {len(core.list_notifications(user["uid"], limit=1000))} 条通知 · 未读 {total_unread}</b>
<form class="inline" method="post" action="/notifications/read_all">
<button class="btn grey sm" type="submit">全部标为已读</button></form></div>
{items or '<div style="padding:24px" class="meta">还没有通知。被 @ 提及、讨论被删除、工单状态变更、题解审核结果都会在这里提醒你。</div>'}
</div>{pager}
<p class="meta">在讨论、工单、文章中写 <b>@用户名</b> 即可通知对方（用户名需与注册名完全一致）。</p>"""
            conn.close()
            return self.send(200, page("通知", body, user, "notify"))

        m = re.fullmatch(r"/notifications/(\d+)", path)
        if m:
            if self.need_login(user):
                conn.close()
                return
            nid = int(m.group(1))
            n = core.get_notification(nid)
            if not n or n["uid"] != user["uid"]:
                conn.close()
                return self.send(404, page("404", "<div class='card'>通知不存在</div>", user))
            core.mark_notifications_read(user["uid"], nid)
            conn.close()
            return self.send(303, "", headers=[("Location", n["link"] or "/notifications")])

        # ===================== 专栏文章 =====================
        return False
