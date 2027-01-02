import React, { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, UserLink, Empty } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { fmtTime } from '../time.js';

// 题目题解页：所有题解集中展示，第一篇默认展开，其余默认折叠；正文按需加载。
export default function ProblemSolutions() {
  const { pid } = useParams();
  const [sp] = useSearchParams();
  const contestId = Number(sp.get('contest')) || 0;
  const { me } = useApp();
  const [p, setP] = useState(null);
  const [sols, setSols] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [opened, setOpened] = useState({});
  const [details, setDetails] = useState({});

  function loadDetail(id) {
    const cur = details[id];
    if (cur && (cur.loading || cur.content !== undefined)) return;
    setDetails(d => ({ ...d, [id]: { loading: true, error: '' } }));
    get(`/articles/${id}`)
      .then(r => setDetails(d => ({ ...d, [id]: { loading: false, content: r.article?.content || '', error: '' } })))
      .catch(e => setDetails(d => ({ ...d, [id]: { loading: false, error: e.message || '题解加载失败' } })));
  }

  function load() {
    setLoadError(null); setP(null); setSols(null); setOpened({}); setDetails({});
    get(`/problems/${pid}${contestId ? `?contest=${contestId}` : ''}`).then(r => setP(r)).catch(() => {});
    return get(`/problems/${pid}/solutions${contestId ? `?contest=${contestId}` : ''}`)
      .then(r => {
        const list = r.solutions || [];
        setSols(list);
        if (list.length) {
          // 第一篇默认展开，其余默认折叠。
          setOpened({ [list[0].id]: true });
          setDetails({ [list[0].id]: { loading: true, error: '' } });
          get(`/articles/${list[0].id}`)
            .then(x => setDetails(d => ({ ...d, [list[0].id]: { loading: false, content: x.article?.content || '', error: '' } })))
            .catch(e => setDetails(d => ({ ...d, [list[0].id]: { loading: false, error: e.message || '题解加载失败' } })));
        }
      })
      .catch(e => { setSols([]); setLoadError(e); });
  }
  useEffect(() => { load(); }, [pid, contestId]);

  function toggle(id) {
    const willOpen = !opened[id];
    setOpened(prev => ({ ...prev, [id]: willOpen }));
    if (willOpen) loadDetail(id);
  }

  const problemLink = `/problem/${pid}${contestId ? `?contest=${contestId}` : ''}`;

  if (loadError) return <Card title="题解">
    <div className="empty">
      <div className="icon"><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /></div>
      <div>{loadError.message || '题解加载失败'}</div>
      <div className="row wrap" style={{ marginTop: 12, justifyContent: 'center' }}>
        <button className="btn sm" onClick={load}>重试</button>
        <Link className="btn sm" to={problemLink}>返回题目</Link>
      </div>
    </div>
  </Card>;
  if (sols === null) return <Card><div className="empty">加载中…</div></Card>;

  const title = p ? `P${p.id} ${p.title} · 题解` : `题目 #${pid} · 题解`;

  return <div className="sol-page">
    <Card title={title} extra={<div className="row wrap">
      <Link className="btn sm" to={problemLink}>返回题目</Link>
      {p && (p.domain !== 'public'
        ? <span className="tag grey" title="非主题库题目不允许提交题解，已有题解仍可查看">非主题库题目不支持写题解</span>
        : p.allow_solution
          ? (me ? <a className="btn sm primary" href={`/article/new?problem_id=${pid}`} target="_blank" rel="noreferrer">+ 写题解</a>
            : <span className="meta">登录后可写题解</span>)
          : <span className="tag grey" title="题解通道已关闭，仅停止新题解投稿，已有题解仍可查看">题解通道已关闭</span>)}
    </div>}>
      <p className="sol-summary">
        共 {sols.length} 篇题解，按点赞数排序；
        {p && p.domain !== 'public' ? '非主题库题目不允许提交新题解，已有题解仍可查看。'
          : p && !p.allow_solution ? '本题已停止接收新题解，已有题解仍可正常查看。'
            : '题解发布后需管理员审核通过，才会出现在这里。'}
      </p>
      {sols.length ? <div className="sol-list">
        {sols.map(s => {
          const open = !!opened[s.id];
          const dt = details[s.id];
          return <article key={s.id} className={`sol-item${open ? ' open' : ''}`}>
            <div className="sol-head" role="button" tabIndex={0} aria-expanded={open}
              onClick={() => toggle(s.id)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(s.id); } }}>
              <div className="sol-head-main">
                <i className={`fa-solid ${open ? 'fa-chevron-down' : 'fa-chevron-right'} sol-arrow`} aria-hidden="true" />
                <Link to={`/article/${s.id}`} className="sol-title" onClick={e => e.stopPropagation()}>{s.title}</Link>
                {s.mine && <span className={`tag ${s.audit_status === 'rejected' ? 'red' : 'orange'}`}>
                  {s.audit_status === 'rejected' ? '已驳回' : '审核中'}</span>}
                {String(s.audit_status || '') !== 'approved' && !s.mine && <span className="tag grey">未通过审核</span>}
              </div>
              <div className="sol-head-meta">
                <UserLink uid={s.uid} name={s.username} size={18} />
                <span>{s.likes || 0} 赞</span>
                <span>{fmtTime(s.created_at)}</span>
              </div>
            </div>
            {open && <div className="sol-body">
              {dt?.loading ? <span className="meta"><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> 正在加载题解…</span>
                : dt?.error ? <span className="meta" style={{ color: 'var(--danger)' }}>
                    {dt.error} <button className="btn sm" onClick={() => { setDetails(d => ({ ...d, [s.id]: { loading: false, error: '' } })); loadDetail(s.id); }}>重试</button>
                  </span>
                  : <Markdown text={dt?.content || ''} mentions quickLinks />}
            </div>}
          </article>;
        })}
      </div> : <Empty text={p && p.allow_solution ? '暂无题解，欢迎来写第一篇。' : '暂无题解。'} icon="fa-regular fa-file-lines" />}
    </Card>
  </div>;
}
