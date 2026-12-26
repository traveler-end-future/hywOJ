import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { Card, Pager, StatusTag, Empty, Loading, UserLink } from '../components/Common.jsx';

// 状态筛选也用英文缩写，和列表展示一致。
const STATUSES = ['', 'AC', 'WA', 'TLE', 'MLE', 'OLE', 'CE', 'RE', 'PENDING', 'JUDGING'];
// Server fixes this page size; the client never sends it as a query param.
const PAGE_SIZE = 20;
const SORTS = [['time', '按提交时间（新→旧）'], ['time_asc', '按提交时间（旧→新）'], ['score', '按分数'], ['runtime', '按耗时']];

export default function Submissions() {
  // 题目页的「提交记录」带 ?pid=，这里直接当筛选条件用（v2 同款入口）。
  const [sp] = useSearchParams();
  const [q, setQ] = useState({
    uid: sp.get('uid') || '', pid: sp.get('pid') || '', status: sp.get('status') || '',
    username: '', sort: 'time', page: 1,
  });
  const [data, setData] = useState(null);

  useEffect(() => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v !== 0));
    setData(null);
    get(`/submissions?${p}`).then(setData).catch(() => setData({ submissions: [], total: 0 }));
  }, [q]);

  const set = k => e => setQ(o => ({ ...o, [k]: e.target.value, page: 1 }));

  return <Card title="提交记录" extra={<span className="meta">共 {data?.total || 0} 条</span>}>
    <div className="form-row" style={{ marginBottom: 16 }}>
      <input className="input" placeholder="用户名" value={q.username} onChange={set('username')} />
      <input className="input" placeholder="题目编号" value={q.pid} onChange={set('pid')} />
      <select className="select" value={q.status} onChange={set('status')}>
        {STATUSES.map(s => <option key={s} value={s}>{s || '全部状态'}</option>)}
      </select>
      <select className="select" value={q.sort} onChange={set('sort')}>
        {SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </div>
    {data === null ? <Loading /> : data.submissions?.length ? <>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>编号</th><th>用户</th><th>题目</th><th>状态</th><th className="hide-sm">得分</th><th className="hide-sm">用时</th><th className="hide-sm">语言</th><th className="hide-sm">提交时间</th></tr></thead>
        <tbody>{data.submissions.map(s => <tr key={s.id}>
          <td className="num"><Link to={`/submission/${s.id}`}>#{s.id}</Link></td>
          <td><UserLink uid={s.uid} name={s.username} /></td>
          <td><Link to={`/problem/${s.problem_id}`}>#{s.problem_id}</Link>{s.contest_id > 0 && <span className="tag grey" style={{ marginLeft: 6 }}>赛</span>}</td>
          <td><StatusTag value={s.status} /></td>
          <td className="num hide-sm">{s.score}</td>
          <td className="num meta hide-sm">{s.runtime}ms</td>
          <td className="meta hide-sm">{s.language}{Number(s.o2) ? <span className="tag orange" style={{ marginLeft: 6 }}>O2</span> : null}</td>
          <td className="meta hide-sm">{s.created_at}</td>
        </tr>)}</tbody>
      </table></div>
      <Pager page={q.page} size={PAGE_SIZE} total={data.total} onChange={page => setQ(o => ({ ...o, page }))} />
    </> : <Empty text="没有符合条件的提交" />}
  </Card>;
}
