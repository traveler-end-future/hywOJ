import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Markdown, UserLink } from '../components/Common.jsx';

const ENTRIES = [
  ['/problems', '题库', '按难度、标签选题，支持三档可见性与题目附件'],
  ['/contests', '比赛', '七种赛制、实时榜单、封榜与 VP'],
  ['/submit/1', '半屏 IDE', '左侧题面右侧编辑器，边读边写'],
  ['/discuss', '讨论区', '学术 / 题目 / 站务三个版块'],
  ['/articles', '专栏', '题解、游记与题目详解'],
  ['/ranking', 'Rating', 'Elo 排名与历史最高分'],
];

export default function Home() {
  const { site, me } = useApp();
  const [contests, setContests] = useState([]);
  const [posts, setPosts] = useState([]);

  useEffect(() => {
    get('/contests?size=5').then(r => setContests(r.contests || [])).catch(() => {});
    get('/discussions?size=5').then(r => setPosts(r.posts || [])).catch(() => {});
  }, []);

  const c = site?.counts || {};
  return (
    <div>
      <motion.div className="hero" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .4 }}>
        <h1>hywOJ · 在线评测系统</h1>
        <p>Node.js 22 后端 · React SPA 前端 · bubblewrap 沙箱评测</p>
        <div className="hero-quote">
          “{site?.quote?.text || '路漫漫其修远兮，吾将上下而求索。'}”
          <span className="meta" style={{ color: 'rgba(255,255,255,.7)', marginLeft: 8 }}>— {site?.quote?.author || '屈原'}</span>
        </div>
      </motion.div>

      <div className="grid cols-4">
        {[
          ['注册用户', c.users], ['公开题目', c.problems], ['提交记录', c.submissions], ['比赛场次', c.contests],
        ].map(([label, n], i) => (
          <motion.div key={label} className="card stat-box" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .06 * i }}>
            <b>{n ?? '—'}</b><span>{label}</span>
          </motion.div>
        ))}
      </div>

      <div className="grid cols-2">
        <Card title="快速开始" extra={<span className="meta">选择你想做的事</span>}>
          <div className="grid cols-2">
            {ENTRIES.map(([to, name, desc]) => (
              <motion.div key={to} whileHover={{ y: -3 }}>
                <Link to={to} className="card tight" style={{ margin: 0, display: 'block', height: '100%' }}>
                  <b style={{ color: 'var(--primary)' }}>{name} →</b>
                  <div className="meta" style={{ marginTop: 5 }}>{desc}</div>
                </Link>
              </motion.div>
            ))}
          </div>
          {!me && site?.registration_open !== false && <div className="text-center" style={{ marginTop: 18 }}>
            <Link to="/register" className="btn primary lg">立即注册 · 首个账号即超级管理员</Link>
          </div>}
        </Card>

        <div>
          <Card title="近期比赛" extra={<Link to="/contests" className="meta">查看全部 →</Link>}>
            {contests.length ? <div className="table-wrap"><table className="tbl">
              <thead><tr><th>比赛</th><th>状态</th><th>赛制</th></tr></thead>
              <tbody>{contests.map(x => <tr key={x.id}>
                <td><Link to={`/contest/${x.id}`}>{x.title}</Link></td>
                <td><span className={`tag ${x.phase === 'running' ? 'green' : x.phase === 'before' ? 'orange' : 'grey'}`}>{x.phase === 'running' ? '进行中' : x.phase === 'before' ? '未开始' : '已结束'}</span></td>
                <td className="meta">{x.rule}</td>
              </tr>)}</tbody>
            </table></div> : <div className="meta">暂无比赛</div>}
          </Card>
          <Card title="最新讨论" extra={<Link to="/discuss" className="meta">更多 →</Link>}>
            {posts.length ? posts.map(p => <div key={p.id} style={{ padding: '6px 0', borderBottom: '1px solid #f0f3f8' }}>
              <Link to={`/discussion/${p.id}`}>{p.title}</Link>
              <span className="meta" style={{ float: 'right' }}><UserLink uid={p.uid} name={p.username} /></span>
            </div>) : <div className="meta">还没有讨论</div>}
          </Card>
        </div>
      </div>

      <Card title="友情链接" tight>
        <div className="links">{(site?.links || []).map(l => <a key={l.url} href={l.url} target="_blank" rel="noreferrer">🔗 {l.title}</a>)}</div>
      </Card>
    </div>
  );
}
