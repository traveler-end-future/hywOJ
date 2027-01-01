import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, UserLink, LoadError, MdEditor, Empty } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { ARTICLE_CAT_LABEL, ARTICLE_DOMAIN_LABEL, AUDIT_LABELS } from '../articleMeta.js';
import { appConfirm } from '../alert.js';
import { fmtTime } from '../time.js';

export default function Article() {
  const { id } = useParams();
  const nav = useNavigate();
  const { me, toast } = useApp();
  const [a, setA] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [comments, setComments] = useState([]);
  const [commentTotal, setCommentTotal] = useState(0);
  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);

  const loadComments = () => get(`/articles/${id}/comments`)
    .then(r => { setComments(r.comments || []); setCommentTotal(Number(r.total) || (r.comments || []).length); })
    .catch(() => { setComments([]); setCommentTotal(0); });

  const load = () => {
    setLoadError(null);
    return get(`/articles/${id}`)
      .then(r => { setA(r.article); setLoadError(null); loadComments(); })
      .catch(e => { setA(null); setLoadError(e); });
  };
  useEffect(() => { load(); }, [id]);
  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!a) return <Card>加载中…</Card>;

  const owner = !!(me && Number(me.uid) === Number(a.uid));
  const canEdit = owner || !!(me && (me.perms?.solution || me.level === 'super'));
  const status = String(a.audit_status || '');
  const canRequest = owner && status !== 'approved';
  const shareUrl = typeof window !== 'undefined' ? `${window.location.origin}/article/${a.id}` : `/article/${a.id}`;
  const canDelComment = r => !!me && (
    Number(me.uid) === Number(r.uid) || Number(me.uid) === Number(a.uid) ||
    !!me.perms?.solution || me.level === 'super' ||
    (['admin', 'senior'].includes(me.level) && !!me.perms?.discuss)
  );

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

  async function submitComment() {
    if (!commentText.trim()) return;
    setCommentBusy(true);
    try {
      await post(`/articles/${id}/comments`, { content: commentText });
      setCommentText('');
      toast('评论成功', 'success');
      await loadComments();
    } catch (e) { toast(e.message, 'error'); }
    finally { setCommentBusy(false); }
  }

  async function removeComment(cid) {
    if (!(await appConfirm('删除该评论？', { title: '删除评论', danger: true, confirmText: '删除' }))) return;
    try { await del(`/comments/${cid}`); toast('已删除', 'success'); await loadComments(); }
    catch (e) { toast(e.message, 'error'); }
  }

  return <div className="lg-page">
    <Card title={a.title} extra={<div className="row wrap">
      <span className="meta"><UserLink uid={a.uid} name={a.username} /> · {fmtTime(a.created_at)}</span>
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
        {status === 'rejected' && <>已驳回{a.audit_note ? `：${a.audit_note}` : ''}。当前对外不可见（仅作者与审核员可查看），可修改内容后重新申请审核。</>}
        {status === '' && <>未审核：<b>不会</b>出现在{a.category === 'solution' ? '题解区' : '专栏区'}，但可以凭链接直接分享阅读。{(owner || canEdit) && ' 想被推荐展示请点击右上角「申请审核」。'}</>}
      </div>
      <Markdown text={a.content} />
    </Card>

    <section className="card lg-replies-card">
      <div className="lg-replies-head">
        <h2><i className="fa-regular fa-comment-dots" aria-hidden="true" /> 评论 <span className="lg-count">{commentTotal}</span></h2>
      </div>
      {comments.length ? <div className="lg-reply-list">
        {comments.map(r => <article key={r.id} className="lg-reply">
          <div className="lg-reply-author">
            <UserLink uid={r.uid} name={r.username} size={32} />
            <span className="meta">{fmtTime(r.created_at)}</span>
          </div>
          {canDelComment(r) && <button className="btn sm ghost lg-reply-del" onClick={() => removeComment(r.id)}>删除</button>}
          <div className="lg-reply-content"><Markdown text={r.content} mentions quickLinks /></div>
        </article>)}
      </div> : <div className="lg-reply-empty"><Empty text="还没有评论，来发表第一条评论吧" icon="fa-regular fa-comments" /></div>}
      {me ? <div className="lg-reply-editor">
        <div className="lg-reply-editor-head">
          <h3><i className="fa-solid fa-pen" aria-hidden="true" /> 发表评论</h3>
          <span className="meta">支持 Markdown 与站内扩展语法</span>
        </div>
        <MdEditor value={commentText} onChange={setCommentText} minHeight={120} placeholder="写下你的评论…" />
        <div className="lg-reply-editor-foot">
          <button className="btn primary" onClick={submitComment} disabled={commentBusy || !commentText.trim()}>{commentBusy ? '提交中…' : '发表评论'}</button>
        </div>
      </div> : <div className="meta" style={{ marginTop: 16 }}>登录后可以评论</div>}
    </section>
  </div>;
}
