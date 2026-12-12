import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Empty, UserLink } from '../components/Common.jsx';

export default function Messages() {
  const { uid } = useParams();
  const { me, toast } = useApp();
  const [convs, setConvs] = useState([]);
  const [chat, setChat] = useState(null);
  const [content, setContent] = useState('');
  const [peer, setPeer] = useState(null);
  const [blocked, setBlocked] = useState([]);

  const loadConvs = () => get('/messages/conversations').then(r => setConvs(r.conversations || [])).catch(() => {});
  useEffect(() => { loadConvs(); get('/blocks').then(r => setBlocked(r.blocks || [])).catch(() => {}); }, []);
  useEffect(() => {
    if (!uid) { setChat(null); return; }
    get(`/messages/${uid}`).then(r => { setChat(r); setPeer(r.peer); }).catch(e => toast(e.message, 'error'));
  }, [uid]);

  async function send() {
    if (!content.trim()) return;
    try { await post('/messages/send', { to_uid: Number(uid), content }); setContent(''); loadConvs();
      const r = await get(`/messages/${uid}`); setChat(r);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function toggleBlock() {
    const target = Number(uid);
    if (blocked.some(b => Number(b.blocked_uid) === target)) { await del(`/blocks/${target}`); toast('已解除拉黑', 'success'); }
    else { await post(`/blocks/${target}`, {}); toast('已拉黑', 'success'); }
    const r = await get('/blocks'); setBlocked(r.blocks || []);
  }

  return <div className="grid" style={{ gridTemplateColumns: '300px minmax(0,1fr)' }}>
    <Card title="会话" tight>
      {convs.length ? convs.map(c => <Link key={c.id} to={`/messages/${c.peer_uid}`}
        className="card tight" style={{ margin: '0 0 8px', display: 'block', borderColor: Number(uid) === c.peer_uid ? 'var(--primary)' : undefined }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <b>{c.peer_nickname || c.peer_name}</b>
          {c.unread > 0 && <span className="tag red">{c.unread}</span>}
        </div>
        <div className="meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.last_message}</div>
      </Link>) : <Empty text="还没有私信" />}
      <div className="divider" />
      <div className="meta">拉黑用户：{blocked.map(b => <span key={b.blocked_uid} className="tag grey"><UserLink uid={b.blocked_uid} name={b.username} /></span>)}{!blocked.length && '无'}</div>
    </Card>

    <Card title={peer ? (peer.nickname || peer.username) : '选择一个会话'} extra={peer && <button className="btn sm" onClick={toggleBlock}>{blocked.some(b => Number(b.blocked_uid) === Number(uid)) ? '解除拉黑' : '拉黑该用户'}</button>}>
      {chat ? <>
        <div style={{ maxHeight: 460, overflowY: 'auto', paddingRight: 6 }}>
          {chat.messages?.map(m => <div key={m.id} style={{ display: 'flex', justifyContent: Number(m.sender_uid) === Number(me.uid) ? 'flex-end' : 'flex-start', marginBottom: 12 }}>
            <div style={{ maxWidth: '72%', padding: '8px 13px', borderRadius: 12, background: Number(m.sender_uid) === Number(me.uid) ? 'var(--primary)' : '#eef2f8', color: Number(m.sender_uid) === Number(me.uid) ? '#fff' : 'var(--text)' }}>
              <div>{m.content}</div><div style={{ fontSize: 11, opacity: .7, marginTop: 3 }}>{m.created_at}</div>
            </div>
          </div>)}
        </div>
        <div className="divider" />
        <textarea className="textarea" style={{ minHeight: 80 }} placeholder="输入消息…" value={content} onChange={e => setContent(e.target.value)} onKeyDown={e => { if (e.ctrlKey && e.key === 'Enter') send(); }} />
        <div className="text-right" style={{ marginTop: 8 }}><button className="btn primary" onClick={send} disabled={!content.trim()}>发送（Ctrl+Enter）</button></div>
      </> : <Empty text="从左侧选择一位用户开始聊天" />}
    </Card>
  </div>;
}
