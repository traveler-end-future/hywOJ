import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { onSocketMessage, onSocketReady } from '../ws.js';
import { useApp } from '../context.jsx';
import { Card, Empty, Loading, UserLink, UserName, Pager, Avatar, Modal } from '../components/Common.jsx';
import { fmtTime } from '../time.js';

// Page size for a conversation is fixed by the server; never sent as a query.
const CHAT_PAGE_SIZE = 50;

// Show the same timestamp format as the server for optimistic bubbles（显示统一两位年份）。
function nowLabel() {
  return fmtTime(new Date());
}

export default function Messages() {
  const { uid } = useParams();
  const navigate = useNavigate();
  const { me, toast, refresh } = useApp();
  const [convs, setConvs] = useState(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newQuery, setNewQuery] = useState('');
  const [newBusy, setNewBusy] = useState(false);
  const [newError, setNewError] = useState('');
  const [newResults, setNewResults] = useState([]);
  const [newSearching, setNewSearching] = useState(false);
  const searchSeqRef = useRef(0);
  const [chat, setChat] = useState(null);
  const [content, setContent] = useState('');
  const [peer, setPeer] = useState(null);
  const [blocked, setBlocked] = useState([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [page, setPage] = useState(1);
  const listRef = useRef(null);
  const activeUidRef = useRef(uid ? String(uid) : '');
  const chatSeqRef = useRef(0);
  const scrollStateRef = useRef({ key: '', count: 0 });
  // 'bottom' after opening/sending, 'top' when browsing older pages.
  const scrollModeRef = useRef('bottom');

  function loadConvs() {
    return get('/messages/conversations').then(r => setConvs(r.conversations || [])).catch(() => setConvs([]));
  }

  // Read from refs so a request started before a conversation switch can never
  // overwrite the messages of the newly selected peer. Silent refreshes (socket
  // push, send) skip the loading flag so the existing bubbles stay visible.
  function loadChat(pageOverride, silent = false) {
    const target = activeUidRef.current;
    if (!target) { setChat(null); setPeer(null); setChatLoading(false); return Promise.resolve(); }
    const wanted = pageOverride || page;
    const seq = ++chatSeqRef.current;
    if (!silent) setChatLoading(true);
    return get(`/messages/${target}?page=${wanted}`).then(r => {
      if (seq !== chatSeqRef.current || activeUidRef.current !== target) return;
      setChat(prev => {
        if (prev && prev.total === r.total && prev.page === r.page
          && prev.messages?.length === r.messages?.length
          && prev.messages?.[prev.messages.length - 1]?.id === r.messages?.[r.messages.length - 1]?.id) return prev;
        return r;
      });
      setPeer(r.peer);
      setChatLoading(false);
      loadConvs();
      // Opening a conversation marks it read; sync the topbar message badge.
      // Only do this on explicit opens/paging, not on silent socket refreshes.
      if (!silent) refresh();
    }).catch(e => {
      if (seq !== chatSeqRef.current) return;
      setChatLoading(false);
      // Never leave the pane stuck on "loading" when the request fails.
      setChat(c => c || { messages: [], total: 0, page: wanted });
      toast(e.message, 'error');
    });
  }

  useEffect(() => {
    loadConvs();
    get('/blocks').then(r => setBlocked(r.blocks || [])).catch(() => {});
  }, []);

  useEffect(() => {
    activeUidRef.current = uid ? String(uid) : '';
    chatSeqRef.current++;
    // Force the next chat render to jump to the bottom even when reopening
    // the same conversation (the previous key would otherwise still match).
    scrollStateRef.current = { key: '', count: 0 };
    scrollModeRef.current = 'bottom';
    setChat(null);
    setPeer(null);
    setPage(1);
    if (uid) loadChat(1);
    return () => { chatSeqRef.current++; };
  }, [uid]);

  function goPage(next) {
    setPage(next);
    // Page 1 is the newest; browsing older pages should start at the top.
    scrollModeRef.current = next === 1 ? 'bottom' : 'top';
    scrollStateRef.current = { key: '', count: 0 };
    loadChat(next);
  }

  // Incoming messages arrive over the shared socket, so no polling is needed.
  useEffect(() => {
    if (!uid) return undefined;
    return onSocketMessage(msg => {
      if (msg.type !== 'message') return;
      if (Number(msg.data?.sender_uid) === Number(uid)) {
        // Only pull the newest page; leave the user's history view untouched.
        if (page === 1) loadChat(1, true);
        loadConvs();
      }
    });
  }, [uid, page]);

  // A reconnect means messages may have arrived while offline; resync the
  // conversation list and the open chat without flashing the loading state.
  useEffect(() => onSocketReady(() => {
    loadConvs();
    if (uid) loadChat(1, true);
  }), [uid]);

  // Jump to the bottom on conversation switch, glide there on new messages.
  // useLayoutEffect runs before paint, and a second frame waits for the freshly
  // mounted message rows so scrollHeight reflects the final layout.
  useLayoutEffect(() => {
    const box = listRef.current;
    if (!box || !chat) return undefined;
    const key = activeUidRef.current;
    const count = chat.messages?.length || 0;
    const prev = scrollStateRef.current;
    const jump = prev.key !== key;
    const appended = !jump && count > prev.count;
    scrollStateRef.current = { key, count };
    if (!jump && !appended) return undefined;
    let second = 0;
    const mode = scrollModeRef.current;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (mode === 'top') box.scrollTo({ top: 0, behavior: 'auto' });
        else box.scrollTo({ top: box.scrollHeight, behavior: appended ? 'smooth' : 'auto' });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [chat]);

  async function send() {
    const text = content.trim();
    if (!text || !uid) return;
    const target = Number(uid);
    const tempId = `pending-${Date.now()}`;
    setContent('');
    setChat(c => c ? {
      ...c,
      total: (c.total || 0) + 1,
      messages: [...(c.messages || []), {
        id: tempId, sender_uid: Number(me.uid), receiver_uid: target,
        content: text, created_at: nowLabel(),
      }],
    } : c);
    try {
      await post('/messages/send', { to_uid: target, content: text });
      // Jump back to the newest page so the sent message is visible.
      if (page !== 1) { setPage(1); scrollModeRef.current = 'bottom'; await loadChat(1, true); }
      else await loadChat(1, true);
      loadConvs();
    } catch (e) {
      setChat(c => c ? {
        ...c,
        total: Math.max(0, (c.total || 1) - 1),
        messages: (c.messages || []).filter(m => m.id !== tempId),
      } : c);
      setContent(text);
      toast(e.message, 'error');
    }
  }

  async function toggleBlock() {
    const target = Number(uid);
    if (blocked.some(b => Number(b.blocked_uid) === target)) { await del(`/blocks/${target}`); toast('已解除拉黑', 'success'); }
    else { await post(`/blocks/${target}`, {}); toast('已拉黑', 'success'); }
    const r = await get('/blocks'); setBlocked(r.blocks || []);
  }

  function openNewDialog() {
    setNewQuery('');
    setNewError('');
    setNewResults([]);
    setNewSearching(false);
    searchSeqRef.current = 0;
    setNewOpen(true);
  }

  // Debounce candidate search so typing does not fire a request per keystroke.
  // A sequence id drops stale responses that arrive after a newer query.
  useEffect(() => {
    if (!newOpen) return undefined;
    const q = newQuery.trim();
    if (!q) { setNewResults([]); setNewSearching(false); return undefined; }
    const seq = ++searchSeqRef.current;
    setNewSearching(true);
    const timer = setTimeout(() => {
      post('/messages/search-users', { q }).then(r => {
        if (seq === searchSeqRef.current) setNewResults(r.users || []);
      }).catch(() => {
        if (seq === searchSeqRef.current) setNewResults([]);
      }).finally(() => {
        if (seq === searchSeqRef.current) setNewSearching(false);
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [newOpen, newQuery]);

  async function createConversation(targetUid) {
    const uidParam = targetUid !== undefined ? String(targetUid) : newQuery.trim();
    if (!uidParam || newBusy) return;
    setNewBusy(true);
    setNewError('');
    try {
      const r = await post('/messages/open', { q: uidParam });
      setNewOpen(false);
      loadConvs();
      navigate(`/messages/${r.uid}`);
    } catch (e) {
      setNewError(e.message || '打开会话失败');
    } finally {
      setNewBusy(false);
    }
  }

  return <div className={`msgs-layout${uid ? ' with-chat' : ''}`}>
    <Card className="msg-convs" title="会话" tight extra={<button className="btn sm" onClick={openNewDialog}><i className="fa-solid fa-plus" aria-hidden="true" /> 新建会话</button>}>
      {convs === null ? <Loading /> : convs.length ? convs.map(c => <Link key={c.id} to={`/messages/${c.peer_uid}`}
        className="card tight" style={{ margin: '0 0 8px', display: 'block', borderColor: Number(uid) === c.peer_uid ? 'var(--primary)' : undefined }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="row" style={{ gap: 8, minWidth: 0 }}>
            <Avatar src={c.peer_avatar} name={c.peer_nick || c.peer_name} size={28} />
            <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><UserName uid={c.peer_uid} name={c.peer_name || `UID ${c.peer_uid}`} /></b>
          </span>
          {c.unread > 0 && <span className="tag red">{c.unread}</span>}
        </div>
        <div className="meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.last_message}</div>
      </Link>) : <Empty text="还没有私信" />}
      <div className="divider" />
      <div className="meta">拉黑用户：{blocked.map(b => <span key={b.blocked_uid} className="tag grey"><UserLink uid={b.blocked_uid} name={b.username} /></span>)}{!blocked.length && '无'}</div>
    </Card>

    <Card className="msg-chat" title={peer ? <span className="profile-title"><Avatar src={peer.avatar} name={peer.nickname || peer.username} size={30} /><UserName uid={peer.uid} name={peer.nickname || peer.username} /></span> : '选择一个会话'} extra={<div className="row wrap" style={{ gap: 6 }}>
      <Link to="/messages" className="btn sm msg-back"><i className="fa-solid fa-arrow-left" aria-hidden="true" /> 会话列表</Link>
      {peer && <button className="btn sm" onClick={toggleBlock}>{blocked.some(b => Number(b.blocked_uid) === Number(uid)) ? '解除拉黑' : '拉黑该用户'}</button>}
    </div>}>
      {chat ? <>
        <div ref={listRef} className="msg-list">
          {chatLoading ? <Loading /> : chat.messages?.length ? chat.messages.map(m => <div key={m.id} style={{ display: 'flex', justifyContent: Number(m.sender_uid) === Number(me.uid) ? 'flex-end' : 'flex-start', marginBottom: 12 }}>
            <div className={`msg-bubble${Number(m.sender_uid) === Number(me.uid) ? ' mine' : ''}`} style={{ maxWidth: '72%', padding: '8px 13px' }}>
              <div>{m.content}</div><div className="msg-time">{fmtTime(m.created_at)}</div>
            </div>
          </div>) : <Empty text="还没有消息，发一条打个招呼吧" />}
        </div>
        {(chat.total || 0) > CHAT_PAGE_SIZE && <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
          <Pager page={page} size={CHAT_PAGE_SIZE} total={chat.total} onChange={goPage} />
        </div>}
        <div className="divider" />
        <textarea className="textarea" style={{ minHeight: 80 }} placeholder="输入消息…" value={content} onChange={e => setContent(e.target.value)} onKeyDown={e => { if (e.ctrlKey && e.key === 'Enter') send(); }} />
        <div className="text-right" style={{ marginTop: 8 }}><button className="btn primary" onClick={send} disabled={!content.trim()}>发送（Ctrl+Enter）</button></div>
      </> : (chatLoading || uid) ? <Loading /> : <Empty text="从左侧选择一位用户开始聊天" />}
    </Card>

    {newOpen && <Modal title="新建会话" onClose={() => setNewOpen(false)} width={460}>
      <div style={{ padding: '4px 16px 16px' }}>
        <div className="meta" style={{ marginBottom: 8 }}>输入 UID、用户名或昵称，选择下方匹配的用户；已有会话会直接打开。</div>
        <input className="input" autoFocus placeholder="UID / 用户名 / 昵称" value={newQuery}
          onChange={e => setNewQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && newResults.length === 1) createConversation(newResults[0].uid); }} />
        <div style={{ marginTop: 10, maxHeight: 320, overflowY: 'auto' }}>
          {newQuery.trim() && newSearching && <div className="meta">正在搜索…</div>}
          {newQuery.trim() && !newSearching && newResults.map(u => <button key={u.uid} type="button"
            className="card tight" style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, textAlign: 'left', cursor: 'pointer' }}
            disabled={newBusy} onClick={() => createConversation(u.uid)}>
            <Avatar src={u.avatar} name={u.nickname || u.username} size={32} />
            <span style={{ minWidth: 0, flex: 1 }}>
              <b style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><UserName uid={u.uid} name={u.nickname || u.username} /></b>
              <span className="meta" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {u.nickname ? <><UserName uid={u.uid} name={u.username} /> · </> : ''}UID {u.uid}
              </span>
            </span>
            <i className="fa-solid fa-chevron-right meta" aria-hidden="true" />
          </button>)}
          {newQuery.trim() && !newSearching && !newResults.length && <div className="meta">没有匹配的用户（需至少含一个相同字符）</div>}
        </div>
        {newError && <div className="meta" style={{ color: 'var(--danger)', marginTop: 8 }}>{newError}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button className="btn" onClick={() => setNewOpen(false)} disabled={newBusy}>取消</button>
          <button className="btn primary" onClick={() => createConversation()} disabled={newBusy || !newQuery.trim()}>
            {newBusy ? '正在打开…' : '直接打开'}
          </button>
        </div>
      </div>
    </Modal>}
  </div>;
}
