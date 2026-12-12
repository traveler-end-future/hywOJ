import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { post } from '../api.js';
import { useApp } from '../context.jsx';
import { Card } from '../components/Common.jsx';

export default function Auth({ mode }) {
  const login = mode === 'login';
  const { setMe, refresh, toast } = useApp();
  const nav = useNavigate();
  const [form, setForm] = useState({ username: '', password: '', nickname: '' });
  const [busy, setBusy] = useState(false);

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post(login ? '/auth/login' : '/auth/register', form);
      setMe(r.me);
      await refresh();
      toast(login ? '登录成功' : `注册成功，UID ${r.uid}`, 'success');
      nav('/');
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusy(false); }
  };

  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  return (
    <div style={{ maxWidth: 460, margin: '40px auto' }}>
      <motion.div initial={{ opacity: 0, scale: .96, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 26 }}>
        <Card>
          <h2 style={{ margin: '0 0 6px', fontSize: 22 }}>{login ? '欢迎回来' : '创建账号'}</h2>
          <div className="meta" style={{ marginBottom: 22 }}>
            {login ? '登录后即可提交代码、参加比赛与参与讨论。' : '第一个注册的账号将自动成为超级管理员。'}
          </div>
          <form onSubmit={submit}>
            <label className="field"><span>用户名 / UID</span>
              <input className="input" value={form.username} onChange={set('username')} autoFocus required placeholder="2~24 位字母、数字、下划线、短横线或点" />
            </label>
            {!login && <label className="field"><span>昵称（可选）</span>
              <input className="input" value={form.nickname} onChange={set('nickname')} placeholder="留空则与用户名相同" />
            </label>}
            <label className="field"><span>密码</span>
              <input className="input" type="password" value={form.password} onChange={set('password')} required placeholder="6~64 位可打印 ASCII 字符" />
            </label>
            <button className="btn primary lg" style={{ width: '100%' }} disabled={busy}>{busy ? '请稍候…' : login ? '登录' : '注册'}</button>
          </form>
          <div className="text-center meta" style={{ marginTop: 18 }}>
            {login ? <>还没有账号？<Link to="/register">立即注册</Link></> : <>已有账号？<Link to="/login">去登录</Link></>}
          </div>
        </Card>
      </motion.div>
    </div>
  );
}
