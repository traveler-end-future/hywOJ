import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Pager, Empty, Loading, UserLink, LoadError } from '../components/Common.jsx';
import { ArticleExcerpt } from '../components/Markdown.jsx';
import { ARTICLE_CATS, ARTICLE_CAT_LABEL } from '../articleMeta.js';
import { fmtTime } from '../time.js';

export default function Articles() {
  const { me } = useApp();
  const [sp, setSp] = useSearchParams();
  const uid = sp.get('uid') || '';
  const [cat, setCat] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => { setCat(''); setPage(1); }, [uid]);
  useEffect(() => {
    setData(null); setLoadError(null);
    const p = new URLSearchParams({ category: cat, page: String(page) });
    if (uid) p.set('uid', uid);
    get(`/articles?${p}`).then(setData).catch(e => { setData({ articles: [], total: 0 }); setLoadError(e); });
  }, [cat, page, uid]);

  function clearAuthor() {
    const next = new URLSearchParams(sp);
    next.delete('uid');
    setSp(next, { replace: true });
  }

  return <Card title={uid ? '作者专栏' : '专栏'} extra={<div className="row wrap">
    {uid && <button className="btn sm" onClick={clearAuthor}>查看全部作者</button>}
    {me && <a className="btn primary sm" href="/article/new" target="_blank" rel="noreferrer">写文章</a>}
  </div>}>
    <div className="row wrap" style={{ marginBottom: 14 }}>
      <button className={`btn sm ${cat === '' ? 'primary' : ''}`} onClick={() => { setCat(''); setPage(1); }}>全部</button>
      {ARTICLE_CATS.map(([k, l]) => <button key={k} className={`btn sm ${cat === k ? 'primary' : ''}`} onClick={() => { setCat(k); setPage(1); }}>{l}</button>)}
    </div>
    {loadError && <div style={{ marginBottom: 10 }}><LoadError error={loadError} /></div>}
    {data === null ? <Loading /> : data.articles?.length ? <>
      <div className="grid">
        {data.articles.map(a => <div key={a.id} className="card tight" style={{ margin: 0 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <Link to={`/article/${a.id}`} style={{ fontSize: 16, fontWeight: 700 }}>{a.title}</Link>
            <span className="tag grey">{ARTICLE_CAT_LABEL[a.category] || a.category}</span>
          </div>
          <div className="meta" style={{ margin: '6px 0' }}><UserLink uid={a.uid} name={a.username} /> · {fmtTime(a.created_at)} · {a.likes || 0} 赞</div>
          <ArticleExcerpt id={a.id} text={a.preview || ''} preview />
        </div>)}
      </div>
      <Pager page={page} size={20} total={data.total} onChange={setPage} />
    </> : <Empty text="还没有文章" />}
  </Card>;
}
