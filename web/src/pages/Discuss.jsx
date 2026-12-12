import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Modal, Pager, Empty, UserLink } from '../components/Common.jsx';

const BOARDS = [['', '全部'], ['academic', '学术'], ['problem', '题目'], ['notice', '站务']];

export default function Discuss() {
  const { me, toast } = useApp();
  const [board, setBoard] = useState('');
  const [q, setQ] = useState({ page: 1, size: 30 });
  const [data, setData] = useState({ posts: [], total: 0 });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ board: 'academic', title: '', content: '', problem_id: '' });

  useEffect(() => { get(`/discussions?board=${board}&page=${q.page}&size=${q.size}`).then(setData).catch(() => {}); }, [board, q.page]);

  async function create() {
    try { const r = await post('/discussions', { ...form, problem_id: Number(form.problem_id) || 0 }); setOpen(false); toast('发布成功', 'success'); window.location.href = `/discussion/${r.id}`; }
    catch (e) { toast(e.message, 'error'); }
  }

  return <Card title="讨论区" extra={me && <button className="btn primary sm" onClick={() => setOpen(true)}>发帖</button>}>
    <div className="row wrap" style={{ marginBottom: 14 }}>
      {BOARDS.map(([k, label]) => <button key={k} className={`btn sm ${board === k ? 'primary' : ''}`} onClick={() => { setBoard(k); setQ(o => ({ ...o, page: 1 })); }}>{label}</button>)}
    </div>
    {data.posts?.length ? <>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>标题</th><th>板块</th><th>作者</th><th>回复</th><th>时间</th></tr></thead>
        <tbody>{data.posts.map(p => <tr key={p.id}>
          <td>{p.pinned ? <span className="tag orange">置顶</span> : null}<Link to={`/discussion/${p.id}`}>{p.title}</Link></td>
          <td className="meta">{{ academic: '学术', problem: '题目', notice: '站务' }[p.board] || p.board}</td>
          <td className="meta"><UserLink uid={p.uid} name={p.username} /></td><td className="num meta">{p.replies}</td><td className="meta">{p.created_at}</td>
        </tr>)}</tbody>
      </table></div>
      <Pager page={q.page} size={q.size} total={data.total} onChange={page => setQ(o => ({ ...o, page }))} />
    </> : <Empty text="还没有帖子" />}

    {open && <Modal title="发布帖子" onClose={() => setOpen(false)}>
      <label className="field"><span>板块</span><select className="select" value={form.board} onChange={e => setForm(f => ({ ...f, board: e.target.value }))}>{BOARDS.filter(x => x[0]).filter(([k]) => k !== 'notice' || ['admin', 'senior', 'super'].includes(me?.level)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {form.board === 'problem' && <label className="field"><span>题目编号</span><input className="input" type="number" value={form.problem_id} onChange={e => setForm(f => ({ ...f, problem_id: e.target.value }))} /></label>}
      <label className="field"><span>标题</span><input className="input" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} /></label>
      <label className="field"><span>内容（支持 Markdown，@用户名 可通知）</span><textarea className="textarea" style={{ minHeight: 180 }} value={form.content} onChange={e => setForm(f => ({ ...f, content: e.target.value }))} /></label>
      <div className="text-right"><button className="btn primary" onClick={create}>发布</button></div>
    </Modal>}
  </Card>;
}
