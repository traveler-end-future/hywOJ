import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Empty, UserLink } from '../components/Common.jsx';

// List plaza (/lists): public lists plus your own, searchable by name,
// description, or problem id.
export default function Lists() {
  const { me, toast } = useApp();
  const [lists, setLists] = useState([]);
  const [loading, setLoading] = useState(true);
  const [kw, setKw] = useState('');

  const load = () => {
    setLoading(true);
    get('/problem-lists').then(r => setLists(r.lists || []))
      .catch(e => toast(e.message, 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const shown = lists.filter(l => {
    const k = kw.trim().toLowerCase();
    if (!k) return true;
    return String(l.title || '').toLowerCase().includes(k)
      || String(l.description || '').toLowerCase().includes(k)
      || String(l.owner_name || '').toLowerCase().includes(k)
      || String(l.id) === k;
  });

  return <Card title="题单" extra={<div className="row wrap">
    <input className="input" style={{ width: 220 }} placeholder="搜索题单 / 主人" value={kw} onChange={e => setKw(e.target.value)} />
    {me && <a className="btn primary sm" href="/lists/new" target="_blank" rel="noreferrer">+ 新建题单</a>}
  </div>}>
    {loading ? <div className="empty">加载中…</div>
      : shown.length ? <div className="table-wrap"><table className="tbl">
        <thead><tr><th className="hide-sm" style={{ width: 64 }}>编号</th><th>题单</th><th className="hide-sm" style={{ width: 140 }}>题单主人</th>
          <th style={{ width: 80 }}>题目</th><th style={{ width: 90 }}>可见性</th><th className="hide-sm" style={{ width: 170 }}>更新时间</th></tr></thead>
        <tbody>{shown.map(l => <tr key={l.id}>
          <td className="num meta hide-sm">L{l.id}</td>
          <td><Link to={`/list/${l.id}`} style={{ fontWeight: 600 }}>{l.title || '无标题题单'}</Link>
            {l.description && <div className="meta list-desc" style={{ marginTop: 2, maxWidth: 520, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.description}</div>}</td>
          <td className="hide-sm"><UserLink uid={l.owner_uid} name={l.owner_name} /></td>
          <td className="num">{me ? `${l.done || 0}/${l.count || 0}` : (l.count || 0)}</td>
          <td><span className={`tag ${l.domain === 'public' ? 'green' : 'grey'}`}>{l.domain === 'public' ? '公开' : '私有'}</span></td>
          <td className="meta hide-sm">{l.updated_at || l.created_at}</td>
        </tr>)}</tbody>
      </table></div> : <Empty text="还没有题单" />}

  </Card>;
}
