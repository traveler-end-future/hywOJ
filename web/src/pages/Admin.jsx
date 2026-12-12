import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Modal, Pager, Empty, StatusTag, UserLink } from '../components/Common.jsx';

const TABS = [
  ['overview', '概览'], ['users', '用户管理'], ['submissions', '提交管理'],
  ['audits', '题解审核'], ['sandbox', '评测与沙箱'], ['snapshots', '数据快照'], ['settings', '站点设置'],
];
const PERMS = [
  ['problem', '题目管理'], ['contest', '比赛管理'], ['discuss', '讨论管理'], ['ticket', '工单&用户'],
  ['solution', '题解审核'], ['rejudge', '重测管理'], ['submit', '提交管理'],
];

export default function Admin() {
  const { me, toast } = useApp();
  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState({ users: [], total: 0 });
  const [uq, setUq] = useState({ q: '', page: 1, size: 20 });
  const [subs, setSubs] = useState({ submissions: [], total: 0 });
  const [sq, setSq] = useState({ page: 1, size: 30 });
  const [selected, setSelected] = useState([]);
  const [audits, setAudits] = useState([]);
  const [sandbox, setSandbox] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [settings, setSettings] = useState({});
  const [permUser, setPermUser] = useState(null);
  const [permForm, setPermForm] = useState({});

  const isAdmin = me && ['admin', 'senior', 'super'].includes(me.level);
  useEffect(() => { if (isAdmin) loadTab(tab); }, [tab, isAdmin]);

  async function loadTab(t) {
    try {
      if (t === 'overview') setOverview(await get('/admin/overview'));
      if (t === 'users') setUsers(await get(`/admin/users?q=${encodeURIComponent(uq.q)}&page=${uq.page}&size=${uq.size}`));
      if (t === 'submissions') setSubs(await get(`/submissions?page=${sq.page}&size=${sq.size}&vp=all`));
      if (t === 'audits') setAudits((await get('/admin/audits')).articles || []);
      if (t === 'sandbox') setSandbox(await get('/admin/sandbox'));
      if (t === 'snapshots') setSnapshots((await get('/admin/snapshots')).snapshots || []);
      if (t === 'settings') setSettings((await get('/admin/settings')).settings || {});
    } catch (e) { toast(e.message, 'error'); }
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
      </Card>}

      {tab === 'users' && <Card title="用户管理" extra={<input className="input" style={{ width: 220 }} placeholder="搜索用户" value={uq.q} onChange={e => setUq(o => ({ ...o, q: e.target.value, page: 1 }))} onKeyDown={e => e.key === 'Enter' && loadTab('users')} />}>
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th>UID</th><th>用户名</th><th>身份</th><th>Rating</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{users.users?.map(u => <tr key={u.uid}>
            <td className="num">{u.uid}</td><td><UserLink uid={u.uid} name={u.username} nickname={u.nickname} /></td>
            <td className="meta">{{ super: '超管', senior: '高级管理', admin: '管理员', user: '普通用户' }[u.level]}</td>
            <td className="num">{u.rating}</td>
            <td>{u.is_banned ? <span className="tag red">封禁</span> : u.is_muted ? <span className="tag orange">禁言</span> : <span className="tag green">正常</span>}</td>
            <td><div className="row wrap">
              {u.uid !== 1 && <button className="btn sm" onClick={() => { setPermUser(u); setPermForm({ ...u.perms, is_senior: u.is_senior }); }}>权限</button>}
              {u.uid !== 1 && <button className="btn sm" onClick={() => call(() => post(`/admin/users/${u.uid}/ban`, { banned: !u.is_banned }), u.is_banned ? '已解封' : '已封禁')}>{u.is_banned ? '解封' : '封禁'}</button>}
              {u.uid !== 1 && <button className="btn sm" onClick={() => call(() => post(`/admin/users/${u.uid}/mute`, { days: window.prompt('禁言天数（0=永久）', '7') || 0, reason: '' }), '已禁言')}>禁言</button>}
            </div></td>
          </tr>)}</tbody>
        </table></div>
        <Pager page={uq.page} size={uq.size} total={users.total} onChange={page => { setUq(o => ({ ...o, page })); setTimeout(() => loadTab('users'), 0); }} />
      </Card>}

      {tab === 'submissions' && <Card title="提交管理" extra={<div className="row">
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
            <td><Link to={`/submission/${s.id}`}>#{s.id}</Link></td><td>{s.username}</td>
            <td>#{s.problem_id}</td><td><StatusTag value={s.status} /></td><td>{s.score}</td><td className="meta">{s.created_at}</td>
          </tr>)}</tbody>
        </table></div>
        <Pager page={sq.page} size={sq.size} total={subs.total} onChange={page => { setSq(o => ({ ...o, page })); setTimeout(() => loadTab('submissions'), 0); }} />
      </Card>}

      {tab === 'audits' && <Card title="待审题解">
        {audits.length ? audits.map(a => <div key={a.id} className="row" style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
          <div className="col"><Link to={`/article/${a.id}`}>{a.title}</Link><div className="meta">{a.username} · {a.created_at}</div></div>
          <button className="btn sm primary" onClick={() => call(() => post(`/articles/${a.id}/audit`, { approve: true }), '已通过')}>通过</button>
          <button className="btn sm" onClick={() => call(() => post(`/articles/${a.id}/audit`, { approve: false, note: window.prompt('驳回理由', '') || '' }), '已驳回')}>驳回</button>
        </div>) : <Empty text="没有待审题解" />}
      </Card>}

      {tab === 'sandbox' && <div>
        <Card title="评测沙箱" extra={<span className="meta">{sandbox?.info?.backend || '—'}</span>}>
          {sandbox && <>
            <div className="grid cols-4">
              <div><div className="meta">后端</div>{sandbox.info.backend}</div>
              <div><div className="meta">bwrap</div>{sandbox.info.bwrap || '未安装'}</div>
              <div><div className="meta">ojruns</div>{sandbox.info.runner || '未编译'}</div>
              <div><div className="meta">队列</div>{sandbox.queued ?? '—'}</div>
            </div>
            <div className="divider" />
            <div className="row wrap">
              <button className="btn" onClick={async () => { const r = await get('/admin/sandbox'); toast(r.checks.map(c => `${c.name}: ${c.ok ? 'OK' : '×'}`).join(' · ')); }}>运行自检</button>
              <button className="btn" onClick={() => call(() => post('/admin/judge/pause', { paused: true }), '评测已暂停')}>暂停评测</button>
              <button className="btn primary" onClick={() => call(() => post('/admin/judge/pause', { paused: false }), '评测已恢复')}>恢复评测</button>
              <button className="btn danger" onClick={() => call(() => post('/admin/judge/stop', {}), '已强制停止')}>强制停止全部</button>
            </div>
          </>}
        </Card>
        <Card title="沙箱异常记录">
          {sandbox?.anomalies?.length ? <div className="table-wrap"><table className="tbl">
            <thead><tr><th>时间</th><th>类型</th><th>提交</th><th>详情</th></tr></thead>
            <tbody>{sandbox.anomalies.map((a, i) => <tr key={i}><td className="meta">{a.time || ''}</td><td>{a.kind}</td><td>#{a.sid || '—'}</td><td className="meta">{a.detail}</td></tr>)}</tbody>
          </table></div> : <div className="meta">暂无异常</div>}
        </Card>
      </div>}

      {tab === 'snapshots' && <Card title="数据快照" extra={<button className="btn primary sm" onClick={() => call(() => post('/admin/snapshots', {}), '快照已创建')}>创建新快照</button>}>
        {snapshots.length ? <div className="table-wrap"><table className="tbl">
          <thead><tr><th>文件名</th><th>大小</th><th>创建时间</th><th>操作</th></tr></thead>
          <tbody>{snapshots.map(s => <tr key={s.name}><td>{s.name}</td><td className="meta">{Math.round(s.size / 1048576)} MB</td><td className="meta">{s.created_at}</td>
            <td><a className="btn sm" href={`/api/admin/snapshots/${encodeURIComponent(s.name)}`}>下载</a></td></tr>)}</tbody>
        </table></div> : <Empty text="暂无快照" />}
      </Card>}

      {tab === 'settings' && <Card title="站点设置">
        <label className="field"><span>注册开关</span>
          <select className="select" value={settings.registration || '1'} onChange={e => setSettings(s => ({ ...s, registration: e.target.value }))}>
            <option value="1">开放注册</option><option value="0">关闭注册</option>
          </select></label>
        <button className="btn primary" onClick={() => call(() => post('/admin/settings', settings), '设置已保存')}>保存设置</button>
        <div className="divider" />
        <div className="meta">数据目录：data/ · 快照目录：run/snapshots/ · 首次注册的账号（UID 1）为超级管理员。</div>
      </Card>}
    </div>

    {permUser && <Modal title={`权限分配 · ${permUser.username}`} onClose={() => setPermUser(null)}>
      <div className="grid cols-2">
        {PERMS.map(([key, label]) => <label key={key} className="row">
          <input type="checkbox" checked={!!permForm[key]} onChange={e => setPermForm(f => ({ ...f, [key]: e.target.checked }))} /> {label}
        </label>)}
        {me?.level === 'super' && <label className="row"><input type="checkbox" checked={!!permForm.is_senior} onChange={e => setPermForm(f => ({ ...f, is_senior: e.target.checked }))} /> 高级管理</label>}
      </div>
      <div className="divider" />
      <div className="text-right"><button className="btn primary" onClick={() => call(async () => {
        await post(`/admin/users/${permUser.uid}/perms`, permForm);
        if (me?.level === 'super') await post(`/admin/users/${permUser.uid}/senior`, { on: !!permForm.is_senior });
        setPermUser(null);
      }, '权限已更新')}>保存权限</button></div>
    </Modal>}
  </div>;
}
