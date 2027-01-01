import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { Card, Empty, Loading, Modal, UserLink } from '../components/Common.jsx';
import { useApp } from '../context.jsx';
import { fmtTime } from '../time.js';

export default function Ranking() {
  const { me } = useApp();
  const [tab, setTab] = useState('rating');
  const [rows, setRows] = useState(null);
  const [history, setHistory] = useState(null);
  const [guzhi, setGuzhi] = useState(null);

  useEffect(() => {
    setRows(null);
    get(tab === 'rating' ? '/rating?limit=200' : '/guzhi?limit=200')
      .then(r => setRows(r.rows || [])).catch(() => setRows([]));
  }, [tab]);

  useEffect(() => {
    if (me) get('/me/guzhi').then(setGuzhi).catch(() => {});
  }, [me]);

  async function showHistory(uid) {
    try { const r = await get(`/users/${uid}/rating-history`); setHistory(r.rows || []); }
    catch { setHistory([]); }
  }

  return <div className="grid" style={{ gap: 14 }}>
    <Card tight>
      <div className="row">
        <button className={`btn ${tab === 'rating' ? 'primary' : 'ghost'}`} onClick={() => setTab('rating')}>Rating 排名</button>
        <button className={`btn ${tab === 'guzhi' ? 'primary' : 'ghost'}`} onClick={() => setTab('guzhi')}>咕值排名</button>
      </div>
    </Card>

    {tab === 'rating' ? <Card title="Rating 排名" extra={<span className="meta">Elo 结算 · 初始 1500 · 点击事件查看历史</span>}>
      {rows === null ? <Loading /> : rows.length ? <div className="table-wrap"><table className="tbl">
        <thead><tr><th style={{ width: 70 }}>排名</th><th>用户</th><th className="hide-sm">等级</th><th>Rating</th><th className="hide-sm">历史最高</th><th></th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.uid}>
          <td className={`num rank-${r.rank}`}>{r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : r.rank}</td>
          <td><UserLink uid={r.uid} name={r.username} /></td>
          <td className="hide-sm"><span style={{ color: r.color, fontWeight: 700 }}>{r.title}</span></td>
          <td className="num"><b style={{ color: r.color }}>{r.rating}</b></td>
          <td className="num meta hide-sm">{r.rating_max}</td>
          <td><button className="btn sm" onClick={() => showHistory(r.uid)}>历史</button></td>
        </tr>)}</tbody>
      </table></div> : <Empty text="还没有 Rating 记录" />}
    </Card> : <Card title="咕值排名" extra={<span className="meta">五项 0~100 · 总分 0~500 · 每周重算</span>}>
      {rows === null ? <Loading /> : rows.length ? <div className="table-wrap"><table className="tbl">
        <thead><tr><th>排名</th><th>用户</th><th>等级</th><th>总分</th><th className="hide-sm">信用</th><th className="hide-sm">社区</th><th className="hide-sm">比赛</th><th className="hide-sm">练习</th><th className="hide-sm">成就</th></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={r.uid}>
          <td className="num">{i + 1}</td>
          <td><UserLink uid={r.uid} name={r.username} /></td>
          <td><span className={`tag ${r.level?.class || ''}`}>{r.level?.name || '灰名'}</span></td>
          <td className="num"><b>{r.guzhi}</b></td>
          {['credit', 'community', 'contest', 'practice', 'achievement'].map(k => <td key={k} className="num meta hide-sm">{r.guzhi_detail?.items?.[k] ?? '—'}</td>)}
        </tr>)}</tbody>
      </table></div> : <Empty text="还没有咕值数据" />}
    </Card>}

    {me && guzhi && <Card title="我的咕值">
      <div className="row wrap">{Object.entries(guzhi.items || {}).map(([k, v]) => <span key={k} className="tag">{k}: {v}</span>)}</div>
      <div className="meta" style={{ marginTop: 8 }}>总分 {guzhi.total} · {guzhi.level?.name} · 更新于 {fmtTime(guzhi.updated_at)}</div>
    </Card>}

    {history !== null && <Modal title="Rating 历史" onClose={() => setHistory(null)}>
      {history.length ? <div className="table-wrap"><table className="tbl">
        <thead><tr><th>时间</th><th>比赛</th><th>排名</th><th>变化</th><th className="hide-sm">新分</th></tr></thead>
        <tbody>{history.map(h => <tr key={h.id}>
          <td className="meta">{fmtTime(h.created_at)}</td><td>{h.contest_title || `#${h.contest_id}`}</td>
          <td className="num">{h.rank}</td>
          <td className="num" style={{ color: h.delta >= 0 ? 'var(--success)' : 'var(--danger)' }}>{h.delta >= 0 ? '+' : ''}{h.delta}</td>
          <td className="num hide-sm">{h.new_rating}</td>
        </tr>)}</tbody>
      </table></div> : <Empty text="没有历史记录" />}
    </Modal>}
  </div>;
}
