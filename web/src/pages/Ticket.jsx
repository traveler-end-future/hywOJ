import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, post, put } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Markdown, UserLink, Modal } from '../components/Common.jsx';

export default function Ticket() {
  const { id } = useParams();
  const { me, toast } = useApp();
  const [data, setData] = useState(null);
  const [content, setContent] = useState('');
  const [childId, setChildId] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({ title: '', content: '' });

  const load = () => get(`/tickets/${id}`).then(setData).catch(e => toast(e.message, 'error'));
  useEffect(() => { load(); }, [id]);

  async function linkChild() {
    if (!childId.trim()) return;
    try { await post(`/tickets/${id}/link-child`, { child_id: childId.trim() }); setChildId(''); toast('已关联子工单', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function unlinkChild(cid) {
    if (!confirm('解除该子工单关联？')) return;
    try { await post(`/tickets/${id}/unlink-child`, { child_id: cid }); toast('已解除关联', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }

  async function reply() {
    try { await post(`/tickets/${id}/reply`, { content }); setContent(''); toast('回复成功', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function saveEdit() {
    try { await put(`/tickets/${id}`, editForm); setEditOpen(false); toast('工单已修改', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function setStatus(status) {
    try { await post(`/tickets/${id}/status`, { status }); toast('已更新', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }

  if (!data) return <Card>加载中…</Card>;
  const t = data.ticket;
  return <div>
    <Card title={`工单 #${t.id} · ${t.title}`} extra={<div className="row">
      <span className={`tag ${t.status === 'open' ? 'green' : 'grey'}`}>{t.status === 'open' ? '处理中' : '已关闭'}</span>
      {data.can_author_edit && <button className="btn sm" onClick={() => { setEditForm({ title: t.title, content: t.content }); setEditOpen(true); }}>修改工单</button>}
      {['admin', 'senior', 'super'].includes(me?.level) && <button className="btn sm" onClick={() => setStatus(t.status === 'open' ? 'closed' : 'open')}>{t.status === 'open' ? '关闭工单' : '重新打开'}</button>}
      {['permission', 'perm'].includes(t.kind) && me?.perms?.ticket && <button className="btn sm primary" onClick={async () => {
        try { const r = await post(`/tickets/${id}/approve-perm`, {}); toast(r.message, 'success'); load(); }
        catch (e) { toast(e.message, 'error'); }
      }}>执行权限变更</button>}
      {t.kind === 'publish' && me?.perms?.problem && <button className="btn sm primary" onClick={async () => {
        try { const r = await post(`/tickets/${id}/approve-publish`, {}); toast(r.message, 'success'); load(); }
        catch (e) { toast(e.message, 'error'); }
      }}>通过公开申请</button>}
      {t.kind === 'article' && me?.perms?.solution && <button className="btn sm primary" onClick={async () => {
        try { await post(`/tickets/${id}/approve-article`, {}); toast('已通过审核', 'success'); load(); }
        catch (e) { toast(e.message, 'error'); }
      }}>通过文章审核</button>}
    </div>}>
      <div className="meta" style={{ marginBottom: 12 }}><UserLink uid={t.uid} name={t.username} /> · {t.created_at} · 类型 {t.kind}
        {t.author_edited_at && <> · 发布者修改于 {t.author_edited_at}</>}
        {data.can_author_edit === false && Number(me?.uid) === Number(t.uid) && <> · 本工单今天已修改过，明天可再次修改</>}
      </div>
      <Markdown text={t.content} mentions />
      {data.parent && <div className="rulebox" style={{ marginTop: 10 }}>
        母工单：<Link to={`/ticket/${data.parent.id}`}>#{data.parent.id} {data.parent.title}</Link>
        <span className="tag">{data.parent.status === 'open' ? '待处理' : data.parent.status === 'closed' ? '已关闭' : '处理中'}</span>
      </div>}
      {(data.children?.length > 0 || me) && <div className="divider">
        <div className="meta">子工单（{data.children?.length || 0}）</div>
        {data.children?.map(c => <div key={c.id} className="row" style={{ justifyContent: 'space-between' }}>
          <span><Link to={`/ticket/${c.id}`}>#{c.id} {c.title}</Link> <span className="tag">{c.status === 'open' ? '待处理' : c.status === 'closed' ? '已关闭' : '处理中'}</span></span>
          <button className="btn sm ghost" onClick={() => unlinkChild(c.id)}>解除</button>
        </div>)}
        {me && <div className="row" style={{ marginTop: 8 }}>
          <input className="input" style={{ maxWidth: 220 }} placeholder="输入子工单号" value={childId} onChange={e => setChildId(e.target.value)} />
          <button className="btn sm" onClick={linkChild} disabled={!childId.trim()}>关联子工单</button>
        </div>}
        <p className="meta" style={{ marginTop: 6 }}>关联后整棵工单树的状态与关单留言同步，双方作者都会收到提醒。</p>
      </div>}
    </Card>

    <Card title={`回复（${data.replies.length}）`}>
      {data.replies.map(r => <div key={r.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
        <div className="meta"><UserLink uid={r.uid} name={r.username} /> {r.is_admin ? <span className="tag">管理员</span> : null} · {r.created_at}</div>
        <Markdown text={r.content} mentions />
      </div>)}
      {me && <><div className="divider" />
        <textarea className="textarea" placeholder="写下回复…（支持 Markdown）" value={content} onChange={e => setContent(e.target.value)} />
        <div className="text-right" style={{ marginTop: 10 }}><button className="btn primary" onClick={reply} disabled={!content.trim()}>回复</button></div>
      </>}
    </Card>

    {editOpen && <Modal title="修改工单" onClose={() => setEditOpen(false)} width={720}>
      <p className="meta">每张工单每天只能修改一次；这里只修改标题和正文，类型与关联项保持不变。</p>
      <label className="field"><span>标题</span>
        <input className="input" maxLength={200} value={editForm.title} onChange={e => setEditForm(f => ({ ...f, title: e.target.value }))} /></label>
      <label className="field"><span>正文（支持 Markdown）</span>
        <textarea className="textarea" rows={12} value={editForm.content} onChange={e => setEditForm(f => ({ ...f, content: e.target.value }))} /></label>
      <div className="text-right"><button className="btn primary" onClick={saveEdit}>保存修改</button></div>
    </Modal>}
  </div>;
}
