import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, post } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Markdown, Empty, UserLink } from '../components/Common.jsx';

export default function Contest() {
  const { cid } = useParams();
  const { me, toast } = useApp();
  const [data, setData] = useState(null);
  const [board, setBoard] = useState(null);
  const [tab, setTab] = useState('board');
  const [vpMode, setVpMode] = useState(false);

  useEffect(() => {
    const load = () => {
      get(`/contests/${cid}`).then(setData).catch(e => toast(e.message, 'error'));
      get(`/contests/${cid}/standings${vpMode ? '?vp=1' : ''}`).then(setBoard).catch(() => {});
    };
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [cid, vpMode]);

  async function vp(action) {
    try { await post(`/contests/${cid}/vp/${action}`, {}); toast(action === 'start' ? 'VP 已开始' : 'VP 已结束', 'success'); window.location.reload(); }
    catch (e) { toast(e.message, 'error'); }
  }

  if (!data) return <Card>加载中…</Card>;
  const ct = data.contest;
  const phase = data.phase;

  return <div>
    <Card title={ct.title} extra={<div className="row">
      <span className={`tag ${phase === 'running' ? 'green' : phase === 'before' ? 'orange' : 'grey'}`}>{phase === 'running' ? '进行中' : phase === 'before' ? '未开始' : '已结束'}</span>
      <span className="tag">{data.settings.rule}</span>
      {data.vp && <button className="btn sm" onClick={() => post(`/contests/${cid}/vp/stop`, {}).then(() => window.location.reload())}>结束 VP</button>}
      {!data.vp && phase !== 'before' && me && <button className="btn sm primary" onClick={() => post(`/contests/${cid}/vp/start`, {}).then(() => window.location.reload())}>开始 VP</button>}
    </div>}>
      <div className="meta" style={{ marginBottom: 10 }}>
        {ct.start_time} — {ct.end_time} · 出题人 UID {ct.owner_uid}
      </div>
      {ct.description && <Markdown text={ct.description} />}
    </Card>

    <Card title="题目">
      {(data.settings.pids || []).map((pid, i) => <div key={pid} style={{ padding: '8px 0', borderBottom: '1px solid #f0f3f8' }}>
        <b style={{ color: 'var(--primary)' }}>{String.fromCharCode(65 + i)}.</b> <Link to={`/problem/${pid}`}>题目 #{pid}</Link>
        <span className="meta" style={{ marginLeft: 12 }}>满分 {data.settings.scores[pid] || 100}</span>
      </div>)}
      {!data.settings.pids?.length && <Empty text="本场比赛暂无题目" />}
    </Card>

    <Card title="排行榜" extra={<div className="row">
      <button className="btn sm" onClick={() => loadBoard()}>刷新</button>
    </div>}>
      {board?.note && <div className="meta" style={{ marginBottom: 10 }}>{board.note}</div>}
      {board?.rows?.length ? <div className="table-wrap"><table className="tbl board-table">
        <thead><tr><th>排名</th><th>用户</th>{(board.pids || []).map(p => <th key={p}>{board.letters[p]}</th>)}<th>总分</th></tr></thead>
        <tbody>{board.rows.map(r => <tr key={r.uid}>
          <td className={`num rank-${r.rank}`}>{r.rank}</td>
          <td><UserLink uid={r.uid} name={r.username} /></td>
          {(board.pids || []).map(p => { const c = r.cells[p]; return <td key={p}><span className={c.cls} style={{ display: 'inline-block', minWidth: 34, padding: '2px 5px' }}>{c.score || (c.solved ? '✓' : c.text)}</span></td>; })}
          <td className="num"><b>{r.total}</b></td>
        </tr>)}</tbody>
      </table></div> : <Empty text={board?.hidden ? '本赛制在比赛期间不公开榜单' : '暂无排行数据'} />}
    </Card>

    {data?.vp && <Card title="Virtual Participation">
      <div className="meta">VP 已开始于 {data.vp.start_at}，结束于 {data.vp.end_at}</div>
      <div style={{ marginTop: 10 }}><button className="btn" onClick={async () => { await post(`/contests/${cid}/vp/stop`, {}); toast('VP 已结束', 'success'); location.reload(); }}>结束 VP</button></div>
    </Card>}

    {me && data?.phase === 'running' && !data?.vp && <Card title="开始 VP" tight>
      <div className="row"><span className="meta">以当前时刻为起点独立计时，提交计入 VP 榜单。</span>
        <button className="btn primary" onClick={async () => { await post(`/contests/${cid}/vp/start`, {}); toast('VP 已开始', 'success'); location.reload(); }}>开始 VP</button></div>
    </Card>}
  </div>;

  function loadBoard() { get(`/contests/${cid}/standings${vpMode ? '?vp=1' : ''}`).then(setBoard).catch(() => {}); }
}
