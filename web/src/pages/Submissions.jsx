import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { Card, Pager, StatusTag, Empty, UserLink } from '../components/Common.jsx';

const STATUSES = ['', 'AC', 'WA', 'TLE', 'MLE', 'OLE', 'CE', 'RE', 'PENDING', 'JUDGING'];

export default function Submissions() {
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState({
    uid: sp.get('uid') || '', pid: sp.get('pid') || '', status: sp.get('status') || '',
    username: '', page: 1, size: 30,
  });
  const [data, setData] = useState({ submissions: [], total: 0 });

  useEffect(() => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v !== 0));
    get(`/submissions?${p}`).then(setData).catch(() => {});
  }, [q]);

  const set = k => e => setQ(o => ({ ...o, [k]: e.target.value, page: 1 }));

  return <Card title="提交记录" extra={<span className="meta">共 {data.total || 0} 条</span>}>
    <div className="form-row" style={{ marginBottom: 16 }}>
      <input className="input" placeholder="用户名" value={q.username} onChange={set('username')} />
      <input className="input" placeholder="题目编号" value={q.pid} onChange={set('pid')} />
      <select className="select" value={q.status} onChange={set('status')}>
        {STATUSES.map(s => <option key={s} value={s}>{s || '全部状态'}</option>)}
      </select>
    </div>
    {data.submissions?.length ? <>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>编号</th><th>用户</th><th>题目</th><th>状态</th><th>得分</th><th>用时</th><th>语言</th><th>提交时间</th></tr></thead>
        <tbody>{data.submissions.map(s => <tr key={s.id}>
          <td className="num"><Link to={`/submission/${s.id}`}>#{s.id}</Link></td>
          <td><UserLink uid={s.uid} name={s.username} /></td>
          <td><Link to={`/problem/${s.problem_id}`}>#{s.problem_id}</Link></td>
          <td><StatusTag value={s.status} /></td>
          <td className="num">{s.score}</td>
          <td className="num meta">{s.runtime}ms</td>
          <td className="meta">{s.language}</td>
          <td className="meta">{s.created_at}</td>
        </tr>)}</tbody>
      </table></div>
      <Pager page={q.page} size={q.size} total={data.total} onChange={page => setQ(o => ({ ...o, page }))} />
    </> : <Empty text="没有符合条件的提交" />}
  </Card>;
}
