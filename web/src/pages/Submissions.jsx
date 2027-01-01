import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { Card, Pager, StatusTag, Empty, Loading, UserLink, STATUS_LABELS_CN } from '../components/Common.jsx';
import { fmtTime } from '../time.js';

// 状态筛选也用英文缩写，和列表展示一致。
const STATUSES = ['', 'AC', 'PC', 'WA', 'RE', 'CE', 'TLE', 'MLE', 'OLE', 'PENDING', 'JUDGING'];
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
  const pickStatus = status => setQ(o => ({ ...o, status, page: 1 }));
  const reset = () => setQ({ uid: '', pid: '', status: '', username: '', sort: 'time', page: 1 });
  const hasFilter = Boolean(q.uid || q.pid || q.status || q.username);

  return <div className="lg-page">
    <section className="lg-hero">
      <div className="lg-hero-main">
        <span className="lg-hero-icon"><i className="fa-solid fa-tasks" aria-hidden="true" /></span>
        <div>
          <div className="lg-breadcrumb">hywOJ <span>/</span> 评测</div>
          <h1>评测记录</h1>
          <p>查看站内最近提交与评测结果，可按状态、用户或题目快速筛选。</p>
        </div>
      </div>
      <div className="lg-hero-actions">
        <span className="lg-hero-stat"><b>{data?.total ?? '—'}</b><span>条记录</span></span>
        <a className="btn primary" href="/problems" target="_blank" rel="noreferrer">
          <i className="fa-solid fa-code" aria-hidden="true" /> 去题库提交
        </a>
      </div>
    </section>

    <section className="lg-filter-card" aria-label="评测筛选">
      <div className="lg-status-tabs" role="tablist">
        {STATUSES.map(s => {
          const label = s ? STATUS_LABELS_CN[s] || s : '全部状态';
          return <button key={s || 'all'} type="button" role="tab" aria-selected={q.status === s}
            title={label} className={`lg-status-pill${q.status === s ? ' sel' : ''}`}
            onClick={() => pickStatus(s)}>
            {s ? <span className={`lg-st-dot st-${s}`} aria-hidden="true" /> : <i className="fa-solid fa-layer-group" aria-hidden="true" />}
            <span>{s || '全部'}</span>
          </button>;
        })}
      </div>
      <div className="lg-filter-row">
        <div className="lg-search lg-search-sm">
          <i className="fa-regular fa-user" aria-hidden="true" />
          <input placeholder="用户名" value={q.username} onChange={set('username')} aria-label="按用户名筛选" />
        </div>
        <div className="lg-search lg-search-sm">
          <i className="fa-solid fa-hashtag" aria-hidden="true" />
          <input placeholder="题目编号" value={q.pid} onChange={set('pid')} aria-label="按题目编号筛选" />
        </div>
        {q.uid && <span className="tag grey lg-uid-filter">UID {q.uid}<button type="button" className="lg-tag-x" onClick={() => setQ(o => ({ ...o, uid: '', page: 1 }))} aria-label="清除 UID 筛选">×</button></span>}
        <div className="lg-select-wrap">
          <i className="fa-solid fa-arrow-down-wide-short" aria-hidden="true" />
          <select className="select" value={q.sort} onChange={set('sort')} aria-label="排序方式">
            {SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </div>
        {hasFilter && <button type="button" className="btn sm ghost lg-reset-btn" onClick={reset}>
          <i className="fa-solid fa-rotate-left" aria-hidden="true" /> 重置
        </button>}
      </div>
    </section>

    <Card title="提交记录" className="lg-card lg-table-card lg-submissions-card" extra={<span className="meta">共 {data?.total || 0} 条</span>}>
      {data === null ? <Loading /> : data.submissions?.length ? <>
        <div className="table-wrap"><table className="tbl lg-table lg-sub-table tbl-cards">
          <thead><tr>
            <th style={{ width: 74 }}>编号</th><th style={{ width: 96 }}>状态</th><th>题目</th>
            <th>用户</th><th className="hide-sm" style={{ width: 68 }}>得分</th>
            <th className="hide-sm" style={{ width: 86 }}>用时</th><th className="hide-sm">语言</th>
            <th className="hide-sm">提交时间</th>
          </tr></thead>
          <tbody>{data.submissions.map(s => <tr key={s.id}>
            <td data-label="编号" className="num"><Link to={`/submission/${s.id}`} className="lg-mono">#{s.id}</Link></td>
            <td data-label="状态"><StatusTag value={s.status} /></td>
            <td data-label="题目" className="lg-problem-cell">
              <Link to={`/problem/${s.problem_id}`} className="lg-problem-link">#{s.problem_id}</Link>
              {s.contest_id > 0 && <span className="tag grey" style={{ marginLeft: 6 }}>赛 #{s.contest_id}</span>}
              {s.hacked ? <span className="tag red" style={{ marginLeft: 6 }}>Hacked</span> : null}
              {s.locked ? <span className="tag orange" style={{ marginLeft: 6 }}>锁定</span> : null}
            </td>
            <td data-label="用户"><UserLink uid={s.uid} name={s.username} /></td>
            <td data-label="得分" className="num hide-sm"><b>{s.score}</b></td>
            <td data-label="用时" className="num meta hide-sm">{s.runtime}ms</td>
            <td data-label="语言" className="meta hide-sm">{s.language}{Number(s.o2) ? <span className="tag orange" style={{ marginLeft: 6 }}>O2</span> : null}</td>
            <td data-label="提交时间" className="meta hide-sm">{fmtTime(s.created_at)}</td>
          </tr>)}</tbody>
        </table></div>
        <Pager page={q.page} size={PAGE_SIZE} total={data.total} onChange={page => setQ(o => ({ ...o, page }))} />
      </> : <Empty text="没有符合条件的提交" icon="fa-solid fa-inbox" />}
    </Card>
  </div>;
}
