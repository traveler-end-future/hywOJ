import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, UserLink } from '../components/Common.jsx';
import { fmtTime } from '../time.js';

export default function Search() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const [input, setInput] = useState(q);
  const [data, setData] = useState(null);
  const { toast } = useApp();

  useEffect(() => {
    setInput(q);
    if (q.trim()) get(`/search?q=${encodeURIComponent(q)}`).then(setData).catch(e => toast(e.message, 'error'));
    else setData(null);
  }, [q]);

  function submit(e) {
    e.preventDefault();
    setParams(input.trim() ? { q: input.trim() } : {});
  }

  const ratingBadge = n => <span className="tag">Rating {n ?? 1500}</span>;

  return <div>
    <Card title="全局搜索">
      <form onSubmit={submit} className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 3 }}><span>关键字</span>
          <input className="input" value={input} onChange={e => setInput(e.target.value)} placeholder="用户名 / UID / 专栏标题 / 题号 / 讨论关键字" /></label>
        <button className="btn primary" type="submit">搜索</button>
        <Link to="/search" className="btn grey">清空</Link>
      </form>
      <p className="meta" style={{ margin: '8px 0 0' }}>同时搜索用户、专栏、题目、比赛与讨论，每类最多显示 10 条。</p>
    </Card>

    {!q.trim() ? <Card title="可以搜什么">
      <p>输入 <b>用户名 / 昵称 / UID</b> 查找用户，输入 <b>标题或正文关键字</b> 查找专栏与讨论，输入 <b>题号、标题或标签</b> 查找题目。</p>
    </Card> : <>
      <p className="meta">关键字：<b>{q}</b></p>
      <Card title="用户">
        {data?.users?.length ? data.users.map(u => <div key={u.uid} className="post-item">
          <UserLink uid={u.uid} name={u.username} />
          <div className="meta">UID {u.uid} · {ratingBadge(u.rating)}</div>
        </div>) : <div className="meta">没有匹配的用户</div>}
      </Card>
      <Card title="专栏">
        {data?.articles?.length ? data.articles.map(a => <div key={a.id} className="post-item">
          <Link to={`/article/${a.id}`}>{a.title}</Link>
          <div className="meta"><UserLink uid={a.uid} name={a.username} /> · {fmtTime(a.created_at)}</div>
        </div>) : <div className="meta">没有匹配的专栏文章</div>}
      </Card>
      <Card title="题目">
        {data?.problems?.length ? data.problems.map(p => <div key={p.id} className="post-item">
          <span className="meta">#{p.id}</span> <Link to={`/problem/${p.id}`}>{p.title}</Link>
          <div className="meta">{p.contest_hidden ? '比赛进行中，难度与标签赛后公布' : `${p.difficulty} · ${p.tags}`}</div>
        </div>) : <div className="meta">没有匹配的题目</div>}
      </Card>
      <Card title="比赛">
        {data?.contests?.length ? data.contests.map(c => <div key={c.id} className="post-item">
          <Link to={`/contest/${c.id}`}>{c.title}</Link>
          <div className="meta">{fmtTime(c.start_time)} ~ {fmtTime(c.end_time)}</div>
        </div>) : <div className="meta">没有匹配的比赛</div>}
      </Card>
      <Card title="讨论">
        {data?.discussions?.length ? data.discussions.map(p => <div key={p.id} className="post-item">
          <Link to={`/discussion/${p.id}`}>{p.title}</Link>
          <div className="meta"><UserLink uid={p.uid} name={p.username} /> · {fmtTime(p.created_at)} · 回复 {p.replies}</div>
        </div>) : <div className="meta">没有匹配的讨论</div>}
      </Card>
    </>}
  </div>;
}
