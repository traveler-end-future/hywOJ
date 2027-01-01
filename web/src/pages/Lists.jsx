import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Empty, Loading, UserLink } from '../components/Common.jsx';
import { fmtTime } from '../time.js';

// List plaza (/lists): public lists plus your own, searchable by name,
// description, or problem id.
export default function Lists() {
  const { me, toast } = useApp();
  const [lists, setLists] = useState([]);
  const [loading, setLoading] = useState(true);
  const [kw, setKw] = useState('');
  const [view, setView] = useState('all');

  const load = () => {
    setLoading(true);
    get('/problem-lists').then(r => setLists(r.lists || []))
      .catch(e => toast(e.message, 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const shown = lists.filter(l => {
    const k = kw.trim().toLowerCase();
    if (view === 'public' && l.domain !== 'public') return false;
    if (view === 'mine' && (!me || Number(l.owner_uid) !== Number(me.uid))) return false;
    if (!k) return true;
    return String(l.title || '').toLowerCase().includes(k)
      || String(l.description || '').toLowerCase().includes(k)
      || String(l.owner_name || '').toLowerCase().includes(k)
      || String(l.id) === k;
  });

  const views = [['all', '全部题单'], ['public', '公开题单'], ...(me ? [['mine', '我的题单']] : [])];

  return <div className="lg-page">
    <section className="lg-hero">
      <div className="lg-hero-main">
        <span className="lg-hero-icon"><i className="fa-solid fa-list-ol" aria-hidden="true" /></span>
        <div>
          <div className="lg-breadcrumb">hywOJ <span>/</span> 题单</div>
          <h1>题单广场</h1>
          <p>汇集站内优质题单，按专题系统练习，记录你的完成进度。</p>
        </div>
      </div>
      <div className="lg-hero-actions lg-list-hero-actions">
        <div className="lg-search lg-search-hero">
          <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <input placeholder="搜索题单 / 简介 / 主人" value={kw} onChange={e => setKw(e.target.value)} aria-label="搜索题单" />
        </div>
        {me && <a className="btn primary" href="/lists/new" target="_blank" rel="noreferrer">
          <i className="fa-solid fa-plus" aria-hidden="true" /> 新建题单
        </a>}
      </div>
    </section>

    <div className="lg-list-toolbar">
      <div className="lg-chip-tabs" role="tablist">
        {views.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={view === k}
          className={`lg-chip-tab${view === k ? ' sel' : ''}`} onClick={() => setView(k)}>{label}</button>)}
      </div>
      <span className="meta">当前显示 <b>{shown.length}</b> 份题单{kw.trim() ? `（搜索：${kw.trim()}）` : ''}</span>
    </div>

    {loading ? <section className="lg-panel"><Loading /></section>
      : shown.length ? <div className="lg-list-grid">
        {shown.map(l => {
          const count = Number(l.count) || 0;
          const done = Number(l.done) || 0;
          const pct = count ? Math.round(done * 100 / count) : 0;
          return <article key={l.id} className={`lg-list-card${l.domain === 'public' ? '' : ' is-private'}`}>
            <div className="lg-list-card-top">
              <span className="lg-list-id">L{l.id}</span>
              <span className={`tag ${l.domain === 'public' ? 'green' : 'grey'}`}>{l.domain === 'public' ? '公开' : '私有'}</span>
            </div>
            <Link to={`/list/${l.id}`} className="lg-list-title">{l.title || '无标题题单'}</Link>
            <p className="lg-list-desc">{String(l.description || '').trim() || '这份题单还没有简介。'}</p>
            <div className="lg-list-card-meta">
              <UserLink uid={l.owner_uid} name={l.owner_name} size={18} />
              {Number(l.source_team_id) > 0 && <span className="meta">来源 {l.source_team_name || `团队 #${l.source_team_id}`}</span>}
            </div>
            {me && <div className="lg-list-progress">
              <div className="meta"><span>我的完成度</span><b>{done}/{count}</b></div>
              <div className="prog"><i style={{ width: `${pct}%` }} /></div>
            </div>}
            <div className="lg-list-card-foot">
              <span className="lg-list-count"><i className="fa-solid fa-book-open" aria-hidden="true" /> {count} 道题</span>
              <span className="meta">{fmtTime(l.updated_at || l.created_at)}</span>
              <Link className="btn sm primary" to={`/list/${l.id}`}>查看题单 <i className="fa-solid fa-arrow-right" aria-hidden="true" /></Link>
            </div>
          </article>;
        })}
      </div> : <section className="lg-panel"><Empty text={kw.trim() ? '没有匹配的题单' : '还没有题单'} icon="fa-solid fa-list-ol" /></section>}
  </div>;
}
