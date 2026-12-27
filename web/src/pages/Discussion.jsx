import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, UserLink, MdEditor, Pager, LoadError, Empty } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import PollWidget from '../components/Poll.jsx';
import { appConfirm } from '../alert.js';

export default function Discussion() {
  const { id } = useParams();
  const { me, toast } = useApp();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [content, setContent] = useState('');
  const [page, setPage] = useState(1);

  const load = () => {
    setLoadError(null);
    return get(`/discussions/${id}?page=${page}`).then(r => { setData(r); setLoadError(null); }).catch(e => { setData(null); setLoadError(e); });
  };
  useEffect(() => { load(); }, [id, page]);

  async function reply() {
    try {
      await post(`/discussions/${id}/reply`, { content });
      setContent(''); toast('回复成功', 'success');
      const last = Math.max(1, Math.ceil(((data?.total || 0) + 1) / 50));
      setPage(last);
      if (last === page) load();
    } catch (e) { toast(e.message, 'error'); }
  }

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!data) return <Card>加载中…</Card>;
  const p = data.post;
  const boardLabels = { academic: '学术版', problem: '题目版', notice: '站务版' };
  const canDel = me && (Number(me.uid) === p.uid || ['admin', 'senior', 'super'].includes(me.level));
  const canEditNotice = p.board === 'notice' && ['senior', 'super'].includes(me?.level);
  const replies = data.replies || [];

  return <div className="lg-page">
    <div className="lg-breadcrumb-line">
      <Link to="/discuss"><i className="fa-solid fa-arrow-left" aria-hidden="true" /> 讨论区</Link>
      <span>/</span><span>{boardLabels[p.board] || '学术版'}</span>
      <span>/</span><span>#{p.id}</span>
    </div>

    <article className="card lg-thread-card">
      <div className="lg-thread-head">
        <div className="lg-thread-tags">
          <span className={`lg-board-badge board-${p.board || 'academic'}`}>{boardLabels[p.board] || '学术版'}</span>
          {p.board === 'problem' && p.problem_id > 0 && <Link to={`/problem/${p.problem_id}`} className="lg-problem-link">题目 #{p.problem_id}</Link>}
          {p.kind === 'poll' ? <span className="tag blue">投票</span> : null}
          {p.pinned ? <span className="tag green"><i className="fa-solid fa-thumbtack" aria-hidden="true" style={{ marginRight: 4 }} />置顶</span> : null}
        </div>
        <h1 className="lg-thread-title">{p.title}</h1>
        <div className="lg-thread-meta">
          <UserLink uid={p.uid} name={p.username} />
          <span className="meta"><i className="fa-regular fa-clock" aria-hidden="true" /> {p.created_at}</span>
          <span className="lg-thread-actions">
            {canEditNotice && <a className="btn sm" href={`/discussion/${id}/edit`} target="_blank" rel="noreferrer">编辑</a>}
            {canDel && <button className="btn sm danger" onClick={async () => { if (await appConfirm('确定删除？', { title: '删除讨论', danger: true, confirmText: '删除' })) { await del(`/discussions/${id}`); location.href = '/discuss'; } }}>删除</button>}
          </span>
        </div>
      </div>
      <div className="lg-thread-body">
        <Markdown text={p.content} mentions quickLinks />
        {data.poll ? <div className="lg-thread-poll"><PollWidget poll={data.poll} onReload={load} /></div> : null}
      </div>
    </article>

    <section className="card lg-replies-card">
      <div className="lg-replies-head">
        <h2><i className="fa-regular fa-comment-dots" aria-hidden="true" /> 回复 <span className="lg-count">{data.total || replies.length}</span></h2>
      </div>

      {replies.length ? <div className="lg-reply-list">
        {replies.map((r, idx) => {
          const floor = (page - 1) * 50 + idx + 1;
          return <article key={r.id} className="lg-reply">
            <aside className="lg-reply-side">
              <UserLink uid={r.uid} name={r.username} size={32} />
              <span className="meta">{r.created_at}</span>
            </aside>
            <div className="lg-reply-main">
              <div className="lg-reply-head">
                <span className="lg-floor">#{floor}</span>
                {me && (Number(me.uid) === r.uid || ['admin', 'senior', 'super'].includes(me.level)) &&
                  <button className="btn sm ghost" onClick={async () => { if (await appConfirm('删除该回复？', { title: '删除回复', danger: true, confirmText: '删除' })) { await del(`/replies/${r.id}`); load(); } }}>删除</button>}
              </div>
              <div className="lg-reply-content"><Markdown text={r.content} mentions quickLinks /></div>
            </div>
          </article>;
        })}
      </div> : <div className="lg-reply-empty"><Empty text="还没有回复，来发表第一条回复吧" icon="fa-regular fa-comments" /></div>}

      <Pager page={page} size={50} total={data.total || 0} onChange={setPage} />

      {me ? <div className="lg-reply-editor">
        <div className="lg-reply-editor-head">
          <h3><i className="fa-solid fa-pen" aria-hidden="true" /> 发表回复</h3>
          <span className="meta">支持 Markdown 与站内扩展语法</span>
        </div>
        <MdEditor value={content} onChange={setContent} minHeight={120} placeholder="写下你的回复…" />
        <div className="lg-reply-editor-foot">
          <button className="btn primary" onClick={reply} disabled={!content.trim()}>发表回复</button>
        </div>
      </div> : <div className="meta" style={{ marginTop: 16 }}>登录后可以回复</div>}
    </section>
  </div>;
}
