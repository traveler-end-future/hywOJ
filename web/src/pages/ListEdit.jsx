import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, post, put } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, MdEditor, LoadError } from '../components/Common.jsx';

// 独立页面：/lists/new 新建题单，/list/:id/edit 编辑题单（新标签页打开）。
export default function ListEdit() {
  const { id } = useParams();
  const isNew = !id;
  const nav = useNavigate();
  const { me, toast } = useApp();
  const [form, setForm] = useState(isNew ? { title: '', description: '', domain: 'public', source_team_id: 0, source_team_name: '' } : null);
  const [sourceTeams, setSourceTeams] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    if (isNew) return;
    setLoadError(null);
    get(`/problem-lists/${id}`).then(r => {
      setForm({
        title: r.list.title || '', description: r.list.description || '', domain: r.list.domain || 'public',
        source_team_id: Number(r.list.source_team_id) || 0, source_team_name: r.list.source_team_name || '',
      });
    }).catch(e => { setForm(null); setLoadError(e); });
  };
  useEffect(load, [id]);
  useEffect(() => { if (me) get('/teams/manageable').then(r => setSourceTeams(r.teams || [])).catch(() => {}); }, [me?.uid]);

  if (!isNew && loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!form) return <Card>{me ? '加载中…' : '请先登录后再编辑题单'}</Card>;

  const setF = (k, v) => setForm(f => ({ ...f, [k]: v }));

  async function save() {
    if (!form.title.trim()) return toast('请填写题单标题', 'error');
    setBusy(true);
    try {
      if (isNew) {
        const r = await post('/problem-lists', form);
        toast('题单已创建', 'success');
        nav(`/list/${r.id}`);
      } else {
        await put(`/problem-lists/${id}`, form);
        toast('题单已保存', 'success');
        nav(`/list/${id}`);
      }
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  return <div className="wide-page">
    <div className="page-head">
      <div>
        <h1>{isNew ? '新建题单' : `编辑题单 L${id}`}</h1>
        <p className="meta">{isNew ? '创建后可以继续往里加入题目。' : <>修改标题、简介与可见性。<Link to={`/list/${id}`}>返回题单</Link></>}</p>
      </div>
      <div className="row">
        <button className="btn" onClick={() => nav(isNew ? '/lists' : `/list/${id}`)}>取消</button>
        <button className="btn primary" onClick={save} disabled={busy}>{busy ? '保存中…' : isNew ? '创建题单' : '保存修改'}</button>
      </div>
    </div>

    <Card title="基本信息">
      <label className="field"><span>标题</span>
        <input className="input" maxLength={200} value={form.title} placeholder="例如：普及组必做 50 题"
          onChange={e => setF('title', e.target.value)} /></label>
      <label className="field"><span>简介（支持 Markdown）</span>
        <MdEditor value={form.description} onChange={v => setF('description', v)} minHeight={200}
          placeholder="这份题单适合谁、按什么顺序刷" /></label>
      <div className="form-grid-2">
        <label className="field"><span>可见性</span>
          <select className="select" value={form.domain} onChange={e => setF('domain', e.target.value)}>
            <option value="public">公开（出现在题单广场）</option>
            <option value="private">私有（只有自己能看到）</option>
          </select></label>
        <label className="field"><span>来源团队（可选）</span>
          <select className="select" value={Number(form.source_team_id) || 0}
            onChange={e => setForm(f => ({ ...f, source_team_id: Number(e.target.value) || 0 }))}>
            <option value="0">个人 / 不指定团队</option>
            {sourceTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            {Number(form.source_team_id) > 0 && !sourceTeams.some(t => Number(t.id) === Number(form.source_team_id)) &&
              <option value={form.source_team_id}>{form.source_team_name || `团队 #${form.source_team_id}`}</option>}
          </select></label>
      </div>
      <div className="meta">来源团队仅用于标注来源；来源团队的团长/管理员也会获得该题单的管理权限。</div>
    </Card>
  </div>;
}
