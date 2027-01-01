import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, UserLink, MdEditor, Pager, LoadError } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { appConfirm } from '../alert.js';
import { fmtTime } from '../time.js';

// 团队讨论详情：展示与交互沿用全站讨论页（Markdown、@ 提及、回复、删除、置顶）。
export default function TeamDiscussion() {
  const { id, pid } = useParams();
  const nav = useNavigate();
  const { me, toast } = useApp();
  const [team, setTeam] = useState(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [content, setContent] = useState('');
  const [page, setPage] = useState(1);

  const load = () => {
    setLoadError(null);
    return Promise.all([
      get(`/teams/${id}`),
      get(`/teams/${id}/discussions/${pid}?page=${page}`),
    ]).then(([t, d]) => { setTeam(t.team); setData(d); setLoadError(null); })
      .catch(e => { setData(null); setLoadError(e); });
  };
  useEffect(() => { load(); }, [id, pid, page]);

  async function reply() {
    try {
      await post(`/teams/${id}/discussions/${pid}/reply`, { content });
      setContent(''); toast('回复成功', 'success');
      const last = Math.max(1, Math.ceil(((data?.total || 0) + 1) / 50));
      setPage(last);
      if (last === page) load();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function togglePin(pinned) {
    try {
      await post(`/teams/${id}/discussions/${pid}/pin`, { pinned });
      toast(pinned ? '已置顶' : '已取消置顶', 'success');
      load();
    } catch (e) { toast(e.message, 'error'); }
  }

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!data) return <Card>加载中…</Card>;
  const p = data.post;
  const canManage = !!data.can_manage;
  const canDel = me && (Number(me.uid) === Number(p.uid) || canManage);
  const canReply = !!(me && team?.my_role);

  return <div>
    <Card title={p.title} extra={<div className="row">
      <span className="tag">团队讨论</span>
      {p.pinned ? <span className="tag green">置顶</span> : null}
      <span className="meta"><UserLink uid={p.uid} name={p.username} /> · {fmtTime(p.created_at)}</span>
      {canManage && <button className="btn sm" onClick={() => togglePin(!p.pinned)}>{p.pinned ? '取消置顶' : '置顶'}</button>}
      {canDel && <button className="btn sm danger" onClick={async () => {
        if (await appConfirm('确定删除？', { title: '删除讨论', danger: true, confirmText: '删除' })) {
          try { await del(`/teams/${id}/discussions/${pid}`); nav(`/team/${id}`); }
          catch (e) { toast(e.message, 'error'); }
        }
      }}>删除</button>}
    </div>}>
      <Markdown text={p.content} mentions quickLinks />
      <p className="meta" style={{ marginTop: 12 }}>
        <Link to={`/team/${id}`}>← 返回{team ? `「${team.name}」` : '团队'}</Link>
      </p>
    </Card>
    <Card title={`回复（${data.total || data.replies.length}）`}>
      {data.replies.map(r => <div key={r.id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span><UserLink uid={r.uid} name={r.username} /> <span className="meta">{fmtTime(r.created_at)}</span></span>
          {me && (Number(me.uid) === Number(r.uid) || canManage) &&
            <button className="btn sm ghost" onClick={async () => {
              if (await appConfirm('删除该回复？', { title: '删除回复', danger: true, confirmText: '删除' })) {
                try { await del(`/teams/${id}/discussions/${pid}/replies/${r.id}`); load(); }
                catch (e) { toast(e.message, 'error'); }
              }
            }}>删除</button>}
        </div>
        <Markdown text={r.content} mentions quickLinks />
      </div>)}
      <Pager page={page} size={50} total={data.total || 0} onChange={setPage} />
      {canReply ? <>
        <div className="divider" />
        <MdEditor value={content} onChange={setContent} minHeight={120} placeholder="写下你的回复…" />
        <div className="text-right" style={{ marginTop: 10 }}><button className="btn primary" onClick={reply} disabled={!content.trim()}>发表回复</button></div>
      </> : <div className="meta" style={{ marginTop: 12 }}>{me ? '加入团队后可以回复' : '登录后可以回复'}</div>}
    </Card>
  </div>;
}
