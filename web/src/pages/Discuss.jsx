import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Pager, Empty, Loading, UserLink } from '../components/Common.jsx';

const BOARDS = [['', '全部'], ['academic', '学术'], ['problem', '题目'], ['notice', '站务']];
// Server fixes this page size; the client never sends it as a query param.
const PAGE_SIZE = 20;

export default function Discuss() {
  const { me, toast } = useApp();
  const [board, setBoard] = useState('');
  const [q, setQ] = useState({ page: 1 });
  const [data, setData] = useState(null);

  useEffect(() => { setData(null); get(`/discussions?board=${board}&page=${q.page}`).then(setData).catch(() => setData({ posts: [], total: 0 })); }, [board, q.page]);

  return <Card title="讨论区" extra={me && <a className="btn primary sm" href="/discuss/new" target="_blank" rel="noreferrer">发帖</a>}>
    <div className="row wrap" style={{ marginBottom: 14 }}>
      {BOARDS.map(([k, label]) => <button key={k} className={`btn sm ${board === k ? 'primary' : ''}`} onClick={() => { setBoard(k); setQ(o => ({ ...o, page: 1 })); }}>{label}</button>)}
    </div>
    {data === null ? <Loading /> : data.posts?.length ? <>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>标题</th><th className="hide-sm">板块</th><th>作者</th><th>回复</th><th className="hide-sm">时间</th></tr></thead>
        <tbody>{data.posts.map(p => <tr key={p.id}>
          <td>
            {p.pinned ? <span className="tag orange">置顶</span> : null}
            {p.kind === 'poll' ? <span className="tag blue" style={{ marginRight: 5 }}>投票</span> : null}
            <Link to={`/discussion/${p.id}`}>{p.title}</Link>
          </td>
          <td className="meta hide-sm">{{ academic: '学术', problem: '题目', notice: '站务' }[p.board] || p.board}</td>
          <td className="meta"><UserLink uid={p.uid} name={p.username} /></td><td className="num meta">{p.replies}</td><td className="meta hide-sm">{p.created_at}</td>
        </tr>)}</tbody>
      </table></div>
      <Pager page={q.page} size={PAGE_SIZE} total={data.total} onChange={page => setQ(o => ({ ...o, page }))} />
    </> : <Empty text="还没有帖子" />}

  </Card>;
}
