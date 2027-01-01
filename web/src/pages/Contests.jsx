import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Pager, Empty, Loading, UserLink } from '../components/Common.jsx';
import { fmtTime } from '../time.js';

const RULE_LABELS = {
  ioi: 'IOI', oi: 'OI', icpc: 'ICPC', leduo: '乐多', atcoder: 'AtCoder',
  codeforces: 'Codeforces', ioi_strict: 'IOI（严格）',
};

const PHASE_GROUPS = [
  ['running', '进行中', 'green', 'fa-solid fa-play'],
  ['before', '即将开始', 'orange', 'fa-regular fa-clock'],
  ['ended', '已结束', 'grey', 'fa-solid fa-flag-checkered'],
];

export default function Contests() {
  const { me } = useApp();
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    setData(null);
    get(`/contests?page=${page}`)
      .then(setData)
      .catch(() => setData({ contests: [], total: 0 }));
  }, [page]);

  const canEdit = c => !!(me && (Number(me.uid) === Number(c.owner_uid) || me.level === 'super' || me.perms?.contest));
  const contests = data?.contests || [];
  const groups = PHASE_GROUPS.map(([key, label, tone, icon]) => ({
    key, label, tone, icon, items: contests.filter(c => c.phase === key),
  }));
  const other = contests.filter(c => !PHASE_GROUPS.some(([key]) => key === c.phase));
  if (other.length) groups.push({ key: 'other', label: '其他比赛', tone: 'grey', icon: 'fa-regular fa-calendar', items: other });

  return <div className="lg-page">
    <section className="lg-hero">
      <div className="lg-hero-main">
        <span className="lg-hero-icon"><i className="fa-regular fa-calendar-days" aria-hidden="true" /></span>
        <div>
          <div className="lg-breadcrumb">hywOJ <span>/</span> 比赛</div>
          <h1>比赛</h1>
          <p>参加站内公开赛与团队比赛，在限时挑战中检验算法与思维能力。</p>
        </div>
      </div>
      <div className="lg-hero-actions">
        <span className="lg-hero-stat"><b>{data?.total ?? '—'}</b><span>场比赛</span></span>
        {me && <a className="btn primary" href="/contests/new" target="_blank" rel="noreferrer">
          <i className="fa-solid fa-plus" aria-hidden="true" /> 创建比赛
        </a>}
      </div>
    </section>

    {data === null ? <section className="lg-panel"><Loading /></section>
      : contests.length ? <>
        <div className="lg-contest-groups">
          {groups.filter(g => g.items.length > 0).map(g => <section key={g.key} className={`lg-contest-group phase-${g.key}`}>
            <div className="lg-section-head">
              <h2><i className={`${g.icon} lg-phase-icon ${g.tone}`} aria-hidden="true" />{g.label}</h2>
              <span className="lg-count">{g.items.length}</span>
            </div>
            <div className="lg-contest-list">
              {g.items.map(c => <article key={c.id} className="lg-contest-item">
                <div className="lg-contest-item-main">
                  <div className="lg-contest-title-row">
                    <span className="lg-contest-id">#{c.id}</span>
                    <Link to={`/contest/${c.id}`} className="lg-contest-title">{c.title}</Link>
                    {!!Number(c.flexible || 0) && <span className="tag grey">灵活参赛</span>}
                  </div>
                  <div className="lg-contest-meta">
                    <span><i className="fa-regular fa-clock" aria-hidden="true" /> {fmtTime(c.start_time)} ~ {fmtTime(c.end_time)}</span>
                    <span>出题人 <UserLink uid={c.owner_uid} name={c.owner_name || `UID ${c.owner_uid}`} plain /></span>
                    {Number(c.source_team_id) > 0 && <span>来源 <Link to={`/team/${c.source_team_id}`}>{c.source_team_name || `团队 #${c.source_team_id}`}</Link></span>}
                  </div>
                </div>
                <div className="lg-contest-side">
                  <span className="tag orange">{RULE_LABELS[c.rule] || c.rule}</span>
                  <span className={`tag ${c.phase === 'running' ? 'green' : c.phase === 'before' ? 'orange' : 'grey'}`}>
                    {c.phase === 'running' ? '进行中' : c.phase === 'before' ? '未开始' : '已结束'}
                  </span>
                  {canEdit(c) && <a className="btn sm" href={`/contest/${c.id}/edit`} target="_blank" rel="noreferrer">编辑</a>}
                  <Link className="btn sm primary lg-enter-btn" to={`/contest/${c.id}`}>进入比赛 <i className="fa-solid fa-arrow-right" aria-hidden="true" /></Link>
                </div>
              </article>)}
            </div>
          </section>)}
        </div>
        <Pager page={page} size={20} total={data.total} onChange={setPage} />
      </> : <section className="lg-panel"><Empty text="暂无比赛" icon="fa-regular fa-calendar" /></section>}
  </div>;
}
