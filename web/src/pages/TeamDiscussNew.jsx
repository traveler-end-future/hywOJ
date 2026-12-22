import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { get, post } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, MdEditor, LoadError } from '../components/Common.jsx';

// 独立页面：/team/:id/discussions/new 发布团队讨论（新标签页打开）。
// 发布流程与全站发帖页一致：标题 + Markdown 内容，@用户名 会通知被提及的人。
export default function TeamDiscussNew() {
  const { id } = useParams();
  const nav = useNavigate();
  const { me, toast } = useApp();
  const [team, setTeam] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [form, setForm] = useState({ title: '', content: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setLoadError(null);
    get(`/teams/${id}`).then(r => { setTeam(r.team); setLoadError(null); }).catch(e => { setTeam(null); setLoadError(e); });
  }, [id]);

  async function create() {
    if (!form.title.trim()) return toast('请填写标题', 'error');
    if (!form.content.trim()) return toast('请填写内容', 'error');
    setBusy(true);
    try {
      const r = await post(`/teams/${id}/discussions`, { title: form.title, content: form.content });
      toast('发布成功', 'success');
      nav(`/team/${id}/discussions/${r.id}`);
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  if (loadError) return <Card title="发布团队讨论"><LoadError error={loadError} /></Card>;
  if (!team) return <Card title="发布团队讨论"><div className="empty">加载中…</div></Card>;
  if (!me) return <Card title="发布团队讨论">请先登录后再发帖。</Card>;
  if (!team.my_role) return <Card title="发布团队讨论">只有该团队的成员可以发布讨论。</Card>;

  return <div className="wide-page">
    <div className="page-head">
      <div>
        <h1>发布团队讨论</h1>
        <p className="meta">发布到团队「{team.name}」，仅在本团队首页显示。</p>
      </div>
      <div className="row">
        <button className="btn" onClick={() => nav(`/team/${id}`)}>取消</button>
        <button className="btn primary" onClick={create} disabled={busy}>{busy ? '发布中…' : '发布'}</button>
      </div>
    </div>

    <Card title="帖子内容">
      <label className="field"><span>标题</span>
        <input className="input" maxLength={200} value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} /></label>
      <label className="field"><span>内容（@用户名 可通知）</span>
        <MdEditor value={form.content} onChange={v => setForm(f => ({ ...f, content: v }))} minHeight={300} /></label>
    </Card>
  </div>;
}
