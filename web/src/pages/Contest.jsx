import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Empty, Loading, Modal, UserLink, LoadError, DifficultyTag, TagPill, StatusTag } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { appPrompt } from '../alert.js';
import { parseProblemTags } from '../tagUtils.js';
import { fmtTime } from '../time.js';

const RULE_LABELS = {
  ioi: 'IOI', oi: 'OI', icpc: 'ICPC', leduo: '乐多', atcoder: 'AtCoder',
  codeforces: 'Codeforces', ioi_strict: 'IOI（严格）',
};

// 标签串（逗号分隔）→ 徽章列表；按 算法→来源→特殊 排序，颜色取标签库，未知标签用默认灰蓝。
function tagList(tags, colors) {
  return parseProblemTags(tags, name => colors[name])
    .map(t => <TagPill key={t.name} name={t.name} color={t.color} />);
}

export default function Contest() {
  const { cid } = useParams();
  const { me, toast } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') || 'desc';
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [board, setBoard] = useState(null);
  const [vpMode, setVpMode] = useState(false);
  const [mgrData, setMgrData] = useState(null);
  const [signupCode, setSignupCode] = useState('');
  const [signupsModal, setSignupsModal] = useState(null);
  const [signupFilter, setSignupFilter] = useState('');
  const [mgrInviteCode, setMgrInviteCode] = useState('');
  const [managerKey, setManagerKey] = useState('');
  const [cheatUser, setCheatUser] = useState('');
  const [rejudgePid, setRejudgePid] = useState('');
  const [rejudgeO2, setRejudgeO2] = useState(false);
  const [rules, setRules] = useState([]);
  const [tagColors, setTagColors] = useState({});
  const [hackTargets, setHackTargets] = useState([]);
  const [hacks, setHacks] = useState([]);
  const [hackInputs, setHackInputs] = useState({});
  const [hackBusy, setHackBusy] = useState(0);
  const [hackTick, setHackTick] = useState(0);
  const [subData, setSubData] = useState(null);
  const [subPage, setSubPage] = useState(1);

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

  useEffect(() => {
    if (activeTab !== 'hack' || !data?.hack?.enabled) return;
    get(`/contests/${cid}/hack-targets`).then(r => setHackTargets(r.targets || [])).catch(() => {});
    get(`/contests/${cid}/hacks`).then(r => setHacks(r.hacks || [])).catch(() => {});
  }, [cid, activeTab, data?.hack?.enabled, hackTick]);

  useEffect(() => {
    if (activeTab !== 'submissions' || !data?.signup?.can_manage) return;
    setSubData(null);
    get(`/submissions?contest_id=${cid}&vp=all&page=${subPage}`).then(setSubData).catch(() => setSubData({ submissions: [], total: 0 }));
  }, [cid, activeTab, subPage, data?.signup?.can_manage]);

  async function hackAction(sid) {
    if (!hackInputs[sid]?.trim()) return toast('请填写 Hack 输入（stdin）', 'error');
    setHackBusy(sid);
    try {
      const r = await post(`/contests/${cid}/hack`, { sid, input_data: hackInputs[sid] });
      toast(`${r.message}（${r.delta > 0 ? '+' : ''}${r.delta} 分）`, r.verdict === 'success' ? 'success' : 'error');
      setHackInputs(prev => ({ ...prev, [sid]: '' }));
      setHackTick(t => t + 1);
      load();
      loadBoard();
    } catch (e) { toast(e.message, 'error'); }
    finally { setHackBusy(0); }
  }

  async function toggleHackOpen(open) {
    try {
      const r = await post(`/contests/${cid}/hack-open`, { open });
      toast(r.message || '已更新', 'success');
      load();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function openSignups() {
    setSignupFilter('');
    setSignupsModal({ loading: true, signups: [], count: data?.signup?.count ?? 0 });
    try {
      const r = await get(`/contests/${cid}/signups`);
      const list = r.signups || [];
      setSignupsModal({ loading: false, signups: list, count: Number(r.count ?? list.length) });
    } catch (e) {
      setSignupsModal(null);
      toast(e.message, 'error');
    }
  }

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

  async function requestPublic() {
    try {
      const r = await post(`/contests/${cid}/request-public`, {});
      toast(`已提交公开审核工单 #${r.ticket_id}`, 'success');
      load();
    } catch (e) { toast(e.message, 'error'); }
  }

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!data) return <Card>加载中…</Card>;
  const ct = data.contest;
  const phase = data.phase;
  const canManage = !!data.signup?.can_manage;
  const isTeamContest = Number(ct.source_team_id) > 0;
  const problems = data.problems || [];
  const hideMeta = !!data.hide_problem_meta;
  const pids = data.settings?.pids || [];
  const ruleInfo = rules.find(r => r.key === data.settings?.rule);
  const ruleLabel = ruleInfo?.label || RULE_LABELS[data.settings?.rule] || data.settings?.rule;

  const TABS = [['desc', '简介'], ['problems', '题目列表'], ['rank', '排行榜']];
  if (data.hack?.enabled) TABS.push(['hack', 'Hack']);
  if (canManage) TABS.push(['submissions', '提交记录']);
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
  // 比赛赛题只能从对应比赛页面查看：所有赛题链接都带上所属比赛编号；能否计入比赛由题目页按赛制阶段判断。
  const contestQuery = `?contest=${cid}`;

  return <div className="lg-page">
    <section className={`lg-contest-hero phase-${phase}`}>
      <div className="lg-contest-hero-top">
        <div className="lg-contest-hero-main">
          <div className="lg-breadcrumb"><Link to="/contests">比赛</Link><span>/</span><span>#{ct.id}</span></div>
          <h1>{ct.title}</h1>
          <div className="lg-contest-hero-tags">
            <span className={`tag ${phase === 'running' ? 'green' : phase === 'before' ? 'orange' : 'grey'}`}>
              {phase === 'running' ? '进行中' : phase === 'before' ? '未开始' : '已结束'}</span>
            <span className="tag orange">{ruleLabel}</span>
            {!!data.settings?.rated && <span className="tag green">Rated</span>}
            {!!data.settings?.guzhi_counted && <span className="tag blue">计入咕值</span>}
            {!data.audit?.is_public && (data.audit?.status === 'pending'
              ? <span className="tag orange">公开审核中</span>
              : data.audit?.status === 'rejected'
                ? <span className="tag red">公开审核未通过</span>
                : <span className="tag grey">未公开</span>)}
            {data.signup?.flexible && <span className="tag grey">灵活参赛 · 限时 {data.signup.flexible_minutes} 分钟</span>}
            {allowedLangs.length > 0 && <span className="tag grey">限定语言：{allowedLangs.map(k => LANG_NAMES[k] || k).join(' / ')}</span>}
          </div>
        </div>
        <div className="lg-contest-hero-side">
          <div className="lg-contest-signup-stat">
            <b>{data.signup?.count ?? 0}</b>
            <span>{data.signup?.flexible ? '人已参加' : '人已报名'}</span>
          </div>
          <div className="lg-contest-hero-actions">
            {data.audit?.pending_ticket > 0 && <Link className="btn sm" to={`/ticket/${data.audit.pending_ticket}`}>已申请公开（#{data.audit.pending_ticket}）</Link>}
            {data.editable && !data.audit?.is_public && data.audit?.status !== 'pending' && !data.audit?.pending_ticket &&
              <button className="btn sm" onClick={requestPublic}>申请公开</button>}
            {data.editable && <a className="btn sm primary" href={`/contest/${cid}/edit`} target="_blank" rel="noreferrer">编辑比赛</a>}
          </div>
        </div>
      </div>
      <div className="lg-contest-hero-meta">
        <span><i className="fa-regular fa-clock" aria-hidden="true" /> {fmtTime(ct.start_time)} ~ {fmtTime(ct.end_time)}</span>
        <span><i className="fa-regular fa-user" aria-hidden="true" /> 出题人 <UserLink uid={ct.owner_uid} name={data.owner_name || `UID ${ct.owner_uid}`} plain /></span>
        {Number(ct.source_team_id) > 0 && <span><i className="fa-solid fa-users" aria-hidden="true" /> 来源 <Link to={`/team/${ct.source_team_id}`}>{ct.source_team_name || `团队 #${ct.source_team_id}`}</Link></span>}
        <span><i className="fa-solid fa-list-check" aria-hidden="true" /> {problems.length} 道题</span>
      </div>
      {data.audit?.status === 'rejected' && data.audit?.note && <div className="rulebox" style={{ marginTop: 14 }}>
        <span className="meta">公开审核未通过：{data.audit.note}。修改后可在右上角重新申请公开。</span>
      </div>}
    </section>

    <div className="lg-tabs" role="tablist">
      {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k}
        className={`lg-tab${tab === k ? ' sel' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
    </div>

    {tab === 'desc' && <div className="lg-contest-desc-layout">
      <Card title="比赛简介" className="lg-card">
        {ct.description?.trim()
          ? <Markdown text={ct.description} mentions quickLinks />
          : <Empty text="暂无比赛简介" />}
        {ruleInfo?.desc && <div className="rulebox" style={{ marginTop: 14 }}>
          <b>赛制：{ruleInfo.label}</b>
          <div className="meta" style={{ marginTop: 4 }}>{ruleInfo.desc}</div>
        </div>}
      </Card>

      <Card title={<>{data.signup?.flexible ? '灵活参赛' : '参赛报名'} {data.signup?.invite_only && <span className="tag" style={{ marginLeft: 8 }}>邀请赛</span>}</>} className="lg-card lg-signup-card"
        extra={canManage && <button className="btn sm" onClick={openSignups}><i className="fa-solid fa-users" aria-hidden="true" /> 查看报名情况（{data.signup?.count ?? 0}）</button>}>
        <div className="meta" style={{ marginBottom: 10 }}>{data.signup?.flexible ? '已参加' : '已报名'} <b>{data.signup?.count ?? 0}</b> 人</div>
        {!me ? <div className="meta">{phase === 'ended' ? '比赛已结束。' : data.signup?.flexible ? '登录后可以参加比赛。' : '登录后可以报名参赛。'}</div>
          : data.signup?.is_manager
            ? <div className="okbox">你是本场管理成员（可查看提交与榜单、按题重测、处理作弊），<b>不能报名参赛</b>。</div>
            : data.signup?.signed
              ? data.signup?.flexible
                ? <div>
                    <div className="okbox">你已参加本场灵活参赛：<b>{fmtTime(data.signup.joined_at)}</b> 开始，个人截止 <b>{fmtTime(data.signup.deadline)}</b>。</div>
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
                : phase === 'ended'
                  ? <div className="meta">比赛已结束，无法报名。</div>
                  : <div>
                      {data.signup?.invite_only && <label className="field"><span>邀请码</span>
                        <input className="input" value={signupCode} onChange={e => setSignupCode(e.target.value)} placeholder="4 位小写字母" maxLength={8} style={{ maxWidth: 180 }} /></label>}
                      <div className="meta" style={{ margin: '6px 0' }}>
                        {data.signup?.invite_only ? '本场为邀请赛，请输入举办者给你的 4 位邀请码。' : data.signup?.required ? '本场需要报名才能提交代码。' : '报名后会记录在本场报名名单里。'}
                      </div>
                      <button className="btn primary" onClick={() => signupAction('signup', { code: signupCode })}>报名参赛</button>
                    </div>}
      </Card>
    </div>}

    {tab === 'problems' && <Card title="题目列表" className="lg-card lg-problem-card" extra={<span className="meta">
      {hideMeta && <span className="tag grey" style={{ marginRight: 8 }}>赛时隐藏难度与标签</span>}
      共 {problems.length} 题</span>}>
      {problems.length ? <div className="lg-contest-problems">
        {problems.map(p => <div key={p.id} className="lg-contest-problem">
          <span className="lg-problem-letter">{letterOf(p.id)}</span>
          <div className="lg-contest-problem-main">
            <Link to={`/problem/${p.id}${contestQuery}`} className="lg-contest-problem-title">{p.title}</Link>
            {!hideMeta && <div className="lg-contest-problem-tags">
              <DifficultyTag value={p.difficulty} />
              {String(p.tags || '').trim() ? tagList(p.tags, tagColors) : <span className="meta">暂无标签</span>}
            </div>}
          </div>
          <div className="lg-contest-problem-score"><span>满分</span><b>{data.settings.scores?.[p.id] ?? 100}</b></div>
          <Link to={`/problem/${p.id}${contestQuery}`} className="lg-contest-problem-go" aria-label={`打开题目 ${p.title}`}>
            <i className="fa-solid fa-chevron-right" aria-hidden="true" />
          </Link>
        </div>)}
      </div> : <Empty text="本场比赛暂无题目" />}
    </Card>}

    {tab === 'rank' && <>
      <Card title={vpMode ? '排行榜 · VP' : '排行榜'} className="lg-card lg-board-card" extra={<div className="row wrap">
        {data.vp && <button className={`btn sm${vpMode ? ' primary' : ''}`} onClick={() => setVpMode(v => !v)}>
          {vpMode ? '查看正式榜单' : '查看 VP 榜单'}</button>}
        <button className="btn sm" onClick={loadBoard}>刷新</button>
      </div>}>
        {board?.note && <div className="meta" style={{ marginBottom: 10 }}>{board.note}</div>}
        {board?.rows?.length ? <div className="table-wrap"><table className="tbl lg-table board-table">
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

      {data.vp ? <Card title="Virtual Participation" tight className="lg-card">
        <div className="row wrap">
          <span className="meta">VP 已开始于 {fmtTime(data.vp.start_at)}，结束于 {fmtTime(data.vp.end_at)}。</span>
          <button className="btn sm" onClick={() => vpAction('stop')}>结束 VP</button>
        </div>
      </Card> : (me && phase !== 'before' && <Card title="Virtual Participation" tight className="lg-card">
        <div className="row wrap">
          <span className="meta">以当前时刻为起点独立计时，提交计入 VP 榜单。</span>
          <button className="btn primary sm" onClick={() => vpAction('start')}>开始 VP</button>
        </div>
      </Card>)}
    </>}

    {tab === 'hack' && data.hack?.enabled && <>
      <Card title="Hack 规则" extra={canManage && <button className={`btn sm ${data.hack.open ? 'danger' : 'primary'}`}
        onClick={() => toggleHackOpen(!data.hack.open)}>{data.hack.open ? '关闭 Hack 阶段' : '开放 Hack 阶段'}</button>}>
        <div className="rulebox">
          <b>参照 Codeforces：</b>选手可在提交页「锁定」自己的通过提交（锁题后本场比赛内该题不能再提交）；
          比赛结束或管理成员开放 Hack 阶段后，全部通过提交自动锁定。<br />
          只有已锁定的提交可被 Hack：查看其代码并提供一组输入，系统用该题另一条已通过的提交（优先出题人）作为标准答案；
          若目标代码运行出错或输出不符 → <span style={{ color: 'var(--success, #16a34a)', fontWeight: 600 }}>Hack 成功</span>，
          发起者 +{data.settings?.hack_success_score ?? 100} 分、目标提交作废；输出正确 →
          <span style={{ color: 'var(--danger)', fontWeight: 600 }}> Hack 失败</span>，发起者 -{data.settings?.hack_fail_penalty ?? 50} 分。
          不能 Hack 自己的提交，同一人对同一提交只能 Hack 一次，输入不超过 4KB。
        </div>
        {canManage && <div className="meta" style={{ marginTop: 8 }}>当前 Hack 阶段：{data.hack.open ? '已开放' : '未开放（比赛结束后自动开放）'}</div>}
        {!me && <div className="warnbox" style={{ marginTop: 8 }}>请先登录后再发起 Hack。</div>}
        {me && !data.hack.available && <div className="warnbox" style={{ marginTop: 8 }}>{data.hack.reason || '当前不可进行 Hack'}</div>}
      </Card>
      <Card title={`可 Hack 的提交（${hackTargets.length}）`}>
        {hackTargets.length ? hackTargets.map(t => (
          <div key={t.id} className="card tight" style={{ marginBottom: 10 }}>
            <div className="row wrap" style={{ justifyContent: 'space-between' }}>
              <b>提交 #{t.id} · 题目 {letterOf(t.problem_id)} (#{t.problem_id}) · <UserLink uid={t.uid} name={t.username} /></b>
              <span className="meta">{fmtTime(t.created_at)} · <Link to={`/submission/${t.id}`}>查看代码 →</Link></span>
            </div>
            {me && Number(me.uid) !== Number(t.uid) && data.hack.available && <>
              <label className="field" style={{ marginTop: 8 }}><span>Hack 输入（stdin）</span>
                <textarea className="input" rows={3} style={{ fontFamily: 'monospace' }} placeholder="输入一组能让该代码出错的数据"
                  value={hackInputs[t.id] || ''} onChange={e => setHackInputs(prev => ({ ...prev, [t.id]: e.target.value }))} /></label>
              <button className="btn sm danger" disabled={hackBusy === t.id} onClick={() => hackAction(t.id)}>
                {hackBusy === t.id ? '运行评测中…' : '发起 Hack'}</button>
            </>}
            {me && Number(me.uid) === Number(t.uid) && <div className="meta" style={{ marginTop: 6 }}>这是你自己的提交，不能 Hack 自己。</div>}
          </div>
        )) : <Empty text="暂无可被 Hack 的提交（需提交者锁定或比赛结束自动锁定）" />}
      </Card>
      <Card title={`Hack 记录（${hacks.length}）`}>
        {hacks.length ? <div className="table-wrap"><table className="tbl">
          <thead><tr><th>ID</th><th>发起者</th><th>目标提交</th><th>题目</th><th>结果</th><th>分数</th><th>时间</th></tr></thead>
          <tbody>{hacks.map(h => <tr key={h.id}>
            <td className="num">#{h.id}</td><td>{h.hacker_name}</td>
            <td><Link to={`/submission/${h.sid}`}>#{h.sid}</Link></td>
            <td>{letterOf(h.problem_id)} (#{h.problem_id})</td>
            <td><span className={`tag ${h.verdict === 'success' ? 'green' : 'red'}`}>{h.verdict === 'success' ? '成功' : '失败'}</span></td>
            <td className="num">{h.delta > 0 ? `+${h.delta}` : h.delta}</td>
            <td className="meta">{fmtTime(h.created_at)}</td>
          </tr>)}</tbody>
        </table></div> : <Empty text="暂无 Hack 记录" />}
      </Card>
    </>}

    {tab === 'submissions' && canManage && <Card title="本赛提交记录" className="lg-card lg-table-card" extra={<span className="meta">共 {subData?.total || 0} 条</span>}>
      {subData === null ? <Loading /> : subData.submissions?.length ? <div className="table-wrap"><table className="tbl lg-table">
        <thead><tr><th>编号</th><th>用户</th><th>题目</th><th>状态</th><th className="hide-sm">得分</th><th className="hide-sm">语言</th><th className="hide-sm">提交时间</th></tr></thead>
        <tbody>{subData.submissions.map(s => <tr key={s.id}>
          <td className="num"><Link to={`/submission/${s.id}`}>#{s.id}</Link></td>
          <td><UserLink uid={s.uid} name={s.username} /></td>
          <td>{letterOf(s.problem_id)} (#{s.problem_id})</td>
          <td><StatusTag value={s.status} /></td>
          <td className="num hide-sm">{s.score}</td>
          <td className="meta hide-sm">{s.language}</td>
          <td className="meta hide-sm">{fmtTime(s.created_at)}</td>
        </tr>)}</tbody>
      </table></div> : <Empty text="本场比赛暂无提交" />}
      {subData && subData.total > 20 && <div className="row wrap" style={{ marginTop: 10, justifyContent: 'center' }}>
        <button className="btn sm" disabled={subPage <= 1} onClick={() => setSubPage(p => p - 1)}>上一页</button>
        <span className="meta">第 {subPage} / {Math.ceil(subData.total / 20)} 页</span>
        <button className="btn sm" disabled={subPage * 20 >= subData.total} onClick={() => setSubPage(p => p + 1)}>下一页</button>
      </div>}
    </Card>}

    {tab === 'manage' && canManage && <Card title="比赛管理" className="lg-card lg-manage-card">
      <div className="meta" style={{ marginBottom: 10 }}>管理组成员<b>不能报名参赛</b>，但可查看选手提交与完整排行榜、按赛题重测{isTeamContest ? '。团队比赛不能标记作弊。' : '，并把作弊选手本场总分改为 -1（自动棕名、排到最底）。'}</div>
      {data.editable && <div className="row wrap" style={{ marginBottom: 12 }}>
        <a className="btn sm primary" href={`/contest/${cid}/edit`} target="_blank" rel="noreferrer">编辑比赛</a>
        <button className="btn sm" onClick={openSignups}><i className="fa-solid fa-users" aria-hidden="true" /> 查看报名情况（{data.signup?.count ?? 0}）</button>
      </div>}
      <table className="tbl"><thead><tr><th>成员</th><th>加入时间</th><th>操作</th></tr></thead><tbody>
        {(mgrData?.managers || []).map(m => <tr key={m.uid}>
          <td><UserLink uid={m.uid} name={m.username || `UID ${m.uid}`} /></td>
          <td className="meta">{fmtTime(m.created_at)}</td>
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
        <label className="row" style={{ gap: 6, alignItems: 'center', margin: 0, fontSize: 13, cursor: 'pointer' }}
          title="勾选后本次重测启用 O2 编译，并同步更新这些记录的 O2 标记（仅 C++14 / ++C 生效）">
          <input type="checkbox" checked={rejudgeO2} onChange={e => setRejudgeO2(e.target.checked)} />
          <span>启用 O2</span>
        </label>
        <button className="btn" onClick={async () => { if (!rejudgePid) return toast('请选择赛题', 'error'); try { await post(`/contests/${cid}/rejudge-problem`, { problem_id: rejudgePid, o2: rejudgeO2 }); toast('已提交重测任务', 'success'); } catch (e) { toast(e.message, 'error'); } }}>重测这道题</button>
      </div>
      {isTeamContest
        ? <div className="rulebox" style={{ marginTop: 14 }}>团队比赛不支持记作弊 / -1 处理；如需处理队内违规，请通过团队管理或工单处理。</div>
        : <>
          <h3 style={{ marginTop: 14 }}>记作弊（总分改为 -1）</h3>
          <div className="row wrap">
            <input className="input" value={cheatUser} onChange={e => setCheatUser(e.target.value)} placeholder="用户名或 UID" style={{ maxWidth: 220 }} />
            <button className="btn danger" onClick={async () => {
              if (!cheatUser) return toast('请填写选手', 'error');
              const reason = await appPrompt('记作弊并棕名', {
                text: '填写作弊判定原因（必填，会公示在陶片上）',
                placeholder: '例如：比赛期间交流代码 / 多账号提交', confirmText: '改为 -1',
              });
              if (reason === null) return;
              if (!reason.trim()) return toast('必须填写作弊判定原因', 'error');
              try { const r = await post(`/contests/${cid}/cheat`, { user: cheatUser, reason: reason.trim() }); toast(r.message, 'success'); setCheatUser(''); }
              catch (e) { toast(e.message, 'error'); }
            }}>改为 -1 并棕名</button>
          </div>
        </>}
    </Card>}

    {signupsModal && <Modal title={`${data.signup?.flexible ? '参加' : '报名'}情况（${signupsModal.count} 人）`} onClose={() => setSignupsModal(null)} width={720}>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        <input className="input" style={{ maxWidth: 240 }} placeholder="按 UID / 用户名筛选"
          value={signupFilter} onChange={e => setSignupFilter(e.target.value)} />
        <span className="meta">
          共 <b>{signupsModal.count}</b> 人{signupsModal.signups.length < signupsModal.count ? `（仅显示前 ${signupsModal.signups.length} 条）` : ''}
        </span>
      </div>
      {signupsModal.loading ? <Loading /> : (() => {
        const q = signupFilter.trim().toLowerCase();
        const rows = signupsModal.signups.filter(s => !q
          || String(s.uid) === q
          || String(s.username || '').toLowerCase().includes(q));
        return rows.length ? <div className="table-wrap"><table className="tbl">
          <thead><tr><th style={{ width: 56 }}>#</th><th>用户</th><th className="hide-sm">UID</th><th className="hide-sm">Rating</th><th>报名时间</th></tr></thead>
          <tbody>{rows.map((s, i) => <tr key={s.uid}>
            <td className="num meta">{i + 1}</td>
            <td><UserLink uid={s.uid} name={s.username || `UID ${s.uid}`} /></td>
            <td className="num hide-sm">{s.uid}</td>
            <td className="num hide-sm">{s.rating ?? '—'}</td>
            <td className="meta">{fmtTime(s.created_at)}</td>
          </tr>)}</tbody>
        </table></div> : <Empty text={q ? '没有匹配的报名用户' : '还没有人报名'} />;
      })()}
    </Modal>}
  </div>;
}
