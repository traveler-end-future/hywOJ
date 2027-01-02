import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Modal, Pager, Empty, Loading, LoadError, StatusTag, UserLink, UserTag, DifficultyTag } from '../components/Common.jsx';
import { ticketKindLabel, ticketStatusInfo, ticketDomainLabel, ticketDomainClass } from '../tickets.js';
import PaintAdminTools from './PaintAdmin.jsx';
import { ShardComposer } from '../components/Shard.jsx';
import { appConfirm, appPrompt } from '../alert.js';
import { parseCaseRangeText } from '../caseRanges.js';
import { ARTICLE_CAT_LABEL, ARTICLE_CATS, AUDIT_LABELS } from '../articleMeta.js';
import { fmtTime, fmtDateTime as _fmtDateTime } from '../time.js';

const TABS = [
  ['overview', '概览'], ['problems', '题目管理'], ['lists', '题单管理'], ['contests', '比赛管理'],
  ['tickets', '工单管理'], ['users', '用户管理'], ['owner', '内容归属'], ['ip', '登录 IP'], ['submissions', '提交与重测'],
  ['discuss', '讨论管理'], ['audits', '题解审核'], ['sandbox', '评测与沙箱'], ['security', '安全'],
  ['snapshots', '数据快照'], ['update', '更新服务'], ['paint', '冬日绘版'], ['links', '友情链接'],
  ['docs', '文档管理'], ['site', '站点文案'], ['sensitive', '敏感词过滤'], ['settings', '站点设置'],
];

// 管理列表的「查看域」筛选选项：全部 / 公开 / 仅链接 / 隐藏。
const DOMAIN_OPTIONS = [['', '全部可见性'], ['public', '公开'], ['link', '仅链接'], ['private', '隐藏'], ['contest', '比赛赛题']];

// ISO 时间（快照文件 mtime 等）转本地可读格式：YY-MM-DD HH:mm:ss。
const fmtDateTime = _fmtDateTime;
const OWNER_DOMAIN_KINDS = ['problem', 'contest', 'article', 'problem_list', 'ticket'];

// 每个管理项需要的权限（空数组 = 任意管理成员可看；superadmin = 仅超管）。
// 左侧选项卡按当前账号实际权限动态显示，直接打开未授权的 ?tab= 也会被重定向/拦截。
const TAB_PERMS = {
  overview: [],
  problems: ['problem'],
  lists: ['problem'],
  contests: ['contest'],
  tickets: ['ticket'],
  users: ['ticket'],
  owner: ['superadmin'],
  ip: ['ticket'],
  submissions: ['submit', 'rejudge'],
  discuss: ['discuss'],
  audits: ['solution'],
  sandbox: ['rejudge'],
  security: ['ticket'],
  snapshots: ['backup'],
  update: ['backup'],
  paint: ['paint'],
  links: ['ticket'],
  docs: ['docs'],
  site: ['problem'],
  sensitive: [],
  settings: ['superadmin'],
};

function canUseTab(me, key) {
  if (!me) return false;
  const need = TAB_PERMS[key];
  if (!need) return false;
  if (me.level === 'super') return true;
  if (!need.length) return ['admin', 'senior', 'super'].includes(me.level);
  return need.some(p => p !== 'superadmin' && !!me.perms?.[p]);
}

// Page size is fixed by the server for all paged lists.
const PAGE_SIZE = 20;


export default function Admin() {
  const { me, toast, setSite } = useApp();
  // Keep the active tab in ?tab= so a refresh or shared link restores it.
  const [sp, setSp] = useSearchParams();
  // 旧链接 ?tab=cap 已并入「安全」，旧「陶片放逐」「权限分配」管理项已移除
  const rawTab = sp.get('tab');
  const initTab = rawTab === 'cap' ? 'security' : rawTab === 'judgement' || rawTab === 'perms' ? 'users' : (rawTab || 'overview');
  const [tab, setTabState] = useState(initTab);
  const setTab = k => { setTabState(k); setSp(k === 'overview' ? {} : { tab: k }, { replace: true }); };
  useEffect(() => {
    if (rawTab === 'cap') setSp({ tab: 'security' }, { replace: true });
    else if (rawTab === 'judgement' || rawTab === 'perms') setSp({ tab: 'users' }, { replace: true });
  }, []);
  const [loaded, setLoaded] = useState({});
  // Per-tab load failures (e.g. 403) must surface as an error state; leaving
  // loaded[t] false forever would keep the spinner up for denied tabs.
  const [loadErrors, setLoadErrors] = useState({});
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState({ users: [], total: 0 });
  const [guzhiRecalc, setGuzhiRecalc] = useState(null);
  const [guzhiBusy, setGuzhiBusy] = useState(false);
  const [uq, setUq] = useState({ q: '', page: 1 });
  const [subs, setSubs] = useState({ submissions: [], total: 0 });
  const [discuss, setDiscuss] = useState({ posts: [], total: 0 });
  const [sq, setSq] = useState({ page: 1 });
  const [dq, setDq] = useState({ page: 1 });
  const [selected, setSelected] = useState([]);
  const [subRange, setSubRange] = useState('');
  const [subBatchBusy, setSubBatchBusy] = useState(false);
  const [audits, setAudits] = useState([]);
  const [artQuery, setArtQuery] = useState({ q: '', category: '', audit_status: '', domain: '', page: 1 });
  const [artList, setArtList] = useState({ articles: [], total: 0, page: 1, size: 30 });
  const [tkSel, setTkSel] = useState([]);
  const [discSel, setDiscSel] = useState([]);
  const [artSel, setArtSel] = useState([]);
  const [probs, setProbs] = useState({ problems: [], total: 0 });
  const [quotes, setQuotes] = useState([]);
  const [allLists, setAllLists] = useState([]);
  const [listDomain, setListDomain] = useState('');
  const [ctList, setCtList] = useState({ contests: [], total: 0 });
  const [contestDomain, setContestDomain] = useState('');
  const [tkList, setTkList] = useState({ tickets: [], total: 0 });
  const [tkStatus, setTkStatus] = useState('');
  const [tkDomain, setTkDomain] = useState('');
  const [tkPage, setTkPage] = useState(1);
  const [ipBans, setIpBans] = useState([]);
  const [ipStats, setIpStats] = useState({ rows: [], bans: [] });
  const [uidBans, setUidBans] = useState([]);
  const [ipForm, setIpForm] = useState({ ip: '', reason: '' });
  const [rateLimits, setRateLimits] = useState([]);
  const [rateDefault, setRateDefault] = useState(20);
  const [rateForm, setRateForm] = useState({ ip: '', limit: '', note: '' });
  const [uidBanForm, setUidBanForm] = useState({ start_uid: '', end_uid: '', reason: '' });
  const [quoteForm, setQuoteForm] = useState({ text: '', author: '', kind: 'saying' });
  const [ownerData, setOwnerData] = useState({ kinds: [], items: [], total: 0, page: 1, size: 20, label: '' });
  const [ownerQuery, setOwnerQuery] = useState({ kind: 'problem', q: '', page: 1, domain: '' });
  const [ownerTarget, setOwnerTarget] = useState('');
  const [pq, setPq] = useState({ q: '', page: 1, size: 20, domain: '', difficulty: '' });
  const [sandbox, setSandbox] = useState(null);
  const [judgePaused, setJudgePaused] = useState({ global: false, problems: [], contests: [] });
  const [pauseForm, setPauseForm] = useState({ scope: 'problem', target: '', on: '1' });
  const [judgeNodes, setJudgeNodes] = useState([]);
  const [judgeLocal, setJudgeLocal] = useState(null);
  const [judgeQ, setJudgeQ] = useState(null);
  const [queueBusy, setQueueBusy] = useState(0);
  const [nodeForm, setNodeForm] = useState({ id: 0, name: '', url: '', token: '', priority: 0, max_concurrent: 0, enabled: true });
  const [capInfo, setCapInfo] = useState(null);
  const [capForm, setCapForm] = useState({ endpoint: '', site_key: '', secret: '' });
  const [capCheck, setCapCheck] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [snapSel, setSnapSel] = useState([]);
  const [settings, setSettings] = useState({});
  const [mgCfg, setMgCfg] = useState({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uidsText: '', whitelist: [] });
  const [mgBusy, setMgBusy] = useState(false);
  const [sensitiveWords, setSensitiveWords] = useState([]);
  const [sensitiveInput, setSensitiveInput] = useState('');
  const [permDefs, setPermDefs] = useState([]);
  const [permUser, setPermUser] = useState(null);
  const [permInfo, setPermInfo] = useState(null);
  const [permOrigMask, setPermOrigMask] = useState(0);
  const [permReason, setPermReason] = useState('');
  const [shardComposer, setShardComposer] = useState(null);
  const [job, setJob] = useState(null);
  const [rejudgeForm, setRejudgeForm] = useState({ kind: 'all', target: '', status_filter: '', o2: false });
  const [subO2, setSubO2] = useState(false);
  const [bulk, setBulk] = useState({ action: 'ban', spec: '', reason: '', confirm: '' });
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateForm, setUpdateForm] = useState({ repo: '', password: '' });
  const [shiftPw, setShiftPw] = useState('');
  const [shiftOptions, setShiftOptions] = useState([]);
  const [shiftSel, setShiftSel] = useState([]);
  const [shiftMsg, setShiftMsg] = useState('');
  const [importFile, setImportFile] = useState(null);
  const [importPw, setImportPw] = useState('');
  const [serverSnap, setServerSnap] = useState('');
  const [paintKeys, setPaintKeys] = useState([]);
  const [paintUid, setPaintUid] = useState('');
  const [paintStatus, setPaintStatus] = useState(null);
  const [links, setLinks] = useState([]);
  const [linkForm, setLinkForm] = useState(null);
  const [docsContent, setDocsContent] = useState(null);
  const [annForm, setAnnForm] = useState(null);

  const isAdmin = me && ['admin', 'senior', 'super'].includes(me.level);
  const visibleTabs = TABS.filter(([k]) => canUseTab(me, k));
  // 当前 ?tab= 没有权限时自动切到第一个可用的管理项，避免打开未授权的面板。
  useEffect(() => {
    if (!isAdmin || !visibleTabs.length) return;
    if (!canUseTab(me, tab)) {
      const first = visibleTabs[0][0];
      setTabState(first);
      setSp(first === 'overview' ? {} : { tab: first }, { replace: true });
    }
  }, [isAdmin, me, tab]);
  useEffect(() => { if (isAdmin && canUseTab(me, tab)) loadTab(tab); }, [tab, isAdmin, me]);
  // 评测/重测队列自动刷新（沙箱页与提交与重测页可见）。
  useEffect(() => {
    if (!isAdmin || !canUseTab(me, tab) || (tab !== 'sandbox' && tab !== 'submissions') || !(me?.level === 'super' || me?.perms?.rejudge)) return undefined;
    let stopped = false; let timer = null;
    const tick = async () => {
      try { const q = await get('/admin/judge/status'); if (!stopped) setJudgeQ(q); } catch { /* 无重测权限时忽略 */ }
      if (!stopped) timer = setTimeout(tick, 3000);
    };
    tick();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [tab, isAdmin, me]);
  useEffect(() => { if (isAdmin) get('/me/permissions').then(d => setPermDefs(d.permissions)).catch(() => {}); }, [isAdmin]);

  async function loadTab(t) {
    if (!canUseTab(me, t)) return;
    setLoadErrors(prev => { if (!prev[t]) return prev; const next = { ...prev }; delete next[t]; return next; });
    try {
      if (t === 'overview') setOverview(await get('/admin/overview'));
      if (t === 'users') {
        setUsers(await get(`/admin/users?q=${encodeURIComponent(uq.q)}&page=${uq.page}`));
        try { setGuzhiRecalc(await get('/admin/guzhi-recalc')); } catch { /* ignore */ }
      }
      if (t === 'owner') setOwnerData(await get(`/admin/ownership?kind=${encodeURIComponent(ownerQuery.kind)}&q=${encodeURIComponent(ownerQuery.q)}&page=${ownerQuery.page}&size=20${ownerQuery.domain ? `&domain=${encodeURIComponent(ownerQuery.domain)}` : ''}`));
      if (t === 'submissions') { setSubs(await get(`/submissions?page=${sq.page}&vp=all`)); setJob(null); }
      if (t === 'discuss') { setDiscSel([]); setDiscuss(await get(`/discussions?page=${dq.page}`)); }
      if (t === 'audits') {
        const r = await get(`/admin/audits${artQuery.domain ? `?domain=${encodeURIComponent(artQuery.domain)}` : ''}`);
        setAudits(r.articles || []);
        setArtSel([]);
        await loadArticles();
      }
      if (t === 'sandbox') {
        setSandbox(await get('/admin/sandbox'));
        const jn = await get('/admin/judge-nodes');
        setJudgeNodes(jn.nodes || []);
        setJudgeLocal(jn.local || null);
        try { setJudgePaused(await get('/admin/judge/paused')); } catch { /* ignore */ }
        try { setJudgeQ(await get('/admin/judge/status')); } catch { /* ignore */ }
      }
      if (t === 'snapshots') {
        const list = (await get('/admin/snapshots')).snapshots || [];
        setSnapshots(list);
        setSnapSel(prev => prev.filter(n => list.some(s => s.name === n)));
      }
      if (t === 'update') setUpdateInfo(await get('/admin/update-info'));
      if (t === 'paint') {
        setPaintKeys((await get('/admin/paint/keys')).keys || []);
        setPaintStatus(await get('/admin/paint/status'));
      }
      if (t === 'problems') await loadProblems();
      if (t === 'lists') setAllLists((await get(`/admin/problem-lists${listDomain ? `?domain=${encodeURIComponent(listDomain)}` : ''}`)).lists || []);
      if (t === 'contests') setCtList(await get(`/contests?page=1&size=100${contestDomain ? `&domain=${encodeURIComponent(contestDomain)}` : ''}`));
      if (t === 'tickets') await loadTickets();
      if (t === 'sensitive') setSensitiveWords((await get('/admin/sensitive-words')).words || []);
      if (t === 'security') {
        const [banRes, uidBanRes, rateRes] = await Promise.all([
          get('/admin/ip-bans'), get('/admin/uid-bans'), get('/admin/rate-limits'),
        ]);
        setIpBans(banRes.bans || []);
        setUidBans(uidBanRes.bans || []);
        setRateLimits(rateRes.limits || []);
        setRateDefault(Number.isFinite(Number(rateRes.default_limit)) ? Number(rateRes.default_limit) : 20);
        if (me?.level === 'super') {
          try {
            const c = await get('/admin/cap');
            setCapInfo(c);
            setCapForm({ endpoint: c.endpoint || '', site_key: c.site_key || '', secret: '' });
          } catch (e) { /* 人机验证面板读取失败不阻塞安全页其余内容 */ }
        }
      }
      if (t === 'ip') setIpStats(await get('/admin/ip-stats'));
      if (t === 'site') setQuotes((await get('/quotes')).quotes || []);
      if (t === 'links') setLinks((await get('/admin/links')).links || []);
      if (t === 'docs') setDocsContent(await get('/admin/docs-content'));
      if (t === 'settings') {
        setSettings((await get('/admin/settings')).settings || {});
        try {
          const mg = await get('/admin/maint-group');
          const c = mg.config || {};
          setMgCfg({
            enabled: !!c.enabled, allow_super: !!c.allow_super, allow_senior: !!c.allow_senior, allow_admin: !!c.allow_admin,
            uidsText: (c.uids || []).join(', '), whitelist: mg.whitelist || [],
          });
        } catch (e) { /* 维护群配置读取失败不阻塞站点设置其余内容 */ }
        const opts = (await get('/admin/shift-options')).options || [];
        setShiftOptions(opts);
        setShiftSel(prev => {
          const valid = prev.filter(k => opts.some(o => o.key === k));
          return valid.length ? valid : opts.map(o => o.key);
        });
      }
      setLoaded(prev => ({ ...prev, [t]: true }));
    } catch (e) {
      setLoadErrors(prev => ({ ...prev, [t]: e }));
      toast(e.message, 'error');
    }
  }

  // 工单管理列表：状态 / 查看域 / 页码均显式传入，避免 setTimeout 里读到旧状态。
  async function saveMaintGroupSettings() {
    if (mgBusy) return;
    setMgBusy(true);
    try {
      const r = await put('/admin/maint-group', {
        enabled: mgCfg.enabled, allow_super: mgCfg.allow_super, allow_senior: mgCfg.allow_senior,
        allow_admin: mgCfg.allow_admin, uids: mgCfg.uidsText,
      });
      const c = r.config || {};
      setMgCfg({
        enabled: !!c.enabled, allow_super: !!c.allow_super, allow_senior: !!c.allow_senior, allow_admin: !!c.allow_admin,
        uidsText: (c.uids || []).join(', '), whitelist: r.whitelist || [],
      });
      toast('维护群设置已保存', 'success');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setMgBusy(false);
    }
  }

  async function loadTickets(patch = {}) {
    const next = { status: tkStatus, domain: tkDomain, page: tkPage, ...patch };
    setTkStatus(next.status); setTkDomain(next.domain); setTkPage(next.page);
    const p = new URLSearchParams({ status: next.status || '', page: String(next.page), size: '30' });
    if (next.domain) p.set('domain', next.domain);
    try {
      setTkSel([]);
      setTkList(await get(`/tickets?${p}`));
    } catch (e) { toast(e.message, 'error'); }
  }

  async function loadOwner(patch = {}) {
    const next = { ...ownerQuery, ...patch };
    setOwnerQuery(next);
    setLoadErrors(prev => { if (!prev.owner) return prev; const n = { ...prev }; delete n.owner; return n; });
    try {
      const p = new URLSearchParams({ kind: next.kind, q: next.q, page: String(next.page), size: '20' });
      if (next.domain) p.set('domain', next.domain);
      setOwnerData(await get(`/admin/ownership?${p}`));
      setLoaded(prev => ({ ...prev, owner: true }));
    } catch (e) {
      toast(e.message, 'error');
      setLoadErrors(prev => ({ ...prev, owner: e }));
    }
  }

  // 题解审核页的可见性筛选：同时刷新待审列表与全部文章列表。
  async function applyAuditDomain(v) {
    setArtQuery(o => ({ ...o, domain: v, page: 1 }));
    try {
      const r = await get(`/admin/audits${v ? `?domain=${encodeURIComponent(v)}` : ''}`);
      setAudits(r.articles || []);
    } catch (err) { toast(err.message, 'error'); }
    loadArticles({ domain: v, page: 1 });
  }

  // 题解审核页的文章列表：分页与筛选条件显式传入，修改可见性后仍停留在当前筛选条件。
  async function loadArticles(patch = {}) {
    const next = { ...artQuery, ...patch };
    setArtQuery(next);
    setLoadErrors(prev => { if (!prev.articles) return prev; const n = { ...prev }; delete n.articles; return n; });
    try {
      const p = new URLSearchParams({ page: String(next.page || 1), size: '30' });
      if (next.q) p.set('q', next.q);
      if (next.category) p.set('category', next.category);
      if (next.audit_status) p.set('audit_status', next.audit_status);
      if (next.domain) p.set('domain', next.domain);
      setArtList(await get(`/admin/articles?${p}`));
    } catch (e) {
      toast(e.message, 'error');
      setLoadErrors(prev => ({ ...prev, articles: e }));
    }
  }

  // 题目管理列表：分页/筛选都直接把新条件传进来，不依赖 setTimeout 里的旧状态。
  async function loadProblems(patch = {}) {
    const next = { ...pq, ...patch };
    setPq(next);
    const p = new URLSearchParams({ scope: 'all', page: next.page, size: next.size, q: next.q });
    if (next.domain) p.set('domain', next.domain);
    if (next.difficulty) p.set('difficulty', next.difficulty);
    try { setProbs(await get(`/problems?${p}`)); } catch (e) { toast(e.message, 'error'); }
  }

  function resetNodeForm() {
    setNodeForm({ id: 0, name: '', url: '', token: '', priority: 0, max_concurrent: 0, enabled: true });
  }

  async function saveJudgeNode() {
    try {
      const payload = {
        name: nodeForm.name,
        url: nodeForm.url,
        token: nodeForm.token,
        priority: Number(nodeForm.priority) || 0,
        max_concurrent: Number(nodeForm.max_concurrent) || 0,
        enabled: !!nodeForm.enabled,
      };
      if (nodeForm.id) await put(`/admin/judge-nodes/${nodeForm.id}`, payload);
      else await post('/admin/judge-nodes', payload);
      toast(nodeForm.id ? '节点已保存' : '节点已添加', 'success');
      resetNodeForm();
      loadTab('sandbox');
    } catch (e) { toast(e.message, 'error'); }
  }

  async function probeJudgeNode(id) {
    try {
      const r = await post('/admin/judge-nodes/probe', id ? { id } : {});
      setJudgeNodes(r.nodes || []);
      const failed = (r.results || []).filter(x => !x.ok);
      if (failed.length) toast(`检测完成：${failed.length} 个节点异常（${failed[0].name || failed[0].url}：${failed[0].error || '未知错误'}）`, 'error');
      else toast(r.results?.length ? '节点检测正常' : '还没有配置远程节点', 'success');
    } catch (e) { toast(e.message, 'error'); }
  }

  function nodeStatus(n) {
    if (!n.last_check_at) return { text: '未检测', cls: 'grey' };
    if (n.last_error) return { text: '异常', cls: 'red' };
    return { text: '健康', cls: 'green' };
  }

  async function cancelQueueItem(sid) {
    if (!(await appConfirm(`中止提交 #${sid} 的评测？`, { title: '中止评测', danger: true, confirmText: '中止' }))) return;
    setQueueBusy(sid);
    try {
      await post(`/admin/judge/cancel/${sid}`, {});
      toast(`已中止提交 #${sid}`, 'success');
      try { setJudgeQ(await get('/admin/judge/status')); } catch { /* ignore */ }
    } catch (e) { toast(e.message, 'error'); }
    finally { setQueueBusy(0); }
  }

  function renderJudgeQueue() {
    const q = judgeQ;
    if (!q) return <div className="meta">队列加载中或需要「重测」权限才能查看。</div>;
    const languageName = { cpp14: 'C++14', python3: 'Python 3', plusc: '++C (cqq)' };
    const running = q.running_items || [];
    const queued = q.queue_items || [];
    const jobRow = (j, i, active) => <tr key={`${active ? 'r' : 'q'}${j.sid}-${i}`}>
      <td><Link to={`/submission/${j.sid}`} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>#{j.sid}</Link></td>
      <td><Link to={`/problem/${j.pid}`} target="_blank" rel="noreferrer">P{j.pid}</Link></td>
      <td><UserLink uid={j.uid} name={j.username || `UID ${j.uid}`} /></td>
      <td className="meta">{languageName[j.language] || j.language || '—'}</td>
      <td>{j.rejudge ? <span className="tag orange">{j.full ? '完整重测' : '重测'}</span> : <span className="tag grey">提交</span>}{j.o2 ? <span className="tag orange" style={{ marginLeft: 6 }}>O2</span> : null}</td>
      <td className="meta">{active
        ? (j.started_at ? `${Math.max(0, Math.round((Date.now() - j.started_at) / 1000))} 秒` : '—')
        : (j.enqueued_at ? `${Math.max(0, Math.round((Date.now() - j.enqueued_at) / 1000))} 秒` : '—')}</td>
      <td><button className="btn sm danger" disabled={queueBusy === j.sid} onClick={() => cancelQueueItem(j.sid)}>中止</button></td>
    </tr>;
    return <>
      <div className="meta" style={{ marginBottom: 8 }}>
        正在评测 <b>{q.running ?? 0}</b> / 并发 {q.workers ?? '—'} · 等待 <b>{q.queued ?? 0}</b> · {q.paused ? '评测已暂停' : '评测运行中'}
        {q.remote?.capacity ? ` · 远程并发额度 ${q.remote.capacity}（远程评测中 ${q.remote.active || 0}）` : ''}
      </div>
      {running.length > 0 && <div className="table-wrap" style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>正在评测（{running.length}）</div>
        <table className="tbl">
          <thead><tr><th style={{ width: 84 }}>提交</th><th style={{ width: 80 }}>题目</th><th>用户</th>
            <th style={{ width: 100 }}>语言</th><th style={{ width: 90 }}>类型</th><th style={{ width: 84 }}>已运行</th><th style={{ width: 74 }}>操作</th></tr></thead>
          <tbody>{running.map((j, i) => jobRow(j, i, true))}</tbody>
        </table>
      </div>}
      {queued.length > 0 ? <div className="table-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>等待评测（{q.queued}）</div>
        <table className="tbl">
          <thead><tr><th style={{ width: 84 }}>提交</th><th style={{ width: 80 }}>题目</th><th>用户</th>
            <th style={{ width: 100 }}>语言</th><th style={{ width: 90 }}>类型</th><th style={{ width: 84 }}>已等待</th><th style={{ width: 74 }}>操作</th></tr></thead>
          <tbody>{queued.map((j, i) => jobRow(j, i, false))}</tbody>
        </table>
      </div> : (!running.length && <div className="meta">当前没有等待或正在评测的提交。</div>)}
      {q.queue_items_truncated > 0 && <div className="meta" style={{ marginTop: 6 }}>另有 {q.queue_items_truncated} 条等待评测未显示，可使用「强制停止全部」清空队列。</div>}
    </>;
  }

  function pollJob(kind, id) {
    const path = kind === 'import' ? '/admin/snapshot-jobs' : kind === 'update' ? '/admin/update-job' : kind === 'snapshot' ? '/admin/snapshot-jobs' : '/admin/rejudge-jobs';
    const tick = async () => {
      try {
        const j = await get(`${path}?job=${encodeURIComponent(id)}`);
        setJob(j);
        if (j.state === 'running') setTimeout(tick, 1200); else loadTab(tab);
      } catch (e) { toast(e.message, 'error'); }
    };
    tick();
  }

  async function uploadChunked(file, kind, pid = 0) {
    const begin = await post('/upload/begin', { kind, name: file.name, size: file.size, chunks: Math.ceil(file.size / (4 * 1024 * 1024)) });
    const size = begin.chunk_size || 4 * 1024 * 1024;
    for (let i = 0, pos = 0; pos < file.size; i++, pos += size) {
      await api(`/upload/chunk?token=${begin.token}&index=${i}`, { method: 'POST', body: file.slice(pos, Math.min(pos + size, file.size)) });
    }
    return post('/upload/finish', { token: begin.token, pid, name: file.name });
  }

  if (!isAdmin) return <Card><div className="empty">你没有权限访问管理面板。</div></Card>;

  const call = async (fn, msg) => { try { await fn(); toast(msg || '操作成功', 'success'); loadTab(tab); } catch (e) { toast(e.message, 'error'); } };
  const canBulkTicket = !!(me?.perms?.ticket || me?.level === 'super');
  const canBulkDiscuss = !!(me?.perms?.discuss || me?.level === 'super');
  const canBulkArticle = !!(me?.perms?.solution || me?.level === 'super');
  async function bulkDelete(kind, ids, reload) {
    if (!ids.length) return;
    if (!(await appConfirm(`删除选中的 ${ids.length} 条${kind === 'ticket' ? '工单' : kind === 'discussion' ? '讨论' : '文章'}？该操作不可撤销。`, { title: '批量删除', danger: true, confirmText: '删除' }))) return;
    try {
      const r = await post('/admin/bulk-delete', { kind, ids });
      toast(`已删除 ${r.count || 0} 条`, 'success');
      reload();
    } catch (e) { toast(e.message, 'error'); }
  }

  // 提交与重测：未手动勾选时，用提交编号范围驱动批量操作。
  const subRangeText = subRange.trim();
  let subRangeIds = [];
  let subRangeError = '';
  if (subRangeText) {
    try { subRangeIds = parseCaseRangeText(subRangeText, { limit: 500, unit: '提交' }); }
    catch (e) { subRangeError = e.message; }
  }
  const effectiveSubIds = selected.length ? selected : subRangeIds;
  const subRangeHint = subRangeError
    ? subRangeError
    : subRangeText
      ? `将选中 ${subRangeIds.length} 个提交编号`
      : selected.length
        ? `已勾选 ${selected.length} 个提交`
        : '可键入提交编号或范围，如 100-120, 135（单次最多 500 个）；也可直接勾选列表';

  const tabAllowed = canUseTab(me, tab);
  const canRejudge = !!(me?.level === 'super' || me?.perms?.rejudge);
  const canSubmitDelete = !!(me?.level === 'super' || me?.perms?.submit);
  return <div className="admin-layout">
    <Card className="admin-tabs" tight>
      {visibleTabs.map(([k, label]) => <button key={k} className={`btn ${tab === k ? 'primary' : 'ghost'}`} style={{ width: '100%', marginBottom: 5, textAlign: 'left' }} onClick={() => setTab(k)}>{label}</button>)}
    </Card>

    <div className="admin-content">
      {!tabAllowed ? <Card><div className="empty">没有权限访问该管理项。</div></Card> : loadErrors[tab] ? <Card><LoadError error={loadErrors[tab]} onRetry={() => loadTab(tab)} /></Card> : <>
      {tab === 'overview' && <Card title="站点概览">
        {overview ? <div className="grid cols-4">
          {[['用户', overview.users], ['题目', overview.problems], ['提交', overview.submissions], ['比赛', overview.contests],
            ['讨论帖', overview.discussions], ['待处理工单', overview.tickets], ['待审题解', overview.pending_articles]].map(([k, v]) => (
            <div key={k} className="stat-box"><b>{v}</b><span>{k}</span></div>
          ))}
        </div> : <Loading />}
        <div className="divider" />
        <div className="meta">当前身份：{{ super: '超级管理员', senior: '高级管理', admin: '管理员', user: '普通用户' }[me?.level]}</div>
      </Card>}

      {tab === 'problems' && <Card title="题目管理"
        extra={<div className="row wrap">
          <input className="input" style={{ width: 200 }} placeholder="搜索标题 / 编号" value={pq.q}
            onChange={e => setPq(o => ({ ...o, q: e.target.value, page: 1 }))}
            onKeyDown={e => e.key === 'Enter' && loadTab('problems')} />
          <select className="select" style={{ width: 120 }} value={pq.domain}
            onChange={e => loadProblems({ domain: e.target.value, page: 1 })}>
            <option value="">全部可见性</option><option value="public">公开</option>
            <option value="link">仅链接</option><option value="private">隐藏</option>
          </select>
          {(me?.level === 'super' || me?.perms?.problem) && <Link className="btn sm primary" to="/create_problem" target="_blank" rel="noreferrer">+ 创建题目</Link>}
          <Link className="btn sm" to="/tags" target="_blank" rel="noreferrer">标签管理</Link>
          <button className="btn sm" onClick={() => loadTab('problems')}>刷新</button>
        </div>}>
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th style={{ width: 64 }}>编号</th><th>标题</th><th style={{ width: 130 }}>难度</th>
            <th>出题人</th><th style={{ width: 84 }}>可见性</th><th>操作</th></tr></thead>
          <tbody>{probs.problems?.map(p => <tr key={p.id}>
            <td className="num meta">P{p.id}</td>
            <td><Link to={`/problem/${p.id}`} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{p.title}</Link></td>
            <td><DifficultyTag value={p.difficulty} /></td>
            <td className="meta">{p.owner_name || `UID ${p.owner_uid}`}</td>
            <td><span className={`tag ${p.domain === 'public' ? 'green' : p.domain === 'link' ? 'orange' : p.domain === 'contest' ? 'blue' : 'grey'}`}>
              {p.domain === 'public' ? '公开' : p.domain === 'link' ? '仅链接' : p.domain === 'contest' ? '比赛赛题' : '隐藏'}</span></td>
            <td><div className="row wrap">
              <a className="btn sm" href={`/problem/${p.id}/edit`} target="_blank" rel="noreferrer">编辑</a>
              <a className="btn sm" href={`/problem/${p.id}/cases`} target="_blank" rel="noreferrer">数据</a>
              <select className="select" style={{ width: 110, padding: '4px 6px' }} value={p.domain}
                onChange={e => call(() => put(`/problems/${p.id}`, { domain: e.target.value }), '可见性已更新')}>
                <option value="public">公开</option><option value="link">仅链接</option><option value="private">隐藏</option>
                {p.domain === 'contest' && <option value="contest" disabled>比赛赛题</option>}
              </select>
              <button className={`btn sm ${p.locked ? 'success' : 'warning'}`} onClick={() => call(() => post(`/problems/${p.id}/lock`, { locked: !p.locked }), p.locked ? '已解锁' : '已加锁')}>
                {p.locked ? '解锁' : '加锁'}</button>
              <button className="btn sm danger" onClick={async () => {
                if (!(await appConfirm(`删除题目 P${p.id}「${p.title}」？题面与测试数据都会删除。`, { title: '删除题目', danger: true, confirmText: '删除' }))) return;
                call(() => del(`/problems/${p.id}`), '已删除');
              }}>删除</button>
            </div></td>
          </tr>)}</tbody>
        </table></div>
        {!probs.problems?.length && <div className="empty">没有题目</div>}
        <Pager page={pq.page} size={pq.size} total={probs.total}
          onChange={page => loadProblems({ page })} />
      </Card>}

      {tab === 'lists' && <Card title="题单管理" extra={<div className="row wrap" style={{ gap: 6 }}>
        <select className="select" style={{ width: 120 }} value={listDomain} onChange={async e => {
          const v = e.target.value; setListDomain(v);
          try { setAllLists((await get(`/admin/problem-lists${v ? `?domain=${encodeURIComponent(v)}` : ''}`)).lists || []); }
          catch (err) { toast(err.message, 'error'); }
        }}>
          {DOMAIN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <Link className="btn sm" to="/lists" target="_blank" rel="noreferrer">题单广场</Link>
        <button className="btn sm primary" onClick={() => window.open('/lists', '_blank')}>新建题单</button>
        <button className="btn sm" onClick={() => loadTab('lists')}>刷新</button>
      </div>}>
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th style={{ width: 64 }}>编号</th><th>题单</th><th style={{ width: 130 }}>主人</th>
            <th style={{ width: 70 }}>题数</th><th style={{ width: 84 }}>可见性</th><th style={{ width: 160 }}>更新时间</th><th style={{ width: 140 }}>操作</th></tr></thead>
          <tbody>{allLists.map(l => <tr key={l.id}>
            <td className="num meta">L{l.id}</td>
            <td><Link to={`/list/${l.id}`} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{l.title || '无标题题单'}</Link></td>
            <td className="meta"><UserLink uid={l.owner_uid} name={l.owner_name} /></td>
            <td className="num">{l.count || 0}</td>
            <td><span className={`tag ${l.domain === 'public' ? 'green' : 'grey'}`}>{l.domain === 'public' ? '公开' : '私有'}</span></td>
            <td className="meta">{fmtTime(l.updated_at || l.created_at)}</td>
            <td><div className="row wrap">
              <a className="btn sm" href={`/list/${l.id}`} target="_blank" rel="noreferrer">打开</a>
              <button className="btn sm danger" onClick={async () => {
                if (!(await appConfirm(`删除题单「${l.title}」？题单里的题目不会被删除。`, { title: '删除题单', danger: true, confirmText: '删除' }))) return;
                call(() => del(`/problem-lists/${l.id}`), '题单已删除');
              }}>删除</button>
            </div></td>
          </tr>)}</tbody>
        </table></div>
        {!allLists.length && <div className="empty">还没有题单</div>}
      </Card>}

      {tab === 'contests' && <Card title="比赛管理" extra={<div className="row wrap" style={{ gap: 6 }}>
        <select className="select" style={{ width: 120 }} value={contestDomain} onChange={async e => {
          const v = e.target.value; setContestDomain(v);
          try { setCtList(await get(`/contests?page=1&size=100${v ? `&domain=${encodeURIComponent(v)}` : ''}`)); }
          catch (err) { toast(err.message, 'error'); }
        }}>
          {DOMAIN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <Link className="btn sm" to="/contests" target="_blank" rel="noreferrer">新建 / 编辑比赛</Link>
        <button className="btn sm" onClick={async () => {
          try { const r = await post('/admin/settle-ratings', {}); toast(`已结算 ${r.settled || 0} 场`, 'success'); loadTab('contests'); }
          catch (e) { toast(e.message, 'error'); }
        }}>结算未处理的 Rating</button>
        <button className="btn sm" onClick={() => loadTab('contests')}>刷新</button>
      </div>}>
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th style={{ width: 64 }}>编号</th><th>比赛</th><th style={{ width: 90 }}>赛制</th>
            <th style={{ width: 90 }}>状态</th><th style={{ width: 84 }}>可见性</th><th style={{ width: 150 }}>开始</th><th style={{ width: 150 }}>结束</th><th>操作</th></tr></thead>
          <tbody>{ctList.contests?.map(c => <tr key={c.id}>
            <td className="num meta">C{c.id}</td>
            <td><Link to={`/contest/${c.id}`} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{c.title}</Link></td>
            <td className="meta">{c.rule}</td>
            <td><span className={`tag ${c.phase === 'running' ? 'green' : c.phase === 'before' ? 'orange' : 'grey'}`}>
              {c.phase === 'running' ? '进行中' : c.phase === 'before' ? '未开始' : '已结束'}</span></td>
            <td><span className={`tag ${c.domain === 'public' ? 'green' : c.domain === 'link' ? 'orange' : 'grey'}`}>
              {c.domain === 'public' ? '公开' : c.domain === 'link' ? '仅链接' : '隐藏'}</span></td>
            <td className="meta">{fmtTime(c.start_time)}</td>
            <td className="meta">{fmtTime(c.end_time)}</td>
            <td><div className="row wrap">
              <a className="btn sm" href={`/contest/${c.id}`} target="_blank" rel="noreferrer">打开</a>
              <button className="btn sm" onClick={async () => {
                try {
                  const r = await post('/admin/rejudge-jobs', { kind: 'contest', target: String(c.id), status_filter: '', label: 'contest:' + c.id });
                  toast(`已排队 ${r.count} 条`, 'success'); pollJob('rejudge', r.job);
                } catch (e) { toast(e.message, 'error'); }
              }}>重测本场</button>
              <button className="btn sm danger" onClick={async () => {
                if (!(await appConfirm(`删除比赛「${c.title}」？提交与榜单数据会保留但不再展示该比赛。`, { title: '删除比赛', danger: true, confirmText: '删除' }))) return;
                call(() => del(`/contests/${c.id}`), '比赛已删除');
              }}>删除</button>
            </div></td>
          </tr>)}</tbody>
        </table></div>
        {!ctList.contests?.length && <div className="empty">还没有比赛</div>}
      </Card>}

      {tab === 'tickets' && <Card title="工单管理" extra={<div className="row wrap">
        {canBulkTicket && tkSel.length > 0 && <button className="btn sm danger" onClick={() => bulkDelete('ticket', tkSel, () => { setTkSel([]); loadTab('tickets'); })}>删除选中（{tkSel.length}）</button>}
        <select className="select" style={{ width: 130 }} value={tkStatus}
          onChange={e => loadTickets({ status: e.target.value, page: 1 })}>
          <option value="">全部状态</option>
          <option value="open">待处理</option><option value="processing">处理中</option>
          <option value="done">已完成</option><option value="rejected">已驳回</option><option value="closed">已关闭</option>
        </select>
        <select className="select" style={{ width: 120 }} value={tkDomain}
          title="查看域：审核类、权限变更等敏感工单为私有，其余普通工单默认公开"
          onChange={e => loadTickets({ domain: e.target.value, page: 1 })}>
          {DOMAIN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className="btn sm" onClick={() => loadTab('tickets')}>刷新</button>
      </div>}>
        <div className="table-wrap"><table className="tbl">
          <thead><tr>{canBulkTicket && <th style={{ width: 34 }}><input type="checkbox"
            checked={tkList.tickets?.length > 0 && tkList.tickets.every(t => tkSel.includes(t.id))}
            onChange={e => setTkSel(e.target.checked ? (tkList.tickets || []).map(t => t.id) : [])} /></th>}
            <th style={{ width: 64 }}>编号</th><th>标题</th><th style={{ width: 120 }}>类型</th>
            <th style={{ width: 84 }}>可见性</th>
            <th style={{ width: 90 }}>状态</th><th style={{ width: 130 }}>提交者</th><th style={{ width: 160 }}>时间</th><th style={{ width: 80 }}>操作</th></tr></thead>
          <tbody>{tkList.tickets?.map(t => <tr key={t.id}>
            {canBulkTicket && <td><input type="checkbox" checked={tkSel.includes(t.id)}
              onChange={e => setTkSel(prev => e.target.checked ? [...new Set([...prev, t.id])] : prev.filter(x => x !== t.id))} /></td>}
            <td className="num meta">#{t.id}</td>
            <td><Link to={`/ticket/${t.id}`} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{t.title}</Link></td>
            <td className="meta">{ticketKindLabel(t.kind)}</td>
            <td><span className={`tag ${ticketDomainClass(t.domain)}`}>{ticketDomainLabel(t.domain)}</span></td>
            <td><span className={`tag ${ticketStatusInfo(t.status).cls}`}>{ticketStatusInfo(t.status).label}</span></td>
            <td className="meta"><UserLink uid={t.uid} name={t.username} /></td>
            <td className="meta">{fmtTime(t.created_at)}</td>
            <td><a className="btn sm" href={`/ticket/${t.id}`} target="_blank" rel="noreferrer">处理</a></td>
          </tr>)}</tbody>
        </table></div>
        {!tkList.tickets?.length && <div className="empty">没有工单</div>}
        <Pager page={tkPage} size={30} total={tkList.total} onChange={page => loadTickets({ page })} />
      </Card>}

      {tab === 'owner' && <Card title="内容归属" extra={<button className="btn sm" onClick={() => loadOwner()}>刷新</button>}>
        <p className="meta" style={{ marginTop: 0 }}>仅超级管理员可用：可将任意内容的所属者转给其他用户（目标用户填写 UID 或用户名）。转移后旧所属者将失去该内容的所有权。</p>
        <div className="row wrap" style={{ gap: 10, marginBottom: 14, alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: '0 0 150px', margin: 0 }}><span>内容类型</span>
            <select className="input" value={ownerQuery.kind} onChange={e => loadOwner({ kind: e.target.value, page: 1 })}>
              {(ownerData.kinds || []).map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
            </select></label>
          <label className="field" style={{ flex: 1, minWidth: 180, margin: 0 }}><span>搜索（编号 / 标题 / 内容）</span>
            <input className="input" value={ownerQuery.q} placeholder="留空列出全部"
              onChange={e => setOwnerQuery(o => ({ ...o, q: e.target.value }))}
              onKeyDown={e => { if (e.key === 'Enter') loadOwner({ page: 1 }); }} /></label>
          {OWNER_DOMAIN_KINDS.includes(ownerQuery.kind) && <label className="field" style={{ flex: '0 0 130px', margin: 0 }}><span>查看域</span>
            <select className="input" value={ownerQuery.domain || ''}
              onChange={e => loadOwner({ domain: e.target.value, page: 1 })}>
              {DOMAIN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></label>}
          <button className="btn sm" onClick={() => loadOwner({ page: 1 })}>搜索</button>
          <label className="field" style={{ flex: '0 0 210px', margin: 0 }}><span>目标用户（UID / 用户名）</span>
            <input className="input" value={ownerTarget} placeholder="例如 5 或 rusin"
              onChange={e => setOwnerTarget(e.target.value)} /></label>
        </div>
        {!loaded.owner ? <Loading /> : !ownerData.items?.length ? <Empty text="没有匹配的内容" /> : <>
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th style={{ width: 70 }}>编号</th><th>内容</th><th style={{ width: 200 }}>当前所属者</th><th style={{ width: 90 }}>操作</th></tr></thead>
            <tbody>{ownerData.items.map(it => <tr key={it.id}>
              <td className="num meta">#{it.id}</td>
              <td style={{ overflowWrap: 'anywhere' }}>{it.title}</td>
              <td><UserLink uid={it.owner_uid} name={it.owner_name || `UID ${it.owner_uid}`} plain /> <span className="meta">UID {it.owner_uid}</span></td>
              <td><button className="btn sm danger" disabled={!ownerTarget.trim()} onClick={async () => {
                const target = ownerTarget.trim();
                if (!(await appConfirm(`确定把${ownerData.label || '该内容'} #${it.id} 的所属者从 UID ${it.owner_uid} 转给「${target}」？`, { title: '转移归属', danger: true, confirmText: '确认转移' }))) return;
                try {
                  const r = await post('/admin/ownership/transfer', { kind: ownerQuery.kind, id: it.id, target });
                  toast(`已转给 ${r.owner_name}（UID ${r.owner_uid}）`, 'success');
                  loadOwner();
                } catch (e) { toast(e.message, 'error'); }
              }}>转移</button></td>
            </tr>)}</tbody>
          </table></div>
          <Pager page={ownerQuery.page} size={20} total={ownerData.total || 0} onChange={page => loadOwner({ page })} />
        </>}
      </Card>}

      {tab === 'security' && <>
        <Card title="IP 封禁" extra={<button className="btn sm" onClick={() => loadTab('security')}>刷新</button>}>
          <div className="row wrap" style={{ marginBottom: 10 }}>
            <input className="input" style={{ width: 200 }} placeholder="IP，如 1.2.3.4" value={ipForm.ip}
              onChange={e => setIpForm(f => ({ ...f, ip: e.target.value }))} />
            <input className="input" style={{ width: 260 }} placeholder="原因（可选）" value={ipForm.reason}
              onChange={e => setIpForm(f => ({ ...f, reason: e.target.value }))} />
            <button className="btn primary sm" disabled={!ipForm.ip.trim()} onClick={() => call(async () => {
              await post('/admin/ip-bans', ipForm); setIpForm({ ip: '', reason: '' });
            }, '已封禁该 IP')}>封禁 IP</button>
          </div>
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>IP</th><th>原因</th><th style={{ width: 160 }}>时间</th><th style={{ width: 90 }}>操作</th></tr></thead>
            <tbody>{ipBans.map(b => <tr key={b.ip}>
              <td className="num">{b.ip}</td><td className="meta">{b.reason || '—'}</td><td className="meta">{fmtTime(b.created_at)}</td>
              <td><button className="btn sm" onClick={() => call(() => del(`/admin/ip-bans/${encodeURIComponent(b.ip)}`), '已解封')}>解封</button></td>
            </tr>)}</tbody>
          </table></div>
          {!ipBans.length && <div className="empty">没有 IP 封禁记录</div>}
        </Card>

        <Card title="IP 请求限流" extra={<button className="btn sm" onClick={() => loadTab('security')}>刷新</button>}>
          <p className="meta" style={{ marginTop: 0 }}>
            全站每个 IP 每分钟最多请求 <b>{rateDefault}</b> 次（GET / POST 等所有类型合并计数）。
            静态资源、人机验证、冬日绘板、上传分片，以及提交评测进度与比赛页自动刷新等实时接口除外；已登录管理员不受限流约束。
            可在下方为指定 IP 单独设置上限，例如学校机房等共享同一出口 IP 的场景；上限填 <b>0</b> 表示该 IP 不限制。
          </p>
          <div className="row wrap" style={{ marginBottom: 10 }}>
            <input className="input" style={{ width: 200 }} placeholder="IP，如 1.2.3.4" value={rateForm.ip}
              onChange={e => setRateForm(f => ({ ...f, ip: e.target.value }))} />
            <input className="input" style={{ width: 190 }} placeholder="每分钟上限（0=无限制）" value={rateForm.limit}
              onChange={e => setRateForm(f => ({ ...f, limit: e.target.value }))} />
            <input className="input" style={{ width: 240 }} placeholder="备注（可选，如 学校机房）" value={rateForm.note}
              onChange={e => setRateForm(f => ({ ...f, note: e.target.value }))} />
            <button className="btn primary sm" disabled={!rateForm.ip.trim() || String(rateForm.limit).trim() === ''} onClick={() => call(async () => {
              if (!/^\d+$/.test(String(rateForm.limit).trim())) throw new Error('每分钟上限必须为 0 ~ 1000000 的整数（0 表示无限制）');
              await put('/admin/rate-limits', rateForm); setRateForm({ ip: '', limit: '', note: '' });
            }, '已保存该 IP 的限流上限')}>保存</button>
          </div>
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>IP</th><th style={{ width: 150 }}>每分钟上限</th><th>备注</th><th style={{ width: 160 }}>更新时间</th><th style={{ width: 90 }}>操作</th></tr></thead>
            <tbody>{rateLimits.map(r => <tr key={r.ip}>
              <td className="num">{r.ip}</td>
              <td>{Number(r.limit_per_min) === 0 ? <span className="tag green">无限制</span> : <b>{r.limit_per_min} 次 / 分钟</b>}</td>
              <td className="meta">{r.note || '—'}</td>
              <td className="meta">{fmtTime(r.updated_at)}</td>
              <td><button className="btn sm" onClick={() => call(() => del(`/admin/rate-limits/${encodeURIComponent(r.ip)}`), '已移除该 IP 的自定义上限')}>移除</button></td>
            </tr>)}</tbody>
          </table></div>
          {!rateLimits.length && <div className="empty">暂未指定 IP，所有 IP 均按默认的 {rateDefault} 次/分钟限制</div>}
        </Card>

        <Card title="UID 封禁">
          <div className="row wrap" style={{ marginBottom: 10 }}>
            <input className="input" style={{ width: 120 }} placeholder="起始 UID" value={uidBanForm.start_uid}
              onChange={e => setUidBanForm(f => ({ ...f, start_uid: e.target.value }))} />
            <input className="input" style={{ width: 120 }} placeholder="结束 UID（留空=单个）" value={uidBanForm.end_uid}
              onChange={e => setUidBanForm(f => ({ ...f, end_uid: e.target.value }))} />
            <input className="input" style={{ width: 260 }} placeholder="原因（必填，会公示在陶片上）" value={uidBanForm.reason}
              onChange={e => setUidBanForm(f => ({ ...f, reason: e.target.value }))} />
            <button className="btn primary sm" disabled={!uidBanForm.start_uid.trim() || !uidBanForm.reason.trim()} onClick={() => {
              if (!uidBanForm.reason.trim()) return toast('必须填写封禁原因，原因会公示在陶片上', 'error');
              call(async () => {
                await post('/admin/uid-bans', uidBanForm); setUidBanForm({ start_uid: '', end_uid: '', reason: '' });
              }, '已封禁该 UID 段');
            }}>封禁 UID</button>
          </div>
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th style={{ width: 160 }}>范围</th><th>原因</th><th style={{ width: 160 }}>时间</th><th style={{ width: 90 }}>操作</th></tr></thead>
            <tbody>{uidBans.map(b => <tr key={b.id}>
              <td className="num">{b.start_uid === b.end_uid ? b.start_uid : `${b.start_uid} – ${b.end_uid}`}</td>
              <td className="meta">{b.reason || '—'}</td><td className="meta">{fmtTime(b.created_at)}</td>
              <td><button className="btn sm" onClick={() => call(() => del(`/admin/uid-bans/${b.id}`), '已解除')}>解除</button></td>
            </tr>)}</tbody>
          </table></div>
          {!uidBans.length && <div className="empty">没有 UID 封禁记录</div>}
        </Card>

        {me?.level === 'super' && <Card title="Cap 人机验证" extra={<button className="btn sm" onClick={() => loadTab('security')}>刷新状态</button>}>
          <p className="meta" style={{ marginTop: 0 }}>
            开启后所有访客访问站点前先完成 Cap 无感 PoW 验证，通过后获得 20 分钟通行证，每 20 分钟后站内跳转或刷新页面会再次进行同样的浏览器检查；登录/注册/题目/上传导入等写操作需点击 Cap（10 分钟通行证）。发布讨论/回复/工单/专栏/题单等内容每次都要单独点击一次 Cap。已登录管理员免无感门，Cap 服务不可用时自动放行。
            widget 与 wasm 由本站自托管，challenge / redeem 由后端同源转发，Cap 端口无需对公网开放。
          </p>
          {capInfo ? <>
            <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
              <span className={'tag ' + (capInfo.enabled ? 'green' : 'grey')}>{capInfo.enabled ? '已开启' : '已关闭'}</span>
              <span className={'tag ' + (capInfo.configured ? 'green' : 'orange')}>{capInfo.configured ? '配置完整' : '配置不完整'}</span>
              <span className={'tag ' + (capInfo.probe?.ok ? 'green' : 'red')}>
                {capInfo.probe?.ok ? 'Cap 服务正常' : 'Cap 服务异常'}
              </span>
              <span className="meta">{capInfo.probe?.detail || ''}</span>
            </div>
            <div className="meta" style={{ marginBottom: 12 }}>
              通行证有效期 {capInfo.pass_minutes || 20} 分钟 · 发布验证每次点击 · Secret {capInfo.secret_set ? '已设置' : '未设置'}
            </div>
          </> : <Loading />}
          <div className="form-row" style={{ alignItems: 'flex-end' }}>
            <label className="field" style={{ flex: 2, margin: 0 }}><span>Cap 服务地址（仅限本机）</span>
              <input className="input" value={capForm.endpoint} placeholder="http://127.0.0.1:3000"
                onChange={e => setCapForm(f => ({ ...f, endpoint: e.target.value }))} /></label>
            <label className="field" style={{ flex: 1, margin: 0 }}><span>站点密钥 Site Key</span>
              <input className="input" value={capForm.site_key} placeholder="例如 a4fe723ab3"
                onChange={e => setCapForm(f => ({ ...f, site_key: e.target.value }))} /></label>
            <label className="field" style={{ flex: 1.5, margin: 0 }}><span>Secret Key</span>
              <input className="input" type="password" autoComplete="new-password" value={capForm.secret}
                placeholder={capInfo?.secret_set ? '已保存，留空则不修改' : 'sk-...'}
                onChange={e => setCapForm(f => ({ ...f, secret: e.target.value }))} /></label>
          </div>
          <div className="row wrap" style={{ gap: 8, marginTop: 14 }}>
            <button className="btn" onClick={async () => {
              try {
                const r = await post('/admin/cap/probe', { endpoint: capForm.endpoint, site_key: capForm.site_key });
                setCapCheck(r);
                toast(r.probe?.ok ? (r.key?.ok ? '服务与站点密钥均正常' : (r.key?.detail || '站点密钥异常')) : (r.probe?.detail || 'Cap 服务不可用'), r.probe?.ok && r.key?.ok !== false ? 'success' : 'error');
              } catch (e) { toast(e.message, 'error'); }
            }}>检测服务</button>
            <button className="btn" onClick={() => call(async () => {
              const r = await post('/admin/cap/config', capForm);
              setCapInfo(prev => ({ ...prev, ...r, probe: prev?.probe }));
              setCapForm(f => ({ ...f, secret: '' }));
              setCapCheck(null);
            }, 'Cap 配置已保存')}>保存配置</button>
            <button className="btn primary" onClick={() => call(async () => {
              const r = await post('/admin/cap/enable', capForm);
              setCapInfo(prev => ({ ...prev, ...r, probe: { ok: true, detail: 'Cap 服务正常' } }));
              setCapForm(f => ({ ...f, secret: '' }));
              setCapCheck(null);
            }, '人机验证已开启')}>保存并开启</button>
            <button className="btn danger" onClick={() => call(() => post('/admin/cap/disable', {}), '人机验证已关闭')}>关闭验证</button>
          </div>
          {capCheck && <div className="rulebox" style={{ marginTop: 12 }}>
            <div>服务探测：{capCheck.probe?.ok ? '正常' : '异常'} · {capCheck.probe?.detail || ''}</div>
            {capCheck.key && <div>站点密钥：{capCheck.key.ok ? '可用' : '不可用'} · {capCheck.key.detail || ''}</div>}
          </div>}
          <div className="meta" style={{ marginTop: 12 }}>
            提示：若状态显示「已开启」但「配置不完整」，请点击「保存并开启」以重新生成通行证签名密钥。
          </div>
        </Card>}
      </>}

      {tab === 'users' && <>
        <Card title="咕值管理" extra={<span className="meta">{guzhiRecalc ? (guzhiRecalc.can_recalc ? '今日尚未执行' : '今日已执行') : ''}</span>}>
          <p className="meta" style={{ marginTop: 0 }}>
            强制重新结算全站用户的咕值。每位管理成员（含超级管理员）每天只能执行一次，执行后立即对所有用户生效。
          </p>
          <div className="row wrap">
            <button className="btn sm primary" disabled={guzhiBusy || !guzhiRecalc?.can_recalc} onClick={async () => {
              if (!(await appConfirm('强制重新结算全站用户的咕值？每位管理成员每天仅可执行一次。', { title: '重新结算咕值', confirmText: '执行' }))) return;
              setGuzhiBusy(true);
              try {
                const r = await post('/admin/guzhi-recalc', {});
                toast(`已重新结算 ${r.count || 0} 位用户的咕值`, 'success');
                setGuzhiRecalc(r);
                loadTab('users');
              } catch (e) { toast(e.message, 'error'); }
              finally { setGuzhiBusy(false); }
            }}>{guzhiBusy ? '结算中…' : '强制重新结算咕值'}</button>
            <span className="meta">
              {guzhiRecalc?.can_recalc
                ? '今日尚未执行，点击后立即重算全部用户咕值。'
                : `你已于 ${guzhiRecalc?.last_date || '今日'} 执行过，明天可再次执行。`}
            </span>
          </div>
        </Card>
        <Card title="用户管理" extra={<input className="input" style={{ width: 220 }} placeholder="搜索用户" value={uq.q} onChange={e => setUq(o => ({ ...o, q: e.target.value, page: 1 }))} onKeyDown={e => e.key === 'Enter' && loadTab('users')} />}>
          {!loaded.users ? <Loading /> : <div className="table-wrap"><table className="tbl admin-users-table">
            <colgroup>
              <col style={{ width: '6%' }} /><col style={{ width: '16%' }} /><col style={{ width: '10%' }} />
              <col style={{ width: '22%' }} /><col style={{ width: '8%' }} /><col /><col />
            </colgroup>
            <thead><tr><th>UID</th><th>用户名</th><th>身份</th><th>最后登录 IP</th><th>状态</th><th>权限</th><th>操作</th></tr></thead>
            <tbody>{users.users?.map(u => <tr key={u.uid}>
              <td className="num">{u.uid}</td><td><UserLink uid={u.uid} name={u.username} /></td>
              <td className="meta">{{ super: '超管', senior: '高级管理', admin: '管理员', user: '普通用户' }[u.level]}</td>
              <td className="meta user-ip">{u.last_ip || '—'}{u.last_ip_lan ? <span className="tag grey" style={{ marginLeft: 5 }}>内网</span> : null}</td>
              <td>{u.is_banned ? <span className="tag red">封禁</span> : u.is_muted ? <span className="tag orange">禁言</span> : <span className="tag green">正常</span>}{u.is_cheater && <span className="tag red" style={{ marginLeft: 5 }}>作弊</span>}</td>
              <td><div className="row wrap admin-user-actions">
                {u.uid !== 1 && <button className="btn sm" onClick={async () => {
                  setPermUser(u); setPermReason(''); setPermOrigMask(0);
                  try {
                    const info = await get(`/admin/users/${u.uid}/perms`);
                    setPermInfo(info); setPermOrigMask(info.stored_mask ?? info.mask);
                  } catch (e) { toast(e.message, 'error'); }
                }}>权限</button>}
                {u.uid !== 1 && u.level === 'user' && <button className="btn sm primary" onClick={() => setShardComposer({
                  type: 'perm_add', action: 'add', uids: [u.uid], lockType: true, lockAction: true,
                  title: `将 ${u.username} 设为管理`,
                })}>设管理</button>}
                {u.uid !== 1 && u.level !== 'user' && u.level !== 'super' && <button className="btn sm" onClick={() => setShardComposer({
                  type: 'admin_rotate', action: 'add', uids: [u.uid], lockType: true,
                  title: `管理轮换 · ${u.username}`,
                })}>管理轮换</button>}
                {u.uid !== 1 && <button className="btn sm" onClick={() => setShardComposer({
                  type: 'ban', action: u.is_banned ? 'remove' : 'add', uids: [u.uid], lockType: true, lockAction: true,
                })}>{u.is_banned ? '解封' : '封禁'}</button>}
                {u.uid !== 1 && <button className="btn sm" onClick={() => setShardComposer({
                  type: 'mute', action: u.is_muted ? 'remove' : 'add', uids: [u.uid], lockType: true, lockAction: true,
                  days: 7,
                })}>{u.is_muted ? '解除禁言' : '禁言'}</button>}
                {u.uid !== 1 && (u.is_cheater
                  ? <button className="btn sm success" onClick={() => setShardComposer({
                    type: 'brown', action: 'remove', uids: [u.uid], lockType: true, lockAction: true,
                  })}>撤销处罚</button>
                  : <button className="btn sm danger" onClick={() => setShardComposer({
                    type: 'brown', action: 'add', uids: [u.uid], lockType: true, lockAction: true,
                  })}>处罚</button>)}
              </div></td>
              <td><div className="row wrap admin-user-actions">
                {u.uid !== 1 && <button className="btn sm" onClick={async () => {
                  const name = await appPrompt('修改用户名', { text: `将 ${u.username} 的新用户名`, value: u.username, confirmText: '改名' });
                  if (!name) return;
                  call(() => post(`/admin/users/${u.uid}/rename`, { username: name }), '已改名');
                }}>改名</button>}
                {u.uid !== 1 && <button className="btn sm" onClick={async () => {
                  const val = await appPrompt('修改用户标签', {
                    text: `为 ${u.username} 设置专属标签（留空清除；最多 4 个汉字或 6 个英文字母）`,
                    value: u.tag || '', placeholder: '标签（留空清除）', confirmText: '保存',
                  });
                  if (val === null) return;
                  call(() => post(`/admin/users/${u.uid}/tag`, { tag: val.trim() }), val.trim() ? '标签已更新' : '标签已清除');
                }}>标签</button>}
                {me?.level === 'super' && <button className="btn sm" onClick={async () => {
                  const val = await appPrompt('修改用户咕值', {
                    text: `为 ${u.username} 手动设定咕值（0~500 整数，留空恢复自动计算；当前咕值 ${u.guzhi ?? 0}${u.guzhi_manual ? '，手动设定' : ''}）`,
                    value: u.guzhi_manual ? String(u.guzhi ?? 0) : '', placeholder: '0~500（留空=恢复自动计算）', confirmText: '保存',
                  });
                  if (val === null) return;
                  const s = val.trim();
                  if (s && !/^\d+$/.test(s)) return toast('请输入 0~500 的整数，或留空恢复自动计算', 'error');
                  call(() => post(`/admin/users/${u.uid}/guzhi`, { guzhi: s === '' ? null : Number(s) }), s === '' ? '已恢复自动计算咕值' : '咕值已修改');
                }}>改咕值</button>}
                {u.uid !== 1 && <button className="btn sm" onClick={async () => {
                  const pw = await appPrompt('重置密码', {
                    text: `为 ${u.username} 设置新密码（6~64 位）；重置后其所有登录会话会失效`,
                    placeholder: '新密码（6~64 位）', confirmText: '重置密码',
                  });
                  if (pw === null) return;
                  if (pw.length < 6 || pw.length > 64) return toast('密码长度需 6~64 位', 'error');
                  call(() => post(`/admin/users/${u.uid}/reset-password`, { password: pw }), '密码已重置');
                }}>重置密码</button>}
              </div></td>
            </tr>)}</tbody>
          </table></div>}
          <Pager page={uq.page} size={PAGE_SIZE} total={users.total} onChange={page => { setUq(o => ({ ...o, page })); loadTab('users'); }} />
        </Card>
        <Card title="批量 UID 操作">
          <div className="row wrap">
            <select className="select" value={bulk.action} onChange={e => setBulk({ ...bulk, action: e.target.value })}>
              <option value="ban">封禁</option><option value="unban">解封</option><option value="delete">彻底删除</option>
            </select>
            <input className="input" placeholder="UID，如 12 或 20-40" value={bulk.spec} onChange={e => setBulk({ ...bulk, spec: e.target.value })} />
            <input className="input" placeholder={bulk.action === 'delete' ? '原因（可选）' : '原因（必填，会公示在陶片上）'} value={bulk.reason} onChange={e => setBulk({ ...bulk, reason: e.target.value })} />
            {bulk.action === 'delete' && <input className="input" placeholder="口令：删除" value={bulk.confirm} onChange={e => setBulk({ ...bulk, confirm: e.target.value })} />}
            <button className="btn primary" disabled={bulk.action !== 'delete' && !bulk.reason.trim()} onClick={() => {
              if (bulk.action !== 'delete' && !bulk.reason.trim()) return toast('必须填写原因，原因会公示在陶片上', 'error');
              call(() => post('/admin/users/uid-bulk', bulk), '批量操作完成');
            }}>执行</button>
          </div>
        </Card>
      </>}

      {tab === 'ip' && <>
        <Card title="登录 IP 统计" extra={<button className="btn sm" onClick={() => loadTab('ip')}>刷新</button>}>
          <p className="meta" style={{ marginTop: 0 }}>
            按每个账号<b>最后一次登录</b>的 IP 聚合；同一 IP 下出现多个账号时值得核对是否为小号。
            标注「内网」的是内网/保留地址（192.168.x.x、10.x.x.x 等），一个出口往往对应很多人，
            <b>不要因为和某人相同就整段封禁</b>。
          </p>
          {!loaded.ip ? <Loading /> : <div className="table-wrap"><table className="tbl">
            <thead><tr><th style={{ width: 190 }}>IP</th><th style={{ width: 70 }}>账号数</th>
              <th>账号</th><th style={{ width: 150 }}>最后登录</th><th style={{ width: 80 }}>操作</th></tr></thead>
            <tbody>{ipStats.rows.map(r => {
              const names = String(r.names || '').split(' / ');
              return <tr key={r.ip}>
                <td className="num">{r.ip}{r.lan && <span className="tag grey" style={{ marginLeft: 6 }}>内网</span>}</td>
                <td className="num">{r.n}</td>
                <td className="meta">{r.uids.map((uid, i) => <React.Fragment key={uid}>
                  {i > 0 && ' / '}<UserLink uid={uid} name={names[i]} />
                </React.Fragment>)}</td>
                <td className="meta">{r.last_at ? fmtTime(r.last_at) : '—'}</td>
                <td><button className="btn sm" onClick={async () => {
                  const reason = await appPrompt('封禁 IP', { text: `封禁 ${r.ip}，填写原因（可选）`, placeholder: '原因（可选）', confirmText: '封禁' });
                  if (reason === null) return;
                  call(() => post('/admin/ip-bans', { ip: r.ip, reason: reason || '' }), '已封禁该 IP');
                }}>封禁</button></td>
              </tr>;
            })}</tbody>
          </table></div>}
          {loaded.ip && !ipStats.rows.length && <div className="empty">还没有任何登录 IP 记录</div>}
        </Card>

        <Card title="已封禁 IP">
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>IP</th><th>原因</th><th style={{ width: 160 }}>时间</th><th style={{ width: 90 }}>操作</th></tr></thead>
            <tbody>{ipStats.bans.map(b => <tr key={b.ip}>
              <td className="num">{b.ip}</td><td className="meta">{b.reason || '—'}</td><td className="meta">{fmtTime(b.created_at)}</td>
              <td><button className="btn sm" onClick={() => call(() => del(`/admin/ip-bans/${encodeURIComponent(b.ip)}`), '已解封')}>解封</button></td>
            </tr>)}</tbody>
          </table></div>
          {!ipStats.bans.length && <div className="empty">没有 IP 封禁记录</div>}
        </Card>
      </>}

      {tab === 'submissions' && <>
        {canRejudge && <Card title="批量重测" extra={<button className="btn sm" onClick={() => loadTab('submissions')}>刷新</button>}>
          <div className="row wrap">
            <select className="select" value={rejudgeForm.kind} onChange={e => setRejudgeForm({ ...rejudgeForm, kind: e.target.value })}>
              <option value="all">全站</option><option value="problem">按题目</option>
              <option value="contest">按比赛</option><option value="user">按用户</option>
            </select>
            {rejudgeForm.kind !== 'all' && <input className="input" placeholder="目标 ID" value={rejudgeForm.target} onChange={e => setRejudgeForm({ ...rejudgeForm, target: e.target.value })} />}
            <input className="input" placeholder="状态过滤（可选）" value={rejudgeForm.status_filter} onChange={e => setRejudgeForm({ ...rejudgeForm, status_filter: e.target.value })} />
            <label className="row" style={{ gap: 6, alignItems: 'center', margin: 0, fontSize: 13, cursor: 'pointer' }}
              title="勾选后本次重测启用 O2 编译，并同步把目标记录的 O2 标记改为启用；未勾选则关闭并写入记录（仅 C++14 / ++C 生效）">
              <input type="checkbox" checked={!!rejudgeForm.o2} onChange={e => setRejudgeForm({ ...rejudgeForm, o2: e.target.checked })} />
              <span>启用 O2</span>
            </label>
            <button className="btn primary" onClick={async () => {
              try {
                const res = await post('/admin/rejudge-jobs', { ...rejudgeForm, o2: !!rejudgeForm.o2, label: rejudgeForm.kind + ':' + rejudgeForm.target });
                toast(`已排队 ${res.count} 条`, 'success'); pollJob('rejudge', res.job);
              } catch (e) { toast(e.message, 'error'); }
            }}>开始重测</button>
          </div>
          {job && <div className="rulebox" style={{ marginTop: 10 }}>{job.text}（{job.pct}%）</div>}
        </Card>}
        {canRejudge && <Card title="当前评测队列" extra={<button className="btn sm" onClick={async () => {
          try { setJudgeQ(await get('/admin/judge/status')); } catch (e) { toast(e.message, 'error'); }
        }}>刷新</button>}>
          {renderJudgeQueue()}
        </Card>}
        <Card title="提交记录" extra={<div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
          <span className="meta">已选 {effectiveSubIds.length}</span>
          {canRejudge && <label className="row" style={{ gap: 5, alignItems: 'center', margin: 0, fontSize: 13, cursor: 'pointer' }}
            title="勾选后重测启用 O2 编译，并同步更新所选记录的 O2 标记（仅 C++14 / ++C 生效）">
            <input type="checkbox" checked={subO2} onChange={e => setSubO2(e.target.checked)} />
            <span>启用 O2</span>
          </label>}
          {canRejudge && <button className="btn sm" disabled={!effectiveSubIds.length || subBatchBusy} onClick={async () => {
            if (!effectiveSubIds.length || subBatchBusy) return;
            const ids = [...effectiveSubIds];
            const okConfirm = await appConfirm(`将 ${ids.length} 条提交加入重测队列？${subO2 ? '将启用 O2 并更新这些记录的 O2 标记。' : '将不启用 O2 并清除这些记录的 O2 标记。'}`, { title: '批量重测', confirmText: '开始重测' });
            if (!okConfirm) return;
            setSubBatchBusy(true);
            try {
              let total = 0;
              for (let i = 0; i < ids.length; i += 200) {
                const r = await post('/admin/rejudge/batch', { ids: ids.slice(i, i + 200), o2: subO2 });
                total += Number(r.count) || 0;
              }
              toast(`已加入重测队列 ${total} 条`, 'success');
              setSubRange('');
              setSelected([]);
            } catch (e) { toast(e.message, 'error'); }
            finally { setSubBatchBusy(false); }
          }}>{subBatchBusy ? '处理中…' : '重测选中'}</button>}
          {canSubmitDelete && <button className="btn sm danger" disabled={!effectiveSubIds.length || subBatchBusy} onClick={async () => {
            if (!effectiveSubIds.length || subBatchBusy) return;
            const ids = [...effectiveSubIds];
            const okConfirm = await appConfirm(`删除 ${ids.length} 条提交记录？该操作不可撤销。`, { title: '批量删除提交', danger: true, confirmText: '删除' });
            if (!okConfirm) return;
            setSubBatchBusy(true);
            try {
              let total = 0;
              for (let i = 0; i < ids.length; i += 500) {
                const r = await post('/admin/submissions/delete', { ids: ids.slice(i, i + 500) });
                total += Number(r.count) || 0;
              }
              toast(`已删除 ${total} 条提交`, 'success');
              setSubRange('');
              setSelected([]);
              loadTab('submissions');
            } catch (e) { toast(e.message, 'error'); }
            finally { setSubBatchBusy(false); }
          }}>删除选中</button>}
        </div>}>
          <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end', marginBottom: 8 }}>
            <label className="field" style={{ margin: 0, width: 240 }}>
              <span>提交编号范围</span>
              <input className="input" value={subRange} placeholder="如 100-120, 135"
                onChange={e => { setSubRange(e.target.value); setSelected([]); }} />
            </label>
            <button className="btn sm" disabled={!effectiveSubIds.length} onClick={() => { setSubRange(''); setSelected([]); }}>清空选择</button>
          </div>
          <div className="meta" style={{ marginBottom: 10, color: subRangeError ? 'var(--danger)' : undefined }}>{subRangeHint}</div>
          {!loaded.submissions ? <Loading /> : <div className="table-wrap"><table className="tbl">
            <thead><tr><th style={{ width: 36 }}>
              <input type="checkbox" aria-label="全选本页提交"
                checked={(subs.submissions?.length || 0) > 0 && subs.submissions.every(x => effectiveSubIds.includes(x.id))}
                ref={el => {
                  if (!el) return;
                  const page = subs.submissions || [];
                  const some = page.some(x => effectiveSubIds.includes(x.id));
                  const all = page.length > 0 && page.every(x => effectiveSubIds.includes(x.id));
                  el.indeterminate = some && !all;
                }}
                onChange={e => {
                  setSubRange('');
                  setSelected(e.target.checked ? (subs.submissions || []).map(x => x.id) : []);
                }} />
            </th><th>ID</th><th>用户</th><th>题目</th><th>状态</th><th>得分</th><th>时间</th></tr></thead>
            <tbody>{subs.submissions?.map(s => <tr key={s.id}>
              <td><input type="checkbox" checked={effectiveSubIds.includes(s.id)} onChange={e => {
                setSubRange('');
                setSelected(v => e.target.checked ? [...new Set([...effectiveSubIds, s.id])] : effectiveSubIds.filter(x => x !== s.id));
              }} /></td>
              <td><Link to={`/submission/${s.id}`}>#{s.id}</Link></td><td><UserLink uid={s.uid} name={s.username} /></td>
              <td>#{s.problem_id}</td><td><StatusTag value={s.status} />{Number(s.o2) ? <span className="tag orange" style={{ marginLeft: 6 }}>O2</span> : null}</td><td>{s.score}</td><td className="meta">{fmtTime(s.created_at)}</td>
            </tr>)}</tbody>
          </table></div>}
          <Pager page={sq.page} size={PAGE_SIZE} total={subs.total} onChange={page => { setSq(o => ({ ...o, page })); setTimeout(() => loadTab('submissions'), 0); }} />
        </Card>
      </>}

      {tab === 'discuss' && <Card title="讨论管理" extra={<div className="row wrap">
        {canBulkDiscuss && discSel.length > 0 && <button className="btn sm danger" onClick={() => bulkDelete('discussion', discSel, () => { setDiscSel([]); loadTab('discuss'); })}>删除选中（{discSel.length}）</button>}
        <button className="btn sm" onClick={() => loadTab('discuss')}>刷新</button>
      </div>}>
        <p className="meta">版块可在下拉框直接修改（改为题目版会询问题号）；置顶/删除操作后留在本面板。</p>
        <div className="table-wrap"><table className="tbl">
          <thead><tr>{canBulkDiscuss && <th style={{ width: 34 }}><input type="checkbox"
            checked={discuss.posts?.length > 0 && discuss.posts.every(p => discSel.includes(p.id))}
            onChange={e => setDiscSel(e.target.checked ? (discuss.posts || []).map(p => p.id) : [])} /></th>}
            <th>ID</th><th>版块</th><th>标题</th><th>作者</th><th>操作</th></tr></thead>
          <tbody>{discuss.posts?.map(p => <tr key={p.id}>
            {canBulkDiscuss && <td><input type="checkbox" checked={discSel.includes(p.id)}
              onChange={e => setDiscSel(prev => e.target.checked ? [...new Set([...prev, p.id])] : prev.filter(x => x !== p.id))} /></td>}
            <td>{p.id}</td>
            <td>{me?.perms?.discuss || me?.level === 'super' ? <select className="select" style={{ padding: '3px 6px', fontSize: 13, maxWidth: 120 }}
              value={p.board} onChange={async e => {
                let pid = 0;
                if (e.target.value === 'problem') {
                  const v = await appPrompt('改为题目版', { text: '输入题目编号', confirmText: '确定' });
                  if (!v || !/^\d+$/.test(v)) return;
                  pid = Number(v);
                }
                call(() => post(`/discussions/${p.id}/move`, { board: e.target.value, problem_id: pid }), '版块已更新');
              }}><option value="academic">学术版</option><option value="problem">题目版</option><option value="notice">站务版</option></select>
              : <span className="meta">{{ academic: '学术版', problem: '题目版', notice: '站务版' }[p.board] || p.board}</span>}</td>
            <td><Link to={`/discussion/${p.id}`}>{p.pinned ? <span className="tag orange">置顶</span> : null}{p.title}</Link></td>
            <td className="meta"><UserLink uid={p.uid} name={p.username} /></td>
            <td className="row" style={{ gap: 4 }}>
              {(me?.perms?.discuss || me?.level === 'super') && <>
                <button className="btn sm" onClick={() => call(() => post(`/discussions/${p.id}/pin`, { pinned: !p.pinned }), p.pinned ? '已撤销置顶' : '已置顶')}>{p.pinned ? '撤销置顶' : '置顶'}</button>
                <button className="btn sm danger" onClick={async () => { if (await appConfirm('删除该讨论？', { title: '删除讨论', danger: true, confirmText: '删除' })) call(() => del(`/discussions/${p.id}`), '已删除'); }}>删除</button>
              </>}
            </td>
          </tr>)}</tbody>
        </table></div>
        {!loaded.discuss ? <Loading /> : !discuss.posts?.length && <Empty text="暂无讨论" />}
        <Pager page={dq.page} size={PAGE_SIZE} total={discuss.total} onChange={page => { setDq(o => ({ ...o, page })); setTimeout(() => loadTab('discuss'), 0); }} />
      </Card>}

      {tab === 'audits' && <>
        <Card title="待审专栏 / 题解" extra={<select className="select" style={{ width: 120 }} value={artQuery.domain} onChange={e => applyAuditDomain(e.target.value)}>
          {DOMAIN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>}>
          {!loaded.audits ? <Loading /> : audits.length ? audits.map(a => <div key={a.id} className="row wrap" style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
            <div className="col"><Link to={`/article/${a.id}`} target="_blank" rel="noreferrer">{a.title}</Link><div className="meta"><UserLink uid={a.uid} name={a.username} /> · {ARTICLE_CAT_LABEL[a.category] || a.category} · {fmtTime(a.created_at)}</div></div>
            <button className="btn sm primary" onClick={() => call(() => post(`/articles/${a.id}/audit`, { approve: true }), '已通过')}>通过</button>
            <button className="btn sm" onClick={async () => {
              const note = await appPrompt('驳回题解', { text: '填写驳回理由（可选）', placeholder: '理由（可选）', confirmText: '驳回' });
              if (note === null) return;
              call(() => post(`/articles/${a.id}/audit`, { approve: false, note: note || '' }), '已驳回');
            }}>驳回</button>
          </div>) : <Empty text="没有待审题解" />}
        </Card>
        <Card title="全部文章" extra={<div className="row wrap">
          <input className="input" style={{ width: 190 }} placeholder="搜索标题 / 内容 / 作者 / UID" value={artQuery.q}
            onChange={e => setArtQuery(o => ({ ...o, q: e.target.value, page: 1 }))}
            onKeyDown={e => e.key === 'Enter' && loadArticles({ page: 1 })} />
          <select className="select" style={{ width: 108 }} value={artQuery.category}
            onChange={e => loadArticles({ category: e.target.value, page: 1 })}>
            <option value="">全部分类</option>
            {ARTICLE_CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select className="select" style={{ width: 114 }} value={artQuery.audit_status}
            onChange={e => loadArticles({ audit_status: e.target.value, page: 1 })}>
            <option value="">全部审核状态</option>
            <option value="pending">审核中</option><option value="approved">已通过</option>
            <option value="rejected">已驳回</option><option value="none">未审核</option>
          </select>
          <select className="select" style={{ width: 108 }} value={artQuery.domain}
            onChange={e => applyAuditDomain(e.target.value)}>
            {DOMAIN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <button className="btn sm primary" onClick={() => loadArticles({ page: 1 })}>搜索</button>
          <button className="btn sm" onClick={() => loadArticles()}>刷新</button>
          {canBulkArticle && artSel.length > 0 && <button className="btn sm danger" onClick={() => bulkDelete('article', artSel, () => { setArtSel([]); loadTab('audits'); })}>删除选中（{artSel.length}）</button>}
        </div>}>
          <p className="meta" style={{ marginTop: 0 }}>拥有题解审核权限的管理员可直接修改文章可见性，不会重置审核状态，也无需通过工单处理。</p>
          {loadErrors.articles ? <LoadError error={loadErrors.articles} onRetry={() => loadArticles()} />
            : !loaded.audits ? <Loading /> : artList.articles?.length ? <>
              <div className="table-wrap"><table className="tbl">
                <thead><tr>{canBulkArticle && <th style={{ width: 34 }}><input type="checkbox"
                  checked={artList.articles.length > 0 && artList.articles.every(a => artSel.includes(a.id))}
                  onChange={e => setArtSel(e.target.checked ? artList.articles.map(a => a.id) : [])} /></th>}
                  <th style={{ width: 60 }}>ID</th><th style={{ minWidth: 220 }}>标题</th><th style={{ width: 90 }}>分类</th>
                  <th style={{ width: 112 }}>作者</th><th style={{ width: 78 }}>审核</th>
                  <th style={{ width: 260 }}>操作</th></tr></thead>
                <tbody>{artList.articles.map(a => <tr key={a.id}>
                  {canBulkArticle && <td><input type="checkbox" checked={artSel.includes(a.id)}
                    onChange={e => setArtSel(prev => e.target.checked ? [...new Set([...prev, a.id])] : prev.filter(x => x !== a.id))} /></td>}
                  <td className="num meta">#{a.id}</td>
                  <td style={{ minWidth: 220 }}><Link to={`/article/${a.id}`} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{a.title}</Link>
                    {a.problem_id > 0 && <span className="meta"> · P{a.problem_id}</span>}
                    {a.likes > 0 && <span className="meta"> · 赞 {a.likes}</span>}
                    {a.audit_status === 'rejected' && <div className="meta">已驳回，对外不可见</div>}</td>
                  <td className="meta">{ARTICLE_CAT_LABEL[a.category] || a.category}</td>
                  <td className="meta"><UserLink uid={a.uid} name={a.username} /></td>
                  <td><span className={`tag ${a.audit_status === 'approved' ? 'green' : a.audit_status === 'pending' ? 'orange' : a.audit_status === 'rejected' ? 'red' : 'grey'}`}>{AUDIT_LABELS[a.audit_status || ''] || '未审核'}</span></td>
                  <td><div className="row wrap" style={{ gap: 4, alignItems: 'center' }}>
                    <select className="select" style={{ width: 90, padding: '3px 6px' }} value={a.domain || 'public'}
                      title="修改文章可见性（不重置审核状态；已驳回文章对外不可见）"
                      onChange={e => call(() => put(`/admin/articles/${a.id}/domain`, { domain: e.target.value }), '可见性已更新')}>
                      <option value="public">公开</option><option value="link">仅链接</option><option value="private">隐藏</option>
                    </select>
                    <a className="btn sm" href={`/article/${a.id}`} target="_blank" rel="noreferrer">打开</a>
                    <a className="btn sm" href={`/article/${a.id}/edit`} target="_blank" rel="noreferrer">编辑</a>
                    {a.audit_status === 'pending' && <>
                      <button className="btn sm primary" onClick={() => call(() => post(`/articles/${a.id}/audit`, { approve: true }), '已通过')}>通过</button>
                      <button className="btn sm" onClick={async () => {
                        const note = await appPrompt('驳回文章', { text: '填写驳回理由（可选）', placeholder: '理由（可选）', confirmText: '驳回' });
                        if (note === null) return;
                        call(() => post(`/articles/${a.id}/audit`, { approve: false, note: note || '' }), '已驳回');
                      }}>驳回</button>
                    </>}
                    <button className="btn sm danger" onClick={async () => {
                      if (!(await appConfirm(`删除文章 #${a.id}「${a.title}」？该操作不可撤销。`, { title: '删除文章', danger: true, confirmText: '删除' }))) return;
                      call(() => del(`/articles/${a.id}`), '已删除');
                    }}>删除</button>
                  </div></td>
                </tr>)}</tbody>
              </table></div>
              <Pager page={artList.page || 1} size={artList.size || 30} total={artList.total || 0}
                onChange={page => loadArticles({ page })} />
            </> : <Empty text="没有符合条件的文章" />}
        </Card>
      </>}

      {tab === 'sandbox' && <div>
        <Card title="评测沙箱" extra={<button className="btn sm" onClick={() => call(() => get('/admin/sandbox-bench').then(r => setSandbox({ ...sandbox, checks: r.checks })), '自检完成')}>运行自检</button>}>
          {sandbox && <>
            <div className="grid cols-4">
              <div><div className="meta">沙箱状态</div>{sandbox.info?.enabled === false ? <span className="tag red">不可用</span> : <span className="tag green">运行正常</span>}</div>
              <div><div className="meta">等待评测</div>{judgeQ?.queued ?? sandbox.queued ?? '—'}</div>
              <div><div className="meta">正在评测</div>{judgeQ?.running ?? '—'}</div>
              <div><div className="meta">评测并发</div>{judgeQ?.workers ?? sandbox.info?.workers ?? '—'}</div>
            </div>
            <div className="divider" />
            <div className="row wrap">
              <button className="btn" onClick={() => call(() => post('/admin/judge/pause', { paused: true }), '评测已暂停')}>暂停评测</button>
              <button className="btn primary" onClick={() => call(() => post('/admin/judge/pause', { paused: false }), '评测已恢复')}>恢复评测</button>
              <button className="btn danger" onClick={() => call(() => post('/admin/judge/stop', {}), '已强制停止')}>强制停止全部</button>
              <span className="meta">全站评测：{judgePaused.global ? '已暂停' : '正常'}</span>
            </div>
            {sandbox.checks && <div className="rulebox" style={{ marginTop: 10 }}>{sandbox.checks.map(c => `${c.name}: ${c.ok ? 'OK' : '×'}`).join(' · ')}</div>}
            <div className="divider" />
            <h3 style={{ marginTop: 0 }}>按题目 / 比赛暂停评测</h3>
            <p className="meta" style={{ marginTop: 0 }}>暂停后该题目/比赛的新提交会被拒绝且不产生提交记录；已入队提交不受影响。</p>
            <div className="row wrap">
              <select className="select" style={{ width: 110 }} value={pauseForm.scope} onChange={e => setPauseForm(f => ({ ...f, scope: e.target.value }))}>
                <option value="problem">按题目</option><option value="contest">按比赛</option>
              </select>
              <input className="input" type="number" min="1" placeholder={pauseForm.scope === 'problem' ? '题目 ID' : '比赛 ID'}
                style={{ width: 120 }} value={pauseForm.target} onChange={e => setPauseForm(f => ({ ...f, target: e.target.value }))} />
              <select className="select" style={{ width: 110 }} value={pauseForm.on} onChange={e => setPauseForm(f => ({ ...f, on: e.target.value }))}>
                <option value="1">暂停评测</option><option value="0">恢复评测</option>
              </select>
              <button className="btn primary" onClick={() => call(async () => {
                await post('/admin/judge/pause-target', { scope: pauseForm.scope, target: Number(pauseForm.target), on: pauseForm.on === '1' });
                setPauseForm(f => ({ ...f, target: '' }));
              }, '已执行')}>执行</button>
            </div>
            {(judgePaused.problems?.length > 0 || judgePaused.contests?.length > 0) && <div className="table-wrap" style={{ marginTop: 10 }}><table className="tbl">
              <thead><tr><th>对象</th><th>名称</th><th>操作</th></tr></thead>
              <tbody>
                {(judgePaused.problems || []).map(p => <tr key={`p${p.id}`}>
                  <td>题目 #{p.id}</td><td>{p.title}</td>
                  <td><button className="btn sm" onClick={() => call(() => post('/admin/judge/pause-target', { scope: 'problem', target: p.id, on: false }), '已恢复')}>恢复</button></td>
                </tr>)}
                {(judgePaused.contests || []).map(c => <tr key={`c${c.id}`}>
                  <td>比赛 #{c.id}</td><td>{c.title}</td>
                  <td><button className="btn sm" onClick={() => call(() => post('/admin/judge/pause-target', { scope: 'contest', target: c.id, on: false }), '已恢复')}>恢复</button></td>
                </tr>)}
              </tbody>
            </table></div>}
          </>}
        </Card>
        <Card title="当前评测队列（提交与重测）" extra={<button className="btn sm" onClick={async () => {
          try { setJudgeQ(await get('/admin/judge/status')); } catch (e) { toast(e.message, 'error'); }
        }}>刷新</button>}>
          {renderJudgeQueue()}
        </Card>
        <Card title="远程评测节点" extra={<div className="row wrap" style={{ gap: 6 }}>
          <button className="btn sm" onClick={() => probeJudgeNode(0)}>检测全部</button>
          <button className="btn sm" onClick={() => loadTab('sandbox')}>刷新</button>
        </div>}>
          <p className="meta" style={{ marginTop: 0 }}>
            添加评测节点后，提交与重测会先探测节点健康状态，优先派发到健康的节点；探测或发送失败会自动换下一台，全部异常时回退本机评测。未添加或未启用任何节点时只使用本机评测。
          </p>
          {judgeLocal?.remote && <div className="meta" style={{ marginBottom: 10 }}>
            已配置 {judgeLocal.remote.configured} 个 · 启用 {judgeLocal.remote.enabled} 个 · 远程并发额度 {judgeLocal.remote.capacity} · 正在远程评测 {judgeLocal.remote.active}
            {judgeLocal.remote.last_error ? ` · 最近异常：${judgeLocal.remote.last_error}` : ''}
          </div>}
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>名称</th><th>地址</th><th>状态</th><th>并发 / 权重</th><th>最近检测</th><th>操作</th></tr></thead>
            <tbody>
              {judgeNodes.map(n => {
                const st = nodeStatus(n);
                return <tr key={n.id}>
                  <td>{n.name || '—'}{!n.enabled && <span className="tag grey" style={{ marginLeft: 6 }}>停用</span>}{!n.token_set && <span className="tag orange" style={{ marginLeft: 6 }}>无令牌</span>}</td>
                  <td className="meta" style={{ wordBreak: 'break-all' }}>{n.url}</td>
                  <td>
                    <span className={`tag ${st.cls}`}>{st.text}</span>
                    {n.last_latency_ms ? <span className="meta" style={{ marginLeft: 6 }}>{n.last_latency_ms}ms</span> : null}
                    {n.last_error && <div className="meta" style={{ marginTop: 4 }}>{n.last_error}</div>}
                  </td>
                  <td>
                    并发 {n.max_concurrent || '自动'}{n.last_info ? ` · 节点上报 ${n.last_info.workers || '?'} 并发 / 运行 ${n.last_info.running || 0} / 排队 ${n.last_info.queued || 0}` : ''}
                    <div className="meta">权重 {n.priority}{n.active ? ` · 本机派发中 ${n.active}` : ''}</div>
                  </td>
                  <td className="meta">{n.last_check_at ? fmtTime(n.last_check_at) : '—'}{n.last_ok_at ? <div>最近正常 {fmtTime(n.last_ok_at)}</div> : null}</td>
                  <td>
                    <div className="row wrap" style={{ gap: 4 }}>
                      <button className="btn sm" onClick={() => probeJudgeNode(n.id)}>检测</button>
                      <button className="btn sm" onClick={() => setNodeForm({ id: n.id, name: n.name || '', url: n.url, token: '', priority: n.priority || 0, max_concurrent: n.max_concurrent || 0, enabled: !!n.enabled })}>编辑</button>
                      <button className="btn sm" onClick={() => call(() => put(`/admin/judge-nodes/${n.id}`, { enabled: !n.enabled }), n.enabled ? '已停用节点' : '已启用节点')}>{n.enabled ? '停用' : '启用'}</button>
                      <button className="btn sm danger" onClick={async () => {
                        if (!(await appConfirm(`删除评测节点「${n.name || n.url}」？正在评测中的任务会继续等待或回退本机。`))) return;
                        call(() => del(`/admin/judge-nodes/${n.id}`), '节点已删除');
                      }}>删除</button>
                    </div>
                  </td>
                </tr>;
              })}
              {!judgeNodes.length && <tr><td colSpan={6} className="meta">暂无远程评测节点，当前仅使用本机评测。</td></tr>}
            </tbody>
          </table></div>
          <div className="divider" />
          <div className="meta" style={{ marginBottom: 6 }}>{nodeForm.id ? `正在编辑节点 #${nodeForm.id}（令牌留空表示不修改）` : '添加评测节点'}</div>
          <div className="form-row" style={{ alignItems: 'flex-end' }}>
            <label className="field" style={{ flex: 1, margin: 0 }}><span>名称</span>
              <input className="input" value={nodeForm.name} placeholder="例如 南京节点" onChange={e => setNodeForm(f => ({ ...f, name: e.target.value }))} /></label>
            <label className="field" style={{ flex: 2, margin: 0 }}><span>地址</span>
              <input className="input" value={nodeForm.url} placeholder="http://1.2.3.4:8100" onChange={e => setNodeForm(f => ({ ...f, url: e.target.value }))} /></label>
            <label className="field" style={{ flex: 1.4, margin: 0 }}><span>令牌（与节点 HYWOJ_JUDGE_TOKEN 一致）</span>
              <input className="input" type="password" autoComplete="new-password" value={nodeForm.token} placeholder={nodeForm.id ? '留空则不修改' : '至少 8 位随机字符串'}
                onChange={e => setNodeForm(f => ({ ...f, token: e.target.value }))} /></label>
          </div>
          <div className="form-row" style={{ alignItems: 'flex-end', marginTop: 10 }}>
            <label className="field" style={{ flex: 0.8, margin: 0 }}><span>权重（大的优先）</span>
              <input className="input" type="number" value={nodeForm.priority} onChange={e => setNodeForm(f => ({ ...f, priority: e.target.value }))} /></label>
            <label className="field" style={{ flex: 1, margin: 0 }}><span>最大并发（0 = 节点自报）</span>
              <input className="input" type="number" min="0" value={nodeForm.max_concurrent} onChange={e => setNodeForm(f => ({ ...f, max_concurrent: e.target.value }))} /></label>
            <label className="row" style={{ gap: 6, margin: '0 12px 8px' }}>
              <input type="checkbox" checked={!!nodeForm.enabled} onChange={e => setNodeForm(f => ({ ...f, enabled: e.target.checked }))} /><span>启用</span></label>
            <button className="btn primary" onClick={saveJudgeNode}>{nodeForm.id ? '保存节点' : '添加节点'}</button>
            {nodeForm.id ? <button className="btn ghost" onClick={resetNodeForm}>取消编辑</button> : null}
          </div>
        </Card>
        <Card title="沙箱异常记录">
          {sandbox?.anomalies?.length ? <div className="table-wrap"><table className="tbl">
            <thead><tr><th>时间</th><th>类型</th><th>提交</th><th>详情</th></tr></thead>
            <tbody>{sandbox.anomalies.map((a, i) => <tr key={i}><td className="meta">{a.time || ''}</td><td>{a.kind}</td><td>#{a.sid || '—'}</td><td className="meta">{a.detail}</td></tr>)}</tbody>
          </table></div> : <div className="meta">暂无异常</div>}
        </Card>
      </div>}

      {tab === 'snapshots' && <>
        <Card title="数据快照" extra={<div className="row wrap" style={{ gap: 6 }}>
          {snapSel.length > 0 && <button className="btn danger sm" onClick={async () => {
            const names = [...snapSel];
            if (!(await appConfirm(`确定删除选中的 ${names.length} 个快照文件？删除后不可恢复。`, { title: '删除快照', danger: true, confirmText: '删除' }))) return;
            try {
              const r = await post('/admin/snapshots/delete', { names });
              toast(`已删除 ${r.deleted?.length || 0} 个快照`, 'success');
              setSnapSel([]);
              if (names.includes(serverSnap)) setServerSnap('');
              setSnapshots((await get('/admin/snapshots')).snapshots || []);
            } catch (e) { toast(e.message, 'error'); }
          }}>删除选中（{snapSel.length}）</button>}
          <button className="btn primary sm" onClick={async () => {
            try { const r = await post('/admin/snapshot-jobs', {}); toast('快照任务已启动', 'success'); pollJob('snapshot', r.job); }
            catch (e) { toast(e.message, 'error'); }
          }}>创建新快照</button>
        </div>}>
          {job && <div className="rulebox">{job.text}（{job.pct}%）</div>}
          {!loaded.snapshots ? <Loading /> : snapshots.length ? <div className="table-wrap"><table className="tbl">
            <thead><tr>
              <th style={{ width: 34 }}><input type="checkbox"
                checked={snapshots.length > 0 && snapshots.every(s => snapSel.includes(s.name))}
                onChange={e => setSnapSel(e.target.checked ? snapshots.map(s => s.name) : [])} /></th>
              <th>文件名</th><th style={{ width: 90 }}>大小</th><th style={{ width: 170 }}>创建时间</th><th style={{ width: 210 }}>操作</th>
            </tr></thead>
            <tbody>{snapshots.map(s => <tr key={s.name}>
              <td><input type="checkbox" checked={snapSel.includes(s.name)}
                onChange={e => setSnapSel(prev => e.target.checked ? [...new Set([...prev, s.name])] : prev.filter(n => n !== s.name))} /></td>
              <td>{s.name}</td>
              <td className="meta">{Math.round(s.size / 1048576)} MB</td>
              <td className="meta">{fmtDateTime(s.created_at)}</td>
              <td><div className="row wrap" style={{ gap: 4 }}>
                <a className="btn sm" href={`/api/admin/snapshots/${encodeURIComponent(s.name)}`}>下载</a>
                <button className="btn sm" onClick={() => setServerSnap(s.name)}>选为导入源</button>
                <button className="btn sm danger" onClick={async () => {
                  if (!(await appConfirm(`确定删除快照 ${s.name}？删除后不可恢复。`, { title: '删除快照', danger: true, confirmText: '删除' }))) return;
                  try {
                    const r = await post('/admin/snapshots/delete', { names: [s.name] });
                    toast(`已删除 ${r.deleted?.length || 0} 个快照`, 'success');
                    setSnapSel(prev => prev.filter(n => n !== s.name));
                    if (serverSnap === s.name) setServerSnap('');
                    setSnapshots((await get('/admin/snapshots')).snapshots || []);
                  } catch (e) { toast(e.message, 'error'); }
                }}>删除</button>
              </div></td>
            </tr>)}</tbody>
          </table></div> : <Empty text="暂无快照" />}
        </Card>
        <Card title="导入本地快照（整体覆写）">
          <div className="row wrap">
            <input type="file" accept=".zip" onChange={e => setImportFile(e.target.files?.[0] || null)} />
            <input className="input" placeholder="口令：覆盖导入" value={importPw} onChange={e => setImportPw(e.target.value)} />
            <button className="btn danger" disabled={!importFile || importPw !== '覆盖导入'} onClick={async () => {
              try {
                const up = await uploadChunked(importFile, 'import');
                const r = await post('/admin/snapshots/import-upload', { path: up.path, password: importPw });
                toast('导入任务已启动', 'success'); pollJob('import', r.job);
              } catch (e) { toast(e.message, 'error'); }
            }}>开始导入</button>
          </div>
        </Card>
        <Card title="用服务器上的快照导入">
          <div className="row wrap">
            <select className="select" value={serverSnap} onChange={e => setServerSnap(e.target.value)}>
              <option value="">选择快照…</option>{snapshots.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
            </select>
            <button className="btn danger" disabled={!serverSnap || importPw !== '覆盖导入'} onClick={async () => {
              try { const r = await post('/admin/snapshots/import-upload', { server_name: serverSnap, password: importPw }); toast('导入任务已启动', 'success'); pollJob('import', r.job); }
              catch (e) { toast(e.message, 'error'); }
            }}>就地导入</button>
          </div>
        </Card>
      </>}

      {tab === 'update' && <div>
        <Card title="在线更新" extra={<span className="meta">当前版本 {updateInfo?.head ? updateInfo.head.slice(0, 7) : '—'}</span>}>
          <p className="meta">从项目主页拉取最新代码并自动检查、热重载；检查不通过会恢复到更新前的版本。</p>
          <div className="row wrap" style={{ marginTop: 10 }}>
            <input className="input" placeholder="口令：更新服务" value={updateForm.password} onChange={e => setUpdateForm({ ...updateForm, password: e.target.value })} />
            <button className="btn primary" disabled={updateForm.password !== '更新服务'} onClick={async () => {
              try { const r = await post('/admin/update', updateForm); toast('更新任务已启动', 'success'); pollJob('update', r.job); }
              catch (e) { toast(e.message, 'error'); }
            }}>检查并更新</button>
          </div>
          {job && <div className="rulebox" style={{ marginTop: 10 }}>{job.text}（{job.pct}%）</div>}
        </Card>
        <Card title="重启服务">
          <div className="row wrap">
            <input className="input" placeholder="口令：重启服务" id="restartPw" />
            <button className="btn danger" onClick={() => {
              const pw = document.getElementById('restartPw')?.value;
              call(() => post('/admin/restart', { password: pw }), '服务即将重启');
            }}>立即重启</button>
          </div>
        </Card>
      </div>}

      {tab === 'paint' && <>
        <Card title="❄ 冬日绘版 · 运行状态">
          {paintStatus ? <>
            <div className="row wrap" style={{ gap: 12, marginBottom: 12 }}>
              <span className={'tag ' + (paintStatus.enabled ? 'green' : 'grey')}>{paintStatus.enabled ? '已启用' : '已关闭'}</span>
              <span className={'tag ' + (paintStatus.running ? 'green' : 'red')}>{paintStatus.running ? '运行中' : '未运行'}</span>
              <span className="meta">{paintStatus.data_files || 0} 个数据文件 · {((paintStatus.data_bytes || 0) / 1048576).toFixed(2)} MiB</span>
            </div>
            <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
              {!paintStatus.enabled
                ? <button className="btn primary" onClick={() => call(async () => {
                    const r = await post('/admin/paint/enable', {});
                    if (r.error) throw new Error(r.error);
                    toast(r.already_running ? '画板已启用' : '画板已启用并启动');
                  })}>启用画板</button>
                : <button className="btn" onClick={() => call(() => post('/admin/paint/disable', {}), '画板已关闭（数据已保留）')}>关闭画板</button>}
              <button className="btn sm" onClick={() => call(() => get('/admin/paint/status').then(setPaintStatus), '状态已刷新')}>刷新状态</button>
              <button className="btn danger" onClick={async () => {
                if (!(await appConfirm('确定清零画板数据库？这会删除全部绘画与 Token 并重新初始化默认图案，此操作不可撤销！', { title: '清零画板数据库', danger: true, confirmText: '清零' }))) return;
                call(async () => {
                  const r = await post('/admin/paint/reset', {});
                  toast(`数据库已清零${r.restarted ? '并重启画板' : ''}`);
                });
              }}>清零数据库</button>
            </div>
          </> : <div className="meta">加载中…</div>}
        </Card>
        <Card title="❄ 冬日绘版 · Access Key">
          <div className="meta" style={{ marginBottom: 12 }}>
            拥有绘版管理权限的管理员可为任意 UID 签发多个 Access Key；签发后自动复制到剪贴板。普通用户只能在画板页申请，每人一个。旧格式 Key 已自动作废并换发 UUID。
          </div>
          <div className="row" style={{ gap: 8, marginBottom: 14 }}>
            <input className="input" style={{ width: 200 }} placeholder="目标 UID" value={paintUid} onChange={e => setPaintUid(e.target.value)} />
            <button className="btn primary" onClick={() => call(async () => {
              const uid = parseInt(paintUid, 10);
              if (!uid || uid <= 0) throw new Error('请输入有效 UID');
              const r = await post('/admin/paint/keys', { uid });
              try { await navigator.clipboard.writeText(r.item.access_key); toast('已签发并复制到剪贴板'); }
              catch { toast('已签发：' + r.item.access_key); }
            })}>签发并复制</button>
          </div>
          {!loaded.paint ? <Loading /> : <div className="table-wrap"><table className="tbl">
            <thead><tr><th>ID</th><th>UID</th><th>Access Key</th><th>类型</th><th>状态</th><th>签发时间</th><th>操作</th></tr></thead>
            <tbody>{paintKeys.map(k => <tr key={k.id}>
              <td className="num">{k.id}</td><td className="num">{k.uid}</td>
              <td><code>{k.access_key}</code></td>
              <td>{k.kind === 'admin' ? '管理员签发' : '用户自申请'}</td>
              <td>{k.revoked ? '已撤销' : '有效'}</td>
              <td className="meta">{fmtTime(k.created_at)}</td>
              <td><div className="row" style={{ gap: 6 }}>
                <button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(k.access_key); toast('已复制'); } catch { toast('复制失败', 'error'); } }}>复制</button>
                {!k.revoked && <button className="btn sm danger" onClick={() => call(() => post(`/admin/paint/keys/${k.id}/revoke`, {}), '已撤销')}>撤销</button>}
              </div></td>
            </tr>)}</tbody>
          </table></div>}
          {loaded.paint && !paintKeys.length && <Empty text="暂无 Access Key" />}
        </Card>
        <PaintAdminTools enabled={!!paintStatus?.enabled} />
      </>}
      {tab === 'site' && <Card title="站点文案 · 名人名言"
        extra={<span className="meta">首页横幅按主题偏好（金句/梗）随机取一条，未配置该类型时任意取一条</span>}>
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th style={{ width: 60 }}>编号</th><th>名言</th><th style={{ width: 130 }}>作者</th>
            <th style={{ width: 100 }}>类型</th>
            <th style={{ width: 160 }}>添加时间</th><th style={{ width: 90 }}>操作</th></tr></thead>
          <tbody>{quotes.map(q => <tr key={q.id}>
            <td className="num meta">#{q.id}</td>
            <td>{q.text}</td>
            <td className="meta">{q.author || '—'}</td>
            <td><select className="input" style={{ width: 88, padding: '3px 6px', fontSize: 12 }}
              value={q.kind === 'meme' ? 'meme' : 'saying'}
              onChange={e => { const kind = e.target.value; call(() => put(`/quotes/${q.id}`, { kind }), '类型已更新'); }}>
              <option value="saying">金句</option><option value="meme">梗</option>
            </select></td>
            <td className="meta">{q.created_at ? fmtTime(q.created_at) : '—'}</td>
            <td><button className="btn sm danger" onClick={async () => {
              if (!(await appConfirm('删除这条名言？', { title: '删除名言', danger: true, confirmText: '删除' }))) return;
              call(() => del(`/quotes/${q.id}`), '已删除');
            }}>删除</button></td>
          </tr>)}</tbody>
        </table></div>
        {!quotes.length && <div className="empty">还没有名言，先在下面加一条。</div>}

        <div className="divider" />
        <h3 style={{ marginTop: 0 }}>新增名言</h3>
        <div className="form-row" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: 3, margin: 0 }}><span>名言内容</span>
            <input className="input" maxLength={500} placeholder="例如：路漫漫其修远兮，吾将上下而求索。"
              value={quoteForm.text} onChange={e => setQuoteForm(f => ({ ...f, text: e.target.value }))} /></label>
          <label className="field" style={{ flex: 1, margin: 0 }}><span>作者</span>
            <input className="input" maxLength={100} placeholder="屈原"
              value={quoteForm.author} onChange={e => setQuoteForm(f => ({ ...f, author: e.target.value }))} /></label>
          <label className="field" style={{ flex: '0 0 110px', margin: 0 }}><span>类型</span>
            <select className="input" value={quoteForm.kind}
              onChange={e => setQuoteForm(f => ({ ...f, kind: e.target.value }))}>
              <option value="saying">金句</option><option value="meme">梗</option>
            </select></label>
          <div style={{ flex: '0 0 auto' }}>
            <button className="btn primary" disabled={!quoteForm.text.trim()} onClick={async () => {
              try {
                await post('/quotes', quoteForm);
                setQuoteForm({ text: '', author: '', kind: 'saying' });
                toast('已添加', 'success');
                loadTab('site');
              } catch (e) { toast(e.message, 'error'); }
            }}>添加</button>
          </div>
        </div>
      </Card>}

      {tab === 'links' && <>
        <Card title="友情链接" extra={<button className="btn sm primary" onClick={() => setLinkForm({ title: '', url: '', sort_order: links.length })}>新增链接</button>}>
          <div className="meta" style={{ marginBottom: 10 }}>首页「友情链接」卡片直接读取这里的配置，保存后立即生效。</div>
          {!loaded.links ? <Loading /> : <div className="table-wrap"><table className="tbl">
            <thead><tr><th style={{ width: 60 }}>顺序</th><th>名称</th><th>地址</th><th style={{ width: 240 }}>操作</th></tr></thead>
            <tbody>{links.map((l, i) => <tr key={l.id}>
              <td className="num">{i + 1}</td>
              <td>{l.title}</td>
              <td><a href={l.url} target="_blank" rel="noreferrer">{l.url}</a></td>
              <td><div className="row wrap" style={{ gap: 6 }}>
                <button className="btn sm" disabled={i === 0} onClick={() => call(async () => { await put(`/admin/links/${l.id}/move`, { direction: 'up' }); setSite(await get('/site')); }, '已上移')}>↑</button>
                <button className="btn sm" disabled={i === links.length - 1} onClick={() => call(async () => { await put(`/admin/links/${l.id}/move`, { direction: 'down' }); setSite(await get('/site')); }, '已下移')}>↓</button>
                <button className="btn sm" onClick={() => setLinkForm({ ...l })}>编辑</button>
                <button className="btn sm danger" onClick={() => call(async () => { await del(`/admin/links/${l.id}`); setSite(await get('/site')); }, '已删除')}>删除</button>
              </div></td>
            </tr>)}</tbody>
          </table></div>}
          {loaded.links && !links.length && <Empty text="暂无友情链接" />}
        </Card>
      </>}

      {tab === 'docs' && docsContent && <>
        <Card title="本站公告" extra={<button className="btn sm primary" onClick={() => setAnnForm({ text: '', url: '' })}>新增公告</button>}>
          <div className="meta" style={{ marginBottom: 10 }}>显示在首页卡片「本站公告」栏，按顺序一行一条；每条为一段文字加一个可选链接。</div>
          {docsContent.announcements.length ? <div className="table-wrap"><table className="tbl">
            <thead><tr><th style={{ width: 60 }}>顺序</th><th>文字</th><th>链接</th><th style={{ width: 160 }}>操作</th></tr></thead>
            <tbody>{docsContent.announcements.map((a, i) => <tr key={i}>
              <td className="num">{i + 1}</td>
              <td>{a.text}</td>
              <td>{a.url ? <a href={a.url} target={a.url.startsWith('/') ? undefined : '_blank'} rel="noreferrer">{a.url}</a> : <span className="meta">无链接</span>}</td>
              <td><div className="row wrap" style={{ gap: 6 }}>
                <button className="btn sm" onClick={() => setAnnForm({ ...a, index: i })}>编辑</button>
                <button className="btn sm danger" onClick={() => call(async () => {
                  await post('/admin/docs-content', { announcements: docsContent.announcements.filter((_, x) => x !== i) });
                }, '公告已删除')}>删除</button>
              </div></td>
            </tr>)}</tbody>
          </table></div> : <Empty text="暂无公告" />}
        </Card>

        <Card title="底栏静态页">
          <p className="meta" style={{ marginTop: 0 }}>支持 Markdown。留空时该页面会提示「还没有内容」。</p>
          {[['doc_help', '帮助中心（/help）'], ['doc_terms', '用户协议（/terms）'], ['doc_privacy', '隐私政策（/privacy）']].map(([k, label]) => (
            <label className="field" key={k}><span>{label}</span>
              <textarea className="input" rows={5} value={docsContent.docs[k] || ''}
                onChange={e => setDocsContent(s => ({ ...s, docs: { ...s.docs, [k]: e.target.value } }))} />
            </label>
          ))}
          <button className="btn primary" onClick={() => call(() => post('/admin/docs-content', docsContent.docs), '静态页已保存')}>保存静态页</button>
        </Card>
      </>}
      {tab === 'sensitive' && <Card title="敏感词过滤" extra={<button className="btn sm" onClick={() => loadTab('sensitive')}>刷新</button>}>
        <p className="meta" style={{ marginTop: 0 }}>
          用于所有<strong>公开内容</strong>：题目题面、题解/专栏、讨论与回复、题单与备注、比赛、团队、投票选项、昵称/个人简介、附件备注等；
          私信、工单不在过滤范围内。<strong>管理员不受敏感词限制。</strong>英文不区分大小写，按子串匹配（如 <code>sex</code> 也会命中 <code>sexy</code>）。
        </p>
        <div className="row wrap" style={{ alignItems: 'flex-start', marginBottom: 12 }}>
          <textarea className="input" rows={3} style={{ flex: 1, minWidth: 260 }} placeholder="输入敏感词，支持每行一个或逗号分隔，可一次添加多个"
            value={sensitiveInput} onChange={e => setSensitiveInput(e.target.value)} />
          <button className="btn primary" disabled={!sensitiveInput.trim()} onClick={() => call(async () => {
            await post('/admin/sensitive-words', { words: sensitiveInput });
            setSensitiveInput('');
          }, '敏感词已添加')}>添加</button>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          {sensitiveWords.map(w => <span key={w.word} className="tag grey" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {w.word}
            <button className="btn sm" style={{ padding: '0 4px', lineHeight: 1.3 }} title="删除该敏感词"
              onClick={() => call(() => del(`/admin/sensitive-words/${encodeURIComponent(w.word)}`), '已删除')}>×</button>
          </span>)}
        </div>
        {!sensitiveWords.length && <div className="empty">敏感词库为空，当前不过滤任何内容</div>}
        <div className="meta" style={{ marginTop: 10 }}>共 {sensitiveWords.length} 个敏感词</div>
      </Card>}

      {tab === 'settings' && <Card title="站点设置">
        <label className="field"><span>注册开关</span>
          <select className="select" value={settings.registration || '1'} onChange={e => setSettings(s => ({ ...s, registration: e.target.value }))}>
            <option value="1">开放注册</option><option value="0">关闭注册</option>
          </select></label>

        <button className="btn primary" onClick={() => call(() => post('/admin/settings', settings), '设置已保存')}>保存设置</button>

        <div className="divider" />
        <h3 style={{ marginTop: 0 }}>维护群</h3>
        <p className="meta">私信里的管理成员群聊（会话列表中的「维护群」）。维护群只对群内成员可见，不在群里的人看不到入口也看不到消息；进群的唯一方式是由超级管理员手动把用户拉进群（私信 → 维护群 → 成员 / 添加成员）。下面设置的是「可以被拉入维护群的人选范围」，不符合范围的人无法被拉入。</p>
        <div className="row wrap" style={{ gap: 14, marginBottom: 10 }}>
          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={!!mgCfg.enabled} onChange={e => setMgCfg(c => ({ ...c, enabled: e.target.checked }))} />
            <span>启用维护群</span>
          </label>
        </div>
        <div className="field">
          <span>可以被拉入维护群的人（选择范围，仍需超管手动拉人）</span>
          <div className="row wrap" style={{ gap: 14, marginTop: 4 }}>
            <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!mgCfg.allow_super} disabled={!mgCfg.enabled} onChange={e => setMgCfg(c => ({ ...c, allow_super: e.target.checked }))} />
              <span>超级管理员</span>
            </label>
            <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!mgCfg.allow_senior} disabled={!mgCfg.enabled} onChange={e => setMgCfg(c => ({ ...c, allow_senior: e.target.checked }))} />
              <span>高级管理员</span>
            </label>
            <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!mgCfg.allow_admin} disabled={!mgCfg.enabled} onChange={e => setMgCfg(c => ({ ...c, allow_admin: e.target.checked }))} />
              <span>其他管理成员（拥有任意管理权限）</span>
            </label>
          </div>
        </div>
        <label className="field"><span>额外白名单（UID 或用户名，逗号 / 空格 / 换行分隔，可留空）</span>
          <textarea className="textarea" style={{ minHeight: 70 }} placeholder="例如：12, zhangsan" value={mgCfg.uidsText} disabled={!mgCfg.enabled}
            onChange={e => setMgCfg(c => ({ ...c, uidsText: e.target.value }))} />
        </label>
        {(mgCfg.whitelist || []).length > 0 && <div className="meta" style={{ marginBottom: 8 }}>
          当前白名单：{mgCfg.whitelist.map(w => `${w.nickname ? `${w.nickname}（${w.username}）` : w.username} #${w.uid}`).join('、')}
        </div>}
        <button className="btn primary" disabled={mgBusy} onClick={saveMaintGroupSettings}>{mgBusy ? '保存中…' : '保存维护群设置'}</button>

        <div className="divider" />
        <h3 style={{ marginTop: 0 }}>数据前移（全站编号压缩）</h3>
        <p className="meta">勾选要前移的项目，把它们的编号压紧为连续的 1..N，并同步改写所有引用与磁盘目录；执行前会自动备份数据库到 data/。该操作影响面较大，请确认后再执行。</p>
        <div className="row wrap" style={{ gap: 10, marginBottom: 10 }}>
          {shiftOptions.map(o => {
            const on = shiftSel.includes(o.key);
            return <label key={o.key} className="row" style={{ gap: 5, cursor: 'pointer' }}>
              <input type="checkbox" checked={on} onChange={() => setShiftSel(prev => on ? prev.filter(x => x !== o.key) : [...prev, o.key])} />
              <span>{o.label}</span><span className="meta">({o.count})</span>
            </label>;
          })}
          {!shiftOptions.length && <span className="meta">正在加载可前移项…</span>}
        </div>
        <div className="row wrap" style={{ marginBottom: 10 }}>
          <button className="btn sm ghost" onClick={() => setShiftSel(shiftOptions.map(o => o.key))}>全选</button>
          <button className="btn sm ghost" onClick={() => setShiftSel([])}>清空</button>
          <span className="meta">已选 {shiftSel.length} 项</span>
        </div>
        <div className="row wrap">
          <input className="input" placeholder="口令：数据前移" value={shiftPw} onChange={e => setShiftPw(e.target.value)} />
          <button className="btn danger" disabled={shiftPw !== '数据前移' || !shiftSel.length} onClick={async () => {
            const labels = Object.fromEntries(shiftOptions.map(o => [o.key, o.label]));
            if (!(await appConfirm(`确定对选中的 ${shiftSel.length} 项执行数据前移（${shiftSel.map(k => labels[k] || k).join('、')}）？编号会整体重排且不可逆。`, { title: '数据前移', danger: true, confirmText: '执行前移' }))) return;
            try {
              const r = await post('/admin/shift-ids', { password: shiftPw, items: shiftSel });
              const done = Object.entries(r.result || {}).map(([k, n]) => `${labels[k] || k} ${n} 条`).join('、');
              setShiftMsg(`编号前移完成：${done || '无变更'}${r.backup ? `；已备份为 data/${r.backup}` : ''}`);
              toast('编号前移完成', 'success');
              setShiftPw('');
              loadTab('settings');
            } catch (e) { toast(e.message, 'error'); }
          }}>执行前移</button>
        </div>
        {shiftMsg && <div className="meta" style={{ marginTop: 8 }}>{shiftMsg}</div>}
      </Card>}
      </>}
    </div>

    {permUser && permInfo && <Modal title={<span>权限分配 · <span className={`uc-${permUser.name_class || 'gray'}`}>{permUser.username}<UserTag value={permUser.tag} tone={permUser.name_class} /></span></span>} onClose={() => { setPermUser(null); setPermInfo(null); setPermReason(''); }} width={640}>
      <div className="meta" style={{ marginBottom: 10 }}>勾选即授予对应管理权限；带锁的项目只有超管能改。超级管理员拥有全部权限。权限变更会生成陶片并公示原因。</div>
      <div className="grid cols-2">
        {permDefs.sort((a, b) => a.bit - b.bit).map(p => <label key={p.key} className="row" title={p.desc} style={{ opacity: p.super_only && !permInfo.superuser && me?.level !== 'super' ? .55 : 1 }}>
          <input type="checkbox" disabled={(p.super_only && me?.level !== 'super') || (p.key === 'superadmin' && permUser.uid === 1)}
            checked={!!((permInfo.stored_mask ?? permInfo.mask) & p.bit)}
            onChange={e => setPermInfo(o => {
              const cur = o.stored_mask ?? o.mask;
              const next = e.target.checked ? cur | p.bit : cur & ~p.bit;
              return { ...o, stored_mask: next, mask: next };
            })} />
          <span>{p.name}</span><span className="meta">{p.desc}</span>
        </label>)}
      </div>
      {((permInfo.stored_mask ?? permInfo.mask) !== permOrigMask) && <label className="field" style={{ display: 'block', marginTop: 12 }}>
        <span className="shard-label">变更原因 <i className="req">*</i><span className="shard-label-hint">必填，将公示在陶片页</span></span>
        <textarea className="input" rows={3} maxLength={500} value={permReason} onChange={e => setPermReason(e.target.value)}
          placeholder="例如：通过管理组讨论，任命为比赛管理；或：长期未参与管理，撤销权限。" />
      </label>}
      <div className="divider" />
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="meta">当前身份：{permInfo.superuser ? '超级管理员（全部权限）' : '按勾选项授权'}</span>
        <button className="btn primary" disabled={((permInfo.stored_mask ?? permInfo.mask) !== permOrigMask) && !permReason.trim()} onClick={() => {
          const nextMask = permInfo.stored_mask ?? permInfo.mask;
          if (nextMask === permOrigMask) { setPermUser(null); setPermInfo(null); return; }
          if (!permReason.trim()) return toast('必须填写权限变更原因，原因会公示在陶片上', 'error');
          call(async () => {
            await post(`/admin/users/${permUser.uid}/perms`, { mask: nextMask, reason: permReason.trim() });
            setPermUser(null); setPermInfo(null); setPermReason('');
          }, '权限已更新');
        }}>保存权限</button>
      </div>
    </Modal>}

    {linkForm && <Modal title={linkForm.id ? '编辑友情链接' : '新增友情链接'} onClose={() => setLinkForm(null)}>
      <label className="field"><span>名称</span>
        <input className="input" placeholder="例如：hywOJ" maxLength={80} value={linkForm.title} onChange={e => setLinkForm(f => ({ ...f, title: e.target.value }))} />
      </label>
      <label className="field"><span>链接地址</span>
        <input className="input" placeholder="https://example.com" maxLength={1000} value={linkForm.url} onChange={e => setLinkForm(f => ({ ...f, url: e.target.value }))} />
      </label>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn" onClick={() => setLinkForm(null)}>取消</button>
        <button className="btn primary" onClick={() => call(async () => {
          const title = String(linkForm.title || '').trim();
          const url = String(linkForm.url || '').trim();
          if (!title) throw new Error('请填写链接名称');
          if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('链接需以 http:// 或 https:// 开头');
          const payload = { title, url, sort_order: Number(linkForm.sort_order) || 0 };
          if (linkForm.id) await put(`/admin/links/${linkForm.id}`, payload);
          else await post('/admin/links', payload);
          setLinkForm(null);
          setSite(await get('/site'));
        }, '友情链接已保存')}>保存</button>
      </div>
    </Modal>}

    {annForm && <Modal title={annForm.index !== undefined ? '编辑公告' : '新增公告'} onClose={() => setAnnForm(null)}>
      <label className="field"><span>公告文字</span>
        <input className="input" maxLength={120} placeholder="例如：冬季赛正在报名" value={annForm.text} onChange={e => setAnnForm(f => ({ ...f, text: e.target.value }))} />
      </label>
      <label className="field"><span>链接（可选，站内路径或 http/https）</span>
        <input className="input" placeholder="https://example.com 或 /contests" maxLength={1000} value={annForm.url} onChange={e => setAnnForm(f => ({ ...f, url: e.target.value }))} />
      </label>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn" onClick={() => setAnnForm(null)}>取消</button>
        <button className="btn primary" disabled={!annForm.text.trim()} onClick={() => call(async () => {
          const text = String(annForm.text || '').trim();
          const url = String(annForm.url || '').trim();
          if (url && !/^https?:\/\/\S+$/i.test(url) && !url.startsWith('/')) throw new Error('链接需以 http://、https:// 开头或为站内路径（/ 开头）');
          const list = [...docsContent.announcements];
          const item = { text, url };
          if (annForm.index !== undefined) list[annForm.index] = item; else list.push(item);
          await post('/admin/docs-content', { announcements: list });
          setAnnForm(null);
        }, '公告已保存')}>保存</button>
      </div>
    </Modal>}

    {shardComposer && <ShardComposer
      key={`${shardComposer.type}-${shardComposer.action}-${(shardComposer.uids || []).join(',')}`}
      initial={shardComposer}
      onClose={() => setShardComposer(null)}
      onSaved={() => { setShardComposer(null); loadTab(tab); }}
    />}
  </div>;
}

