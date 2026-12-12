import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Modal, Pager, Empty, StatusTag, UserLink } from '../components/Common.jsx';

const TABS = [
  ['overview', '概览'], ['users', '用户管理'], ['submissions', '提交与重测'],
  ['discuss', '讨论管理'], ['audits', '题解审核'], ['sandbox', '评测与沙箱'], ['snapshots', '数据快照'],
  ['update', '更新服务'], ['shift', '编号前移'], ['paint', '冬日绘版'], ['links', '友情链接'], ['settings', '站点设置'],
];

const hex = n => '0x' + (Number(n) >>> 0).toString(16).toUpperCase().padStart(4, '0');

export default function Admin() {
  const { me, toast, setSite } = useApp();
  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState({ users: [], total: 0 });
  const [uq, setUq] = useState({ q: '', page: 1, size: 20 });
  const [subs, setSubs] = useState({ submissions: [], total: 0 });
  const [discuss, setDiscuss] = useState({ posts: [], total: 0 });
  const [sq, setSq] = useState({ page: 1, size: 30 });
  const [selected, setSelected] = useState([]);
  const [audits, setAudits] = useState([]);
  const [sandbox, setSandbox] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [settings, setSettings] = useState({});
  const [permDefs, setPermDefs] = useState([]);
  const [permUser, setPermUser] = useState(null);
  const [permInfo, setPermInfo] = useState(null);
  const [job, setJob] = useState(null);
  const [rejudgeForm, setRejudgeForm] = useState({ kind: 'all', target: '', status_filter: '' });
  const [bulk, setBulk] = useState({ action: 'ban', spec: '', reason: '', confirm: '' });
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateForm, setUpdateForm] = useState({ repo: '', password: '' });
  const [shiftPw, setShiftPw] = useState('');
  const [importFile, setImportFile] = useState(null);
  const [importPw, setImportPw] = useState('');
  const [serverSnap, setServerSnap] = useState('');
  const [paintKeys, setPaintKeys] = useState([]);
  const [paintUid, setPaintUid] = useState('');
  const [paintStatus, setPaintStatus] = useState(null);
  const [links, setLinks] = useState([]);
  const [linkForm, setLinkForm] = useState(null);

  const isAdmin = me && ['admin', 'senior', 'super'].includes(me.level);
  useEffect(() => { if (isAdmin) loadTab(tab); }, [tab, isAdmin]);
  useEffect(() => { if (isAdmin) get('/me/permissions').then(d => setPermDefs(d.permissions)).catch(() => {}); }, [isAdmin]);

  async function loadTab(t) {
    try {
      if (t === 'overview') setOverview(await get('/admin/overview'));
      if (t === 'users') setUsers(await get(`/admin/users?q=${encodeURIComponent(uq.q)}&page=${uq.page}&size=${uq.size}`));
      if (t === 'submissions') { setSubs(await get(`/submissions?page=${sq.page}&size=${sq.size}&vp=all`)); setJob(null); }
      if (t === 'discuss') setDiscuss(await get(`/discussions?page=1&size=100`));
      if (t === 'audits') setAudits((await get('/admin/audits')).articles || []);
      if (t === 'sandbox') setSandbox(await get('/admin/sandbox'));
      if (t === 'snapshots') setSnapshots((await get('/admin/snapshots')).snapshots || []);
      if (t === 'update') setUpdateInfo(await get('/admin/update-info'));
      if (t === 'paint') {
        setPaintKeys((await get('/admin/paint/keys')).keys || []);
        setPaintStatus(await get('/admin/paint/status'));
      }
      if (t === 'links') setLinks((await get('/admin/links')).links || []);
      if (t === 'settings') setSettings((await get('/admin/settings')).settings || {});
    } catch (e) { toast(e.message, 'error'); }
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

  return <div className="grid" style={{ gridTemplateColumns: '190px minmax(0,1fr)' }}>
    <Card tight>
      {TABS.map(([k, label]) => <button key={k} className={`btn ${tab === k ? 'primary' : 'ghost'}`} style={{ width: '100%', marginBottom: 5, textAlign: 'left' }} onClick={() => setTab(k)}>{label}</button>)}
      {me && <Link to="/settings" className="btn ghost" style={{ width: '100%', textAlign: 'left' }}>个人设置</Link>}
    </Card>

    <div>
      {tab === 'overview' && <Card title="站点概览">
        {overview ? <div className="grid cols-4">
          {[['用户', overview.users], ['题目', overview.problems], ['提交', overview.submissions], ['比赛', overview.contests],
            ['讨论帖', overview.discussions], ['待处理工单', overview.tickets], ['待审题解', overview.pending_articles]].map(([k, v]) => (
            <div key={k} className="stat-box"><b>{v}</b><span>{k}</span></div>
          ))}
        </div> : '加载中…'}
        <div className="divider" />
        <div className="meta">当前存储掩码：{hex(me?.stored_perm_mask ?? me?.perm_mask ?? 0)} · 有效权限：{me?.level === 'super' ? '全部' : hex(me?.perm_mask || 0)} · 身份：{{ super: '超级管理员', senior: '高级管理', admin: '管理员', user: '普通用户' }[me?.level]}</div>
      </Card>}

      {tab === 'users' && <>
        <Card title="用户管理" extra={<input className="input" style={{ width: 220 }} placeholder="搜索用户" value={uq.q} onChange={e => setUq(o => ({ ...o, q: e.target.value, page: 1 }))} onKeyDown={e => e.key === 'Enter' && loadTab('users')} />}>
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>UID</th><th>用户名</th><th>身份</th><th>掩码</th><th>Rating</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>{users.users?.map(u => <tr key={u.uid}>
              <td className="num">{u.uid}</td><td><UserLink uid={u.uid} name={u.username} nickname={u.nickname} /></td>
              <td className="meta">{{ super: '超管', senior: '高级管理', admin: '管理员', user: '普通用户' }[u.level]}</td>
              <td className="num meta">{hex(u.stored_perm_mask ?? u.perm_mask)}</td>
              <td className="num">{u.rating}</td>
              <td>{u.is_banned ? <span className="tag red">封禁</span> : u.is_muted ? <span className="tag orange">禁言</span> : <span className="tag green">正常</span>}</td>
              <td><div className="row wrap">
                {u.uid !== 1 && <button className="btn sm" onClick={async () => {
                  setPermUser(u);
                  try { setPermInfo(await get(`/admin/users/${u.uid}/perms`)); } catch (e) { toast(e.message, 'error'); }
                }}>权限</button>}
                {u.uid !== 1 && <button className="btn sm" onClick={() => call(async () => post(`/admin/users/${u.uid}/rename`, { username: window.prompt('新用户名', u.username) }), '已改名')}>改名</button>}
                {u.uid !== 1 && <button className="btn sm" onClick={() => call(() => post(`/admin/users/${u.uid}/ban`, { banned: !u.is_banned }), u.is_banned ? '已解封' : '已封禁')}>{u.is_banned ? '解封' : '封禁'}</button>}
                {u.uid !== 1 && <button className="btn sm" onClick={() => call(() => post(`/admin/users/${u.uid}/mute`, { days: window.prompt('禁言天数（0=永久）', '7') || 0, reason: '' }), '已禁言')}>禁言</button>}
              </div></td>
            </tr>)}</tbody>
          </table></div>
          <Pager page={uq.page} size={uq.size} total={users.total} onChange={page => { setUq(o => ({ ...o, page })); loadTab('users'); }} />
        </Card>
        <Card title="批量 UID 操作">
          <div className="row wrap">
            <select className="select" value={bulk.action} onChange={e => setBulk({ ...bulk, action: e.target.value })}>
              <option value="ban">封禁</option><option value="unban">解封</option><option value="delete">彻底删除</option>
            </select>
            <input className="input" placeholder="UID，如 12 或 20-40" value={bulk.spec} onChange={e => setBulk({ ...bulk, spec: e.target.value })} />
            <input className="input" placeholder="原因" value={bulk.reason} onChange={e => setBulk({ ...bulk, reason: e.target.value })} />
            {bulk.action === 'delete' && <input className="input" placeholder="口令：删除" value={bulk.confirm} onChange={e => setBulk({ ...bulk, confirm: e.target.value })} />}
            <button className="btn primary" onClick={() => call(() => post('/admin/users/uid-bulk', bulk), '批量操作完成')}>执行</button>
          </div>
        </Card>
      </>}

      {tab === 'submissions' && <>
        <Card title="批量重测" extra={<button className="btn sm" onClick={() => loadTab('submissions')}>刷新</button>}>
          <div className="row wrap">
            <select className="select" value={rejudgeForm.kind} onChange={e => setRejudgeForm({ ...rejudgeForm, kind: e.target.value })}>
              <option value="all">全站</option><option value="problem">按题目</option>
              <option value="contest">按比赛</option><option value="user">按用户</option>
            </select>
            {rejudgeForm.kind !== 'all' && <input className="input" placeholder="目标 ID" value={rejudgeForm.target} onChange={e => setRejudgeForm({ ...rejudgeForm, target: e.target.value })} />}
            <input className="input" placeholder="状态过滤（可选）" value={rejudgeForm.status_filter} onChange={e => setRejudgeForm({ ...rejudgeForm, status_filter: e.target.value })} />
            <button className="btn primary" onClick={async () => {
              try {
                const res = await post('/admin/rejudge-jobs', { ...rejudgeForm, label: rejudgeForm.kind + ':' + rejudgeForm.target });
                toast(`已排队 ${res.count} 条`, 'success'); pollJob('rejudge', res.job);
              } catch (e) { toast(e.message, 'error'); }
            }}>开始重测</button>
          </div>
          {job && <div className="rulebox" style={{ marginTop: 10 }}>{job.text}（{job.pct}%）</div>}
        </Card>
        <Card title="提交记录" extra={<div className="row">
          <button className="btn sm" disabled={!selected.length} onClick={() => call(async () => {
            for (const id of selected) await post(`/admin/rejudge/${id}`, {});
            setSelected([]);
          }, '已加入重测队列')}>重测选中</button>
          <button className="btn sm danger" disabled={!selected.length} onClick={() => call(async () => { await post('/admin/submissions/delete', { ids: selected }); setSelected([]); }, '已删除')}>删除选中</button>
        </div>}>
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th style={{ width: 36 }}></th><th>ID</th><th>用户</th><th>题目</th><th>状态</th><th>得分</th><th>时间</th></tr></thead>
            <tbody>{subs.submissions?.map(s => <tr key={s.id}>
              <td><input type="checkbox" checked={selected.includes(s.id)} onChange={e => setSelected(v => e.target.checked ? [...v, s.id] : v.filter(x => x !== s.id))} /></td>
              <td><Link to={`/submission/${s.id}`}>#{s.id}</Link></td><td><UserLink uid={s.uid} name={s.username} /></td>
              <td>#{s.problem_id}</td><td><StatusTag value={s.status} /></td><td>{s.score}</td><td className="meta">{s.created_at}</td>
            </tr>)}</tbody>
          </table></div>
          <Pager page={sq.page} size={sq.size} total={subs.total} onChange={page => { setSq(o => ({ ...o, page })); setTimeout(() => loadTab('submissions'), 0); }} />
        </Card>
      </>}

      {tab === 'discuss' && <Card title="讨论管理" extra={<button className="btn sm" onClick={() => loadTab('discuss')}>刷新</button>}>
        <p className="meta">版块可在下拉框直接修改（改为题目版会询问题号）；置顶/删除操作后留在本面板。</p>
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th>ID</th><th>版块</th><th>标题</th><th>作者</th><th>操作</th></tr></thead>
          <tbody>{discuss.posts?.map(p => <tr key={p.id}>
            <td>{p.id}</td>
            <td>{me?.perms?.discuss || me?.level === 'super' ? <select className="select" style={{ padding: '3px 6px', fontSize: 13, maxWidth: 120 }}
              value={p.board} onChange={e => {
                let pid = 0;
                if (e.target.value === 'problem') {
                  const v = window.prompt('改为题目版：输入题目编号', p.problem_id || '');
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
                <button className="btn sm danger" onClick={() => { if (confirm('删除该讨论？')) call(() => del(`/discussions/${p.id}`), '已删除'); }}>删除</button>
              </>}
            </td>
          </tr>)}</tbody>
        </table></div>
        {!discuss.posts?.length && <Empty text="暂无讨论" />}
      </Card>}

      {tab === 'audits' && <Card title="待审题解">
        {audits.length ? audits.map(a => <div key={a.id} className="row" style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
          <div className="col"><Link to={`/article/${a.id}`}>{a.title}</Link><div className="meta"><UserLink uid={a.uid} name={a.username} /> · {a.created_at}</div></div>
          <button className="btn sm primary" onClick={() => call(() => post(`/articles/${a.id}/audit`, { approve: true }), '已通过')}>通过</button>
          <button className="btn sm" onClick={() => call(() => post(`/articles/${a.id}/audit`, { approve: false, note: window.prompt('驳回理由', '') || '' }), '已驳回')}>驳回</button>
        </div>) : <Empty text="没有待审题解" />}
      </Card>}

      {tab === 'sandbox' && <div>
        <Card title="评测沙箱" extra={<button className="btn sm" onClick={() => call(() => get('/admin/sandbox-bench').then(r => setSandbox({ ...sandbox, checks: r.checks })), '自检完成')}>运行自检</button>}>
          {sandbox && <>
            <div className="grid cols-4">
              <div><div className="meta">后端</div>{sandbox.info?.backend}</div>
              <div><div className="meta">bwrap</div>{sandbox.info?.bwrap || '未安装'}</div>
              <div><div className="meta">ojruns</div>{sandbox.info?.runner || '未编译'}</div>
              <div><div className="meta">队列</div>{sandbox.queued ?? '—'}</div>
            </div>
            <div className="divider" />
            <div className="row wrap">
              <button className="btn" onClick={() => call(() => post('/admin/judge/pause', { paused: true }), '评测已暂停')}>暂停评测</button>
              <button className="btn primary" onClick={() => call(() => post('/admin/judge/pause', { paused: false }), '评测已恢复')}>恢复评测</button>
              <button className="btn danger" onClick={() => call(() => post('/admin/judge/stop', {}), '已强制停止')}>强制停止全部</button>
            </div>
            {sandbox.checks && <div className="rulebox" style={{ marginTop: 10 }}>{sandbox.checks.map(c => `${c.name}: ${c.ok ? 'OK' : '×'}`).join(' · ')}</div>}
          </>}
        </Card>
        <Card title="沙箱异常记录">
          {sandbox?.anomalies?.length ? <div className="table-wrap"><table className="tbl">
            <thead><tr><th>时间</th><th>类型</th><th>提交</th><th>详情</th></tr></thead>
            <tbody>{sandbox.anomalies.map((a, i) => <tr key={i}><td className="meta">{a.time || ''}</td><td>{a.kind}</td><td>#{a.sid || '—'}</td><td className="meta">{a.detail}</td></tr>)}</tbody>
          </table></div> : <div className="meta">暂无异常</div>}
        </Card>
      </div>}

      {tab === 'snapshots' && <>
        <Card title="数据快照" extra={<button className="btn primary sm" onClick={async () => {
          try { const r = await post('/admin/snapshot-jobs', {}); toast('快照任务已启动', 'success'); pollJob('snapshot', r.job); }
          catch (e) { toast(e.message, 'error'); }
        }}>创建新快照</button>}>
          {job && <div className="rulebox">{job.text}（{job.pct}%）</div>}
          {snapshots.length ? <div className="table-wrap"><table className="tbl">
            <thead><tr><th>文件名</th><th>大小</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody>{snapshots.map(s => <tr key={s.name}><td>{s.name}</td><td className="meta">{Math.round(s.size / 1048576)} MB</td><td className="meta">{s.created_at}</td>
              <td><a className="btn sm" href={`/api/admin/snapshots/${encodeURIComponent(s.name)}`}>下载</a>
                <button className="btn sm" onClick={() => setServerSnap(s.name)}>选为导入源</button></td></tr>)}</tbody>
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
        <Card title="在线更新" extra={<span className="meta">{updateInfo?.head || '—'}</span>}>
          {updateInfo && <div className="rulebox">
            仓库：<code>{updateInfo.repo}</code> · 分支：<code>{updateInfo.branch}</code> · 当前提交：<code>{updateInfo.head || '—'}</code><br />
            本地改动：{updateInfo.dirty || 0} 个 · 重启方式：{updateInfo.restart_mode || 'execv'} · 自动生效：{updateInfo.auto_reload ? '是' : '否'}
            {updateInfo.error && <div className="err">{updateInfo.error}</div>}
          </div>}
          <div className="row wrap" style={{ marginTop: 10 }}>
            <input className="input" style={{ width: 320 }} placeholder="仓库地址（留空用默认）" value={updateForm.repo} onChange={e => setUpdateForm({ ...updateForm, repo: e.target.value })} />
            <input className="input" placeholder="口令：更新服务" value={updateForm.password} onChange={e => setUpdateForm({ ...updateForm, password: e.target.value })} />
            <button className="btn primary" disabled={updateForm.password !== '更新服务'} onClick={async () => {
              try { const r = await post('/admin/update', updateForm); toast('更新任务已启动', 'success'); pollJob('update', r.job); }
              catch (e) { toast(e.message, 'error'); }
            }}>拉取并同步</button>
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

      {tab === 'shift' && <Card title="全站编号前移">
        <p className="meta">把用户、题目、比赛、提交等编号压紧为连续的 1..N，并同步改写所有引用与磁盘目录。执行前会备份数据库。</p>
        <div className="row wrap">
          <input className="input" placeholder="口令：数据前移" value={shiftPw} onChange={e => setShiftPw(e.target.value)} />
          <button className="btn danger" disabled={shiftPw !== '数据前移'} onClick={async () => {
            try { const r = await post('/admin/shift-ids', { password: shiftPw }); toast('编号前移完成', 'success'); setShiftPw(''); console.log(r.result); }
            catch (e) { toast(e.message, 'error'); }
          }}>执行前移</button>
        </div>
      </Card>}

      {tab === 'paint' && <>
        <Card title="❄ 冬日绘版 · 运行状态">
          {paintStatus ? <>
            <div className="row wrap" style={{ gap: 12, marginBottom: 12 }}>
              <span className={'tag ' + (paintStatus.enabled ? 'green' : 'grey')}>{paintStatus.enabled ? '已启用' : '已关闭'}</span>
              <span className={'tag ' + (paintStatus.running ? 'green' : 'red')}>{paintStatus.running ? '后端运行中' : '后端未运行'}</span>
              {paintStatus.pid && <span className="meta">PID {paintStatus.pid}</span>}
              <span className="meta">端口 {paintStatus.port}</span>
            </div>
            <div className="meta" style={{ marginBottom: 12 }}>
              数据目录 {paintStatus.data_dir} · {paintStatus.data_files || 0} 个文件 · {((paintStatus.data_bytes || 0) / 1048576).toFixed(2)} MiB
              {!paintStatus.binary_exists && ' · ⚠ 后端未编译，请先运行 bash build-paintboard.sh'}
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
              <button className="btn danger" onClick={() => {
                if (!confirm('确定清零画板数据库？这会删除全部绘画与 Token 并重新初始化默认图案，此操作不可撤销！')) return;
                call(async () => {
                  const r = await post('/admin/paint/reset', {});
                  toast(`数据库已清零${r.restarted ? '并重启画板' : ''}`);
                });
              }}>清零数据库</button>
            </div>
            {paintStatus.memory && <>
              <div className="divider" />
              <div className="meta" style={{ marginBottom: 6 }}>内存估算</div>
              <div className="meta" style={{ lineHeight: 1.8 }}>
                画布 {paintStatus.memory.board.width} × {paintStatus.memory.board.height}（{paintStatus.memory.board.pixels.toLocaleString()} 像素）· 单个 WebSocket 消息上限 {(paintStatus.memory.ws_packet_limit_bytes / 1024).toFixed(0)} KB<br />
                服务端常驻约 {paintStatus.memory.server.estimated_resident_mib} MiB（像素缓冲 {(paintStatus.memory.server.rgba_bytes / 1048576).toFixed(1)} + 影子缓冲 {(paintStatus.memory.server.shadow_rgb_bytes / 1048576).toFixed(1)} MiB，另每次取图约 {(paintStatus.memory.server.transient_snapshot_bytes / 1048576).toFixed(1)} MiB 临时缓冲）<br />
                浏览器每个标签页约 {paintStatus.memory.browser.estimated_mib} MiB · 磁盘快照保留约 29 MiB
              </div>
            </>}
          </> : <div className="meta">加载中…</div>}
        </Card>
        <Card title="❄ 冬日绘版 · Access Key">
          <div className="meta" style={{ marginBottom: 12 }}>
            超级管理员可为任意 UID 签发多个 Access Key；签发后自动复制到剪贴板。普通用户只能在画板页申请，每人一个。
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
          <div className="table-wrap"><table className="tbl">
            <thead><tr><th>ID</th><th>UID</th><th>Access Key</th><th>类型</th><th>状态</th><th>签发时间</th><th>操作</th></tr></thead>
            <tbody>{paintKeys.map(k => <tr key={k.id}>
              <td className="num">{k.id}</td><td className="num">{k.uid}</td>
              <td><code>{k.access_key}</code></td>
              <td>{k.kind === 'admin' ? '管理员签发' : '用户自申请'}</td>
              <td>{k.revoked ? '已撤销' : '有效'}</td>
              <td className="meta">{k.created_at}</td>
              <td><div className="row" style={{ gap: 6 }}>
                <button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(k.access_key); toast('已复制'); } catch { toast('复制失败', 'error'); } }}>复制</button>
                {!k.revoked && <button className="btn sm danger" onClick={() => call(() => post(`/admin/paint/keys/${k.id}/revoke`, {}), '已撤销')}>撤销</button>}
              </div></td>
            </tr>)}</tbody>
          </table></div>
          {!paintKeys.length && <Empty text="暂无 Access Key" />}
        </Card>
      </>}
      {tab === 'links' && <>
        <Card title="友情链接" extra={<button className="btn sm primary" onClick={() => setLinkForm({ title: '', url: '', sort_order: links.length })}>新增链接</button>}>
          <div className="meta" style={{ marginBottom: 10 }}>首页「友情链接」卡片直接读取这里的配置，保存后立即生效。</div>
          <div className="table-wrap"><table className="tbl">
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
          </table></div>
          {!links.length && <Empty text="暂无友情链接" />}
        </Card>
      </>}
      {tab === 'settings' && <Card title="站点设置">
        <label className="field"><span>注册开关</span>
          <select className="select" value={settings.registration || '1'} onChange={e => setSettings(s => ({ ...s, registration: e.target.value }))}>
            <option value="1">开放注册</option><option value="0">关闭注册</option>
          </select></label>
        <button className="btn primary" onClick={() => call(() => post('/admin/settings', settings), '设置已保存')}>保存设置</button>
        <div className="divider" />
        <div className="meta">权限系统：2^n 位掩码 · 当前掩码 {hex(me?.perm_mask || 0)} · 数据目录 data/ · 快照目录 run/snapshots/。</div>
      </Card>}
    </div>

    {permUser && permInfo && <Modal title={`权限分配 · ${permUser.username} · ${hex(permInfo.stored_mask ?? permInfo.mask)}`} onClose={() => { setPermUser(null); setPermInfo(null); }} width={640}>
      <div className="meta" style={{ marginBottom: 10 }}>权限掩码按 2^n 编码：bit0（2^0=1）为超级管理员，只需这一位即隐式拥有全部管理权限；其余位无需标记。带锁的位只有超管能改。</div>
      <div className="grid cols-2">
        {permDefs.sort((a, b) => a.bit - b.bit).map(p => <label key={p.key} className="row" title={p.desc} style={{ opacity: p.super_only && !permInfo.superuser && me?.level !== 'super' ? .55 : 1 }}>
          <input type="checkbox" disabled={(p.super_only && me?.level !== 'super') || (p.key === 'superadmin' && permUser.uid === 1)}
            checked={!!((permInfo.stored_mask ?? permInfo.mask) & p.bit)}
            onChange={e => setPermInfo(o => {
              const cur = o.stored_mask ?? o.mask;
              const next = e.target.checked ? cur | p.bit : cur & ~p.bit;
              return { ...o, stored_mask: next, mask: next };
            })} />
          <span>{p.name}</span><span className="meta">2^{Math.log2(p.bit)}</span>
        </label>)}
      </div>
      <div className="divider" />
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="meta">存储掩码：{permInfo.stored_mask ?? permInfo.mask} · {hex(permInfo.stored_mask ?? permInfo.mask)} · 有效权限：{permInfo.superuser ? '全部' : hex(permInfo.mask)}</span>
        <button className="btn primary" onClick={() => call(async () => {
          await post(`/admin/users/${permUser.uid}/perms`, { mask: permInfo.stored_mask ?? permInfo.mask });
          setPermUser(null); setPermInfo(null);
        }, '权限已更新')}>保存权限</button>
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
  </div>;
}

