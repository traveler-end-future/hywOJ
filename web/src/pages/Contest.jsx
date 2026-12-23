import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Empty, UserLink, LoadError, DifficultyTag, TagPill } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';

const RULE_LABELS = {
  ioi: 'IOI', oi: 'OI', icpc: 'ICPC', leduo: '乐多', atcoder: 'AtCoder',
  codeforces: 'Codeforces', ioi_strict: 'IOI（严格）',
};

// 标签串（逗号分隔）→ 徽章列表；颜色取标签库，未知标签用默认灰蓝。
function tagList(tags, colors) {
  return String(tags || '').split(/[,，]/).map(t => t.trim()).filter(Boolean)
    .map(t => <TagPill key={t} name={t} color={colors[t]} />);
}

export default function Contest() {
  const { cid } = useParams();
  const { me, toast } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [board, setBoard] = useState(null);
  const [vpMode, setVpMode] = useState(false);
  const [mgrData, setMgrData] = useState(null);
  const [signupCode, setSignupCode] = useState('');
  const [mgrInviteCode, setMgrInviteCode] = useState('');
  const [managerKey, setManagerKey] = useState('');
  const [cheatUser, setCheatUser] = useState('');
  const [rejudgePid, setRejudgePid] = useState('');
  const [rules, setRules] = useState([]);
  const [tagColors, setTagColors] = useState({});

  const reloadMgr = useCallback(() => {
    if (data?.signup?.can_manage) {
      get(`/contests/${cid}/managers`)
        .then(r => { setMgrData(r); setMgrInviteCode(r.invite_code || ''); })
        .catch(() => {});
    }
  }, [cid, data?.signup?.can_manage]);
  useEffect(() => { reloadMgr(); }, [reloadMgr]);
  useEffect(() => {
    get('/contests/rules').then(r => setRules(r.rules || [])).catch(() => {});
    get('/tags').then(r => setTagColors(Object.fromEntries((r.tags || []).map(t => [t.name, t.color])))).catch(() => {});
  }, []);

  const load = useCallback(() => {
    get(`/contests/${cid}`).then(r => { setData(r); setLoadError(null); })
      .catch(e => { setData(null); setLoadError(e); });
    get(`/contests/${cid}/standings${vpMode ? '?vp=1' : ''}`).then(setBoard).catch(() => {});
  }, [cid, vpMode]);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  const loadBoard = useCallback(() => {
    get(`/contests/${cid}/standings${vpMode ? '?vp=1' : ''}`).then(setBoard).catch(() => {});
  }, [cid, vpMode]);

  async function signupAction(action, body = {}) {
    try { const r = await post(`/contests/${cid}/${action}`, body); toast(r.message || '操作成功', 'success'); }
    catch (e) { toast(e.message, 'error'); }
    const d = await get(`/contests/${cid}`); setData(d);
  }

  async function vpAction(action) {
    try {
      await post(`/contests/${cid}/vp/${action}`, {});
      toast(action === 'start' ? 'VP 已开始' : 'VP 已结束', 'success');
      setVpMode(action === 'start');
      load();
      if (action === 'stop') loadBoard();
    } catch (e) { toast(e.message, 'error'); }
  }

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!data) return <Card>加载中…</Card>;
  const ct = data.contest;
  const phase = data.phase;
  const canManage = !!data.signup?.can_manage;
  const problems = data.problems || [];
  const hideMeta = !!data.hide_problem_meta;
  const pids = data.settings?.pids || [];
  const ruleInfo = rules.find(r => r.key === data.settings?.rule);
  const ruleLabel = ruleInfo?.label || RULE_LABELS[data.settings?.rule] || data.settings?.rule;

  const TABS = [['desc', '简介'], ['problems', '题目列表'], ['rank', '排行榜']];
  if (canManage) TABS.push(['manage', '管理']);
  const want = searchParams.get('tab') || 'desc';
  const tab = TABS.some(([k]) => k === want) ? want : 'desc';
  const setTab = (key) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', key);
    setSearchParams(next, { replace: true });
  };

  const letterOf = (pid) => {
    const i = pids.findIndex(x => String(x) === String(pid));
    if (i < 0) return '';
    return i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
  };
  const titleOf = (pid) => {
    const p = problems.find(x => String(x.id) === String(pid));
    return p ? `${letterOf(pid)}. ${p.title}` : `题目 ${pid}`;
  };
  const LANG_NAMES = { cpp14: 'C++14', python3: 'Python 3', plusc: '++C (cqq)' };
  const allowedLangs = data.settings?.allowed_langs || [];
  const contestQuery = phase === 'running' && !data.signup?.is_manager ? `?contest=${cid}` : '';

  return <div>
    <Card title={ct.title} extra={<div className="row wrap">
      <span className={`tag ${phase === 'running' ? 'green' : phase === 'before' ? 'orange' : 'grey'}`}>
        {phase === 'running' ? '进行中' : phase === 'before' ? '未开始' : '已结束'}</span>
      <span className="tag orange">{ruleLabel}</span>
      {!!data.settings?.rated && <span className="tag green">Rated</span>}
      {data.signup?.flexible && <span className="tag grey">灵活参赛 · 限时 {data.signup.flexible_minutes} 分钟</span>}
      {allowedLangs.length > 0 && <span className="tag grey">限定语言：{allowedLangs.map(k => LANG_NAMES[k] || k).join(' / ')}</span>}
      {data.editable && <a className="btn sm primary" href={`/contest/${cid}/edit`} target="_blank" rel="noreferrer">编辑比赛</a>}
    </div>}>
      <div className="contest-head-meta meta">
        <span><i className="fa-regular fa-clock" aria-hidden="true" /> {ct.start_time} ~ {ct.end_time}</span>
        <span>出题人 <UserLink uid={ct.owner_uid} name={data.owner_name || `UID ${ct.owner_uid}`} plain /></span>
        <span>{problems.length} 道题</span>
      </div>
    </Card>

    <div className="tabs" role="tablist">
      {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k}
        className={`tab${tab === k ? ' sel' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
    </div>

    {tab === 'desc' && <>
      <Card title="比赛简介">
        {ct.description?.trim()
          ? <Markdown text={ct.description} />
          : <Empty text="暂无比赛简介" />}
        {ruleInfo?.desc && <div className="rulebox" style={{ marginTop: 14 }}>
          <b>赛制：{ruleInfo.label}</b>
          <div className="meta" style={{ marginTop: 4 }}>{ruleInfo.desc}</div>
        </div>}
      </Card>

      <Card title={<>{data.signup?.flexible ? '灵活参赛' : '参赛报名'} {data.signup?.invite_only && <span className="tag" style={{ marginLeft: 8 }}>邀请赛</span>}</>}>
        <div className="meta" style={{ marginBottom: 10 }}>{data.signup?.flexible ? '已参加' : '已报名'} <b>{data.signup?.count ?? 0}</b> 人</div>
        {!me ? <div className="meta">{data.signup?.flexible ? '登录后可以参加比赛。' : '登录后可以报名参赛。'}</div>
          : data.signup?.is_manager
            ? <div className="okbox">你是本场管理成员（可查看提交与榜单、按题重测、处理作弊），<b>不能报名参赛</b>。</div>
            : data.signup?.signed
              ? data.signup?.flexible
                ? <div>
                    <div className="okbox">你已参加本场灵活参赛：<b>{data.signup.joined_at}</b> 开始，个人截止 <b>{data.signup.deadline}</b>。</div>
                    <div className="meta" style={{ marginTop: 8 }}>
                      {data.signup.time_left_ms > 0
                        ? <>从参加时刻起连续计时 {data.signup.flexible_minutes} 分钟{data.signup.deadline === ct.end_time ? '（因比赛结束时间限制，最晚到比赛结束）' : ''}，剩余约 {Math.ceil(data.signup.time_left_ms / 60000)} 分钟。</>
                        : '你的灵活参赛时间已结束，无法继续提交代码。'}
                    </div>
                  </div>
                : <div className="row wrap">
                    <span className="okbox">你已报名本场比赛。</span>
                    {phase === 'before' && <button className="btn sm" onClick={() => signupAction('unsignup')}>取消报名</button>}
                  </div>
              : data.signup?.flexible
                ? <div>
                    {phase === 'before'
                      ? <div className="meta">本场为灵活参赛，比赛开始后才能参加（<b>不支持提前报名</b>）。</div>
                      : phase === 'ended'
                        ? <div className="meta">比赛已结束，无法参加。</div>
                        : <>
                            {data.signup?.invite_only && <label className="field"><span>邀请码</span>
                              <input className="input" value={signupCode} onChange={e => setSignupCode(e.target.value)} placeholder="4 位小写字母" maxLength={8} style={{ maxWidth: 180 }} /></label>}
                            <div className="meta" style={{ margin: '6px 0' }}>
                              比赛进行中：点击参加后从此刻开始计时，连续 {data.signup.flexible_minutes} 分钟；若距离比赛结束不足限定时长，则只能做到比赛结束，不能延长。参加后不可取消。
                            </div>
                            <button className="btn primary" onClick={() => signupAction('signup', { code: signupCode })}>参加比赛</button>
                          </>}
                  </div>
                : <div>
                    {data.signup?.invite_only && <label className="field"><span>邀请码</span>
                      <input className="input" value={signupCode} onChange={e => setSignupCode(e.target.value)} placeholder="4 位小写字母" maxLength={8} style={{ maxWidth: 180 }} /></label>}
                    <div className="meta" style={{ margin: '6px 0' }}>
                      {data.signup?.invite_only ? '本场为邀请赛，请输入举办者给你的 4 位邀请码。' : data.signup?.required ? '本场需要报名才能提交代码。' : '报名后会记录在本场报名名单里。'}
                    </div>
                    <button className="btn primary" onClick={() => signupAction('signup', { code: signupCode })}>报名参赛</button>
                  </div>}
      </Card>
    </>}

    {tab === 'problems' && <Card title="题目列表" extra={<span className="meta">
      {hideMeta && <span className="tag grey" style={{ marginRight: 8 }}>赛时隐藏难度与标签</span>}
      共 {problems.length} 题</span>}>
      {problems.length ? <div className="table-wrap"><table className="tbl contest-problem-table">
        <thead><tr>
          <th style={{ width: 64 }}>题号</th><th>题目</th>
          {!hideMeta && <><th style={{ width: 110 }} className="hide-sm">难度</th><th style={{ width: 220 }} className="hide-sm">标签</th></>}
          <th style={{ width: 80 }}>满分</th>
        </tr></thead>
        <tbody>{problems.map(p => <tr key={p.id}>
          <td className="num"><b>{letterOf(p.id)}</b></td>
          <td><Link to={`/problem/${p.id}${contestQuery}`} className="contest-problem-title">{p.title}</Link></td>
          {!hideMeta && <>
            <td className="hide-sm"><DifficultyTag value={p.difficulty} /></td>
            <td className="hide-sm">{String(p.tags || '').trim() ? <span className="row wrap" style={{ gap: 5 }}>{tagList(p.tags, tagColors)}</span> : <span className="meta">—</span>}</td>
          </>}
          <td className="num">{data.settings.scores?.[p.id] ?? 100}</td>
        </tr>)}</tbody>
      </table></div> : <Empty text="本场比赛暂无题目" />}
    </Card>}

    {tab === 'rank' && <>
      <Card title={vpMode ? '排行榜 · VP' : '排行榜'} extra={<div className="row wrap">
        {data.vp && <button className={`btn sm${vpMode ? ' primary' : ''}`} onClick={() => setVpMode(v => !v)}>
          {vpMode ? '查看正式榜单' : '查看 VP 榜单'}</button>}
        <button className="btn sm" onClick={loadBoard}>刷新</button>
      </div>}>
        {board?.note && <div className="meta" style={{ marginBottom: 10 }}>{board.note}</div>}
        {board?.rows?.length ? <div className="table-wrap"><table className="tbl board-table">
          <thead><tr><th>排名</th><th>用户</th>{(board.pids || []).map(p => <th key={p} title={titleOf(p)}>{board.letters?.[p] || letterOf(p)}</th>)}<th>总分</th></tr></thead>
          <tbody>{board.rows.map(r => <tr key={r.uid}>
            <td className={`num rank-${r.rank}`}>{r.rank}</td>
            <td><UserLink uid={r.uid} name={r.username} />{r.cheat && <span className="tag red" style={{ marginLeft: 6 }}>作弊</span>}</td>
            {(board.pids || []).map(p => { const c = r.cells[p]; return <td key={p}><span className={c.cls} style={{ display: 'inline-block', minWidth: 34, padding: '2px 5px' }}>{c.score || (c.solved ? '✓' : c.text)}</span></td>; })}
            <td className="num"><b style={r.cheat ? { color: 'var(--ui-error-color, #c0392b)' } : undefined}>{r.total}</b></td>
          </tr>)}</tbody>
        </table></div> : <Empty text={board?.hidden ? '本赛制在比赛期间不公开榜单' : '暂无排行数据'} />}
        {problems.length > 0 && <div className="meta" style={{ marginTop: 10 }}>
          题号对照：{problems.map(p => `${letterOf(p.id)}. ${p.title}`).join(' · ')}
        </div>}
      </Card>

      {data.vp ? <Card title="Virtual Participation" tight>
        <div className="row wrap">
          <span className="meta">VP 已开始于 {data.vp.start_at}，结束于 {data.vp.end_at}。</span>
          <button className="btn sm" onClick={() => vpAction('stop')}>结束 VP</button>
        </div>
      </Card> : (me && phase !== 'before' && <Card title="Virtual Participation" tight>
        <div className="row wrap">
          <span className="meta">以当前时刻为起点独立计时，提交计入 VP 榜单。</span>
          <button className="btn primary sm" onClick={() => vpAction('start')}>开始 VP</button>
        </div>
      </Card>)}
    </>}

    {tab === 'manage' && canManage && <Card title="比赛管理">
      <div className="meta" style={{ marginBottom: 10 }}>管理组成员<b>不能报名参赛</b>，但可查看选手提交与完整排行榜、按赛题重测，并把作弊选手本场总分改为 <b>-1</b>（自动棕名、排到最底）。</div>
      {data.editable && <div className="row wrap" style={{ marginBottom: 12 }}>
        <a className="btn sm primary" href={`/contest/${cid}/edit`} target="_blank" rel="noreferrer">编辑比赛</a>
      </div>}
      <table className="tbl"><thead><tr><th>成员</th><th>加入时间</th><th>操作</th></tr></thead><tbody>
        {(mgrData?.managers || []).map(m => <tr key={m.uid}>
          <td><UserLink uid={m.uid} name={m.username || `UID ${m.uid}`} /></td>
          <td className="meta">{m.created_at}</td>
          <td>{data.signup?.can_manage && <button className="btn sm danger" onClick={async () => { try { await del(`/contests/${cid}/managers/${m.uid}`); toast('已移除', 'success'); reloadMgr(); } catch (e) { toast(e.message, 'error'); } }}>移除</button>}</td>
        </tr>)}
        {!mgrData?.managers?.length && <tr><td colSpan={3} className="meta">还没有成员（举办者本身有全部权限）</td></tr>}
      </tbody></table>
      {data.signup?.can_manage && <div className="row wrap" style={{ marginTop: 12 }}>
        <input className="input" value={managerKey} onChange={e => setManagerKey(e.target.value)} placeholder="用户名或 UID" style={{ maxWidth: 220 }} />
        <button className="btn primary sm" onClick={async () => { try { const r = await post(`/contests/${cid}/managers`, { user: managerKey }); toast(r.message, 'success'); setManagerKey(''); reloadMgr(); } catch (e) { toast(e.message, 'error'); } }}>加入管理组</button>
      </div>}
      {data.signup?.invite_only && data.signup?.can_manage && <div className="rulebox" style={{ marginTop: 12 }}>
        本场邀请码：<b style={{ fontSize: 18, letterSpacing: 2 }}>{mgrInviteCode}</b>
        <button className="btn sm" style={{ marginLeft: 10 }} onClick={async () => { try { const r = await post(`/contests/${cid}/invite-code`, {}); toast(r.message, 'success'); setMgrInviteCode(r.code); } catch (e) { toast(e.message, 'error'); } }}>重新生成</button>
        <div className="meta">把邀请码发给受邀选手，他们在报名页输入后才能报名。</div>
      </div>}
      <div className="divider" />
      <h3>按赛题重测</h3>
      <div className="row wrap">
        <select className="select" value={rejudgePid} onChange={e => setRejudgePid(e.target.value)} style={{ maxWidth: 320 }}>
          <option value="">选择赛题</option>
          {problems.map(p => <option key={p.id} value={p.id}>{letterOf(p.id)}. {p.title}</option>)}
        </select>
        <button className="btn" onClick={async () => { if (!rejudgePid) return toast('请选择赛题', 'error'); try { await post(`/contests/${cid}/rejudge-problem`, { problem_id: rejudgePid }); toast('已提交重测任务', 'success'); } catch (e) { toast(e.message, 'error'); } }}>重测这道题</button>
      </div>
      <h3 style={{ marginTop: 14 }}>记作弊（总分改为 -1）</h3>
      <div className="row wrap">
        <input className="input" value={cheatUser} onChange={e => setCheatUser(e.target.value)} placeholder="用户名或 UID" style={{ maxWidth: 220 }} />
        <button className="btn danger" onClick={async () => { if (!cheatUser) return toast('请填写选手', 'error'); try { const r = await post(`/contests/${cid}/cheat`, { user: cheatUser }); toast(r.message, 'success'); setCheatUser(''); } catch (e) { toast(e.message, 'error'); } }}>改为 -1 并棕名</button>
      </div>
    </Card>}
  </div>;
}
