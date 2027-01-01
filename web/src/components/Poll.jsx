import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { post } from '../api.js';
import { useApp } from '../context.jsx';
import { fmtTime } from '../time.js';

// 讨论区投票帖里的投票器：选项、票数、结束/重开。
// 投票数据来自 GET /api/discussions/:id 的 poll 字段。
export default function PollWidget({ poll: initial, onReload }) {
  const { me, toast } = useApp();
  const [poll, setPoll] = useState(initial);
  const [picked, setPicked] = useState(() => initial.options.filter(o => o.mine).map(o => o.id));
  const [busy, setBusy] = useState(false);

  // 帖子重新加载（如结束/重开投票）后，把本地状态同步到最新数据。
  useEffect(() => {
    setPoll(initial);
    setPicked(initial.options.filter(o => o.mine).map(o => o.id));
  }, [initial]);

  const canVote = poll.open && !poll.voted && !!me;
  const showResult = poll.voted || !poll.open;
  const canManage = me && (Number(me.uid) === Number(poll.uid) || ['admin', 'senior', 'super'].includes(me.level));

  const toggle = oid => setPicked(list => {
    if (poll.multi) return list.includes(oid) ? list.filter(x => x !== oid) : [...list, oid];
    return [oid];
  });

  async function vote() {
    if (!picked.length) { toast('请先选择投票项', 'error'); return; }
    setBusy(true);
    try {
      setPoll(await post(`/polls/${poll.id}/vote`, { opt_ids: picked }));
      toast('投票成功', 'success');
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  }

  async function toggleClose() {
    setBusy(true);
    try {
      // 服务端 reopen=true 表示重新开启；当前进行中时要结束，应传 reopen:false。
      await post(`/polls/${poll.id}/close`, { reopen: !poll.open });
      toast(poll.open ? '已结束投票' : '已重新开启投票', 'success');
      onReload?.();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  }

  return <div className="poll-box">
    <div className="poll-meta meta">
      {poll.voters} 人参与 · {poll.total_votes} 票
      {' '}<span className={`tag ${poll.open ? 'green' : 'grey'}`}>{poll.open ? '进行中' : '已结束'}</span>
      {poll.multi ? <span className="tag blue" style={{ marginLeft: 6 }}>多选</span> : null}
      {poll.ends_at ? <span style={{ marginLeft: 8 }}>截止 {fmtTime(poll.ends_at)}</span> : null}
    </div>
    <div className="poll-options">
      {poll.options.map(o => {
        const checked = picked.includes(o.id);
        return <label key={o.id} className={`poll-opt${checked ? ' checked' : ''}${showResult ? ' done' : ''}`}>
          {!showResult && <input type={poll.multi ? 'checkbox' : 'radio'} name={`poll-${poll.id}`}
            checked={checked} onChange={() => toggle(o.id)} />}
          <span className="poll-opt-text">{o.text}</span>
          {showResult && <>
            <span className="poll-bar"><i style={{ width: `${o.pct}%` }} /></span>
            <span className="poll-pct num">{o.votes} 票 · {o.pct}%</span>
            {o.mine && <span className="tag blue">我的选择</span>}
          </>}
        </label>;
      })}
    </div>
    <div className="row" style={{ marginTop: 12, gap: 8 }}>
      {canVote && <button className="btn primary sm" disabled={busy || !picked.length} onClick={vote}>{busy ? '提交中…' : '投票'}</button>}
      {!me && poll.open && <Link className="btn sm" to="/login">登录后投票</Link>}
      {poll.voted && <span className="meta">你已经投过票了。</span>}
      {!poll.open && <span className="meta">投票已结束。</span>}
      {canManage && <button className="btn sm" disabled={busy} onClick={toggleClose}>{poll.open ? '结束投票' : '重新开启'}</button>}
    </div>
  </div>;
}
