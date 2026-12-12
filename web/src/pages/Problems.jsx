import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get } from '../api.js';
import { Card, Pager, Empty } from '../components/Common.jsx';

const DIFFS = ['', '入门', '简单', '中等', '困难', '特别困难', '未知'];

export default function Problems() {
  const [q, setQ] = useState({ q: '', tag: '', difficulty: '', page: 1, size: 30 });
  const [data, setData] = useState({ problems: [], total: 0 });
  const [tags, setTags] = useState([]);
  const nav = useNavigate();

  useEffect(() => { get('/tags').then(r => setTags(r.tags || [])).catch(() => {}); }, []);
  useEffect(() => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v !== 0));
    get(`/problems?${p}`).then(setData).catch(() => {});
  }, [q]);

  const set = k => e => setQ(o => ({ ...o, [k]: e.target.value, page: 1 }));
  const diffTag = d => ({ '入门': 'green', '简单': 'green', '中等': 'orange', '困难': 'red', '特别困难': 'red' }[d] || 'grey');

  return <Card title="题库" extra={<span className="meta">共 {data.total || 0} 道题</span>}>
    <div className="form-row" style={{ marginBottom: 16 }}>
      <input className="input" placeholder="搜索题号或标题" value={q.q} onChange={set('q')} />
      <select className="select" value={q.tag} onChange={set('tag')}>
        <option value="">全部标签</option>
        {tags.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}
      </select>
      <select className="select" value={q.difficulty} onChange={set('difficulty')}>
        {DIFFS.map(d => <option key={d} value={d}>{d || '全部难度'}</option>)}
      </select>
    </div>
    {data.problems?.length ? <>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th style={{ width: 70 }}>编号</th><th>标题</th><th>难度</th><th>标签</th><th>时限</th><th>空间</th></tr></thead>
        <tbody>{data.problems.map(p => <tr key={p.id}>
          <td className="num meta">#{p.id}</td>
          <td><Link to={`/problem/${p.id}`} style={{ fontWeight: 600 }}>{p.title}</Link></td>
          <td><span className={`tag ${diffTag(p.difficulty)}`}>{p.difficulty}</span></td>
          <td>{(p.tags || '').split(/[,，]/).filter(Boolean).slice(0, 3).map(t => <span key={t} className="tag grey">{t}</span>)}</td>
          <td className="num meta">{(p.time_limit / 1000).toFixed(1)}s</td>
          <td className="num meta">{Math.round(p.memory_limit / 1048576)}MB</td>
        </tr>)}</tbody>
      </table></div>
      <Pager page={q.page} size={q.size} total={data.total} onChange={page => setQ(o => ({ ...o, page }))} />
    </> : <Empty text="没有符合条件的题目" />}
  </Card>;
}
