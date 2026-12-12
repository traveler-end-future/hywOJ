import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { Card, Empty } from '../components/Common.jsx';

export default function Ranking() {
  const [rows, setRows] = useState([]);
  useEffect(() => { get('/rating?limit=200').then(r => setRows(r.rows || [])).catch(() => {}); }, []);
  return <Card title="Rating 排名" extra={<span className="meta">Elo 结算 · 初始 1500</span>}>
    {rows.length ? <div className="table-wrap"><table className="tbl">
      <thead><tr><th style={{ width: 70 }}>排名</th><th>用户</th><th>等级</th><th>Rating</th><th>历史最高</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.uid}>
        <td className={`num rank-${r.rank}`}>{r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : r.rank}</td>
        <td><Link to={`/user/${r.uid}`}>{r.nickname || r.username}</Link><span className="meta"> @{r.username}</span></td>
        <td><span style={{ color: r.color, fontWeight: 700 }}>{r.title}</span></td>
        <td className="num"><b style={{ color: r.color }}>{r.rating}</b></td>
        <td className="num meta">{r.rating_max}</td>
      </tr>)}</tbody>
    </table></div> : <Empty text="还没有 Rating 记录" />}
  </Card>;
}
