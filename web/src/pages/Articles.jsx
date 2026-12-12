import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Modal, Pager, Empty, ArticleExcerpt, UserLink } from '../components/Common.jsx';

const CATS = [['', '全部'], ['solution', '题解'], ['travel', '游记'], ['other', '其他']];

export default function Articles() {
  const { me, toast } = useApp();
  const [cat, setCat] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ articles: [], total: 0 });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: '', content: '', category: 'solution', problem_id: '' });

  useEffect(() => { get(`/articles?category=${cat}&page=${page}&size=20`).then(setData).catch(() => {}); }, [cat, page]);

  async function create() {
    try { const r = await post('/articles', { ...form, problem_id: Number(form.problem_id) || 0 }); setOpen(false); toast('文章已提交', 'success'); location.href = `/article/${r.id}`; }
    catch (e) { toast(e.message, 'error'); }
  }

  return <Card title="专栏" extra={me && <button className="btn primary sm" onClick={() => setOpen(true)}>写文章</button>}>
    <div className="row wrap" style={{ marginBottom: 14 }}>
      {CATS.map(([k, l]) => <button key={k} className={`btn sm ${cat === k ? 'primary' : ''}`} onClick={() => { setCat(k); setPage(1); }}>{l}</button>)}
    </div>
    {data.articles?.length ? <>
      <div className="grid">
        {data.articles.map(a => <div key={a.id} className="card tight" style={{ margin: 0 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <Link to={`/article/${a.id}`} style={{ fontSize: 16, fontWeight: 700 }}>{a.title}</Link>
            <span className="tag grey">{CATS.find(c => c[0] === a.category)?.[1] || a.category}</span>
          </div>
          <div className="meta" style={{ margin: '6px 0' }}><UserLink uid={a.uid} name={a.username} /> · {a.created_at} · {a.views} 次阅读</div>
          <ArticleExcerpt id={a.id} text={a.preview || ''} preview />
        </div>)}
      </div>
      <Pager page={page} size={20} total={data.total} onChange={setPage} />
    </> : <Empty text="还没有文章" />}

    {open && <Modal title="写文章" onClose={() => setOpen(false)} width={720}>
      <div className="form-row">
        <label className="field"><span>标题</span><input className="input" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} /></label>
        <label className="field"><span>分类</span><select className="select" value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>{CATS.filter(x => x[0]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field"><span>关联题目（题解必填）</span><input className="input" type="number" value={form.problem_id} onChange={e => setForm(f => ({ ...f, problem_id: e.target.value }))} /></label>
      </div>
      <label className="field"><span>正文（Markdown）</span><textarea className="textarea" style={{ minHeight: 320 }} value={form.content} onChange={e => setForm(f => ({ ...f, content: e.target.value }))} /></label>
      <div className="meta">题解需要管理员审核后才会对其他用户可见。</div>
      <div className="text-right" style={{ marginTop: 12 }}><button className="btn primary" onClick={create}>发布</button></div>
    </Modal>}
  </Card>;
}
