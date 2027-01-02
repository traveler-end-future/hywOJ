import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Pager, Empty, Loading, DifficultyTag, TagPill } from '../components/Common.jsx';
import { DIFFICULTY_LEVELS } from '../difficulty.js';
import { readShowAlgoTags, writeShowAlgoTags, selectVisibleProblemTags } from '../tagUtils.js';

// The server fixes the page size; the client never sends size as a query param.
const PAGE_SIZE = 30;

// 题库：按 hywOJ v2 的版式还原 —— 顶部范围页签（主题库 / 我的题目 / 全部）、
// 搜索行、以及「通过 / 编号 / 题目 / 难度 / 标签 / 出题人 / 域 / 题解通道」表。
export default function Problems() {
  const { me } = useApp();
  const [sp, setSp] = useSearchParams();
  const [data, setData] = useState({ problems: [], total: 0 });
  const [tags, setTags] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAlgo, setShowAlgo] = useState(() => readShowAlgoTags());
  const toggleShowAlgo = () => setShowAlgo(v => { const next = !v; writeShowAlgoTags(next); return next; });

  const scope = sp.get('scope') || '';
  const page = Number(sp.get('page') || 1) || 1;
  const query = useMemo(() => ({
    q: sp.get('q') || '',
    tag: sp.get('tag') || '',
    difficulty: sp.get('difficulty') || '',
    sort: sp.get('sort') || 'id',
  }), [sp]);

  const isAdmin = !!(me && me.level !== 'user');

  useEffect(() => { get('/tags').then(r => setTags(r.tags || [])).catch(() => {}); }, []);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    const p = new URLSearchParams({ ...query, page });
    if (scope) p.set('scope', scope);
    [...p.entries()].forEach(([k, v]) => { if (v === '') p.delete(k); });
    get(`/problems?${p}`).then(r => { if (alive) setData(r); })
      .catch(() => { if (alive) setData({ problems: [], total: 0 }); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [sp]);

  const tagColor = useMemo(() => new Map(tags.map(t => [t.name, t.color])), [tags]);

  const go = patch => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) {
      if (v === '' || v === null || v === undefined) next.delete(k); else next.set(k, String(v));
    }
    if (!('page' in patch)) next.delete('page');
    setSp(next, { replace: true });
  };
  const submitSearch = e => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    go({ q: f.get('q') || '', difficulty: f.get('difficulty') || '', tag: f.get('tag') || '', sort: f.get('sort') || 'id' });
  };

  const tabs = [
    ['', '主题库'],
    ...(me ? [['mine', '我的题目']] : []),
    ...(isAdmin ? [['all', '全部']] : []),
  ];

  return <Card title="题库" extra={<span className="meta prob-count">共 {data.total || 0} 道题</span>}>
    <div className="tabs" style={{ marginBottom: 14 }}>
      {tabs.map(([k, label]) => <button key={k || 'all'} type="button"
        className={`tab ${scope === k ? 'sel' : ''}`} onClick={() => go({ scope: k })}>{label}</button>)}
      {me && <Link className="tab" to="/create_problem">+ 创建题目</Link>}
      {isAdmin && <Link className="tab" to="/tags">标签管理</Link>}
    </div>

    <form className="form-row" style={{ marginBottom: 16, alignItems: 'flex-end' }} onSubmit={submitSearch}>
      <label className="field field-wide" style={{ flex: 2, margin: 0 }}><span>搜索（编号 / 标题 / 标签）</span>
        <input className="input" name="q" defaultValue={query.q} placeholder="如：斐波那契" /></label>
      <label className="field" style={{ margin: 0 }}><span>难度</span>
        <select className="select" name="difficulty" defaultValue={query.difficulty}>
          <option value="">全部难度</option>
          {DIFFICULTY_LEVELS.map(d => <option key={d.level} value={d.name}>{d.name}</option>)}
        </select></label>
      <label className="field" style={{ margin: 0 }}><span>标签</span>
        <select className="select" name="tag" defaultValue={query.tag}>
          <option value="">全部标签</option>
          {tags.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}
        </select></label>
      <label className="field" style={{ margin: 0 }}><span>排序</span>
        <select className="select" name="sort" defaultValue={query.sort}>
          <option value="id">按编号</option>
          <option value="difficulty">按难度</option>
          <option value="title">按标题</option>
        </select></label>
      <div className="row" style={{ flex: '0 0 auto' }}>
        <button className="btn primary" type="submit">搜索</button>
        <button className="btn ghost" type="button" onClick={() => setSp(new URLSearchParams(), { replace: true })}>重置</button>
      </div>
    </form>

    {loading ? <Loading />
      : data.problems?.length ? <>
        <div className="table-wrap"><table className="tbl problems-tbl">
          <thead><tr>
            <th className="pv-cell">通过</th><th style={{ width: 76 }}>编号</th><th>题目</th>
            <th style={{ width: 132 }}>难度</th>
            <th style={{ width: '24%' }}>标签
              <button type="button" className="link-btn tag-algo-toggle" onClick={toggleShowAlgo}
                title={showAlgo ? '点击隐藏算法标签，改显示来源标签' : '点击显示算法标签（会隐藏来源标签）'}>
                {showAlgo ? '隐藏算法标签' : '显示算法标签'}
              </button>
            </th>
            <th className="hide-sm" style={{ width: '18%' }}>来源 / 出题人</th>
            {isAdmin && <th className="hide-sm" style={{ width: 78 }}>域</th>}<th className="pv-cell hide-sm">题解</th>
          </tr></thead>
          <tbody>{data.problems.map(p => <tr key={p.id}>
            <td className="pv-cell">{p.mark === 'ac'
              ? <span className="pv pv-ac" title="已通过">✓</span>
              : p.mark === 'wa' ? <span className="pv pv-wa" title="提交过但未通过">✗</span>
                : <span className="pv pv-none" title="没有提交记录">–</span>}</td>
            <td className="num meta">P{p.id}</td>
            <td><Link to={`/problem/${p.id}`} style={{ fontWeight: 600 }}>{p.title}</Link></td>
            <td>{p.contest_hidden ? <span className="meta">赛时隐藏</span> : <DifficultyTag value={p.difficulty} />}</td>
            <td>{p.contest_hidden ? <span className="meta">—</span> : (() => {
              const visible = selectVisibleProblemTags(p.tags, name => tagColor.get(name), { showAlgorithm: showAlgo, hideSourceForAlgorithm: true });
              return visible.length
                ? <div className="prob-tags">{visible.map(t => <TagPill key={t.name} name={t.name} color={t.color} />)}</div>
                : <span className="meta">—</span>;
            })()}</td>
            <td className="meta hide-sm">
              {Number(p.source_team_id) > 0
                ? <><Link to={`/team/${p.source_team_id}`}>{p.source_team_name || `团队 #${p.source_team_id}`}</Link>{p.owner_name ? <span> · {p.owner_name}</span> : null}</>
                : (p.owner_name || `UID ${p.owner_uid}`)}
            </td>
            {isAdmin && <td className="hide-sm"><span className={`tag ${p.domain === 'public' ? 'green' : p.domain === 'link' ? 'orange' : p.domain === 'contest' ? 'blue' : 'grey'}`}>
              {p.domain === 'public' ? '公开' : p.domain === 'link' ? '仅链接' : p.domain === 'contest' ? '比赛赛题' : '隐藏'}</span></td>}
            <td className="pv-cell hide-sm">{p.contest_hidden ? <span className="meta">—</span> : (p.allow_solution === 0
              ? <span className="pv pv-wa" title="未开放题解通道">✗</span>
              : <span className="pv pv-ac" title="题解通道开放">✓</span>)}</td>
          </tr>)}</tbody>
        </table></div>
        <Pager page={page} size={PAGE_SIZE} total={data.total} onChange={p => go({ page: p })} />
      </> : <Empty text="没有符合条件的题目" />}
  </Card>;
}
