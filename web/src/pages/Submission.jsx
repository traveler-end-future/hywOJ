import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { get, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, StatusTag, UserLink, Empty } from '../components/Common.jsx';

export default function Submission() {
  const { sid } = useParams();
  const { me, toast } = useApp();
  const [data, setData] = useState(null);

  useEffect(() => {
    let timer;
    const load = () => get(`/submissions/${sid}`).then(r => {
      setData(r.submission);
      if (['PENDING', 'JUDGING'].includes(r.submission.status)) timer = setTimeout(load, 1200);
    }).catch(e => toast(e.message, 'error'));
    load();
    return () => clearTimeout(timer);
  }, [sid]);

  if (!data) return <Card>加载中…</Card>;
  const s = data;
  const results = s.detail_obj?.results || [];

  return <div>
    <Card title={`提交 #${s.id}`} extra={<div className="row">
      <StatusTag value={s.status} />
      {s.hacked ? <span className="tag red">已被 Hack</span> : null}
      {me?.perms?.submit && <button className="btn sm danger" onClick={async () => {
        if (!confirm(`删除提交 #${s.id}？记录与代码目录都会被清除，不可恢复。`)) return;
        try { await del(`/admin/submissions/${s.id}`); toast('提交已删除', 'success'); location.href = '/submissions'; }
        catch (e) { toast(e.message, 'error'); }
      }}>删除此提交</button>}
    </div>}>
      <div className="grid cols-4">
        <div><div className="meta">用户</div><UserLink uid={s.uid} name={s.username} /></div>
        <div><div className="meta">题目</div><Link to={`/problem/${s.problem_id}`}>#{s.problem_id}</Link></div>
        <div><div className="meta">得分</div><b style={{ fontSize: 18 }}>{s.score}</b></div>
        <div><div className="meta">最长用时</div><b>{s.runtime}ms</b></div>
        <div><div className="meta">语言</div>{s.language}</div>
        <div><div className="meta">提交时间</div>{s.created_at}</div>
        {s.contest_id > 0 && <div><div className="meta">比赛</div><Link to={`/contest/${s.contest_id}`}>#{s.contest_id}</Link></div>}
      </div>
    </Card>

    {results.length > 0 && <Card title={`测试点详情（${results.length} 个）`}>
      <div className="grid cols-4">
        {results.map((r, i) => (
          <motion.div key={i} className="card tight" style={{ margin: 0 }} whileHover={{ y: -2 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <b>测试点 {r.case}</b><StatusTag value={r.status} />
            </div>
            <div className="meta">{r.runtime}ms · {r.memory ? Math.round(r.memory / 1024) + ' KB' : '—'}</div>
            {r.stderr && <div className="meta" style={{ color: 'var(--danger)' }}>{r.stderr.slice(0, 100)}</div>}
            {r.got !== undefined && <div className="meta">输出不符，请检查边界条件</div>}
          </motion.div>
        ))}
      </div>
    </Card>}

    {s.code !== undefined && <Card title="提交代码"><pre style={{ background: '#1e2430', color: '#dae3f2', padding: 16, borderRadius: 10, overflowX: 'auto', margin: 0, fontSize: 13 }}>{s.code}</pre></Card>}
    {s.detail && !results.length && <Card title="评测信息"><pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{s.detail}</pre></Card>}
  </div>;
}
