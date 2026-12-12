import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Routes, Route, Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { get, post } from './api.js';
import { AppContext, useApp } from './context.jsx';

import Home from './pages/Home.jsx';
import Auth from './pages/Auth.jsx';
import Problems from './pages/Problems.jsx';
import Problem from './pages/Problem.jsx';
import Submissions from './pages/Submissions.jsx';
import Submission from './pages/Submission.jsx';
import Contests from './pages/Contests.jsx';
import Contest from './pages/Contest.jsx';
import Ranking from './pages/Ranking.jsx';
import Discuss from './pages/Discuss.jsx';
import Discussion from './pages/Discussion.jsx';
import Articles from './pages/Articles.jsx';
import Article from './pages/Article.jsx';
import Tickets from './pages/Tickets.jsx';
import Ticket from './pages/Ticket.jsx';
import Messages from './pages/Messages.jsx';
import UserPage from './pages/User.jsx';
import Admin from './pages/Admin.jsx';
import Paintboard from './pages/Paintboard.jsx';
import Teams from './pages/Teams.jsx';
import Team from './pages/Team.jsx';
import Search from './pages/Search.jsx';
import NotFound from './pages/NotFound.jsx';

const NAV = [
  ['/', '首页'], ['/problems', '题库'], ['/contests', '比赛'], ['/teams', '团队'], ['/search', '搜索'], ['/submissions', '提交记录'],
  ['/ranking', '排名'], ['/discuss', '讨论区'], ['/articles', '专栏'], ['/tickets', '工单'],
  ['/paintboard', '❄ 冬日绘版'],
];

function Topbar() {
  const { me, site, refresh } = useApp();
  const loc = useLocation();
  const navRef = useRef(null);
  const activeRef = useRef(null);
  const [indicator, setIndicator] = useState({ x: 0, w: 0 });

  useEffect(() => {
    const el = activeRef.current;
    const box = navRef.current;
    if (!el || !box) { setIndicator({ x: 0, w: 0 }); return; }
    setIndicator({ x: el.offsetLeft, w: el.offsetWidth });
  }, [loc.pathname, me, site]);

  async function logout() {
    await post('/auth/logout', {});
    await refresh();
    window.location.href = '/';
  }

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link to="/" className="brand"><span className="brand-mark">OJ</span> hywOJ</Link>
        <nav className="nav" ref={navRef}>
          {NAV.filter(([to]) => to !== '/paintboard' || site?.paint_enabled).map(([to, label]) => {
            const active = to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(to);
            return (
              <NavLink key={to} to={to} className={() => `nav-link${active ? ' active' : ''}`} ref={active ? activeRef : null}>
                {label}
              </NavLink>
            );
          })}
          {me && (me.level === 'admin' || me.level === 'senior' || me.level === 'super') && (
            <NavLink to="/admin" className={() => `nav-link${loc.pathname.startsWith('/admin') ? ' active' : ''}`} ref={loc.pathname.startsWith('/admin') ? activeRef : null}>管理面板</NavLink>
          )}
          <motion.span className="nav-indicator" animate={{ x: indicator.x, width: indicator.w }} transition={{ type: 'spring', stiffness: 380, damping: 32 }} />
        </nav>
        <div className="topbar-actions">
          {me ? (
            <>
              <Link to="/messages" className="tb-btn">私信{(site?.unread_messages || 0) > 0 && <span className="badge-dot">{site.unread_messages}</span>}</Link>
              <Link to={`/user/${me.uid}`} className="tb-btn">{me.nickname || me.username}</Link>
              <button className="tb-btn" onClick={logout}>退出</button>
            </>
          ) : (
            <>
              <Link to="/login" className="tb-btn">登录</Link>
              {site?.registration_open !== false && <Link to="/register" className="tb-btn primary">注册</Link>}
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function Toasts({ toasts, remove }) {
  return (
    <div className="toast-wrap">
      <AnimatePresence>
        {toasts.map(t => (
          <motion.div key={t.id} className={`toast ${t.type || ''}`}
            initial={{ opacity: 0, x: 60, scale: .95 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0, x: 40, scale: .95 }}
            transition={{ type: 'spring', stiffness: 380, damping: 30 }}
            onClick={() => remove(t.id)}>{t.text}</motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

const pageVariants = {
  initial: { opacity: 0, y: 18, filter: 'blur(4px)' },
  animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
  exit: { opacity: 0, y: -12, filter: 'blur(3px)' },
};

export default function App() {
  const [me, setMe] = useState(null);
  const [site, setSite] = useState(null);
  const [ready, setReady] = useState(false);
  const [toasts, setToasts] = useState([]);
  const loc = useLocation();
  const navigate = useNavigate();

  const toast = (text, type = '') => {
    const id = Math.random().toString(36).slice(2);
    setToasts(ts => [...ts, { id, text, type }]);
    setTimeout(() => setToasts(ts => ts.filter(x => x.id !== id)), 3600);
  };

  const refresh = async () => {
    try {
      const [s, m] = await Promise.all([get('/site'), get('/me')]);
      setSite(s); setMe(m.me);
    } catch (e) { toast(e.message, 'error'); }
    finally { setReady(true); }
  };

  useEffect(() => { refresh(); }, []);
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, [loc.pathname]);

  const ctx = useMemo(() => ({ me, setMe, site, setSite, refresh, toast, navigate }), [me, site, refresh, toast, navigate]);

  if (!ready) return <div className="app-shell"><div className="empty"><div className="icon">◌</div>正在加载…</div></div>;

  return (
    <AppContext.Provider value={ctx}>
      <div className="app-shell">
        <Topbar />
        <main className="main-area">
          <AnimatePresence mode="wait">
            <motion.div key={loc.pathname}
              variants={pageVariants} initial="initial" animate="animate" exit="exit"
              transition={{ duration: .28, ease: [0.22, 1, 0.36, 1] }}>
              <Routes location={loc}>
                <Route path="/" element={<Home />} />
                <Route path="/login" element={<Auth mode="login" />} />
                <Route path="/register" element={<Auth mode="register" />} />
                <Route path="/problems" element={<Problems />} />
                <Route path="/problem/:pid" element={<Problem />} />
                <Route path="/submit/:pid" element={<Problem ide />} />
                <Route path="/submissions" element={<Submissions />} />
                <Route path="/submission/:sid" element={<Submission />} />
                <Route path="/contests" element={<Contests />} />
                <Route path="/contest/:cid" element={<Contest />} />
                <Route path="/ranking" element={<Ranking />} />
                <Route path="/discuss" element={<Discuss />} />
                <Route path="/discussion/:id" element={<Discussion />} />
                <Route path="/articles" element={<Articles />} />
                <Route path="/article/:id" element={<Article />} />
                <Route path="/tickets" element={<Tickets />} />
                <Route path="/ticket/:id" element={<Ticket />} />
                <Route path="/search" element={<Search />} />
                <Route path="/teams" element={<Teams />} />
                <Route path="/teams/new" element={<Teams />} />
                <Route path="/team/:id" element={<Team />} />
                <Route path="/team/:id/:tab" element={<Team />} />
                <Route path="/messages" element={<Messages />} />
                <Route path="/messages/:uid" element={<Messages />} />
                <Route path="/user/:uid" element={<UserPage />} />
                <Route path="/settings" element={<UserPage settings />} />
                <Route path="/admin" element={<Admin />} />
                <Route path="/paintboard" element={<Paintboard />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </motion.div>
          </AnimatePresence>
        </main>
        <footer className="footer">hywOJ v3 · Node.js + React SPA · MIT License</footer>
        <Toasts toasts={toasts} remove={id => setToasts(ts => ts.filter(x => x.id !== id))} />
      </div>
    </AppContext.Provider>
  );
}
