import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import CodeMirror from '@uiw/react-codemirror';
import { cpp } from '@codemirror/lang-cpp';
import { python } from '@codemirror/lang-python';
import { indentUnit } from '@codemirror/language';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, StatusTag, UserLink, Empty, LoadError, statusCode, STATUS_LABELS_CN } from '../components/Common.jsx';
import { appConfirm } from '../alert.js';
import { useTheme } from '../theme/ThemeContext.jsx';
import { tomorrow, tomorrowDark } from '../theme/codeEditor.js';
import { mergeProgressResults } from '../submissionProgress.js';
import { fmtTime } from '../time.js';

const LANG_LABELS = { cpp14: 'C++14', python3: 'Python 3', plusc: '++C (cqq)' };

// 测试点方块只显示短码（洛谷风格），详情放在悬浮/点击气泡里。
const CASE_SHORT = { CANCELLED: 'CANCEL', PENDING: 'WAIT', JUDGING: 'RUN' };
const CASE_DESC = {
  AC: '通过', PC: '部分正确', WA: '答案错误', TLE: '时间超限', MLE: '内存超限', OLE: '输出超限',
  CE: '编译错误', RE: '运行错误', SKIP: '已跳过', CANCELLED: '已中止', PENDING: '等待评测', JUDGING: '评测中',
};

function caseMem(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v < 1024) return `${v}B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(2)}KB`;
  return `${(v / 1048576).toFixed(2)}MB`;
}

function firstDiff(expected, got) {
  const a = String(expected ?? ''); const b = String(got ?? '');
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  let line = 1; let col = 1;
  for (let k = 0; k < i; k++) {
    if (a[k] === '\n') { line++; col = 1; } else col++;
  }
  const snip = s => {
    const part = s.slice(i, i + 24);
    return part.length < s.length - i ? `${part}…` : part;
  };
  return { line, col, expected: snip(a), got: snip(b) };
}

function CaseBox({ r }) {
  const st = statusCode(r.status);
  const running = st === 'JUDGING';
  const short = CASE_SHORT[st] || st;
  const rt = Number(r.runtime) || 0;
  const mem = caseMem(r.memory);
  const desc = CASE_DESC[st] || STATUS_LABELS_CN[st] || '';
  const meta = running ? '评测中' : `${rt}ms${mem ? `/${mem}` : ''}`;
  const lim = [];
  if (r.limit_ms) lim.push(`时限 ${r.limit_ms}ms`);
  if (r.limit_mem) lim.push(`空间 ${caseMem(r.limit_mem) || '不限'}`);
  const diff = r.got !== undefined ? firstDiff(r.expected, r.got) : null;
  return <div className={`case-box c-${st}${running ? ' c-running' : ''}`} tabIndex={0} aria-label={`测试点 ${r.case} ${running ? '评测中' : short}`}>
    <span className="cb-id">#{r.case}</span>
    {running
      ? <span className="cb-st cb-spin" aria-hidden="true"><span className="case-spinner" /></span>
      : <span className="cb-st">{short}</span>}
    <span className="cb-meta">{meta}</span>
    <div className="case-tip" role="tooltip">
      <span className="ct-t">测试点 #{r.case} · {running ? '评测中' : short}{!running && desc && desc !== short ? `（${desc}）` : ''}</span>
      {running
        ? <div className="ct-row">该测试点正在评测，请稍候…</div>
        : <>
          <div className="ct-row">得分 <b>{r.score ?? 0}</b> · 用时 <b>{rt}ms</b>{mem ? <> · 内存 <b>{mem}</b></> : null}</div>
          {lim.length > 0 && <div className="ct-row">{lim.join(' · ')}</div>}
          {r.subtask !== undefined && r.subtask !== null && String(r.subtask) !== '' && <div className="ct-row">所属子任务 <b>#{r.subtask}</b></div>}
          {r.inferred && <div className="ct-row">二分外推 TLE：参考测试点 #{r.inferred_by}（未实际运行）</div>}
          {r.detail && <div className="ct-row">{r.detail}</div>}
          {diff && <div className="ct-row">第 {diff.line} 行第 {diff.col} 列：期望 <code>{diff.expected || '（空）'}</code>，实际 <code>{diff.got || '（空）'}</code></div>}
          {r.returncode !== undefined && r.returncode !== null && Number(r.returncode) !== 0 && <div className="ct-row">退出码 {r.returncode}</div>}
          {r.stderr && <><div className="ct-row">运行时错误：</div><pre>{String(r.stderr).slice(0, 800)}</pre></>}
          {r.gen_seed !== undefined && <div className="ct-row">seed: <code>{r.gen_seed}</code></div>}
        </>}
    </div>
  </div>;
}

export default function Submission() {
  const { sid } = useParams();
  const { me, toast } = useApp();
  const { scheme } = useTheme();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const timerRef = useRef(null);
  const detailRef = useRef(null);

  const codeLang = data?.language || '';
  const codeExtensions = useMemo(() => [
    codeLang === 'python3' ? python() : (codeLang === 'cpp14' || codeLang === 'plusc') ? cpp() : [],
    indentUnit.of('    '),
  ], [codeLang]);

  const load = useCallback(() => {
    setLoadError(null);
    return get(`/submissions/${sid}`).then(r => {
      setData(r.submission); setLoadError(null);
      if (['PENDING', 'JUDGING'].includes(r.submission.status)) timerRef.current = setTimeout(load, 1200);
    }).catch(e => { setData(null); setLoadError(e); });
  }, [sid]);
  useEffect(() => { load(); return () => clearTimeout(timerRef.current); }, [load]);

  // 测试点方块气泡：碰边时横向平移、上方不够高时翻到下方；触屏点一下可钉住，点别处收起。
  useEffect(() => {
    const root = detailRef.current;
    if (!root) return undefined;
    const place = box => {
      const tip = box.querySelector('.case-tip');
      if (!tip) return;
      box.classList.remove('tip-below');
      tip.style.marginLeft = '0px';
      let r = tip.getBoundingClientRect();
      const pad = 8;
      if (r.top < pad && box.getBoundingClientRect().top + box.offsetHeight + 9 + r.height < window.innerHeight - pad) {
        box.classList.add('tip-below');
        r = tip.getBoundingClientRect();
      }
      let dx = 0;
      if (r.left < pad) dx = pad - r.left;
      else if (r.right > window.innerWidth - pad) dx = (window.innerWidth - pad) - r.right;
      if (dx) tip.style.marginLeft = `${Math.round(dx)}px`;
    };
    const closeOthers = keep => root.querySelectorAll('.case-box.open').forEach(x => { if (x !== keep) x.classList.remove('open'); });
    const onOver = e => { const b = e.target.closest ? e.target.closest('.case-box') : null; if (b) place(b); };
    const onFocus = e => { const b = e.target.closest ? e.target.closest('.case-box') : null; if (b) place(b); };
    const onClick = e => {
      const b = e.target.closest ? e.target.closest('.case-box') : null;
      if (!b) return;
      const was = b.classList.contains('open');
      closeOthers(b);
      if (was) b.classList.remove('open');
      else { b.classList.add('open'); place(b); }
    };
    const onDocClick = e => { if (!e.target.closest || !e.target.closest('.case-box')) closeOthers(null); };
    root.addEventListener('mouseover', onOver);
    root.addEventListener('focusin', onFocus);
    root.addEventListener('click', onClick);
    document.addEventListener('click', onDocClick);
    return () => {
      root.removeEventListener('mouseover', onOver);
      root.removeEventListener('focusin', onFocus);
      root.removeEventListener('click', onClick);
      document.removeEventListener('click', onDocClick);
    };
  }, [data]);

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!data) return <Card>加载中…</Card>;
  const s = data;
  // 评测中的进度结构：先渲染全部测试点，已完成的展示结果，未完成的显示转圈。
  const progress = s.detail_obj && s.detail_obj.judging === true ? s.detail_obj : null;
  const results = progress ? mergeProgressResults(progress) : (s.detail_obj?.results || []);
  const gen = s.detail_obj?.gen || null;
  const binInfo = s.detail_obj?.binary || null;
  const subInfo = Array.isArray(progress?.subtasks)
    ? progress.subtasks
    : (Array.isArray(s.detail_obj?.subtasks) ? s.detail_obj.subtasks : []);
  const inferred = results.filter(r => r.inferred);

  // 评测详情按子任务分组：每个子任务下面横向排测试点方块（样子近洛谷评测记录）。
  const subIdOf = r => (r.subtask !== undefined && r.subtask !== null && String(r.subtask) !== '' ? String(r.subtask) : '');
  const groupMap = new Map();
  const groupOrder = [];
  const ensureGroup = (id, meta = {}) => {
    if (!groupMap.has(id)) { groupMap.set(id, { id, ...meta, items: [] }); groupOrder.push(id); }
    return groupMap.get(id);
  };
  for (const st of subInfo) ensureGroup(String(st.id), st);
  const unGrouped = [];
  for (const r of results) {
    const id = subIdOf(r);
    if (id) ensureGroup(id).items.push(r);
    else unGrouped.push(r);
  }
  const byCase = (a, b) => Number(a.case) - Number(b.case);
  const groups = groupOrder.map(id => {
    const g = groupMap.get(id);
    const items = g.items.slice().sort(byCase);
    const summary = subInfo.find(x => String(x.id) === id) || {};
    const cases = Array.isArray(summary.cases) && summary.cases.length
      ? summary.cases.slice().sort((a, b) => Number(a) - Number(b))
      : items.map(r => r.case);
    const judging = items.some(r => statusCode(r.status) === 'JUDGING');
    const passed = judging ? null : (summary.passed !== undefined
      ? !!summary.passed
      : (items.length > 0 && items.every(r => r.status === 'AC')));
    return {
      ...g, items, cases, passed,
      bundled: !!summary.bundled,
      depends_on: Array.isArray(summary.depends_on) ? summary.depends_on : [],
      skipped: summary.skipped ?? items.filter(r => r.status === 'SKIP').length,
      failed: Array.isArray(summary.failed)
        ? summary.failed
        : items.filter(r => r.status !== 'AC' && r.status !== 'SKIP' && r.status !== 'JUDGING').map(r => r.case),
      score: Number.isFinite(Number(summary.score))
        ? Number(summary.score)
        : items.reduce((sum, r) => sum + (r.status === 'JUDGING' ? 0 : (Number(r.score) || 0)), 0),
      max_score: Number.isFinite(Number(summary.max_score)) ? Number(summary.max_score) : null,
    };
  });

  const stCode = statusCode(s.status);
  const verdictText = STATUS_LABELS_CN[stCode] || stCode;
  const codeLines = s.code !== undefined ? String(s.code).split('\n').length : 0;
  const statMap = new Map();
  for (const r of results) {
    const k = statusCode(r.status);
    statMap.set(k, (statMap.get(k) || 0) + 1);
  }
  const resultStats = [...statMap.entries()];

  return <div className="lg-page">
    <div className="lg-breadcrumb-line">
      <Link to="/submissions"><i className="fa-solid fa-arrow-left" aria-hidden="true" /> 评测记录</Link>
      <span>/</span><span>提交 #{s.id}</span>
    </div>

    <section className={`lg-sub-hero lg-verdict-${stCode}`}>
      <div className="lg-sub-hero-main">
        <div className="lg-verdict-badge"><StatusTag value={s.status} /></div>
        <div className="lg-sub-title-wrap">
          <h1>提交 <span className="lg-mono">#{s.id}</span> <span className="lg-verdict-text">{verdictText}</span></h1>
          <div className="lg-sub-meta">
            <span><UserLink uid={s.uid} name={s.username} /></span>
            <span>题目 <Link to={`/problem/${s.problem_id}`} className="lg-problem-link">#{s.problem_id}</Link></span>
            {s.contest_id > 0 && <span>比赛 <Link to={`/contest/${s.contest_id}`}>#{s.contest_id}</Link></span>}
            <span>{LANG_LABELS[s.language] || s.language}{Number(s.o2) ? ' · O2 优化' : ''}</span>
            {s.hacked ? <span className="tag red">已被 Hack</span> : null}
            {s.locked ? <span className="tag orange">已锁定</span> : null}
          </div>
        </div>
      </div>
      <div className="lg-sub-metrics">
        <div className="lg-sub-metric"><span>得分</span><b>{s.score}</b></div>
        <div className="lg-sub-metric"><span>最长用时</span><b>{s.runtime}<small>ms</small></b></div>
        <div className="lg-sub-metric"><span>语言</span><b className="lg-metric-sm">{LANG_LABELS[s.language] || s.language}</b></div>
        <div className="lg-sub-metric"><span>提交时间</span><b className="lg-metric-sm">{fmtTime(s.created_at)}</b></div>
      </div>
      <div className="lg-sub-actions">
        {me && Number(me.uid) === Number(s.uid) && s.contest_id > 0 && s.status === 'AC' && !s.locked && !s.hacked && <button className="btn sm" onClick={async () => {
          if (!(await appConfirm('锁定该提交供其他选手 Hack？锁定后本场比赛内该题不能再提交。', { title: '锁定提交', confirmText: '锁定' }))) return;
          try {
            const r = await post(`/contests/${s.contest_id}/submissions/${s.id}/lock`, {});
            toast(r.message || '已锁定', 'success');
            load();
          } catch (e) { toast(e.message, 'error'); }
        }}>锁定提交</button>}
        {(me?.perms?.rejudge || me?.level === 'super') && ['PENDING', 'JUDGING'].includes(s.status) && <button className="btn sm danger" onClick={async () => {
          if (!(await appConfirm(`取消提交 #${s.id} 的评测？提交会记为已中止且不给分。`, { title: '取消评测', danger: true, confirmText: '取消评测' }))) return;
          try { await post(`/admin/judge/cancel/${s.id}`, {}); toast('已取消评测', 'success'); load(); }
          catch (e) { toast(e.message, 'error'); }
        }}>取消评测</button>}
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
      </div>
    </section>

    {gen && <Card title="生成式数据" className="lg-card">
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

    {(inferred.length > 0 || (binInfo && binInfo.probed > 0)) && <Card title="二分评测" className="lg-card">
      <div className="meta">
        本题启用了二分评测（外推阈值 {binInfo?.threshold ?? '—'}×）：实际运行 {binInfo?.actual ?? Math.max(0, results.length - inferred.length)} 个测试点，
        二分探测 {binInfo?.probed ?? 0} 个锚点，外推 {inferred.length} 个测试点判 TLE。
      </div>
      {inferred.length > 0 && <div className="meta" style={{ marginTop: 6 }}>
        被外推的测试点未实际运行（下方标注「推断」），依据锚点实测耗时达到自身时限的阈值倍且输入数据更小。
        如有异议，可由有重测权限的管理员点击上方「完整重测（复核）」强制全部测试点实跑。
      </div>}
    </Card>}

    {results.length > 0 && <Card title={`评测详情（${results.length} 个测试点${groups.length ? ` · ${groups.length} 个子任务` : ''}${progress ? ' · 评测中' : ''}）`} className="lg-card lg-case-card">
      <div className="lg-result-summary">
        {resultStats.map(([k, n]) => <span key={k} className={`lg-result-chip st-${k}`}>
          <span className={`lg-st-dot st-${k}`} aria-hidden="true" />{k}<b>{n}</b>
        </span>)}
        <span className="lg-result-total">共 <b>{results.length}</b> 个测试点</span>
      </div>
      <div ref={detailRef}>
        {groups.map(g => <div key={g.id} className="case-group">
          <div className="case-group-head">
            <b>子任务 #{g.id}</b>
            {g.passed === null
              ? <span className="tag grey">评测中</span>
              : <span className={`tag ${g.passed ? 'green' : 'grey'}`}>{g.passed ? '通过' : '未通过'}</span>}
            <span className="meta">
              测试点 {g.cases.join('、') || '—'} · {g.bundled ? '捆绑' : '独立'}
              {g.depends_on.length > 0 ? ` · 依赖 ${g.depends_on.map(x => `#${x}`).join('、')}` : ''}
              {g.score > 0 || (g.max_score > 0 && g.passed !== null) ? ` · 得分 ${g.score}${g.max_score > 0 ? ` / ${g.max_score}` : ''}` : ''}
              {g.skipped > 0 ? ` · 跳过 ${g.skipped} 个` : ''}
              {g.failed.length > 0 ? ` · 未通过点 ${g.failed.join('、')}` : ''}
            </span>
          </div>
          <div className="case-grid">{g.items.map(r => <CaseBox key={r.case} r={r} />)}</div>
        </div>)}
        {unGrouped.length > 0 && <div className="case-group">
          {groups.length > 0 && <div className="case-group-head"><b>未分组测试点</b><span className="meta">测试点 {unGrouped.map(r => r.case).join('、')}</span></div>}
          <div className="case-grid">{unGrouped.slice().sort(byCase).map(r => <CaseBox key={r.case} r={r} />)}</div>
        </div>}
      </div>
      <div className="meta" style={{ marginTop: 12 }}>
        把鼠标移到方块上查看各测试点的得分 / 用时 / 内存 / 差异信息；触屏点一下方块可展开，再点别处收起。
        {groups.length > 0 ? ' 捆绑子任务内按测试点序号依次评测，遇到首个非 AC 后跳过剩余测试点；依赖子任务未通过时整个子任务跳过（SKIP 得 0 分）。子任务得分按测试点分值总和计算。' : ''}
      </div>
    </Card>}

    {s.code === undefined && s.code_visible === false && <Card className="lg-card">
      <div className="meta">提交代码不可见：需要你已通过这道题且提交者开启了「公开代码」（默认开启）；管理员与提交者本人始终可以查看。测试点信息不受影响。</div>
    </Card>}
    {s.code !== undefined && <Card title="提交代码" className="lg-card lg-code-card" extra={<div className="row wrap" style={{ gap: 6 }}>
      <span className="tag grey">{LANG_LABELS[s.language] || s.language || '代码'}</span>
      <span className="tag grey">{codeLines} 行</span>
      {Number(s.o2) ? <span className="tag orange" title="本次提交启用 -O2 优化编译">O2 优化</span> : null}
      <button className="btn sm" onClick={async () => {
        try {
          await navigator.clipboard.writeText(s.code);
          toast('代码已复制', 'success');
        } catch { toast('复制失败，请手动选择代码复制', 'error'); }
      }}>复制代码</button>
    </div>}>
      <div className="submission-code">
        <CodeMirror value={s.code} extensions={codeExtensions} editable={false}
          theme={scheme === 'dark' ? tomorrowDark : tomorrow}
          basicSetup={{
            lineNumbers: true, foldGutter: true, bracketMatching: true,
            highlightActiveLine: false, highlightActiveLineGutter: false,
            autocompletion: false, closeBrackets: false, highlightSelectionMatches: false,
          }} />
      </div>
    </Card>}
    {s.detail && !results.length && <Card title="评测信息" className="lg-card"><pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{s.detail}</pre></Card>}
  </div>;
}
