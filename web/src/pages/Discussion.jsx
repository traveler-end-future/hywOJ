import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Markdown, UserLink, Modal } from '../components/Common.jsx';

export default function Discussion() {
  const { id } = useParams();
  const { me, toast } = useApp();
  const [data, setData] = useState(null);
  const [content, setContent] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({ title: '', content: '' });

  const load = () => get(`/discussions/${id}`).then(setData).catch(e => toast(e.message, 'error'));
  useEffect(() => { load(); }, [id]);

  async function saveEdit() {
    try { await put(`/discussions/${id}`, editForm); setEditOpen(false); toast('已保存', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function reply() {
    try { await post(`/discussions/${id}/reply`, { content }); setContent(''); toast('回复成功', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }

  if (!data) return <Card>加载中…</Card>;
  const p = data.post;
  const boardLabels = { academic: '学术版', problem: '题目版', notice: '站务版' };
  const canDel = me && (Number(me.uid) === p.uid || ['admin', 'senior', 'super'].includes(me.level));
  const canEditNotice = p.board === 'notice' && ['senior', 'super'].includes(me?.level);

  return <div>
    <Card title={p.title} extra={<div className="row">
      <span className="tag">{p.board === 'problem' ? `题目 #${p.problem_id}` : (boardLabels[p.board] || '学术版')}</span>
      {p.pinned ? <span className="tag green">置顶</span> : null}
      <span className="meta"><UserLink uid={p.uid} name={p.username} /> · {p.created_at}</span>
      {canEditNotice && <button className="btn sm" onClick={() => { setEditForm({ title: p.title, content: p.content }); setEditOpen(true); }}>编辑</button>}
      {canDel && <button className="btn sm danger" onClick={async () => { if (confirm('确定删除？')) { await del(`/discussions/${id}`); location.href = '/discuss'; } }}>删除</button>}
    </div>}>
      <Markdown text={p.content} mentions />
    </Card>
    <Card title={`回复（${data.replies.length}）`}>
      {data.replies.map(r => <div key={r.id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span><UserLink uid={r.uid} name={r.username} /> <span className="meta">{r.created_at}</span></span>
          {me && (Number(me.uid) === r.uid || ['admin', 'senior', 'super'].includes(me.level)) &&
            <button className="btn sm ghost" onClick={async () => { if (confirm('删除该回复？')) { await del(`/replies/${r.id}`); load(); } }}>删除</button>}
        </div>
        <Markdown text={r.content} mentions />
      </div>)}
      {me ? <>
        <div className="divider" />
        <textarea className="textarea" placeholder="写下你的回复…（支持 Markdown）" value={content} onChange={e => setContent(e.target.value)} />
        <div className="text-right" style={{ marginTop: 10 }}><button className="btn primary" onClick={reply} disabled={!content.trim()}>发表回复</button></div>
      </> : <div className="meta" style={{ marginTop: 12 }}>登录后可以回复</div>}
    </Card>
    {editOpen && <Modal title="编辑站务帖" onClose={() => setEditOpen(false)} width={720}>
      <label className="field"><span>标题</span>
        <input className="input" maxLength={200} value={editForm.title} onChange={e => setEditForm(f => ({ ...f, title: e.target.value }))} /></label>
      <label className="field"><span>内容（支持 Markdown）</span>
        <textarea className="textarea" rows={14} value={editForm.content} onChange={e => setEditForm(f => ({ ...f, content: e.target.value }))} /></label>
      <div className="text-right"><button className="btn primary" onClick={saveEdit}>保存修改</button></div>
    </Modal>}
  </div>;
}
