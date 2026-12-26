import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import CodeMirror from '@uiw/react-codemirror';
import { tomorrow, tomorrowDark } from '../theme/codeEditor.js';
import { useTheme } from '../theme/ThemeContext.jsx';
import { cpp } from '@codemirror/lang-cpp';
import { python } from '@codemirror/lang-python';
import { indentUnit } from '@codemirror/language';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, LoadError, useConfirm, DifficultyTag, TagPill, UserLink, StatusTag, statusCode, STATUS_LABELS_CN } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';

const TEMPLATES = {
  cpp14: '#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    \n    return 0;\n}',
  python3: 'import sys\n\ndef main():\n    data = sys.stdin.read().split()\n    \n\nif __name__ == "__main__":\n    main()',
  plusc: 'int main() {\n    \n    return 0;\n}',
};

const LANG_OPTIONS = [['cpp14', 'C++14'], ['python3', 'Python 3'], ['plusc', '++C (cqq)']];
const LANG_NAMES = Object.fromEntries(LANG_OPTIONS);
const MAX_CODE_BYTES = 64 * 1024;

export default function Problem() {
  const { pid } = useParams();
  const [searchParams] = useSearchParams();
  const contestId = Number(searchParams.get('contest')) || 0;
  const { me, toast } = useApp();
  const { scheme } = useTheme();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [p, setP] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [tagColors, setTagColors] = useState({});
  const [myLists, setMyLists] = useState([]);
  const [listPick, setListPick] = useState('');
  const [lang, setLang] = useState('cpp14');
  const [o2, setO2] = useState(false);
  const [code, setCode] = useState(TEMPLATES.cpp14);
  const [busy, setBusy] = useState(false);
  const [submitState, setSubmitState] = useState(null);
  const [contestInfo, setContestInfo] = useState(null);
  const [sols, setSols] = useState(null);
  const [solLoading, setSolLoading] = useState(false);
  const [solError, setSolError] = useState('');
  const allowedLangs = contestInfo?.settings?.allowed_langs || [];
  const visibleLangs = allowedLangs.length
    ? LANG_OPTIONS.filter(([k]) => allowedLangs.includes(k))
    : LANG_OPTIONS;
  const allowedLangKey = allowedLangs.join(',');

  useEffect(() => {
    if (!contestId) { setContestInfo(null); return; }
    get(`/contests/${contestId}`).then(r => setContestInfo(r)).catch(() => setContestInfo(null));
  }, [contestId]);

  useEffect(() => {
    if (allowedLangs.length && !allowedLangs.includes(lang)) {
      const next = allowedLangs[0];
      setLang(next);
      setCode(TEMPLATES[next] || '');
      setO2(false);
    }
  }, [contestId, allowedLangKey]);

  const load = () => {
    setLoadError(null);
    return get(`/problems/${pid}`).then(r => { setP(r); setLoadError(null); }).catch(e => { setP(null); setLoadError(e); });
  };
  useEffect(() => { load(); }, [pid]);
  useEffect(() => { setSubmitState(null); setSols(null); setSolError(''); }, [pid]);
  async function loadSolutions() {
    setSolLoading(true); setSolError('');
    try {
      const r = await get(`/problems/${pid}/solutions${contestId ? `?contest_id=${contestId}` : ''}`);
      setSols(r.solutions || []);
    } catch (e) { setSolError(e.message); setSols([]); }
    finally { setSolLoading(false); }
  }
  useEffect(() => { get('/tags').then(r => setTagColors(Object.fromEntries((r.tags || []).map(t => [t.name, t.color])))).catch(() => {}); }, []);
  useEffect(() => {
    if (!me) { setMyLists([]); return; }
    get('/problem-lists')
      .then(r => setMyLists((r.lists || []).filter(l => Number(l.owner_uid) === Number(me.uid))))
      .catch(() => {});
  }, [me?.uid]);

  // 自动缩进统一 4 个空格（CodeMirror 默认 indentUnit 是 2 格）。
  const extensions = useMemo(() => [lang === 'python3' ? python() : cpp(), indentUnit.of('    ')], [lang]);

  const changeLang = v => { setLang(v); setCode(TEMPLATES[v] || ''); setO2(false); };
  const cppLike = lang === 'cpp14' || lang === 'plusc';

  // 提交后留在本题页面，轮询评测状态并在提交区直接展示结果。
  useEffect(() => {
    const sid = submitState?.id;
    if (!sid || !['PENDING', 'JUDGING'].includes(submitState.status)) return undefined;
    let cancelled = false;
    let timer = null;
    const poll = async () => {
      try {
        const r = await get(`/submissions/${sid}`);
        if (cancelled) return;
        const s = r.submission || {};
        setSubmitState(prev => (prev?.id === sid ? {
          ...prev,
          status: s.status || prev.status,
          score: s.score ?? prev.score,
          runtime: s.runtime ?? prev.runtime,
          message: '',
          phase: 'done',
        } : prev));
        if (['PENDING', 'JUDGING'].includes(s.status)) timer = setTimeout(poll, 1200);
      } catch (e) {
        if (!cancelled) {
          setSubmitState(prev => (prev?.id === sid ? { ...prev, phase: 'error', message: e.message } : prev));
        }
      }
    };
    timer = setTimeout(poll, 1000);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [submitState?.id]);

  async function submitCode() {
    if (!me) return toast('请先登录', 'error');
    if (!code.trim()) {
      setSubmitState({ phase: 'error', message: '请先填写代码' });
      return toast('请先填写代码', 'error');
    }
    setBusy(true);
    setSubmitState({ phase: 'submitting' });
    try {
      const r = await post('/submit', {
        problem_id: Number(pid), language: lang, code,
        ...(cppLike && o2 ? { o2: true } : {}),
        ...(contestId ? { contest_id: contestId } : {}),
      });
      setSubmitState({ id: r.id, status: 'PENDING', score: 0, runtime: 0, message: '', phase: 'done' });
      toast(`#${r.id} 已提交，评测队列中`, 'success');
    } catch (e) {
      setSubmitState({ phase: 'error', message: e.message });
      toast(e.message, 'error');
    } finally { setBusy(false); }
  }

  function importCodeFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_CODE_BYTES) return toast('代码文件不能超过 64 KB', 'error');
    const reader = new FileReader();
    reader.onload = () => {
      setCode(String(reader.result || ''));
      toast(`已导入 ${file.name}`, 'success');
    };
    reader.onerror = () => toast('读取代码文件失败', 'error');
    reader.readAsText(file);
  }

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!p) return <Card><div className="empty">加载中…</div></Card>;

  const st = p.statement || {};
  const statement = (
    <>
      {st.background && <><h2>题目背景</h2><Markdown text={st.background} /></>}
      <h2>题目描述</h2><Markdown text={st.description} />
      {st.input_desc && <><h2>输入格式</h2><Markdown text={st.input_desc} /></>}
      {st.output_desc && <><h2>输出格式</h2><Markdown text={st.output_desc} /></>}
      {st.data_range && <><h2>数据范围</h2><Markdown text={st.data_range} /></>}
      {st.hint && <><h2>提示</h2><Markdown text={st.hint} /></>}
      {p.samples?.length > 0 && <><h2>样例</h2>
        {p.samples.map((s, i) => <div key={i} className="sample">
          <div className="sample-head">样例 #{i + 1}</div>
          <div className="grid cols-2">
            <div><div className="meta">输入</div><pre>{s.input}</pre></div>
            <div><div className="meta">输出</div><pre>{s.output}</pre></div>
          </div>
        </div>)}
      </>}
      {p.files?.length > 0 && <><h2>附件</h2>
        {p.files.map(f => <div key={f.id}><a href={`/api/problems/${pid}/files/${f.id}/download`}>{f.filename}</a> <span className="meta">{Math.round(f.size / 1024)} KB</span></div>)}
      </>}
    </>
  );

  // 复制 Markdown：把结构化题面还原成一份可粘贴的 md（v2 题目页同款入口）。
  const copyMarkdown = async () => {
    const parts = [`# P${p.id} ${p.title}`, ''];
    if (st.background) parts.push('## 题目背景', '', st.background, '');
    parts.push('## 题目描述', '', st.description || '', '');
    if (st.input_desc) parts.push('## 输入格式', '', st.input_desc, '');
    if (st.output_desc) parts.push('## 输出格式', '', st.output_desc, '');
    if (st.data_range) parts.push('## 数据范围', '', st.data_range, '');
    if (st.hint) parts.push('## 提示', '', st.hint, '');
    try { await navigator.clipboard.writeText(parts.join('\n')); toast('题面 Markdown 已复制', 'success'); }
    catch (e) { toast('复制失败，请手动选择文本', 'error'); }
  };

  const tags = (p.tags || '').split(/[,，]/).map(t => t.trim()).filter(Boolean);

  async function addToList() {
    if (!listPick) return;
    try {
      await post(`/problem-lists/${listPick}/items`, { problem_id: Number(pid) });
      toast('已加入题单', 'success');
      setListPick('');
    } catch (e) { toast(e.message, 'error'); }
  }

  const submitting = submitState?.phase !== 'error' && ['PENDING', 'JUDGING'].includes(submitState?.status);

  return <div className="problem-page">
    <div className="problem-col">
      <Card title={`P${p.id} ${p.title}`} extra={<div className="row wrap">
        <span className={`tag ${p.domain === 'public' ? 'green' : p.domain === 'link' ? 'orange' : 'grey'}`}>
          {p.domain === 'public' ? '公开' : p.domain === 'link' ? '仅链接' : '隐藏'}</span>
        <button className="btn sm" onClick={copyMarkdown}>复制 Markdown</button>
      </div>}>
        <div className="md">{statement}</div>
      </Card>

      <Card title="提交代码" className="submit-panel" extra={contestId > 0 && contestInfo
        ? <span className="meta">比赛 #{contestId}</span>
        : <span className="meta">{p.time_limit}ms · {Math.round(p.memory_limit / 1048576)}MB</span>}>
        {!me ? <div className="submit-login-prompt">
          <span className="meta">登录后即可在本题提交代码并查看评测状态。</span>
          <Link to="/login" className="btn primary sm">去登录</Link>
        </div> : <div className="submit-form">
          <div className="submit-toolbar">
            <label className="field submit-lang">
              <span>语言</span>
              <select className="select" value={lang} onChange={e => changeLang(e.target.value)} disabled={busy}>
                {visibleLangs.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </label>
            <label className="field submit-file">
              <span>上传代码文件</span>
              <input type="file" className="input" accept=".cpp,.cc,.cxx,.c,.h,.hpp,.py,.cqq,.txt,text/plain"
                onChange={importCodeFile} disabled={busy} />
            </label>
            {cppLike && <label className="field submit-o2" title="勾选后使用 O2 优化编译，默认不启用；代码中不允许使用 #pragma、内联汇编等手动优化手段">
              <span>编译优化</span>
              <span className="check-inline">
                <input type="checkbox" checked={o2} onChange={e => setO2(e.target.checked)} disabled={busy} />
                <span>启用 O2（默认关闭）</span>
              </span>
            </label>}
          </div>
          <CodeMirror value={code} height="360px" extensions={extensions}
            editable={!busy}
            theme={scheme === 'dark' ? tomorrowDark : tomorrow} onChange={setCode}
            basicSetup={{ foldGutter: true, autocompletion: true, bracketMatching: true, closeBrackets: true, highlightActiveLine: true, lineNumbers: true }} />
          <div className="submit-actions">
            <button type="button" className="btn primary" onClick={submitCode} disabled={busy}>
              {busy ? '提交中…' : '提交评测'}
            </button>
            <span className="meta">
              {contestId > 0 && contestInfo
                ? `计入比赛 #${contestId}${allowedLangs.length ? ` · 限定语言：${allowedLangs.map(k => LANG_NAMES[k] || k).join(' / ')}` : ''}`
                : '提交后将在此刷新评测状态与结果'}
              {cppLike ? ' · 代码中禁止 #pragma、内联汇编等手动优化语法' : ''}
            </span>
          </div>
          {submitState && <div className={`submit-feedback${submitState.phase === 'error' ? ' error' : ''}`} role="status" aria-live="polite">
            {submitState.phase === 'submitting' && <span><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> 正在提交代码…</span>}
            {submitState.phase === 'error' && !submitState.id && <span>提交失败：{submitState.message}</span>}
            {submitState.id > 0 && <>
              <span>提交 #{submitState.id}</span>
              <StatusTag value={submitState.status} />
              <span>{STATUS_LABELS_CN[statusCode(submitState.status)]}</span>
              {submitting
                ? <span className="meta"><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> 评测中，正在刷新结果…</span>
                : <span className="meta">得分 {submitState.score} · 用时 {submitState.runtime}ms</span>}
              {submitState.phase === 'error' && <span className="meta">状态刷新失败：{submitState.message}</span>}
              <Link className="btn sm" to={`/submission/${submitState.id}`}>查看详情</Link>
            </>}
          </div>}
        </div>}
      </Card>

      {!p.contest_hidden && <Card title="题解" extra={<div className="row wrap">
        {p.allow_solution
          ? (me ? <a className="btn sm primary" href={`/article/new?problem_id=${pid}`} target="_blank" rel="noreferrer">+ 写题解</a>
            : <span className="meta">登录后可写题解</span>)
          : <span className="tag grey" title="题解通道已关闭，仅停止新题解投稿，已有题解仍可查看">题解通道已关闭</span>}
        <button className="btn sm" disabled={solLoading} onClick={loadSolutions}>
          {solLoading ? '加载中…' : sols === null ? '查看题解' : '刷新题解'}
        </button>
      </div>}>
        {solError ? <p className="meta" style={{ margin: 0, color: 'var(--danger)' }}>{solError}</p>
          : sols === null ? <p className="meta" style={{ margin: 0 }}>
            {p.allow_solution ? '题解发布后需管理员审核通过，才会出现在这里；点击「查看题解」加载。'
              : '本题已停止接收新题解，但已有题解仍可正常查看；点击「查看题解」加载。'}
          </p>
            : sols.length ? <div>
              {sols.map(a => <div key={a.id} className="row wrap" style={{ justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--border)' }}>
                <span><Link to={`/article/${a.id}`} style={{ fontWeight: 600 }}>{a.title}</Link>
                  {a.mine && <span className={`tag ${a.audit_status === 'rejected' ? 'red' : 'orange'}`} style={{ marginLeft: 6 }}>
                    {a.audit_status === 'rejected' ? '已驳回' : '审核中'}</span>}
                  {String(a.audit_status || '') !== 'approved' && !a.mine && <span className="tag grey" style={{ marginLeft: 6 }}>未通过审核</span>}
                </span>
                <span className="meta"><UserLink uid={a.uid} name={a.username} /> · {a.likes || 0} 赞 · {a.created_at}</span>
              </div>)}
            </div> : <p className="meta" style={{ margin: 0 }}>
              {p.allow_solution ? '暂无题解，欢迎来写第一篇。' : '暂无题解。'}
            </p>}
      </Card>}
    </div>

    <aside className="problem-side">
      <Card title="题目信息" tight>
        <div className="kv"><span>题目编号</span><b>P{p.id}</b></div>
        <div className="kv"><span>提供者</span><UserLink uid={p.owner_uid} name={p.owner_name || `UID ${p.owner_uid}`} /></div>
        {Number(p.source_team_id) > 0 && <div className="kv"><span>来源</span>
          <Link to={`/team/${p.source_team_id}`}>{p.source_team_name || `团队 #${p.source_team_id}`}</Link></div>}
        <div className="kv"><span>难度</span>{p.contest_hidden
          ? <span className="meta">赛时隐藏</span>
          : <DifficultyTag value={p.difficulty} />}</div>
        <div className="kv"><span>历史分数</span><b>{p.my_score === null || p.my_score === undefined ? '暂无' : p.my_score}</b></div>
        <div className="kv"><span>时间限制</span><span className="meta">{p.time_limit}ms</span></div>
        <div className="kv"><span>空间限制</span><span className="meta">{Math.round(p.memory_limit / 1048576)}MB</span></div>
        <div className="kv"><span>测试点</span><span className="meta">{p.case_count} 个</span></div>
        <div className="row wrap" style={{ marginTop: 10 }}>
          <Link className="btn sm" to={`/submissions?pid=${pid}`}>提交记录</Link>
          <Link className="btn sm" to="/tickets">题目反馈</Link>
        </div>
      </Card>

      {!p.contest_hidden && tags.length > 0 && <Card title="标签" tight>
        <div className="row wrap" style={{ gap: 6 }}>
          {tags.map(t => <TagPill key={t} name={t} color={tagColors[t]} />)}
        </div>
      </Card>}

      {me && <Card title="加入题单" tight>
        {myLists.length ? <div className="row wrap" style={{ gap: 6 }}>
          <select className="select" value={listPick} onChange={e => setListPick(e.target.value)}>
            <option value="">选择题单…</option>
            {myLists.map(l => <option key={l.id} value={l.id}>L{l.id} {l.title}</option>)}
          </select>
          <button className="btn sm primary" disabled={!listPick} onClick={addToList}>加入</button>
        </div> : <p className="meta" style={{ margin: 0 }}>还没有自己的题单，<Link to="/lists">去新建一个</Link>。</p>}
      </Card>}

      {p.contest_hidden && <Card title="赛时提示" tight>
        <p className="meta" style={{ margin: 0 }}>比赛进行中，本题的难度、算法标签与题解将在赛后公布。</p>
      </Card>}

      {contestId > 0 && contestInfo && <Card title="比赛提交" tight>
        <p className="meta" style={{ margin: 0 }}>
          从比赛 <Link to={`/contest/${contestId}`}>#{contestId}</Link> 进入，提交会计入本场成绩。
          {allowedLangs.length > 0 && <> 本场限定语言：{allowedLangs.map(k => LANG_NAMES[k] || k).join(' / ')}。</>}
        </p>
      </Card>}

      {!p.contest_hidden && <Card title="相关讨论" tight>
        <Link to="/discuss">进入讨论区</Link>
        <p className="meta" style={{ margin: '6px 0 0' }}>题解请走专栏，讨论请发到讨论区并带上题目编号。</p>
      </Card>}

      {p.editable && <Card title="题目管理" tight>
        <div className="row wrap" style={{ gap: 6 }}>
          <a className="btn sm" href={`/problem/${pid}/edit`} target="_blank" rel="noreferrer">编辑题目</a>
          <a className="btn sm" href={`/problem/${pid}/cases`} target="_blank" rel="noreferrer">测试数据</a>
          {p.domain !== 'public' && <button className="btn sm primary" onClick={async () => {
            try {
              const r = await post('/tickets', {
                kind: 'publish', problem_id: Number(pid),
                title: `申请将题目 #${pid}《${p.title}》加入主题库`,
                content: `申请将题目 #${pid} 加入主题库，请管理员审核。`,
              });
              toast(`已提交申请工单 #${r.id}`, 'success');
              nav(`/ticket/${r.id}`);
            } catch (e) { toast(e.message, 'error'); }
          }}>申请进入主题库</button>}
          <button className="btn sm danger" onClick={() => confirm('确定删除这道题？', async () => { await del(`/problems/${pid}`); toast('已删除', 'success'); nav('/problems'); })}>删除</button>
        </div>
        {p.edit_msg && !p.editable && <p className="meta">{p.edit_msg}</p>}
      </Card>}
    </aside>
  </div>;
}
