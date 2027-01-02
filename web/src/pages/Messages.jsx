import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { onSocketMessage, onSocketReady } from '../ws.js';
import { useApp } from '../context.jsx';
import { Card, Empty, Loading, UserLink, UserName, Pager, Avatar, Modal } from '../components/Common.jsx';
import { appConfirm } from '../alert.js';
import { fmtTime } from '../time.js';

// Page size for a conversation is fixed by the server; never sent as a query.
const CHAT_PAGE_SIZE = 50;
const GROUP_PAGE_SIZE = 50;

// Show the same timestamp format as the server for optimistic bubbles（显示统一两位年份）。
function nowLabel() {
  return fmtTime(new Date());
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 把群消息正文中的 @群成员 / @所有人 渲染为高亮胶囊（用户名或昵称；前面不能紧接字母数字下划线，避免命中邮箱）。
const GROUP_MENTION_ALL = ['所有人', '全体成员'];
function renderGroupText(text, members) {
  const src = String(text ?? '');
  if (!src || !src.includes('@')) return src;
  const names = new Set();
  for (const m of members || []) {
    if (m.username) names.add(m.username);
    if (m.nickname) names.add(m.nickname);
  }
  const memberParts = [...names].sort((a, b) => b.length - a.length).map(escapeRe);
  const allParts = GROUP_MENTION_ALL.map(escapeRe).join('|');
  const pattern = memberParts.length
    ? `(?<![A-Za-z0-9_])@(?:${allParts}|(?:${memberParts.join('|')})(?![A-Za-z0-9_\\-\\u4e00-\\u9fa5]))`
    : `(?<![A-Za-z0-9_])@(?:${allParts})`;
  let re;
  try { re = new RegExp(pattern, 'g'); }
  catch { return src; }
  const out = [];
  let last = 0; let i = 0; let m;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(src.slice(last, m.index));
    out.push(<span key={`mn-${i++}`} className="msg-mention">{m[0]}</span>);
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}

export default function Messages() {
  const { uid } = useParams();
  const navigate = useNavigate();
  const { me, toast, refresh } = useApp();
  const isGroup = uid === 'group';
  const [convs, setConvs] = useState(null);
  const [group, setGroup] = useState(null);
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

  // ---- 维护群状态 ----
  const [groupChat, setGroupChat] = useState(null);
  const [groupPage, setGroupPage] = useState(1);
  const [groupLoading, setGroupLoading] = useState(false);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupSending, setGroupSending] = useState(false);
  const [groupContent, setGroupContent] = useState('');
  const [addQuery, setAddQuery] = useState('');
  const [membersOpen, setMembersOpen] = useState(false);
  const [mentionState, setMentionState] = useState(null);
  const groupSeqRef = useRef(0);
  const groupListRef = useRef(null);
  const groupInputRef = useRef(null);
  const groupScrollRef = useRef({ key: '', count: 0 });

  function loadConvs() {
    return get('/messages/conversations').then(r => {
      setConvs(r.conversations || []);
      setGroup(r.group || null);
    }).catch(() => setConvs([]));
  }

  // Read from refs so a request started before a conversation switch can never
  // overwrite the messages of the newly selected peer. Silent refreshes (socket
  // push, send) skip the loading flag so the existing bubbles stay visible.
  function loadChat(pageOverride, silent = false) {
    const target = activeUidRef.current;
    if (!target) { setChat(null); setPeer(null); setChatLoading(false); return Promise.resolve(); }
    if (target === 'group') return Promise.resolve();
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

  // 维护群：加载状态与消息（服务端在第 1 页时把群标记为已读）。
  function loadGroupChat(pageOverride, silent = false) {
    const wanted = pageOverride || groupPage;
    const seq = ++groupSeqRef.current;
    if (!silent) setGroupLoading(true);
    return get(`/messages/group?page=${wanted}`).then(r => {
      if (seq !== groupSeqRef.current) return;
      setGroupChat(r);
      setGroupPage(Number(r.page) || 1);
      setGroupLoading(false);
      setGroup(g => (g ? {
        ...g, enabled: r.enabled, joined: r.joined,
        member_count: r.member_count, unread: r.unread, last_message: r.last_message,
        last_kind: r.last_kind, last_sender_uid: r.last_sender_uid, updated_at: r.updated_at,
      } : g));
      if (!silent) { loadConvs(); refresh(); }
    }).catch(e => {
      if (seq !== groupSeqRef.current) return;
      setGroupLoading(false);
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
    groupSeqRef.current++;
    // Force the next chat render to jump to the bottom even when reopening
    // the same conversation (the previous key would otherwise still match).
    scrollStateRef.current = { key: '', count: 0 };
    scrollModeRef.current = 'bottom';
    setChat(null);
    setPeer(null);
    setPage(1);
    setMembersOpen(false);
    setMentionState(null);
    if (uid === 'group') {
      setGroupChat(null);
      setGroupPage(1);
      setGroupLoading(true);
      groupScrollRef.current = { key: '', count: 0 };
      loadGroupChat(1);
    } else if (uid) {
      loadChat(1);
    }
    return () => { chatSeqRef.current++; groupSeqRef.current++; };
  }, [uid]);

  function goPage(next) {
    setPage(next);
    // Page 1 is the newest; browsing older pages should start at the top.
    scrollModeRef.current = next === 1 ? 'bottom' : 'top';
    scrollStateRef.current = { key: '', count: 0 };
    loadChat(next);
  }

  function goGroupPage(next) {
    groupScrollRef.current = { key: '', count: 0 };
    loadGroupChat(next);
  }

  // Incoming messages arrive over the shared socket, so no polling is needed.
  useEffect(() => {
    if (!uid) return undefined;
    return onSocketMessage(msg => {
      if (msg.type === 'group') {
        loadConvs();
        if (uid === 'group' && groupPage === 1) {
          loadGroupChat(1, true).then(() => refresh());
        }
        return;
      }
      if (msg.type !== 'message') return;
      if (Number(msg.data?.sender_uid) === Number(uid)) {
        // Only pull the newest page; leave the user's history view untouched.
        if (page === 1) loadChat(1, true);
        loadConvs();
      }
    });
  }, [uid, page, groupPage]);

  // A reconnect means messages may have arrived while offline; resync the
  // conversation list and the open chat without flashing the loading state.
  useEffect(() => onSocketReady(() => {
    loadConvs();
    if (uid === 'group') loadGroupChat(1, true);
    else if (uid) loadChat(1, true);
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

  // 维护群消息列表自动滚到底（切换 / 进入群聊或第 1 页有新消息时）；翻历史页回到顶部。
  useLayoutEffect(() => {
    const box = groupListRef.current;
    if (!box || !isGroup || !groupChat || !groupChat.joined) return undefined;
    const msgs = groupChat.messages || [];
    const key = `g:${groupChat.page || 1}`;
    const count = msgs.length;
    const prev = groupScrollRef.current;
    const jump = prev.key !== key;
    const appended = !jump && groupChat.page === 1 && count > prev.count;
    groupScrollRef.current = { key, count };
    if (!jump && !appended) return undefined;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (groupChat.page === 1) box.scrollTo({ top: box.scrollHeight, behavior: appended ? 'smooth' : 'auto' });
        else box.scrollTo({ top: 0, behavior: 'auto' });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [groupChat, isGroup]);

  async function send() {
    const text = content.trim();
    if (!text || !uid || isGroup) return;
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

  // ---- 维护群操作 ----
  // 进群的唯一方式：超级管理员手动把用户拉进群（q 支持 UID / 用户名 / 昵称；也可拉自己）。
  async function addGroupMember(input) {
    const q = String(input ?? '').trim();
    if (!q || groupBusy) return;
    setGroupBusy(true);
    try {
      const r = await post('/messages/group/add', { q });
      setGroupChat(r);
      setGroupPage(Number(r.page) || 1);
      setGroupLoading(false);
      setAddQuery('');
      loadConvs();
      refresh();
      toast('已添加到维护群', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setGroupBusy(false); }
  }

  async function leaveGroup() {
    if (groupBusy) return;
    if (!(await appConfirm('确定退出维护群？退出后将无法查看群消息，之后符合进群条件仍可重新加入。', { title: '退出维护群', danger: true, confirmText: '退出' }))) return;
    setGroupBusy(true);
    try {
      await post('/messages/group/leave', {});
      setGroupChat(null);
      setGroupContent('');
      setMentionState(null);
      navigate('/messages');
      loadConvs();
      refresh();
      toast('已退出维护群', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setGroupBusy(false); }
  }

  async function sendGroup() {
    const text = groupContent.trim();
    if (!text || groupSending) return;
    setGroupSending(true);
    try {
      await post('/messages/group/send', { content: text });
      setGroupContent('');
      setMentionState(null);
      setGroupPage(1);
      await loadGroupChat(1, true);
      loadConvs();
      refresh();
    } catch (e) { toast(e.message, 'error'); }
    finally { setGroupSending(false); }
  }

  async function kickMember(mb) {
    if (groupBusy) return;
    const nm = mb.nickname || mb.username || `UID ${mb.uid}`;
    if (!(await appConfirm(`把 ${nm} 移出维护群？移出后 TA 将无法查看群消息，需要由超级管理员重新拉入才能回群。`, { title: '移出成员', danger: true, confirmText: '移出' }))) return;
    setGroupBusy(true);
    try {
      const r = await post('/messages/group/kick', { uid: mb.uid });
      setGroupChat(r);
      loadConvs();
      toast(`${nm} 已被移出维护群`, 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setGroupBusy(false); }
  }

  // ---- 群内 @ 提及 ----
  function syncMentionFromValue(value, caret) {
    const pos = typeof caret === 'number' ? caret : value.length;
    const before = value.slice(0, pos);
    const m = /(?:^|[^A-Za-z0-9_])@([^\s@]{0,24})$/.exec(before);
    if (m) setMentionState({ start: pos - m[1].length - 1, pos, query: m[1].toLowerCase() });
    else setMentionState(null);
  }

  function openMentionPicker() {
    const el = groupInputRef.current;
    const text = groupContent;
    const pos = el && typeof el.selectionStart === 'number' ? el.selectionStart : text.length;
    const before = text.slice(0, pos);
    const lastAt = before.lastIndexOf('@');
    if (lastAt >= 0 && !/[\s@]/.test(before.slice(lastAt + 1))) {
      setMentionState({ start: lastAt, pos, query: before.slice(lastAt + 1).toLowerCase() });
      requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(pos, pos); } });
      return;
    }
    const next = `${text.slice(0, pos)}@${text.slice(pos)}`;
    setGroupContent(next);
    setMentionState({ start: pos, pos: pos + 1, query: '' });
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(pos + 1, pos + 1); } });
  }

  function pickMentionText(name) {
    const el = groupInputRef.current;
    const text = groupContent;
    const pos = el && typeof el.selectionStart === 'number' ? el.selectionStart : text.length;
    const ms = mentionState || { start: pos, pos, query: '' };
    const start = Math.max(0, Math.min(ms.start, text.length));
    const end = Math.max(start, Math.min(ms.pos, text.length));
    const insert = `@${name} `;
    const next = text.slice(0, start) + insert + text.slice(end);
    setGroupContent(next);
    setMentionState(null);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const p = start + insert.length;
      el.setSelectionRange(p, p);
    });
  }
  function pickMention(mb) { pickMentionText(mb.username); }

  const mentionAllMatch = (() => {
    if (!mentionState || !groupChat?.joined) return false;
    const q = String(mentionState.query || '').toLowerCase();
    if (!q) return true;
    return ['所有人', '全体成员', 'all'].some(k => k.startsWith(q));
  })();

  const mentionCandidates = (() => {
    if (!mentionState || !groupChat?.joined) return [];
    const q = mentionState.query || '';
    return (groupChat.members || []).filter(mb => {
      if (!q) return true;
      return String(mb.username || '').toLowerCase().includes(q) || String(mb.nickname || '').toLowerCase().includes(q);
    }).slice(0, 8);
  })();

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

  const isSuper = me?.level === 'super' || Number(me?.uid) === 1;
  // 维护群只对群内成员可见；未加入的超级管理员也能看到入口，用于管理（拉人 / 自己加入）。
  const canSeeGroupEntry = !!(group && group.enabled && (group.joined || group.is_super));
  const groupJoined = !!groupChat?.joined;
  const groupTitle = <span className="profile-title">
    <span className="msg-group-avatar"><i className="fa-solid fa-users-gear" aria-hidden="true" /></span>
    <b>维护群</b>{groupJoined && <span className="meta">（{groupChat?.member_count || 0} 人）</span>}
  </span>;
  const chatTitle = isGroup ? groupTitle : (peer ? <span className="profile-title"><Avatar src={peer.avatar} name={peer.nickname || peer.username} size={30} /><UserName uid={peer.uid} name={peer.nickname || peer.username} /></span> : '选择一个会话');

  return <div className={`msgs-layout${uid ? ' with-chat' : ''}`}>
    <Card className="msg-convs" title="会话" tight extra={<button className="btn sm" onClick={openNewDialog}><i className="fa-solid fa-plus" aria-hidden="true" /> 新建会话</button>}>
      {convs === null ? <Loading /> : <>
        {canSeeGroupEntry && (isGroup ? <div className="card tight msg-group-card" style={{ margin: '0 0 8px', borderColor: 'var(--primary)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="row" style={{ gap: 8, minWidth: 0 }}>
              <span className="msg-group-avatar" style={{ width: 28, height: 28 }}><i className="fa-solid fa-users-gear" aria-hidden="true" /></span>
              <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>维护群</b>
              <span className="tag grey" style={{ flexShrink: 0 }}>{group.joined ? `${group.member_count} 人` : '未加入'}</span>
            </span>
            {group.joined && group.unread > 0 && <span className="tag red">{group.unread}</span>}
          </div>
          <div className="meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {group.joined ? (group.last_message || '还没有消息') : '仅群成员可见 · 点击进入管理'}
          </div>
        </div> : <Link to="/messages/group" className="card tight msg-group-card" style={{ margin: '0 0 8px', display: 'block' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="row" style={{ gap: 8, minWidth: 0 }}>
              <span className="msg-group-avatar" style={{ width: 28, height: 28 }}><i className="fa-solid fa-users-gear" aria-hidden="true" /></span>
              <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>维护群</b>
              <span className="tag grey" style={{ flexShrink: 0 }}>{group.joined ? `${group.member_count} 人` : '未加入'}</span>
            </span>
            {group.joined && group.unread > 0 && <span className="tag red">{group.unread}</span>}
          </div>
          <div className="meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {group.joined ? (group.last_message || '还没有消息') : '仅群成员可见 · 点击进入管理'}
          </div>
        </Link>)}
        {convs.length ? convs.map(c => <Link key={c.id} to={`/messages/${c.peer_uid}`}
          className="card tight" style={{ margin: '0 0 8px', display: 'block', borderColor: !isGroup && Number(uid) === c.peer_uid ? 'var(--primary)' : undefined }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="row" style={{ gap: 8, minWidth: 0 }}>
              <Avatar src={c.peer_avatar} name={c.peer_nick || c.peer_name} size={28} />
              <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><UserName uid={c.peer_uid} name={c.peer_name || `UID ${c.peer_uid}`} /></b>
            </span>
            {c.unread > 0 && <span className="tag red">{c.unread}</span>}
          </div>
          <div className="meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.last_message}</div>
        </Link>) : (!canSeeGroupEntry && <Empty text="还没有私信" />)}
      </>}
      <div className="divider" />
      <div className="meta">拉黑用户：{blocked.map(b => <span key={b.blocked_uid} className="tag grey"><UserLink uid={b.blocked_uid} name={b.username} /></span>)}{!blocked.length && '无'}</div>
    </Card>

    <Card className="msg-chat" title={chatTitle} extra={<div className="row wrap" style={{ gap: 6 }}>
      <Link to="/messages" className="btn sm msg-back"><i className="fa-solid fa-arrow-left" aria-hidden="true" /> 会话列表</Link>
      {isGroup && groupJoined && <button className="btn sm" onClick={() => setMembersOpen(true)}><i className="fa-solid fa-user-group" aria-hidden="true" /> 成员 {groupChat?.member_count || 0}</button>}
      {isGroup && groupJoined && <button className="btn sm" disabled={groupBusy} onClick={leaveGroup}>退出群聊</button>}
      {!isGroup && peer && <button className="btn sm" onClick={toggleBlock}>{blocked.some(b => Number(b.blocked_uid) === Number(uid)) ? '解除拉黑' : '拉黑该用户'}</button>}
    </div>}>
      {isGroup ? (
        groupLoading && !groupChat ? <Loading /> : !groupChat ? (groupLoading ? <Loading /> : <Empty text="维护群加载失败" />) : !groupChat.enabled ? (
          <div className="msg-group-join">
            <h3><i className="fa-solid fa-users-gear" aria-hidden="true" /> 维护群</h3>
            <p className="meta">维护群当前已关闭，暂时无法查看与加入。</p>
          </div>
        ) : !groupChat.joined ? (
          groupChat.is_super ? <>
            <div className="msg-group-join">
              <h3><i className="fa-solid fa-users-gear" aria-hidden="true" /> 维护群</h3>
              <p className="meta">维护群只对群内成员可见，不在群里的人看不到入口也看不到任何消息。进群的唯一方式是由<b>超级管理员手动把用户拉进群</b>。</p>
              <p className="meta">当前成员 {groupChat.member_count || 0} 人 · 你还未加入维护群</p>
              <button className="btn primary" disabled={groupBusy} onClick={() => addGroupMember(me?.uid)}>
                <i className="fa-solid fa-user-plus" aria-hidden="true" /> {groupBusy ? '处理中…' : '作为超管加入维护群'}
              </button>
            </div>
            <div className="divider" />
            <h3 style={{ marginTop: 0 }}>添加成员</h3>
            <p className="meta" style={{ marginBottom: 8 }}>输入 UID、用户名或昵称，把任意用户拉进维护群；加入后 TA 即可查看全部过往消息。</p>
            <div className="row" style={{ gap: 8, marginBottom: 6 }}>
              <input className="input" placeholder="UID / 用户名 / 昵称" value={addQuery}
                onChange={e => setAddQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addGroupMember(addQuery); }} />
              <button className="btn primary" disabled={!addQuery.trim() || groupBusy} onClick={() => addGroupMember(addQuery)}>拉入维护群</button>
            </div>
            <div className="meta" style={{ marginBottom: 6 }}>当前成员（{groupChat.member_count || 0}）：</div>
            <div style={{ maxHeight: 240, overflowY: 'auto' }}>
              {(groupChat.members || []).map(mb => <div key={mb.uid} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', gap: 8 }}>
                <Link to={`/user/${mb.uid}`} className="row" style={{ gap: 8, minWidth: 0 }}>
                  <Avatar src={mb.avatar} name={mb.nickname || mb.username} size={28} />
                  <span style={{ minWidth: 0 }}>
                    <b style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><UserName uid={mb.uid} name={mb.nickname || mb.username} /></b>
                    {mb.joined_at && <span className="meta">{fmtTime(mb.joined_at)} 加入</span>}
                  </span>
                </Link>
                <button className="btn sm danger" disabled={groupBusy} onClick={() => kickMember(mb)}>移出</button>
              </div>)}
              {!(groupChat.members || []).length && <div className="meta">暂无成员</div>}
            </div>
          </> : (
            <div className="msg-group-join">
              <h3><i className="fa-solid fa-users-gear" aria-hidden="true" /> 维护群</h3>
              <p className="meta">你不是维护群成员。维护群只对群内成员可见，只有被超级管理员手动拉入后才能查看群消息。</p>
            </div>
          )
        ) : <>
          <div ref={groupListRef} className="msg-list">
            {groupChat.messages?.length ? groupChat.messages.map(m => {
              if (m.kind !== 'text' || !m.sender_uid) {
                return <div key={m.id} className="group-sys">{m.content}<span className="msg-time"> · {fmtTime(m.created_at)}</span></div>;
              }
              const mine = Number(m.sender_uid) === Number(me.uid);
              const senderName = m.sender?.nickname || m.sender?.username || `UID ${m.sender_uid}`;
              return <div key={m.id} className={`group-msg${mine ? ' mine' : ''}`}>
                <Avatar src={m.sender?.avatar} name={senderName} size={30} />
                <div className="group-msg-main">
                  <div className="group-msg-head">
                    <UserName uid={m.sender_uid} name={senderName} />
                    <span className="msg-time">{fmtTime(m.created_at)}</span>
                  </div>
                  <div className={`msg-bubble${mine ? ' mine' : ''}`}>{renderGroupText(m.content, groupChat.members)}</div>
                </div>
              </div>;
            }) : <Empty text="还没有消息，发一条消息吧" />}
          </div>
          {(groupChat.total || 0) > GROUP_PAGE_SIZE && <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
            <Pager page={groupPage} size={GROUP_PAGE_SIZE} total={groupChat.total} onChange={goGroupPage} />
          </div>}
          <div className="divider" />
          {mentionState && (mentionAllMatch || mentionCandidates.length > 0) && <div className="mention-picker">
            <span className="meta" style={{ alignSelf: 'center' }}>提及：</span>
            {mentionAllMatch && <button type="button" onClick={() => pickMentionText('所有人')} title="提醒群内所有成员">
              <i className="fa-solid fa-users" aria-hidden="true" /> 所有人
            </button>}
            {mentionCandidates.map(mb => <button key={mb.uid} type="button" onClick={() => pickMention(mb)}>
              <Avatar src={mb.avatar} name={mb.nickname || mb.username} size={18} />
              <span>{mb.nickname || mb.username}</span>
              {mb.nickname && mb.username && <span className="meta">@{mb.username}</span>}
            </button>)}
          </div>}
          <textarea ref={groupInputRef} className="textarea" style={{ minHeight: 80 }}
            placeholder="输入消息… 输入 @ 可提及群成员或 @所有人，Ctrl+Enter 发送"
            value={groupContent}
            onChange={e => { setGroupContent(e.target.value); syncMentionFromValue(e.target.value, e.target.selectionStart); }}
            onClick={e => syncMentionFromValue(e.target.value, e.target.selectionStart)}
            onKeyUp={e => { if (e.key === 'Escape') setMentionState(null); }}
            onKeyDown={e => { if (e.ctrlKey && e.key === 'Enter') sendGroup(); }} />
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 8, gap: 8 }}>
            <button className="btn sm" type="button" onClick={openMentionPicker}><i className="fa-solid fa-at" aria-hidden="true" /> 群成员</button>
            <button className="btn primary" onClick={sendGroup} disabled={!groupContent.trim() || groupSending}>{groupSending ? '发送中…' : '发送（Ctrl+Enter）'}</button>
          </div>
        </>
      ) : chat ? <>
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

    {membersOpen && isGroup && groupChat?.joined && <Modal title={`维护群成员（${groupChat.member_count || (groupChat.members || []).length}）`} onClose={() => setMembersOpen(false)} width={460}>
      <div style={{ padding: '4px 16px 16px', maxHeight: 400, overflowY: 'auto' }}>
        {isSuper && groupChat.can_add && <>
          <div className="meta" style={{ marginBottom: 6 }}>手动拉人进群：输入 UID、用户名或昵称（只有超级管理员可以拉人进维护群）</div>
          <div className="row" style={{ gap: 6, marginBottom: 10 }}>
            <input className="input" placeholder="UID / 用户名 / 昵称" value={addQuery}
              onChange={e => setAddQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') addGroupMember(addQuery); }} />
            <button className="btn primary" disabled={!addQuery.trim() || groupBusy} onClick={() => addGroupMember(addQuery)}>拉入</button>
          </div>
          <div className="divider" style={{ marginTop: 0 }} />
        </>}
        {(groupChat.members || []).map(mb => <div key={mb.uid} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', gap: 8 }}>
          <Link to={`/user/${mb.uid}`} className="row" style={{ gap: 8, minWidth: 0 }} onClick={() => setMembersOpen(false)}>
            <Avatar src={mb.avatar} name={mb.nickname || mb.username} size={28} />
            <span style={{ minWidth: 0 }}>
              <b style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><UserName uid={mb.uid} name={mb.nickname || mb.username} /></b>
              {mb.joined_at && <span className="meta">{fmtTime(mb.joined_at)} 加入</span>}
            </span>
          </Link>
          {isSuper && Number(mb.uid) !== Number(me.uid) && <button className="btn sm danger" disabled={groupBusy} onClick={() => kickMember(mb)}>移出</button>}
        </div>)}
        {!(groupChat.members || []).length && <div className="meta">暂无成员</div>}
      </div>
    </Modal>}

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
