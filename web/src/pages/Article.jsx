import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, UserLink, LoadError } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { ARTICLE_CAT_LABEL, ARTICLE_DOMAIN_LABEL, AUDIT_LABELS } from '../articleMeta.js';
import { appConfirm } from '../alert.js';

export default function Article() {
  const { id } = useParams();
  const nav = useNavigate();
  const { me, toast } = useApp();
  const [a, setA] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);

  const load = () => {
    setLoadError(null);
    return get(`/articles/${id}`).then(r => { setA(r.article); setLoadError(null); }).catch(e => { setA(null); setLoadError(e); });
  };
  useEffect(() => { load(); }, [id]);
  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!a) return <Card>加载中…</Card>;

  const owner = !!(me && Number(me.uid) === Number(a.uid));
  const canEdit = owner || !!(me && (me.perms?.solution || me.level === 'super'));
  const status = String(a.audit_status || '');
  const canRequest = status !== 'approved' && (owner || !!(me && (me.perms?.solution || me.level === 'super')));
  const shareUrl = typeof window !== 'undefined' ? `${window.location.origin}/article/${a.id}` : `/article/${a.id}`;

  async function requestAudit() {
    setBusy(true);
    try {
      const r = await post(`/articles/${id}/request-audit`, {});
      toast(`已提交审核工单 #${r.ticket_id}，管理员通过后会通知你`, 'success');
      nav(`/ticket/${r.ticket_id}`);
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!(await appConfirm(`删除文章《${a.title}》？`, { title: '删除文章', danger: true, confirmText: '删除' }))) return;
    try { await del(`/articles/${id}`); toast('已删除', 'success'); nav('/articles'); }
    catch (e) { toast(e.message, 'error'); }
  }

  async function toggleLike() {
    if (!me) return toast('请先登录后再点赞', 'error');
    setLikeBusy(true);
    try {
      const r = await post(`/articles/${id}/like`, {});
      setA(prev => ({ ...prev, liked: !!r.liked, likes: Number(r.likes) || 0 }));
    } catch (e) { toast(e.message, 'error'); }
    finally { setLikeBusy(false); }
  }

  return <Card title={a.title} extra={<div className="row wrap">
    <span className="meta"><UserLink uid={a.uid} name={a.username} /> · {a.created_at}</span>
    <button className={`btn sm ${a.liked ? 'primary' : ''}`} disabled={likeBusy}
      title={me ? (a.liked ? '再次点击取消点赞' : '每人对每篇文章限赞一次') : '登录后可点赞'}
      onClick={toggleLike}>{a.liked ? '已点赞' : '点赞'} {a.likes || 0}</button>
    {canEdit && <a className="btn sm" href={`/article/${id}/edit`} target="_blank" rel="noreferrer">编辑</a>}
    {canRequest && <button className="btn sm primary" disabled={busy} onClick={requestAudit}>{busy ? '提交中…' : '申请审核'}</button>}
    {canEdit && <button className="btn sm danger" onClick={remove}>删除</button>}
  </div>}>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
      <span className="tag">{ARTICLE_CAT_LABEL[a.category] || a.category}</span>
      <span className={`tag ${status === 'approved' ? 'green' : status === 'pending' ? 'orange' : status === 'rejected' ? 'red' : 'grey'}`}>
        {AUDIT_LABELS[status] || status || '未审核'}
      </span>
      <span className="tag grey">{ARTICLE_DOMAIN_LABEL[a.domain] || a.domain || '公开（可被推荐展示）'}</span>
      {a.problem_id > 0 && <Link className="tag blue" to={`/problem/${a.problem_id}`}>题目 #{a.problem_id}</Link>}
    </div>
    <div className="rulebox" style={{ marginBottom: 14 }}>
      {status === 'approved' && <>
        已通过审核，展示在{a.category === 'solution' ? '题目页的题解区' : '专栏区'}。
        <Link to={`/articles?uid=${a.uid}`} style={{ marginLeft: 8 }}>该作者的全部文章</Link>
        <span className="meta" style={{ marginLeft: 8 }}>分享链接：<code>/article/{a.id}</code></span>
      </>}
      {status === 'pending' && <>审核中：请等待管理员在审核工单里处理，结果会通知你。{owner && ' 如需修改请直接编辑并重新申请审核。'}</>}
      {status === 'rejected' && <>已驳回{a.audit_note ? `：${a.audit_note}` : ''}。可修改内容后重新申请审核。</>}
      {status === '' && <>未审核：<b>不会</b>出现在{a.category === 'solution' ? '题解区' : '专栏区'}，但可以凭链接直接分享阅读。{(owner || canEdit) && ' 想被推荐展示请点击右上角「申请审核」。'}</>}
    </div>
    <Markdown text={a.content} />
  </Card>;
}
