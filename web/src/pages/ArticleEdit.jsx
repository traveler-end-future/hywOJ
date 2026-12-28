import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, post, put } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, MdEditor, LoadError } from '../components/Common.jsx';
import { ARTICLE_CATS, ARTICLE_DOMAINS } from '../articleMeta.js';
import { appConfirm } from '../alert.js';

// 独立页面：/article/new 写文章，/article/:id/edit 编辑文章（新标签页打开）。
export default function ArticleEdit() {
  const { id } = useParams();
  const isNew = !id;
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const { me, toast } = useApp();
  const [form, setForm] = useState(isNew ? {
    title: '', content: '', category: sp.get('category') === 'solution' || sp.get('problem_id') ? 'solution' : 'travel',
    problem_id: sp.get('problem_id') || '', domain: 'public',
  } : null);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isNew || !me) return;
    setLoadError(null);
    get(`/articles/${id}?raw=1`).then(r => {
      const a = r.article || {};
      setForm({
        title: a.title || '', content: a.content || '',
        category: a.category || 'other', problem_id: a.problem_id ? String(a.problem_id) : '',
        domain: a.domain === 'private' ? 'private' : a.domain === 'link' ? 'link' : 'public',
      });
    }).catch(e => { setForm(null); setLoadError(e); });
  }, [id, isNew, me?.uid]);

  if (!me) return <Card title={isNew ? '写文章' : '编辑文章'}>请先登录后再发布文章。</Card>;
  if (!isNew && loadError) return <Card><LoadError error={loadError} onRetry={() => nav(0)} /></Card>;
  if (!isNew && !form) return <Card>加载中…</Card>;

  const setF = (k, v) => setForm(f => ({ ...f, [k]: v }));

  async function publish() {
    if (!form.title.trim()) return toast('请填写文章标题', 'error');
    if (!form.content.trim()) return toast('请填写文章正文', 'error');
    if (form.category === 'solution' && !(Number(form.problem_id) > 0)) return toast('题解必须填写关联题目编号', 'error');
    if (!isNew && !(await appConfirm('保存修改后文章会回到未审核状态（题解回到审核中），需要重新申请审核才会再次展示。确定保存？', { title: '保存修改', confirmText: '保存' }))) return;
    setBusy(true);
    try {
      const payload = { ...form, problem_id: Number(form.problem_id) || 0 };
      if (isNew) {
        const r = await post('/articles', payload);
        toast('文章已保存，发布后默认不展示；可在文章页点「申请审核」推荐到专栏/题解区', 'success');
        nav(`/article/${r.id}`);
      } else {
        await put(`/articles/${id}`, payload);
        toast('文章已保存，需重新申请审核', 'success');
        nav(`/article/${id}`);
      }
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  return <div className="wide-page">
    <div className="page-head">
      <div>
        <h1>{isNew ? '写文章' : `编辑文章 #${id}`}</h1>
        <p className="meta">发布后默认不展示在专栏区/题解区；可以直接分享链接，想被推荐展示请在文章页点「申请审核」生成审核工单，管理员通过后才会出现在专栏区或题目页题解区。</p>
      </div>
      <div className="row">
        <button className="btn" onClick={() => nav(isNew ? '/articles' : `/article/${id}`)}>取消</button>
        <button className="btn primary" onClick={publish} disabled={busy}>{busy ? '保存中…' : isNew ? '发布文章' : '保存修改'}</button>
      </div>
    </div>

    <Card title="文章内容">
      <div className="form-row">
        <label className="field"><span>标题</span>
          <input className="input" maxLength={200} value={form.title} onChange={e => setF('title', e.target.value)} /></label>
        <label className="field"><span>分类</span>
          <select className="select" value={form.category} onChange={e => setF('category', e.target.value)}>
            {ARTICLE_CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></label>
        <label className="field"><span>关联题目{form.category === 'solution' ? '（题解必填）' : '（可选）'}</span>
          <input className="input" type="number" min="0" value={form.problem_id} disabled={form.category !== 'solution'}
            placeholder={form.category === 'solution' ? '题目编号，如 1001' : '仅题解需关联题目'}
            onChange={e => setF('problem_id', e.target.value)} /></label>
        <label className="field"><span>可见性</span>
          <select className="select" value={form.domain} onChange={e => setF('domain', e.target.value)}>
            {ARTICLE_DOMAINS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></label>
      </div>
      <label className="field"><span>正文</span>
        <MdEditor value={form.content} onChange={v => setF('content', v)} minHeight={360} /></label>
      <p className="meta" style={{ marginBottom: 0 }}>
        非主题库题目或未开放题解通道的题目不能提交题解；改动内容或分类后文章会回到未审核状态，需重新申请审核。
      </p>
    </Card>
  </div>;
}
