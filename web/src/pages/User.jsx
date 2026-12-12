import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, put, post } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, StatusTag } from '../components/Common.jsx';

export default function UserPage({ settings = false }) {
  const { uid } = useParams();
  const { me, toast, refresh } = useApp();
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ nickname: '', home_text: '', old_password: '', new_password: '', new_username: '', username_password: '', confirm_name: '' });

  useEffect(() => {
    if (settings && me) { setForm(f => ({ ...f, nickname: me.nickname || '', home_text: me.home_text || '' })); return; }
    if (uid) get(`/users/${uid}`).then(setData).catch(e => toast(e.message, 'error'));
  }, [uid, settings, me]);

  async function saveProfile() {
    try { await put('/me', { nickname: form.nickname, home_text: form.home_text }); toast('已保存', 'success'); refresh(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function savePassword() {
    try { await post('/me/password', { old_password: form.old_password, new_password: form.new_password }); toast('密码已修改', 'success'); setForm(f => ({ ...f, old_password: '', new_password: '' })); }
    catch (e) { toast(e.message, 'error'); }
  }

  if (settings) return <div className="grid cols-2">
    <Card title="个人资料">
      <label className="field"><span>昵称</span><input className="input" value={form.nickname} onChange={e => setForm(f => ({ ...f, nickname: e.target.value }))} /></label>
      <label className="field"><span>个人简介</span><textarea className="textarea" value={form.home_text} onChange={e => setForm(f => ({ ...f, home_text: e.target.value }))} /></label>
      <button className="btn primary" onClick={saveProfile}>保存资料</button>
    </Card>
    <Card title="修改密码">
      <label className="field"><span>原密码</span><input className="input" type="password" value={form.old_password} onChange={e => setForm(f => ({ ...f, old_password: e.target.value }))} /></label>
      <label className="field"><span>新密码</span><input className="input" type="password" value={form.new_password} onChange={e => setForm(f => ({ ...f, new_password: e.target.value }))} /></label>
      <button className="btn primary" onClick={savePassword}>修改密码</button>
    </Card>
    <Card title="修改用户名">
      <div className="meta" style={{ marginBottom: 8 }}>30 天内只能修改一次，所有署名与登录目录会同步更新。</div>
      <label className="field"><span>新用户名</span><input className="input" value={form.new_username} onChange={e => setForm(f => ({ ...f, new_username: e.target.value }))} /></label>
      <label className="field"><span>当前密码</span><input className="input" type="password" value={form.username_password} onChange={e => setForm(f => ({ ...f, username_password: e.target.value }))} /></label>
      <button className="btn primary" onClick={async () => {
        try {
          const r = await post('/me/rename', { username: form.new_username, password: form.username_password });
          toast(r.message, 'success'); refresh();
        } catch (e) { toast(e.message, 'error'); }
      }}>确认改名</button>
    </Card>
    <Card title="申请注销账号">
      <div className="meta" style={{ marginBottom: 8 }}>提交注销工单，由管理员处理；不会直接删除数据。</div>
      <label className="field"><span>输入用户名确认</span><input className="input" value={form.confirm_name} onChange={e => setForm(f => ({ ...f, confirm_name: e.target.value }))} /></label>
      <button className="btn danger" onClick={async () => {
        try { await post('/me/deactivate', { confirm_name: form.confirm_name }); toast('注销申请已提交', 'success'); }
        catch (e) { toast(e.message, 'error'); }
      }}>提交申请</button>
    </Card>
  </div>;

  if (!data) return <Card>加载中…</Card>;
  const u = data.user;
  return <div className="grid cols-2">
    <Card title={u.nickname || u.username} extra={<span className="meta">UID {u.uid}</span>}>
      <div className="grid cols-2">
        <div><div className="meta">用户名</div>@{u.username}</div>
        <div><div className="meta">身份</div>{{ super: '超级管理员', senior: '高级管理', admin: '管理员', user: '普通用户' }[u.level]}</div>
        <div><div className="meta">Rating</div><b style={{ color: 'var(--primary)' }}>{u.rating}</b> <span className="meta">最高 {u.rating_max}</span></div>
        <div><div className="meta">信用分</div>{u.credit}</div>
        <div><div className="meta">注册时间</div>{u.created_at}</div>
        <div><div className="meta">状态</div>{u.is_banned ? <span className="tag red">已封禁</span> : u.is_muted ? <span className="tag orange">禁言中</span> : <span className="tag green">正常</span>}</div>
      </div>
      {u.home_text && <><div className="divider" /><div className="meta">个人简介</div><div>{u.home_text}</div></>}
    </Card>
    <Card title="数据统计">
      <div className="grid cols-2">
        {[['提交数', data.stats.submissions], ['通过数', data.stats.accepted], ['出题数', data.stats.problems], ['文章数', data.stats.articles]].map(([k, v]) => (
          <div key={k} className="stat-box"><b>{v}</b><span>{k}</span></div>
        ))}
      </div>
    </Card>
    <div style={{ gridColumn: '1 / -1' }}>
      <Card title="最近提交">
        {data.recent?.length ? <div className="table-wrap"><table className="tbl">
          <thead><tr><th>编号</th><th>题目</th><th>状态</th><th>得分</th><th>时间</th></tr></thead>
          <tbody>{data.recent.map(s => <tr key={s.id}>
            <td><Link to={`/submission/${s.id}`}>#{s.id}</Link></td>
            <td><Link to={`/problem/${s.problem_id}`}>#{s.problem_id}</Link></td>
            <td><StatusTag value={s.status} /></td><td>{s.score}</td><td className="meta">{s.created_at}</td>
          </tr>)}</tbody>
        </table></div> : <div className="meta">暂无提交</div>}
      </Card>
    </div>
  </div>;
}
