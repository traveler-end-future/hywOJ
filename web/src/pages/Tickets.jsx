import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Pager, Empty, Loading, UserLink } from '../components/Common.jsx';
import { ticketKindLabel, ticketStatusInfo, ticketProblemIds } from '../tickets.js';
import { fmtTime } from '../time.js';

export default function Tickets() {
  const { me, toast } = useApp();
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);

  useEffect(() => { setData(null); get(`/tickets?page=${page}`).then(setData).catch(() => setData({ tickets: [], total: 0 })); }, [page]);

  return <Card title="工单" extra={me && <a className="btn primary sm" href="/tickets/new" target="_blank" rel="noreferrer">新建工单</a>}>
    {data === null ? <Loading /> : data.tickets?.length ? <>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>编号</th><th>标题</th><th className="hide-sm">类型</th><th>状态</th><th className="hide-sm">提交人</th><th className="hide-sm">时间</th></tr></thead>
        <tbody>{data.tickets.map(t => <tr key={t.id}>
          <td className="num">#{t.id}</td>
          <td><Link to={`/ticket/${t.id}`}>{t.title}</Link>{t.kind === 'publish' && ticketProblemIds(t).length > 1 ? <span className="tag blue" style={{ marginLeft: 6 }}>{ticketProblemIds(t).length} 题</span> : null}</td>
          <td className="meta hide-sm">{ticketKindLabel(t.kind)}</td>
          <td><span className={`tag ${ticketStatusInfo(t.status).cls}`}>{ticketStatusInfo(t.status).label}</span></td>
          <td className="meta hide-sm"><UserLink uid={t.uid} name={t.username} /></td><td className="meta hide-sm">{fmtTime(t.created_at)}</td>
        </tr>)}</tbody>
      </table></div>
      <Pager page={page} size={20} total={data.total} onChange={setPage} />
    </> : <Empty text="暂无工单" />}

  </Card>;
}
