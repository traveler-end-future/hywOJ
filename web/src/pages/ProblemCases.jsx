import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Empty, MdEditor, LoadError } from '../components/Common.jsx';
import { appConfirm } from '../alert.js';

const fmt = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;

// 测试数据独立页：列表 + 逐点编辑 + 新增/删除（不再用弹窗，长数据也能展开）。
export default function ProblemCases() {
  const { pid } = useParams();
  const { toast } = useApp();
  const [cases, setCases] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ input: '', output: '', time_limit: '', memory_limit: '', is_sample: false });
  const [adding, setAdding] = useState(false);
  const [zipFile, setZipFile] = useState(null);
  const [importing, setImporting] = useState(false);

  const load = () => {
    setLoadError(null);
    return get(`/problems/${pid}/cases`).then(r => { setCases(r.cases || []); setLoadError(null); }).catch(e => { setCases(null); setLoadError(e); });
  };
  useEffect(() => { load(); }, [pid]);

  function beginEdit(c) {
    setAdding(false);
    setEditing(c.seq);
    setForm({
      input: c.input_size > 262144 ? '' : (c.input || ''), output: c.output_size > 262144 ? '' : (c.output || ''),
      time_limit: Math.round((Number(c.time_limit) || 0)), memory_limit: Math.round((Number(c.memory_limit) || 0) / 1048576),
      is_sample: !!c.is_sample,
    });
  }

  async function saveEdit(seq) {
    try {
      const patch = {
        time_limit: Number(form.time_limit) || undefined,
        memory_limit: form.memory_limit ? Number(form.memory_limit) * 1048576 : undefined,
        is_sample: form.is_sample,
      };
      if (form.input !== '') patch.input = form.input;
      if (form.output !== '') patch.output = form.output;
      await put(`/problems/${pid}/cases/${seq}`, patch);
      setEditing(null); toast('测试点已更新', 'success'); load();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function addCase() {
    try {
      await post(`/problems/${pid}/cases`, { input: form.input, output: form.output });
      setAdding(false); setForm({ input: '', output: '', time_limit: '', memory_limit: '', is_sample: false });
      toast('已新增测试点', 'success'); load();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function readFile(file, key) {
    const text = await file.text();
    setForm(f => ({ ...f, [key]: text }));
  }

  async function importZip() {
    if (!zipFile) { toast('请先选择 ZIP 压缩包', 'error'); return; }
    const okConfirm = await appConfirm(
      `导入「${zipFile.name}」会替换所有正式测试点（样例保留）。确定继续？`,
      { title: 'ZIP 批量导入', confirmText: '开始导入' },
    );
    if (!okConfirm) return;
    setImporting(true);
    try {
      const begin = await post('/upload/begin', {
        kind: 'data', name: zipFile.name, size: zipFile.size,
        chunks: Math.ceil(zipFile.size / (4 * 1024 * 1024)),
      });
      const chunkSize = begin.chunk_size || 4 * 1024 * 1024;
      for (let i = 0, pos = 0; pos < zipFile.size; i++, pos += chunkSize) {
        await api(`/upload/chunk?token=${begin.token}&index=${i}`, {
          method: 'POST', body: zipFile.slice(pos, Math.min(pos + chunkSize, zipFile.size)),
        });
      }
      const r = await post('/upload/finish', { token: begin.token, pid: Number(pid) });
      toast(`导入完成：${r.cases || 0} 个测试点`, 'success');
      setZipFile(null);
      load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setImporting(false); }
  }

  const total = (cases || []).reduce((s, c) => s + (Number(c.time_limit) || 0), 0);

  if (loadError) return <Card title={`测试数据 #${pid}`}><LoadError error={loadError} onRetry={load} /></Card>;

  return <div className="wide-page">
    <div className="page-head">
      <div>
        <h1>测试数据 #{pid}</h1>
        <p className="meta">共 {cases?.length || 0} 个测试点，单点时限合计 {(total / 1000).toFixed(2)}s · <Link to={`/problem/${pid}`}>返回题目</Link> · <Link to={`/problem/${pid}/edit`}>编辑题面</Link></p>
      </div>
      <div className="row">
        <button className="btn" onClick={load}>刷新</button>
        <button className="btn primary" onClick={() => { setEditing(null); setAdding(true); setForm({ input: '', output: '', time_limit: '', memory_limit: '', is_sample: false }); }}>新增测试点</button>
      </div>
    </div>

    {(adding || editing !== null) && <Card title={adding ? '新增测试点' : `编辑测试点 #${editing + 1}`}>
      <div className="form-grid-2">
        <label className="field"><span>时间限制（ms，留空沿用题目设置）</span>
          <input className="input" type="number" value={form.time_limit} onChange={e => setForm(f => ({ ...f, time_limit: e.target.value }))} /></label>
        <label className="field"><span>空间限制（MB，留空沿用题目设置）</span>
          <input className="input" type="number" value={form.memory_limit} onChange={e => setForm(f => ({ ...f, memory_limit: e.target.value }))} /></label>
      </div>
      {!adding && <label className="row" style={{ gap: 8, marginBottom: 12 }}>
        <input type="checkbox" checked={form.is_sample} onChange={e => setForm(f => ({ ...f, is_sample: e.target.checked }))} />
        <span>作为样例展示在题目页</span>
      </label>}
      <div className="split-edit">
        <label className="field"><span>输入数据</span>
          <MdEditor value={form.input} onChange={v => setForm(f => ({ ...f, input: v }))} minHeight={220} preview={false} placeholder="粘贴输入数据，或选择文件" />
          <input type="file" style={{ marginTop: 6 }} onChange={e => e.target.files?.[0] && readFile(e.target.files[0], 'input')} />
        </label>
        <label className="field"><span>输出数据</span>
          <MdEditor value={form.output} onChange={v => setForm(f => ({ ...f, output: v }))} minHeight={220} preview={false} placeholder="粘贴输出数据，或选择文件" />
          <input type="file" style={{ marginTop: 6 }} onChange={e => e.target.files?.[0] && readFile(e.target.files[0], 'output')} />
        </label>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={() => { setAdding(false); setEditing(null); }}>取消</button>
        <button className="btn primary" onClick={() => adding ? addCase() : saveEdit(editing)}>{adding ? '添加' : '保存'}</button>
      </div>
    </Card>}

    <Card title="ZIP 批量导入">
      <p className="meta" style={{ marginTop: 0 }}>
        按同名配对测试点，例如 <code>1.in</code> 与 <code>1.out</code> 或 <code>sample.in</code> 与 <code>sample.ans</code>；
        输出支持 <code>.out</code> 和 <code>.ans</code>（同名两者都有时以 <code>.out</code> 为准）。导入会替换全部正式测试点，样例保留。
      </p>
      <div className="row wrap" style={{ gap: 8 }}>
        <input type="file" accept=".zip" onChange={e => setZipFile(e.target.files?.[0] || null)} />
        <button className="btn primary" disabled={!zipFile || importing} onClick={importZip}>
          {importing ? '导入中…' : '导入并覆盖正式测试点'}
        </button>
        {zipFile && <span className="meta">{zipFile.name}</span>}
      </div>
    </Card>

    <Card title="测试点列表">
      {cases?.length ? <div className="table-wrap case-list"><table className="tbl">
        <thead><tr><th>#</th><th>类型</th><th>时限</th><th>空间</th><th>输入</th><th>输出</th><th>操作</th></tr></thead>
        <tbody>{cases.map(c => <tr key={c.seq}>
          <td className="num">{c.seq + 1}</td>
          <td>{c.is_sample ? <span className="tag green">样例</span> : <span className="tag grey">正式</span>}</td>
          <td className="num">{c.time_limit}ms</td>
          <td className="num">{fmt(c.memory_limit)}</td>
          <td className="meta">{fmt(c.input_size)}</td>
          <td className="meta">{fmt(c.output_size)}</td>
          <td><div className="row wrap" style={{ gap: 6 }}>
            <button className="btn sm" onClick={() => beginEdit(c)}>编辑</button>
            <a className="btn sm" href={`/api/problems/${pid}/data/${c.seq}/in`}>下载 in</a>
            <a className="btn sm" href={`/api/problems/${pid}/data/${c.seq}/out`}>下载 out</a>
            <button className="btn sm danger" onClick={async () => {
              if (!(await appConfirm(`删除测试点 #${c.seq + 1}？`, { title: '删除测试点', danger: true, confirmText: '删除' }))) return;
              try { await del(`/problems/${pid}/cases/${c.seq}`); toast('已删除', 'success'); load(); }
              catch (e) { toast(e.message, 'error'); }
            }}>删除</button>
          </div></td>
        </tr>)}</tbody>
      </table></div> : <Empty text="还没有测试数据" />}
    </Card>
  </div>;
}
