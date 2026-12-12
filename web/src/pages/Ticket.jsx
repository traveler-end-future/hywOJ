import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, post } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Markdown, UserLink } from '../components/Common.jsx';

export default function Ticket() {
  const { id } = useParams();
  const { me, toast } = useApp();
  const [data, setData] = useState(null);
  const [content, setContent] = useState('');

  const load = () => get(`/tickets/${id}`).then(setData).catch(e => toast(e.message, 'error'));
  useEffect(() => { load(); }, [id]);

  async function reply() {
    try { await post(`/tickets/${id}/reply`, { content }); setContent(''); toast('回复成功', 'success'); load(); }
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
      <div className="meta" style={{ marginBottom: 12 }}><UserLink uid={t.uid} name={t.username} /> · {t.created_at} · 类型 {t.kind}</div>
      <Markdown text={t.content} />
      {data.children?.length > 0 && <div className="divider">
        <div className="meta">关联子工单</div>
        {data.children.map(c => <div key={c.id}><Link to={`/ticket/${c.id}`}>#{c.id} {c.title}</Link></div>)}
      </div>}
    </Card>

    <Card title={`回复（${data.replies.length}）`}>
      {data.replies.map(r => <div key={r.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
        <div className="meta"><UserLink uid={r.uid} name={r.username} /> {r.is_admin ? <span className="tag">管理员</span> : null} · {r.created_at}</div>
        <Markdown text={r.content} />
      </div>)}
      {me && <><div className="divider" />
        <textarea className="textarea" placeholder="写下回复…（支持 Markdown）" value={content} onChange={e => setContent(e.target.value)} />
        <div className="text-right" style={{ marginTop: 10 }}><button className="btn primary" onClick={reply} disabled={!content.trim()}>回复</button></div>
      </>}
    </Card>
  </div>;
}
