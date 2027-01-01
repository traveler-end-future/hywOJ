import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { get, post } from '../api.js';
import { onSocketMessage, onSocketReady } from '../ws.js';
import { useApp } from '../context.jsx';
import { Card, Empty, Pager, UserLink } from '../components/Common.jsx';
import { fmtTime } from '../time.js';

const KINDS = {
  system: ['系统', 'fa-bullhorn'],
  reply: ['回复', 'fa-comment-dots'],
  discussion: ['讨论区', 'fa-comments'],
  mention: ['提到你', 'fa-at'],
  ticket: ['工单', 'fa-headset'],
  message: ['私信', 'fa-envelope'],
  article: ['题解/专栏', 'fa-newspaper'],
  audit: ['审核', 'fa-clipboard-check'],
  contest: ['比赛', 'fa-trophy'],
  permission: ['权限', 'fa-user-shield'],
  rating: ['Rating', 'fa-chart-line'],
  solution: ['题解', 'fa-file-lines'],
};

// 通知中心（v2 的 /notifications）：全部 / 只看未读，点条目自动标为已读并跳到目标页。
export default function Notifications() {
  const { me, toast, refresh } = useApp();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [data, setData] = useState({ items: [], total: 0, unread: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const unreadOnly = sp.get('unread') === '1';

  const load = () => {
    if (!me) return;
    setLoading(true);
    get(`/notifications?page=${page}&size=30${unreadOnly ? '&unread=1' : ''}`)
      .then(setData).catch(e => toast(e.message, 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(load, [me?.uid, page, unreadOnly]);

  // After a reconnect, reload the list so notices created while offline appear.
  useEffect(() => {
    if (!me) return undefined;
    return onSocketReady(() => load());
  }, [me?.uid, page, unreadOnly]);

  // New notices arrive over the shared socket and are inserted straight into
  // the visible list: no reload flash, no waiting on a HTTP round-trip. The
  // App-level listener already patches the topbar badge from the same event.
  useEffect(() => {
    if (!me) return undefined;
    return onSocketMessage(msg => {
      if (msg.type !== 'notification') return;
      // 服务端推的是 { type, data }，真正的通知行在 data 里（曾经直接展开 msg，
      // 结果 id/title/kind 全是 undefined，列表里插入的是一条空白通知）。
      const d = msg.data || {};
      if (!d.id) { load(); return; }
      // Push payload mirrors a notification row; dedupe by id so a reload and
      // a push arriving together cannot show the same notice twice.
      setData(prev => {
        const incoming = { ...d, is_read: 0 };
        const items = prev.items || [];
        if (items.some(n => Number(n.id) === Number(incoming.id))) return prev;
        // The notice lands on page 1; show it there, and grow the pager total
        // regardless of which page is currently open.
        const nextItems = page === 1 ? [incoming, ...items] : items;
        return {
          ...prev,
          items: nextItems,
          total: (prev.total || 0) + 1,
          unread: typeof d.unread === 'number' ? d.unread : (prev.unread || 0) + 1,
        };
      });
    });
  }, [me?.uid, page, unreadOnly]);

  async function markAll() {
    try {
      await post('/notifications/read', {});
      toast('已全部标为已读', 'success');
      load(); refresh();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function open(n) {
    if (!n.is_read) {
      try { await post('/notifications/read', { id: n.id }); refresh(); } catch { /* 已读失败不挡跳转 */ }
    }
    if (n.link) nav(n.link); else load();
  }

  if (!me) return <Card><div className="empty">请先登录后查看通知。</div></Card>;

  return <Card title="通知中心" extra={<div className="row wrap">
    <button className={`btn sm ${unreadOnly ? 'primary' : ''}`}
      onClick={() => { setPage(1); setSp(unreadOnly ? {} : { unread: '1' }, { replace: true }); }}>
      只看未读{data.unread ? `（${data.unread}）` : ''}</button>
    <button className="btn sm" onClick={markAll} disabled={!data.unread}>全部标为已读</button>
  </div>}>
    {loading ? <div className="empty">加载中…</div>
      : data.items?.length ? <>
        <div className="notif-list">
          {data.items.map(n => {
            const [label, icon] = KINDS[n.kind] || ['通知', 'fa-bell'];
            return <div key={n.id} role="button" tabIndex={0} className={`notif ${n.is_read ? '' : 'unread'}`}
              onClick={() => open(n)} onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && open(n)}>
              <span className="notif-dot" aria-hidden="true" />
              <span className="notif-icon"><i className={`fa-solid ${icon}`} aria-hidden="true" /></span>
              <span className="notif-main">
                <span className="notif-title">{n.title}</span>
                {n.body && <span className="notif-body">{n.body}</span>}
                <span className="notif-meta">
                  <span className="tag grey">{label}</span>
                  {n.actor_name && <span onClick={e => e.stopPropagation()}><UserLink uid={n.actor_uid} name={n.actor_name} /></span>}
                  <span className="meta">{fmtTime(n.created_at)}</span>
                </span>
              </span>
              {n.link && <i className="fa-solid fa-chevron-right notif-go" aria-hidden="true" />}
            </div>;
          })}
        </div>
        <Pager page={page} size={30} total={data.total} onChange={setPage} />
      </> : <Empty text={unreadOnly ? '没有未读通知' : '还没有通知'} />}
  </Card>;
}
