import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Pager, Empty, Loading } from '../components/Common.jsx';

export default function Contests() {
  const { me, toast } = useApp();
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);

  useEffect(() => { setData(null); get(`/contests?page=${page}`).then(setData).catch(() => setData({ contests: [], total: 0 })); }, [page]);

  const phaseTag = p => <span className={`tag ${p === 'running' ? 'green' : p === 'before' ? 'orange' : 'grey'}`}>{p === 'running' ? '进行中' : p === 'before' ? '未开始' : '已结束'}</span>;
  const canEdit = c => !!(me && (Number(me.uid) === Number(c.owner_uid) || me.level === 'super' || me.perms?.contest));

  return <Card title="比赛" extra={me && <a className="btn primary sm" href="/contests/new" target="_blank" rel="noreferrer">创建比赛</a>}>
    {data === null ? <Loading /> : data.contests?.length ? <>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>编号</th><th>比赛</th><th>赛制</th><th>状态</th><th>开始时间</th><th>结束时间</th><th style={{ width: 90 }}>操作</th></tr></thead>
        <tbody>{data.contests.map(c => <tr key={c.id}>
          <td className="num meta">#{c.id}</td>
          <td><Link to={`/contest/${c.id}`} style={{ fontWeight: 600 }}>{c.title}</Link>
            {!!Number(c.flexible || 0) && <span className="tag grey" style={{ marginLeft: 6 }}>灵活参赛</span>}</td>
          <td className="meta">{c.rule}</td><td>{phaseTag(c.phase)}</td>
          <td className="meta">{c.start_time}</td><td className="meta">{c.end_time}</td>
          <td>{canEdit(c) ? <a className="btn sm" href={`/contest/${c.id}/edit`} target="_blank" rel="noreferrer">编辑</a> : <span className="meta">—</span>}</td>
        </tr>)}</tbody>
      </table></div>
      <Pager page={page} size={20} total={data.total} onChange={setPage} />
    </> : <Empty text="暂无比赛" />}

  </Card>;
}
