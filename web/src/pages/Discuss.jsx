import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Pager, Empty, Loading, UserLink, UserAvatar } from '../components/Common.jsx';
import { fmtTime } from '../time.js';

const BOARDS = [
  { key: '', label: '全部讨论', icon: 'fa-solid fa-comments', desc: '查看所有板块的最新讨论' },
  { key: 'academic', label: '学术版', icon: 'fa-solid fa-graduation-cap', desc: '算法、数据结构与学习交流' },
  { key: 'problem', label: '题目版', icon: 'fa-solid fa-code', desc: '题目讨论与题解求助' },
  { key: 'notice', label: '站务版', icon: 'fa-solid fa-bullhorn', desc: '站点公告与规则说明' },
];
const BOARD_LABELS = { academic: '学术版', problem: '题目版', notice: '站务版' };
// Server fixes this page size; the client never sends it as a query param.
const PAGE_SIZE = 20;

export default function Discuss() {
  const { me } = useApp();
  const [board, setBoard] = useState('');
  const [q, setQ] = useState({ page: 1 });
  const [data, setData] = useState(null);

  useEffect(() => {
    setData(null);
    get(`/discussions?board=${board}&page=${q.page}`)
      .then(setData)
      .catch(() => setData({ posts: [], total: 0 }));
  }, [board, q.page]);

  const activeBoard = BOARDS.find(b => b.key === board) || BOARDS[0];

  return <div className="lg-page">
    <section className="lg-hero">
      <div className="lg-hero-main">
        <span className="lg-hero-icon"><i className="fa-regular fa-comments" aria-hidden="true" /></span>
        <div>
          <div className="lg-breadcrumb">hywOJ <span>/</span> 讨论</div>
          <h1>讨论区</h1>
          <p>交流算法与题目思路，分享学习经验，了解站点公告与最新动态。</p>
        </div>
      </div>
      <div className="lg-hero-actions">
        <span className="lg-hero-stat"><b>{data?.total ?? '—'}</b><span>{board ? `${activeBoard.label}主题` : '个主题'}</span></span>
        {me && <a className="btn primary" href="/discuss/new" target="_blank" rel="noreferrer">
          <i className="fa-solid fa-pen-to-square" aria-hidden="true" /> 发布讨论
        </a>}
      </div>
    </section>

    <div className="lg-discuss-layout">
      <aside className="lg-discuss-side">
        <nav className="lg-side-card lg-board-nav" aria-label="讨论板块">
          <div className="lg-side-title"><i className="fa-solid fa-layer-group" aria-hidden="true" /> 讨论板块</div>
          {BOARDS.map(b => <button key={b.key || 'all'} type="button" className={`lg-board-link${board === b.key ? ' sel' : ''}`}
            onClick={() => { setBoard(b.key); setQ({ page: 1 }); }}
            aria-current={board === b.key ? 'page' : undefined}>
            <span className="lg-board-link-icon"><i className={b.icon} aria-hidden="true" /></span>
            <span className="lg-board-link-text"><b>{b.label}</b><small>{b.desc}</small></span>
          </button>)}
        </nav>
        <div className="lg-side-card lg-discuss-tip">
          <div className="lg-side-title"><i className="fa-regular fa-lightbulb" aria-hidden="true" /> 社区规范</div>
          <p>友善交流，不发无意义内容；题目版请附题号，站务版仅用于站点公告与反馈。</p>
        </div>
      </aside>

      <main className="lg-discuss-main">
        <section className="card lg-feed-card lg-post-list-card">
          <div className="lg-list-head">
            <div>
              <h2><i className={activeBoard.icon} aria-hidden="true" /> {activeBoard.label}</h2>
              <span className="meta">{activeBoard.desc}</span>
            </div>
            <span className="lg-count">{data?.total ?? 0} 个主题</span>
          </div>
          {data === null ? <Loading /> : data.posts?.length ? <>
            <div className="lg-post-list">
              {data.posts.map(p => <article key={p.id} className="lg-post-row">
                <div className="lg-post-avatar"><UserAvatar uid={p.uid} name={p.username} size={38} /></div>
                <div className="lg-post-main">
                  <div className="lg-post-title-line">
                    {p.pinned ? <span className="lg-pin"><i className="fa-solid fa-thumbtack" aria-hidden="true" />置顶</span> : null}
                    {p.kind === 'poll' ? <span className="tag blue">投票</span> : null}
                    <Link to={`/discussion/${p.id}`} className="lg-post-title">{p.title}</Link>
                  </div>
                  <div className="lg-post-meta">
                    <span className={`lg-board-badge board-${p.board || 'academic'}`}>{BOARD_LABELS[p.board] || '讨论'}</span>
                    {p.board === 'problem' && p.problem_id ? <Link to={`/problem/${p.problem_id}`} className="lg-problem-link">#{p.problem_id}</Link> : null}
                    <span><UserLink uid={p.uid} name={p.username} plain /></span>
                    <span className="meta">{fmtTime(p.created_at)}</span>
                  </div>
                </div>
                <div className="lg-post-replies" title={`${p.replies} 条回复`}>
                  <b>{p.replies}</b>
                  <span>回复</span>
                </div>
              </article>)}
            </div>
            <Pager page={q.page} size={PAGE_SIZE} total={data.total} onChange={page => setQ({ page })} />
          </> : <Empty text="这个板块还没有帖子" icon="fa-regular fa-comment-dots" />}
        </section>
      </main>
    </div>
  </div>;
}
