import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import CodeMirror from '@uiw/react-codemirror';
import { material } from '@uiw/codemirror-theme-material';
import { cpp } from '@codemirror/lang-cpp';
import { python } from '@codemirror/lang-python';
import { get, post, del, put } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Markdown, Modal, Empty, useConfirm } from '../components/Common.jsx';

const TEMPLATES = {
  cpp14: '#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    \n    return 0;\n}',
  python3: 'import sys\n\ndef main():\n    data = sys.stdin.read().split()\n    \n\nif __name__ == "__main__":\n    main()',
  plusc: 'int main() {\n    \n    return 0;\n}',
};

export default function Problem({ ide = false }) {
  const { pid } = useParams();
  const { me, toast } = useApp();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [p, setP] = useState(null);
  const [lang, setLang] = useState('cpp14');
  const [code, setCode] = useState(TEMPLATES.cpp14);
  const [console, setConsole] = useState('');
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [casesOpen, setCasesOpen] = useState(false);
  const [cases, setCases] = useState([]);
  const [editForm, setEditForm] = useState({});

  const load = () => get(`/problems/${pid}`).then(r => { setP(r); setEditForm(r); }).catch(e => toast(e.message, 'error'));
  useEffect(() => { load(); }, [pid]);

  const extensions = useMemo(() => lang === 'python3' ? [python()] : [cpp()], [lang]);

  const changeLang = v => { setLang(v); setCode(TEMPLATES[v] || ''); };

  async function submit() {
    if (!me) return toast('请先登录', 'error');
    setBusy(true);
    try {
      const r = await post('/submit', { problem_id: Number(pid), language: lang, code });
      toast('已提交，评测队列中', 'success');
      nav(`/submission/${r.id}`);
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  async function runTest() {
    setBusy(true); setConsole('运行中…');
    try {
      const sample = p?.samples?.[0]?.input || '';
      const r = await post('/run', { language: lang, code, input: sample });
      setConsole(`状态：${r.status}   用时：${r.runtime || 0}ms\n${'─'.repeat(40)}\n${r.output}`);
    } catch (e) { setConsole(`错误：${e.message}`); }
    finally { setBusy(false); }
  }

  async function saveEdit() {
    try {
      await put(`/problems/${pid}`, {
        title: editForm.title, difficulty: editForm.difficulty, tags: editForm.tags,
        time_limit: editForm.time_limit, memory_limit: editForm.memory_limit, domain: editForm.domain,
        background: editForm.statement?.background, description: editForm.statement?.description,
        input_desc: editForm.statement?.input_desc, output_desc: editForm.statement?.output_desc,
        data_range: editForm.statement?.data_range, hint: editForm.statement?.hint,
      });
      toast('已保存', 'success'); setEditOpen(false); load();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function openCases() {
    try { const r = await get(`/problems/${pid}/cases`); setCases(r.cases || []); setCasesOpen(true); }
    catch (e) { toast(e.message, 'error'); }
  }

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

  if (!ide) return <div>
    <Card title={`#${p.id} ${p.title}`} extra={<div className="row">
      <span className={`tag ${p.domain === 'public' ? 'green' : 'orange'}`}>{p.domain === 'public' ? '公开' : p.domain === 'link' ? '仅链接' : '隐藏'}</span>
      <span className="tag grey">{p.difficulty}</span>
      {me && <Link className="btn sm primary" to={`/submit/${pid}`}>半屏 IDE 提交</Link>}
      {p.editable && <><button className="btn sm" onClick={() => setEditOpen(true)}>编辑题目</button>
        <button className="btn sm" onClick={openCases}>测试数据</button>
        <button className="btn sm" onClick={() => confirm('确定删除这道题？', async () => { await del(`/problems/${pid}`); toast('已删除', 'success'); nav('/problems'); })}>删除</button></>}
    </div>}>
      <div className="meta" style={{ marginBottom: 14 }}>
        出题人 <Link to={`/user/${p.owner_uid}`}>UID {p.owner_uid}</Link> · 时间限制 {p.time_limit}ms · 空间限制 {Math.round(p.memory_limit / 1048576)}MB · {p.case_count} 个测试点
      </div>
      <div className="md">{statement}</div>
    </Card>

    {editOpen && <Modal title="编辑题目" onClose={() => setEditOpen(false)} width={720}>
      <div className="form-row">
        <label className="field"><span>标题</span><input className="input" value={editForm.title || ''} onChange={e => setEditForm(f => ({ ...f, title: e.target.value }))} /></label>
        <label className="field"><span>难度</span><select className="select" value={editForm.difficulty || ''} onChange={e => setEditForm(f => ({ ...f, difficulty: e.target.value }))}>{['入门', '简单', '中等', '困难', '特别困难'].map(d => <option key={d}>{d}</option>)}</select></label>
        <label className="field"><span>时间限制 (ms)</span><input className="input" type="number" value={editForm.time_limit || 1000} onChange={e => setEditForm(f => ({ ...f, time_limit: Number(e.target.value) }))} /></label>
        <label className="field"><span>空间限制 (MB)</span><input className="input" type="number" value={Math.round((editForm.memory_limit || 268435456) / 1048576)} onChange={e => setEditForm(f => ({ ...f, memory_limit: Number(e.target.value) * 1048576 }))} /></label>
      </div>
      <label className="field"><span>标签（逗号分隔）</span><input className="input" value={editForm.tags || ''} onChange={e => setEditForm(f => ({ ...f, tags: e.target.value }))} /></label>
      <div className="divider" />
      {[['background', '题目背景'], ['description', '题目描述'], ['input_desc', '输入格式'], ['output_desc', '输出格式'], ['data_range', '数据范围'], ['hint', '提示']].map(([k, label]) => (
        <label className="field" key={k}><span>{label}</span>
          <textarea className="textarea" style={{ minHeight: k === 'description' ? 150 : 70 }} value={editForm.statement?.[k] || ''}
            onChange={e => setEditForm(f => ({ ...f, statement: { ...f.statement, [k]: e.target.value } }))} /></label>
      ))}
      <div className="text-right"><button className="btn primary" onClick={saveEdit}>保存修改</button></div>
    </Modal>}

    {casesOpen && <Modal title="测试数据管理" onClose={() => setCasesOpen(false)} width={760}>
      {cases.length ? <div className="table-wrap"><table className="tbl">
        <thead><tr><th>#</th><th>类型</th><th>时限</th><th>空间</th><th>输入大小</th><th>输出大小</th></tr></thead>
        <tbody>{cases.map(c => <tr key={c.seq}>
          <td>{c.seq + 1}</td><td>{c.is_sample ? '样例' : '正式'}</td>
          <td>{c.time_limit}ms</td><td>{Math.round(c.limit_mem / 1048576)}MB</td>
          <td>{c.input_size} B</td><td>{c.output_size} B</td>
        </tr>)}</tbody>
      </table></div> : <Empty text="还没有测试数据" />}
      <div className="divider" />
      <div className="meta">上传测试数据请使用分片上传接口（/api/upload/begin → chunk → finish），或联系管理员导入数据包。</div>
    </Modal>}
  </div>;

  return <div className="split-view">
    <Card title={`#${p.id} ${p.title}`} extra={<Link to={`/problem/${pid}`} className="btn sm">完整题面</Link>}>
      <div className="meta" style={{ marginBottom: 12 }}>{p.difficulty} · {p.time_limit}ms · {Math.round(p.memory_limit / 1048576)}MB</div>
      <div className="md">{statement}</div>
    </Card>
    <Card title="代码编辑器" className="ide-panel" extra={<div className="row">
      <select className="select" style={{ width: 140 }} value={lang} onChange={e => changeLang(e.target.value)}>
        <option value="cpp14">C++14</option><option value="python3">Python 3</option><option value="plusc">++C (cqq)</option>
      </select>
    </div>}>
      <div className="ide-toolbar">
        <button className="btn primary" onClick={submit} disabled={busy}>提交评测</button>
        <button className="btn" onClick={runTest} disabled={busy}>用样例 1 自测</button>
        <span className="meta">括号自动配对 · 支持语法高亮</span>
      </div>
      <CodeMirror value={code} height="440px" extensions={extensions} theme={material} onChange={setCode} basicSetup={{ foldGutter: true, autocompletion: true, bracketMatching: true, closeBrackets: true, highlightActiveLine: true, lineNumbers: true }} />
      {console && <div className="console">{console}</div>}
    </Card>
  </div>;
}
