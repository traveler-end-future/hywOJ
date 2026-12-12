# -*- coding: utf-8 -*-
"""hywOJ Web 子模块：团队页面与操作。

五个核心页面：首页 / 成员 / 题库 / 题单 / 比赛。
团队公开可浏览；关联的隐藏题目、比赛仍按各自的域可见性过滤。
"""
import re
import urllib.parse

import oj_core as core

from .state import *
from .assets import *


def _team_tabs(tid, current=""):
    tabs = (("", "首页"), ("members", "成员"), ("problems", "题库"),
            ("lists", "题单"), ("contests", "比赛"))
    out = []
    for key, label in tabs:
        href = f"/team/{tid}" + ("" if not key else "/" + key)
        sel = " sel" if key == current else ""
        out.append(f'<a class="tab{sel}" href="{href}">{label}</a>')
    return '<div class="tabs">' + "".join(out) + "</div>"


def _team_url(tid, tab="", msg="", err=""):
    url = f"/team/{int(tid)}" + ("" if tab in ("", "home") else "/" + tab)
    qs = []
    if msg:
        qs.append("msg=" + urllib.parse.quote(str(msg)))
    if err:
        qs.append("err=" + urllib.parse.quote(str(err)))
    return url + (("?" + "&".join(qs)) if qs else "")


class GetTeamRoutesMixin:
    def _team_new_form(self, user, err=""):
        own = core.team_of_owner(user["uid"]) if user else None
        if own:
            return self.send(303, "", headers=[("Location", _team_url(own["id"]))])
        body = f"""<div class="tabs"><a class="tab" href="/teams">← 团队列表</a></div>
{('<div class="err">%s</div>' % esc(err)) if err else ''}
<div class="card"><h1>创建团队</h1>
<p class="meta">每个用户最多创建一个团队；创建后你自动成为团长，可以添加成员、题目、题单和比赛。</p>
<form method="post" action="/teams/new">
<label>团队名称（2~30 个字符）</label><input name="name" required maxlength="30" placeholder="例如：算法集训队">
<label>团队简介（支持 Markdown）</label><textarea name="description" rows="6" placeholder="介绍一下团队的方向、招新要求等" data-md-preview></textarea>
<label>加入方式</label><select name="join_mode">
<option value="open">开放加入（登录用户可直接加入）</option>
<option value="closed">仅限邀请 / 管理员添加</option></select>
<div style="margin-top:14px"><button class="btn" type="submit">创建团队</button>
<a href="/teams" class="btn grey">取消</a></div></form></div>"""
        return self.send(200, page("创建团队", body, user, "teams"))

    def _get_team(self, path, user, conn, c):
        if path == "/teams":
            teams = core.list_teams()
            cards = ""
            for t in teams:
                owner = self.shown(t, "owner_name", "owner_uid")
                desc = core.md_render((t["description"] or "")[:200])
                cards += f"""<div class="card"><h2><a href="/team/{t['id']}">{esc(t['name'])}</a></h2>
<p class="meta">团长 {owner} · 成员 {t['members']} · 题目 {t['problems']} · 题单 {t['lists']} · 比赛 {t['contests']}</p>
<div class="desc">{desc or '<span class="meta">暂无简介</span>'}</div></div>"""
            own = core.team_of_owner(user["uid"]) if user else None
            if own:
                create = (f'<a class="tab" href="/team/{own["id"]}">我的团队</a>')
            elif user:
                create = '<a class="tab" href="/teams/new">+ 创建团队</a>'
            else:
                create = ""
            body = f"""<div class="tabs"><a class="tab sel" href="/teams">团队列表</a>{create}</div>
<div class="card"><p class="meta">团队是自发组织：公开可浏览，登录用户可以加入开放团队；每个用户最多创建一个团队。</p></div>
{cards or '<div class="card">还没有团队，来创建第一个吧。</div>'}"""
            conn.close()
            return self.send(200, page("团队", body, user, "teams"))

        if path == "/teams/new":
            if self.need_login(user):
                conn.close()
                return
            err = self.params().get("err", "")
            conn.close()
            return self._team_new_form(user, err)

        m = re.fullmatch(r"/team/(\d+)(?:/(members|problems|lists|contests))?", path)
        if not m:
            return
        tid = int(m.group(1))
        tab = m.group(2) or ""
        team = core.team_by_id(tid)
        if not team:
            conn.close()
            return self.send(404, page("404", "<div class='card'>团队不存在</div>", user))
        member = core.team_member(tid, user["uid"]) if user else None
        role = member["role"] if member else ""
        manager = core.team_can_manage(team, user)
        owner = core.team_is_owner(team, user)
        q = self.params()
        flash = ""
        if q.get("msg"):
            flash = f'<div class="okbox">{esc(q["msg"])}</div>'
        if q.get("err"):
            flash += f'<div class="err">{esc(q["err"])}</div>'
        tabs = _team_tabs(tid, tab)

        if tab == "":
            counts = core.team_counts(tid)
            members = core.team_members(tid)[:12]
            mhtml = ""
            for r in members:
                name = self.shown(r) if r["username"] else f"UID {r['uid']}"
                mhtml += (f'<span class="tag">{name} · '
                          f'{esc(core.TEAM_ROLE_LABELS.get(r["team_role"], r["team_role"]))}</span> ')
            join_btn = ""
            if user and not member:
                if team["join_mode"] == "open":
                    join_btn = (f'<form class="inline" method="post" action="/team/{tid}/join">'
                                f'<button class="btn" type="submit">加入团队</button></form>')
                else:
                    join_btn = '<span class="meta">该团队未开放自由加入</span>'
            elif user and member and not owner:
                join_btn = (f'<form class="inline" method="post" action="/team/{tid}/leave" '
                            f'data-confirm="确定退出该团队？">'
                            f'<button class="btn grey" type="submit">退出团队</button></form>')
            edit_box = ""
            if manager:
                edit_box = f"""<div class="card"><h2>团队设置</h2>
<form method="post" action="/team/{tid}/edit">
<label>团队名称</label><input name="name" value="{esc(team['name'])}" required maxlength="30">
<label>团队简介（支持 Markdown）</label><textarea name="description" rows="6" data-md-preview>{esc(team['description'] or '')}</textarea>
<label>加入方式</label><select name="join_mode">
<option value="open" {'selected' if team['join_mode']=='open' else ''}>开放加入</option>
<option value="closed" {'selected' if team['join_mode']=='closed' else ''}>仅限邀请 / 管理员添加</option></select>
<div style="margin-top:14px"><button class="btn" type="submit">保存团队设置</button></div></form></div>"""
            body = f"""{tabs}{flash}
<div class="card"><h1>{esc(team['name'])}</h1>
<p class="meta">团长 {self.shown(team, 'owner_name', 'owner_uid') if 'owner_name' in team.keys() else self.shown(core.user_row(team['owner_uid']))} · 创建于 {esc(team['created_at'])}</p>
<div class="post-body">{core.md_render(team['description'] or '') or '<p class="meta">暂无团队简介</p>'}</div>
<div class="btnline" style="margin-top:12px">{join_btn}</div></div>
<div class="card"><h2>团队概况</h2>
<div class="kvs"><span>成员</span><b>{counts['members']}</b></div>
<div class="kvs"><span>题目</span><b>{counts['problems']}</b></div>
<div class="kvs"><span>题单</span><b>{counts['lists']}</b></div>
<div class="kvs"><span>比赛</span><b>{counts['contests']}</b></div>
<div style="margin-top:12px">{mhtml or '<span class="meta">暂无成员</span>'}</div></div>
{edit_box}"""
            conn.close()
            return self.send(200, page(team["name"], body, user, "teams"))

        if tab == "members":
            rows = core.team_members(tid)
            trs = ""
            for r in rows:
                name = self.shown(r) if r["username"] else f"UID {r['uid']}"
                role_lbl = core.TEAM_ROLE_LABELS.get(r["team_role"], r["team_role"])
                act = ""
                if owner and r["team_role"] != "owner":
                    nxt = "member" if r["team_role"] == "admin" else "admin"
                    lbl = "取消管理员" if r["team_role"] == "admin" else "设为管理员"
                    act += (f'<form class="inline" method="post" action="/team/{tid}/members/{r["uid"]}/role">'
                            f'<input type="hidden" name="role" value="{nxt}">'
                            f'<button class="btn blue sm" type="submit">{lbl}</button></form> ')
                can_remove = (manager and r["team_role"] != "owner"
                              and (owner or r["team_role"] == "member"))
                if can_remove:
                    act += (f'<form class="inline" method="post" action="/team/{tid}/members/{r["uid"]}/remove" '
                            f'data-confirm="移除成员 {esc(r["username"] or r["uid"])}？">'
                            f'<button class="btn red sm" type="submit">移除</button></form>')
                trs += (f'<tr><td>{name}</td><td>{esc(role_lbl)}</td>'
                        f'<td class="meta">{esc(r["joined_at"] or "")}</td><td>{act}</td></tr>')
            add_box = ""
            if manager:
                add_box = f"""<div class="card"><h2>添加成员</h2>
<form method="post" action="/team/{tid}/members/add" class="row" style="align-items:end">
<div style="flex:3"><label>用户名或 UID</label><input name="identifier" required placeholder="如 alice 或 12"></div>
<div style="flex:0 0 auto"><button class="btn" type="submit">添加成员</button></div></form>
<p class="meta">适用于关闭自由加入的团队；已封禁用户不能加入。</p></div>"""
            body = f"""{tabs}{flash}
<div class="card"><h2>团队成员（{len(rows)}）</h2>
<table><tr><th>成员</th><th>角色</th><th>加入时间</th><th>操作</th></tr>
{trs or '<tr><td colspan="4">暂无成员</td></tr>'}</table></div>{add_box}"""
            conn.close()
            return self.send(200, page(team["name"] + " · 成员", body, user, "teams"))

        if tab == "problems":
            rows = core.list_team_problems(tid, user)
            trs = ""
            for r in rows:
                rm = ""
                if manager:
                    rm = (f'<form class="inline" method="post" action="/team/{tid}/problems/{r["id"]}/remove" '
                          f'data-confirm="从团队题库移除题目 #{r["id"]}？">'
                          f'<button class="btn red sm" type="submit">移除</button></form>')
                trs += (f'<tr><td>#{r["id"]}</td><td><a href="/problem/{r["id"]}">{esc(r["title"])}</a></td>'
                        f'<td>{self.diff_badge(r["difficulty"])}</td><td>{self.tag_badges(r["tags"])}</td>'
                        f'<td>{rm}</td></tr>')
            add_box = ""
            if manager:
                add_box = f"""<div class="card"><h2>添加题目</h2>
<form method="post" action="/team/{tid}/problems/add" class="row" style="align-items:end">
<div style="flex:3"><label>题号</label><input name="problem_id" type="number" min="1" required placeholder="如 1001"></div>
<div style="flex:0 0 auto"><button class="btn" type="submit">加入团队题库</button></div></form>
<p class="meta">只能添加你看得见的题目；隐藏题目不会出现在无权查看的成员面前。</p></div>"""
            body = f"""{tabs}{flash}
<div class="card"><h2>团队题库（{len(rows)}）</h2>
<table><tr><th>编号</th><th>题目</th><th>难度</th><th>标签</th><th>操作</th></tr>
{trs or '<tr><td colspan="5">暂无题目</td></tr>'}</table></div>{add_box}"""
            conn.close()
            return self.send(200, page(team["name"] + " · 题库", body, user, "teams"))

        if tab == "lists":
            rows = core.list_team_lists(tid, user)
            trs = ""
            for r in rows:
                rm = ""
                if manager:
                    rm = (f'<form class="inline" method="post" action="/team/{tid}/lists/{r["id"]}/remove" '
                          f'data-confirm="从团队题单移除题单 #{r["id"]}？">'
                          f'<button class="btn red sm" type="submit">移除</button></form>')
                trs += (f'<tr><td>#{r["id"]}</td><td><a href="/list/{r["id"]}">{esc(r["title"])}</a></td>'
                        f'<td>{int(r["problem_count"] or 0)} 题</td>'
                        f'<td>{self.domain_badge(r["domain"]) if manager else ""}</td><td>{rm}</td></tr>')
            add_box = ""
            if manager:
                add_box = f"""<div class="card"><h2>添加题单</h2>
<form method="post" action="/team/{tid}/lists/add" class="row" style="align-items:end">
<div style="flex:3"><label>题单编号</label><input name="list_id" type="number" min="1" required placeholder="如 3"></div>
<div style="flex:0 0 auto"><button class="btn" type="submit">加入团队题单</button></div></form>
<p class="meta">只能添加你看得见的题单；隐藏题单不会出现在无权查看的成员面前。</p></div>"""
            body = f"""{tabs}{flash}
<div class="card"><h2>团队题单（{len(rows)}）</h2>
<table><tr><th>编号</th><th>题单</th><th>题数</th><th>可见性</th><th>操作</th></tr>
{trs or '<tr><td colspan="5">暂无题单</td></tr>'}</table></div>{add_box}"""
            conn.close()
            return self.send(200, page(team["name"] + " · 题单", body, user, "teams"))

        # contests
        rows = core.list_team_contests(tid, user)
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        trs = ""
        for r in rows:
            state = ("进行中" if r["start_time"] <= now <= r["end_time"]
                     else ("未开始" if now < r["start_time"] else "已结束"))
            dom = core.normalize_domain(r["domain"])
            dom_html = self.domain_badge(dom) if manager else ""
            if dom == "public":
                apply_html = '<span class="tag">公开赛</span>'
            elif manager:
                pending = core.team_contest_pending_ticket(r["id"])
                if pending:
                    apply_html = (f'<a class="btn blue sm" href="/ticket/{pending["id"]}">'
                                  f'已申请公开（工单 #{pending["id"]}）</a>')
                else:
                    apply_html = (f'<form class="inline" method="post" '
                                  f'action="/team/{tid}/contests/{r["id"]}/apply_public">'
                                  f'<button class="btn blue sm" type="submit">申请公开赛</button></form>')
            else:
                apply_html = ""
            rm = ""
            if manager:
                rm = (f'<form class="inline" method="post" action="/team/{tid}/contests/{r["id"]}/remove" '
                      f'data-confirm="从团队比赛移除比赛 #{r["id"]}？">'
                      f'<button class="btn red sm" type="submit">移除</button></form>')
            trs += (f'<tr><td>#{r["id"]}</td>'
                    f'<td><a href="/contest/{r["id"]}">{esc(r["title"])}</a> {self.rule_badge(r)}</td>'
                    f'<td class="meta">{esc(r["start_time"])} ~ {esc(r["end_time"])}</td>'
                    f'<td>{esc(state)} {dom_html}</td><td>{apply_html} {rm}</td></tr>')
        add_box = ""
        if manager:
            add_box = f"""<div class="card"><h2>添加比赛</h2>
<form method="post" action="/team/{tid}/contests/add" class="row" style="align-items:end">
<div style="flex:3"><label>比赛编号</label><input name="contest_id" type="number" min="1" required placeholder="如 12"></div>
<div style="flex:0 0 auto"><button class="btn" type="submit">加入团队比赛</button></div></form>
<p class="meta">团队比赛可在这里一键提交「申请公开赛」工单；公开后进入全站比赛列表。</p></div>"""
        body = f"""{tabs}{flash}
<div class="card"><h2>团队比赛（{len(rows)}）</h2>
<table><tr><th>编号</th><th>比赛</th><th>时间</th><th>状态</th><th>操作</th></tr>
{trs or '<tr><td colspan="5">暂无比赛</td></tr>'}</table></div>{add_box}"""
        conn.close()
        return self.send(200, page(team["name"] + " · 比赛", body, user, "teams"))


class PostTeamRoutesMixin:
    def _post_team(self, path, user):
        # 只有团队相关路径才接管；其它请求返回 False，交给后面的路由继续处理。
        if path != "/teams/new" and not path.startswith("/team/"):
            return False
        self._resp_sent = False
        self._handle_team_post(path, user)
        if not self._resp_sent:
            self.send(404, page("404", "<div class='card'>页面不存在</div>", user))
        return True

    def _handle_team_post(self, path, user):
        if path == "/teams/new":
            if self.need_login(user):
                return True
            p = self.params()
            tid, err = core.create_team(user["uid"], p.get("name", ""),
                                        p.get("description", ""), p.get("join_mode", "open"))
            if not tid:
                return self._team_new_form(user, err)
            return self.send(303, "", headers=[("Location", _team_url(tid))])

        m = re.fullmatch(r"/team/(\d+)/(join|leave|edit)", path)
        if m:
            if self.need_login(user):
                return True
            tid, action = int(m.group(1)), m.group(2)
            team = core.team_by_id(tid)
            if not team:
                return self.send(404, page("404", "<div class='card'>团队不存在</div>", user))
            if action == "join":
                ok, msg = core.join_team(tid, user["uid"])
                return self.send(303, "", headers=[("Location",
                                   _team_url(tid, "", msg if ok else "", "" if ok else msg))])
            if action == "leave":
                ok, msg = core.leave_team(tid, user["uid"])
                return self.send(303, "", headers=[("Location",
                                   _team_url(tid, "", msg if ok else "", "" if ok else msg))])
            p = self.params()
            ok, msg = core.update_team(tid, user, p.get("name", ""),
                                       p.get("description", ""), p.get("join_mode", ""))
            return self.send(303, "", headers=[("Location",
                               _team_url(tid, "", msg if ok else "", "" if ok else msg))])

        m = re.fullmatch(r"/team/(\d+)/members/add", path)
        if m:
            if self.need_login(user):
                return True
            tid = int(m.group(1))
            p = self.params()
            ok, msg = core.add_team_member(tid, user, p.get("identifier", ""))
            return self.send(303, "", headers=[("Location",
                               _team_url(tid, "members", msg if ok else "", "" if ok else msg))])

        m = re.fullmatch(r"/team/(\d+)/members/(\d+)/(remove|role)", path)
        if m:
            if self.need_login(user):
                return True
            tid, target_uid, action = int(m.group(1)), int(m.group(2)), m.group(3)
            if action == "remove":
                ok, msg = core.remove_team_member(tid, user, target_uid)
            else:
                ok, msg = core.set_team_member_role(tid, user, target_uid,
                                                    self.params().get("role", ""))
            return self.send(303, "", headers=[("Location",
                               _team_url(tid, "members", msg if ok else "", "" if ok else msg))])

        m = re.fullmatch(r"/team/(\d+)/(problems|lists|contests)/add", path)
        if m:
            if self.need_login(user):
                return True
            tid, kind = int(m.group(1)), m.group(2)
            p = self.params()
            if kind == "problems":
                ok, msg = core.add_team_problem(tid, p.get("problem_id", "0"), user)
            elif kind == "lists":
                ok, msg = core.add_team_list(tid, p.get("list_id", "0"), user)
            else:
                ok, msg = core.add_team_contest(tid, p.get("contest_id", "0"), user)
            return self.send(303, "", headers=[("Location",
                               _team_url(tid, kind, msg if ok else "", "" if ok else msg))])

        m = re.fullmatch(r"/team/(\d+)/(problems|lists|contests)/(\d+)/remove", path)
        if m:
            if self.need_login(user):
                return True
            tid, kind, rid = int(m.group(1)), m.group(2), int(m.group(3))
            if kind == "problems":
                ok, msg = core.remove_team_problem(tid, rid, user)
            elif kind == "lists":
                ok, msg = core.remove_team_list(tid, rid, user)
            else:
                ok, msg = core.remove_team_contest(tid, rid, user)
            return self.send(303, "", headers=[("Location",
                               _team_url(tid, kind, msg if ok else "", "" if ok else msg))])

        m = re.fullmatch(r"/team/(\d+)/contests/(\d+)/apply_public", path)
        if m:
            if self.need_login(user):
                return True
            tid, cid = int(m.group(1)), int(m.group(2))
            ok, msg = core.apply_team_contest_public(tid, cid, user)
            if ok:
                return self.send(303, "", headers=[("Location", f"/ticket/{msg}")])
            return self.send(303, "", headers=[("Location", _team_url(tid, "contests", "", msg))])

        return False
