import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, StatusTag, UserLink, Empty, LoadError } from '../components/Common.jsx';
import { appConfirm } from '../alert.js';

export default function Submission() {
  const { sid } = useParams();
  const { me, toast } = useApp();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const timerRef = useRef(null);

  const load = useCallback(() => {
    setLoadError(null);
    return get(`/submissions/${sid}`).then(r => {
      setData(r.submission); setLoadError(null);
      if (['PENDING', 'JUDGING'].includes(r.submission.status)) timerRef.current = setTimeout(load, 1200);
    }).catch(e => { setData(null); setLoadError(e); });
  }, [sid]);
  useEffect(() => { load(); return () => clearTimeout(timerRef.current); }, [load]);

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!data) return <Card>加载中…</Card>;
  const s = data;
  const results = s.detail_obj?.results || [];
  const gen = s.detail_obj?.gen || null;
  const binInfo = s.detail_obj?.binary || null;
  const inferred = results.filter(r => r.inferred);

  return <div>
    <Card title={`提交 #${s.id}`} extra={<div className="row">
      <StatusTag value={s.status} />
      {s.hacked ? <span className="tag red">已被 Hack</span> : null}
      {(me?.perms?.rejudge || me?.level === 'super') && <button className="btn sm" disabled={['PENDING', 'JUDGING'].includes(s.status)} onClick={async () => {
        try {
          await post(`/admin/rejudge/${s.id}`, { full: true });
          toast(inferred.length ? '已提交完整重测（复核），将全部实跑' : '已提交重新评测', 'success');
          if (timerRef.current) clearTimeout(timerRef.current);
          load();
        } catch (e) { toast(e.message, 'error'); }
      }}>{inferred.length ? '完整重测（复核）' : '重新评测'}</button>}
      {me?.perms?.submit && <button className="btn sm danger" onClick={async () => {
        if (!(await appConfirm(`删除提交 #${s.id}？记录与代码目录都会被清除，不可恢复。`, { title: '删除提交', danger: true, confirmText: '删除' }))) return;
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

    {gen && <Card title="生成式数据">
      <div className="meta">本题使用生成式数据评测：每次提交使用新的随机基础 seed，单次评测内各测试点的数据由 seed 确定性生成。</div>
      <div className="row wrap" style={{ gap: 16, marginTop: 8 }}>
        <span>本次 seed：<code>{gen.base_seed}</code></span>
        {gen.points > 0 && <span>测试点数：{gen.points}</span>}
        {gen.first_fail && <span>首个错误点：测试点 {gen.first_fail.case} · seed <code>{gen.first_fail.seed}</code></span>}
      </div>
      {gen.first_fail && <div className="meta" style={{ marginTop: 6 }}>
        只记录首个错误测试点的 seed；出题人/管理员可在题目的「测试数据」页用「生成数据预览」填入测试点序号与 seed 重新生成该点数据。
      </div>}
    </Card>}

    {(inferred.length > 0 || (binInfo && binInfo.probed > 0)) && <Card title="二分评测">
      <div className="meta">
        本题启用了二分评测（外推阈值 {binInfo?.threshold ?? '—'}×）：实际运行 {binInfo?.actual ?? Math.max(0, results.length - inferred.length)} 个测试点，
        二分探测 {binInfo?.probed ?? 0} 个锚点，外推 {inferred.length} 个测试点判 TLE。
      </div>
      {inferred.length > 0 && <div className="meta" style={{ marginTop: 6 }}>
        被外推的测试点未实际运行（下方标注「推断」），依据锚点实测耗时达到自身时限的阈值倍且输入数据更小。
        如有异议，可由有重测权限的管理员点击上方「完整重测（复核）」强制全部测试点实跑。
      </div>}
    </Card>}

    {results.length > 0 && <Card title={`测试点详情（${results.length} 个）`}>
      <div className="grid cols-4">
        {results.map((r, i) => (
          <div key={i} className="card tight" style={{ margin: 0 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <b>测试点 {r.case}</b>
              <span className="row" style={{ gap: 4 }}>
                {r.inferred && <span className="tag orange" title="二分评测外推，未实际运行">推断</span>}
                <StatusTag value={r.status} />
              </span>
            </div>
            <div className="meta">{r.inferred ? `未实际运行 · 参考测试点 ${r.inferred_by}` : `${r.runtime}ms · ${r.memory ? Math.round(r.memory / 1024) + ' KB' : '—'}`}</div>
            {r.inferred && r.detail && <div className="meta" style={{ marginTop: 4 }}>{r.detail}</div>}
            {r.stderr && <div className="meta" style={{ color: 'var(--danger)' }}>{r.stderr.slice(0, 100)}</div>}
            {r.gen_seed !== undefined && <div className="meta">seed: <code>{r.gen_seed}</code></div>}
            {r.got !== undefined && <div className="meta">输出不符，请检查边界条件</div>}
          </div>
        ))}
      </div>
    </Card>}

    {s.code !== undefined && <Card title="提交代码"><pre style={{ margin: 0, fontSize: 13 }}>{s.code}</pre></Card>}
    {s.detail && !results.length && <Card title="评测信息"><pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{s.detail}</pre></Card>}
  </div>;
}
