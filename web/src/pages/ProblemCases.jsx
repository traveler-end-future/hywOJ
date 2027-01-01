import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Empty, MdEditor, LoadError } from '../components/Common.jsx';
import { appConfirm } from '../alert.js';
import { parseCaseRangeText } from '../caseRanges.js';
import { decodeTextBytes } from '../textEncoding.js';

const fmt = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
const MODE_LABEL = { static: '传统式数据', generated: '生成式数据' };
const GEN_LANGS = [['cpp14', 'C++14'], ['python3', 'Python 3'], ['plusc', '++C']];
const MONO = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, lineHeight: 1.5 };

// 测试数据独立页：传统式（静态 .in/.out 测试点）与生成式（gen 沙箱实时生成）两种数据模式。
export default function ProblemCases() {
  const { pid } = useParams();
  const { toast } = useApp();
  const [cases, setCases] = useState(null);
  const [dataMode, setDataMode] = useState('static');
  const [switching, setSwitching] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ input: '', output: '', time_limit: '', memory_limit: '', is_sample: false, subtask: '', score: '' });
  const [subtaskDefs, setSubtaskDefs] = useState({});
  const [savingSubtasks, setSavingSubtasks] = useState(false);
  const [selectedSeqs, setSelectedSeqs] = useState([]);
  const [caseRange, setCaseRange] = useState('');
  const [batchSubtask, setBatchSubtask] = useState('');
  const [batchSubtaskBusy, setBatchSubtaskBusy] = useState(false);
  const [batchScore, setBatchScore] = useState('');
  const [batchScoreBusy, setBatchScoreBusy] = useState(false);
  const [resettingScores, setResettingScores] = useState(false);
  const [adding, setAdding] = useState(false);
  const [zipFile, setZipFile] = useState(null);
  const [importing, setImporting] = useState(false);
  const [specialJudge, setSpecialJudge] = useState(false);
  const [checkerSource, setCheckerSource] = useState('');
  const [checkerExists, setCheckerExists] = useState(false);
  const [checkerBusy, setCheckerBusy] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [communication, setCommunication] = useState(false);
  const [libSource, setLibSource] = useState('');
  const [libExists, setLibExists] = useState(false);
  const [libBusy, setLibBusy] = useState(false);

  const [gen, setGen] = useState({ language: 'cpp14', source: '' });
  const [genSaving, setGenSaving] = useState(false);
  const [previewPoint, setPreviewPoint] = useState('1');
  const [previewSeed, setPreviewSeed] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState(null);
  const [problemLimits, setProblemLimits] = useState({ time_limit: 1000, memory_limit: 256 * 1048576 });
  const [batchCount, setBatchCount] = useState('10');
  const [batchAdding, setBatchAdding] = useState(false);

  const load = async () => {
    setLoadError(null);
    try {
      const r = await get(`/problems/${pid}/cases`);
      const list = r.cases || [];
      setCases(list);
      const formalSet = new Set(list.filter(c => !c.is_sample).map(c => c.seq));
      setSelectedSeqs(prev => prev.filter(s => formalSet.has(s)));
      const smap = {};
      for (const d of (r.subtasks || [])) {
        smap[d.id] = { bundled: !!d.bundled, depends_on: Array.isArray(d.depends_on) ? d.depends_on : [] };
      }
      setSubtaskDefs(smap);
      setProblemLimits({
        time_limit: Number(r.time_limit) || 1000,
        memory_limit: Number(r.memory_limit) || 256 * 1048576,
      });
      const mode = r.data_mode === 'generated' ? 'generated' : 'static';
      setDataMode(mode);
      setSpecialJudge(!!r.special_judge);
      setInteractive(!!r.interactive);
      setCommunication(!!r.communication);
      try {
        const c = await get(`/problems/${pid}/checker`);
        setSpecialJudge(!!c.special_judge);
        setCheckerExists(!!c.exists);
        setCheckerSource(c.source || '');
      } catch (e) { /* checker 配置读取失败不阻塞测试点列表 */ }
      try {
        const lib = await get(`/problems/${pid}/interactive-lib`);
        setInteractive(!!lib.interactive);
        setCommunication(!!lib.communication);
        setSpecialJudge(!!lib.special_judge);
        setLibExists(!!lib.exists);
        setLibSource(lib.source || '');
      } catch (e) { /* 交互库配置读取失败不阻塞测试点列表 */ }
      if (mode === 'generated') {
        try {
          const g = await get(`/problems/${pid}/gen`);
          setGen({ language: g.language || 'cpp14', source: g.source || '' });
        } catch (e) { /* 生成器配置读取失败不阻塞测试点列表 */ }
      }
    } catch (e) { setCases(null); setLoadError(e); }
  };
  useEffect(() => { load(); }, [pid]);

  async function switchMode(next) {
    if (next === dataMode || switching) return;
    const okConfirm = await appConfirm(
      `从「${MODE_LABEL[dataMode]}」切换为「${MODE_LABEL[next]}」会自动删除旧配置（${dataMode === 'static' ? '已上传的正式测试点数据' : '生成器源码与生成式测试点'}），样例保留。确定继续？`,
      { title: '切换数据模式', danger: true, confirmText: '切换并删除旧配置' },
    );
    if (!okConfirm) return;
    setSwitching(true);
    try {
      await put(`/problems/${pid}`, { data_mode: next });
      toast(`已切换为${MODE_LABEL[next]}`, 'success');
      setEditing(null); setAdding(false); setPreviewResult(null); setPreviewPoint('1'); setPreviewSeed('');
      await load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setSwitching(false); }
  }

  const editingCase = editing !== null && cases ? cases.find(c => c.seq === editing) : null;
  const showDataFields = dataMode === 'static' || (editing !== null && editingCase && !!editingCase.is_sample);
  const showSampleToggle = dataMode === 'static';

  function beginEdit(c) {
    setAdding(false);
    setEditing(c.seq);
    setForm({
      input: c.input_size > 262144 ? '' : (c.input || ''), output: c.output_size > 262144 ? '' : (c.output || ''),
      time_limit: Math.round((Number(c.time_limit) || 0)), memory_limit: Math.round((Number(c.memory_limit) || 0) / 1048576),
      is_sample: !!c.is_sample,
      subtask: c.subtask || '',
      score: c.is_sample ? '' : String(Number(c.score) || ''),
    });
  }

  async function saveEdit(seq) {
    try {
      const patch = {
        time_limit: Number(form.time_limit) || undefined,
        memory_limit: form.memory_limit ? Number(form.memory_limit) * 1048576 : undefined,
      };
      if (dataMode === 'static') patch.is_sample = form.is_sample;
      if (!editingCase?.is_sample) patch.subtask = (form.subtask || '').trim();
      if (!form.is_sample) {
        const sv = String(form.score ?? '').trim();
        if (sv !== '') {
          if (!/^d+$/.test(sv)) { toast('测试点分值必须为非负整数', 'error'); return; }
          patch.score = Number(sv);
        }
      }
      if (showDataFields) {
        if (form.input !== '') patch.input = form.input;
        if (form.output !== '') patch.output = form.output;
      }
      await put(`/problems/${pid}/cases/${seq}`, patch);
      setEditing(null); toast('测试点已更新', 'success'); load();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function addCasesBatch() {
    const n = Number(batchCount);
    if (!Number.isInteger(n) || n < 1 || n > 1000) { toast('批量添加数量需为 1 ~ 1000 的整数', 'error'); return; }
    setBatchAdding(true);
    try {
      const r = await post(`/problems/${pid}/cases/batch`, { count: n });
      toast(`已批量添加 ${r.added || n} 个生成式测试点`, 'success');
      load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setBatchAdding(false); }
  }

  async function addCase() {
    try {
      const payload = {};
      if (showDataFields) { payload.input = form.input; payload.output = form.output; }
      if (form.time_limit !== '' && Number(form.time_limit) > 0) payload.time_limit = Number(form.time_limit);
      if (form.memory_limit !== '' && Number(form.memory_limit) > 0) payload.memory_limit = Number(form.memory_limit) * 1048576;
      if (form.is_sample) payload.is_sample = true;
      if (!form.is_sample && (form.subtask || '').trim()) payload.subtask = form.subtask.trim();
      if (!form.is_sample) {
        const sv = String(form.score ?? '').trim();
        if (sv !== '') {
          if (!/^d+$/.test(sv)) { toast('测试点分值必须为非负整数', 'error'); return; }
          payload.score = Number(sv);
        }
      }
      await post(`/problems/${pid}/cases`, payload);
      setAdding(false); setForm({ input: '', output: '', time_limit: '', memory_limit: '', is_sample: false, subtask: '', score: '' });
      toast(dataMode === 'generated' ? '已新增生成式测试点' : '已新增测试点', 'success'); load();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function readFile(file, key) {
    const text = await file.text();
    setForm(f => ({ ...f, [key]: text }));
  }

  async function readCheckerFile(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 512 * 1024) { toast('checker.cpp 不能超过 512KB', 'error'); return; }
    // 兼容 UTF-8 / UTF-16 / GBK(GB18030) 编码的源文件，避免中文注释乱码。
    const text = decodeTextBytes(new Uint8Array(await f.arrayBuffer()));
    setCheckerSource(text);
    setCheckerExists(true);
    toast('已载入 checker.cpp，点击「保存 checker」写入', 'success');
  }

  async function saveChecker() {
    if (!specialJudge) { toast('请先在题目编辑的标签中勾选「Special Judge」标签', 'error'); return; }
    if (!checkerSource.trim()) { toast('请填写 checker.cpp 源码', 'error'); return; }
    setCheckerBusy(true);
    try {
      await put(`/problems/${pid}/checker`, { source: checkerSource });
      setCheckerExists(true);
      toast('checker.cpp 已保存', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setCheckerBusy(false); }
  }

  async function deleteChecker() {
    const okConfirm = await appConfirm('删除题目当前的 checker.cpp？删除后 Special Judge 题将无法评测，直到重新上传。', { title: '删除校验器', danger: true, confirmText: '删除' });
    if (!okConfirm) return;
    setCheckerBusy(true);
    try {
      await del(`/problems/${pid}/checker`);
      setCheckerExists(false);
      setCheckerSource('');
      toast('已删除 checker.cpp', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setCheckerBusy(false); }
  }

  async function readLibFile(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 512 * 1024) { toast('interactive_lib.cpp 不能超过 512KB', 'error'); return; }
    const text = decodeTextBytes(new Uint8Array(await f.arrayBuffer()));
    setLibSource(text);
    setLibExists(true);
    toast('已载入 interactive_lib.cpp，点击「保存交互库」写入', 'success');
  }

  async function saveLib() {
    if (!interactive) { toast('请先在题目编辑的标签中勾选「交互题」或「通信题」标签', 'error'); return; }
    if (!specialJudge) { toast('交互题/通信题需要同时勾选「Special Judge」标签', 'error'); return; }
    if (!libSource.trim()) { toast('请填写 interactive_lib.cpp 源码', 'error'); return; }
    setLibBusy(true);
    try {
      await put(`/problems/${pid}/interactive-lib`, { source: libSource });
      setLibExists(true);
      toast('interactive_lib.cpp 已保存', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setLibBusy(false); }
  }

  async function deleteLib() {
    const okConfirm = await appConfirm('删除题目当前的 interactive_lib.cpp？删除后交互题将无法评测，直到重新上传。', { title: '删除交互库', danger: true, confirmText: '删除' });
    if (!okConfirm) return;
    setLibBusy(true);
    try {
      await del(`/problems/${pid}/interactive-lib`);
      setLibExists(false);
      setLibSource('');
      toast('已删除 interactive_lib.cpp', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setLibBusy(false); }
  }

  async function importZip() {
    if (!zipFile) { toast('请先选择 ZIP 压缩包', 'error'); return; }
    const okConfirm = await appConfirm(
      `导入「${zipFile.name}」会替换所有正式测试点（样例保留）${specialJudge ? '；若压缩包内包含 checker.cpp 会自动保存为 Special Judge 校验器' : ''}${interactive && specialJudge ? '；若压缩包内包含 interactive_lib.cpp 会自动保存为交互库' : ''}。确定继续？`,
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
      const saved = [r.checker && 'checker.cpp', r.interactive_lib && 'interactive_lib.cpp'].filter(Boolean);
      if (!r.cases) {
        toast(saved.length ? `已自动导入 ${saved.join(' 与 ')}（压缩包内未包含测试点数据）` : '导入完成', 'success');
      } else {
        toast(`导入完成：${r.cases || 0} 个测试点${saved.length ? `，已自动保存 ${saved.join('、')}` : ''}`, 'success');
      }
      setZipFile(null);
      load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setImporting(false); }
  }

  async function readGenSourceFile(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 131072) { toast('生成器源文件过大（最多 128KB）', 'error'); return; }
    const text = decodeTextBytes(new Uint8Array(await f.arrayBuffer()));
    const lower = f.name.toLowerCase();
    let language = gen.language || 'cpp14';
    if (lower.endsWith('.py')) language = 'python3';
    else if (lower.endsWith('.cpp') || lower.endsWith('.cc') || lower.endsWith('.cxx')) language = 'cpp14';
    else if (lower.endsWith('.cqq')) language = 'plusc';
    setGen(g => ({ ...g, language, source: text }));
  }

  async function saveGen() {
    if (!gen.source.trim()) { toast('请填写生成器源码', 'error'); return; }
    setGenSaving(true);
    try {
      const r = await put(`/problems/${pid}/gen`, { language: gen.language, source: gen.source });
      setGen(g => ({ ...g, language: r.language || g.language }));
      toast('生成器已保存', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setGenSaving(false); }
  }

  async function previewGen() {
    const point = Math.max(1, parseInt(previewPoint, 10) || 1);
    setPreviewLoading(true);
    setPreviewResult(null);
    try {
      const body = { point };
      if (previewSeed.trim() !== '') body.seed = previewSeed.trim();
      const r = await post(`/problems/${pid}/gen/preview`, body);
      setPreviewResult(r);
      toast('生成预览完成', 'success');
    } catch (e) { toast(e.message, 'error'); }
    finally { setPreviewLoading(false); }
  }

  // 子任务：编号来自正式测试点，配置（捆绑 / 依赖）保存在题目 config.json。
  const formalCases = (cases || []).filter(c => !c.is_sample);
  const subtaskIds = [];
  for (const c of formalCases) if (c.subtask && !subtaskIds.includes(c.subtask)) subtaskIds.push(c.subtask);
  const subtaskIdList = [...subtaskIds].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  // 测试点编号范围（1 起，按页面显示编号）：未手动勾选时直接驱动选中项。
  const rangeText = caseRange.trim();
  let rangeSeqs = [];
  let rangeError = '';
  let rangeSamples = 0;
  if (rangeText && cases) {
    try {
      const numbers = parseCaseRangeText(rangeText);
      const bySeq = new Map(cases.map(c => [c.seq, c]));
      for (const n of numbers) {
        const c = bySeq.get(n - 1);
        if (!c) { rangeError = `测试点 #${n} 不存在（当前共 ${cases.length} 个）`; rangeSeqs = []; break; }
        if (c.is_sample) { rangeSamples++; continue; }
        rangeSeqs.push(c.seq);
      }
      if (!rangeError && !rangeSeqs.length) { rangeError = '所选编号范围内都是样例测试点'; }
      if (rangeError) rangeSeqs = [];
    } catch (e) { rangeError = e.message; rangeSeqs = []; }
  }
  const effectiveSeqs = selectedSeqs.length ? selectedSeqs : rangeSeqs;
  const allFormalSelected = formalCases.length > 0 && formalCases.every(c => effectiveSeqs.includes(c.seq));
  const rangeHint = rangeError
    ? rangeError
    : rangeText
      ? `将选中 ${rangeSeqs.length} 个正式测试点${rangeSamples ? `（忽略 ${rangeSamples} 个样例）` : ''}`
      : selectedSeqs.length
        ? `已勾选 ${selectedSeqs.length} 个正式测试点`
        : '可键入编号或范围，如 1-10, 15, 20-30；样例会被忽略';

  function subDef(id) {
    const d = subtaskDefs[id];
    return {
      bundled: !!d?.bundled,
      depends_on: (d?.depends_on || []).filter(x => x !== id && subtaskIds.includes(x)),
    };
  }
  function setSubDef(id, patch) {
    setSubtaskDefs(prev => {
      const cur = subDef(id);
      return { ...prev, [id]: { ...cur, ...patch } };
    });
  }
  function toggleDep(id, depId, checked) {
    const cur = subDef(id).depends_on;
    const next = checked ? [...new Set([...cur, depId])] : cur.filter(x => x !== depId);
    setSubDef(id, { depends_on: next });
  }
  async function saveSubtasks() {
    setSavingSubtasks(true);
    try {
      const payload = subtaskIdList.map(id => {
        const d = subDef(id);
        return { id, bundled: !!d.bundled, depends_on: d.depends_on };
      });
      const r = await put(`/problems/${pid}/subtasks`, { subtasks: payload });
      const smap = {};
      for (const d of (r.subtasks || [])) {
        smap[d.id] = { bundled: !!d.bundled, depends_on: Array.isArray(d.depends_on) ? d.depends_on : [] };
      }
      setSubtaskDefs(smap);
      toast('子任务设置已保存', 'success');
      load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setSavingSubtasks(false); }
  }

  // 测试点列表批量操作：勾选或键入编号范围后一次性设置或清除子任务编号。
  function toggleSelect(seq, checked) {
    setCaseRange('');
    setSelectedSeqs(checked ? [...new Set([...effectiveSeqs, seq])] : effectiveSeqs.filter(s => s !== seq));
  }
  function selectAllFormal() {
    setCaseRange('');
    setSelectedSeqs(formalCases.map(c => c.seq));
  }
  function clearSelection() {
    setCaseRange('');
    setSelectedSeqs([]);
  }
  async function applyBatchSubtask(raw) {
    if (!effectiveSeqs.length || batchSubtaskBusy) return;
    const id = String(raw ?? '').replace(/\D/g, '').replace(/^0+/, '').slice(0, 16);
    if (String(raw ?? '').trim() && !id) { toast('子任务编号只能使用数字编号（正整数）', 'error'); return; }
    const okConfirm = await appConfirm(
      id
        ? `将选中的 ${effectiveSeqs.length} 个正式测试点设为子任务 #${id}？`
        : `将选中的 ${effectiveSeqs.length} 个正式测试点移出子任务？`,
      { title: '批量设置子任务', confirmText: '确定' },
    );
    if (!okConfirm) return;
    setBatchSubtaskBusy(true);
    try {
      const r = await post(`/problems/${pid}/cases/batch-subtask`, { seqs: effectiveSeqs, subtask: id });
      toast(id ? `已将 ${r.updated || effectiveSeqs.length} 个测试点设为子任务 #${id}` : `已将 ${r.updated || effectiveSeqs.length} 个测试点移出子任务`, 'success');
      if (id) setBatchSubtask(id);
      setCaseRange('');
      setSelectedSeqs([]);
      await load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setBatchSubtaskBusy(false); }
  }

  // 批量设置/重置正式测试点分值。
  async function applyBatchScore() {
    if (!effectiveSeqs.length || batchScoreBusy) return;
    const sv = String(batchScore ?? '').trim();
    if (sv === '' || !/^\d+$/.test(sv)) { toast('测试点分值必须为非负整数', 'error'); return; }
    const okConfirm = await appConfirm(
      `将选中的 ${effectiveSeqs.length} 个正式测试点分值设为 ${Number(sv)} 分？`,
      { title: '批量设置分值', confirmText: '确定' },
    );
    if (!okConfirm) return;
    setBatchScoreBusy(true);
    try {
      const r = await post(`/problems/${pid}/cases/batch-score`, { seqs: effectiveSeqs, score: Number(sv) });
      toast(`已将 ${r.updated || effectiveSeqs.length} 个测试点分值设为 ${r.score ?? Number(sv)} 分`, 'success');
      setSelectedSeqs([]);
      await load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setBatchScoreBusy(false); }
  }
  async function resetScores() {
    if (resettingScores) return;
    const okConfirm = await appConfirm(
      '将全部正式测试点的分值重置为默认规则（满分 100 均分，余数均摊到最后 r 个测试点）？',
      { title: '重置默认分值', confirmText: '确定重置' },
    );
    if (!okConfirm) return;
    setResettingScores(true);
    try {
      const r = await post(`/problems/${pid}/cases/reset-scores`, {});
      toast(`已按默认规则重置 ${r.count || 0} 个正式测试点的分值`, 'success');
      await load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setResettingScores(false); }
  }

  const total = (cases || []).reduce((s, c) => s + (Number(c.time_limit) || 0), 0);
  const generatedCount = (cases || []).filter(c => c.generated).length;
  const formalScoreTotal = (cases || []).filter(c => !c.is_sample).reduce((s, c) => s + (Number(c.score) || 0), 0);

  if (loadError) return <Card title={`测试数据 #${pid}`}><LoadError error={loadError} onRetry={load} /></Card>;

  return <div className="wide-page">
    <div className="page-head">
      <div>
        <h1>测试数据 #{pid}</h1>
        <p className="meta">共 {cases?.length || 0} 个测试点{dataMode === 'generated' ? `（其中生成式 ${generatedCount} 个）` : ''}，单点时限合计 {(total / 1000).toFixed(2)}s，正式测试点分值合计 {formalScoreTotal} 分 · 数据模式：{MODE_LABEL[dataMode]} · <Link to={`/problem/${pid}`}>返回题目</Link> · <Link to={`/problem/${pid}/edit`}>编辑题面</Link></p>
      </div>
      <div className="row">
        <button className="btn" onClick={load}>刷新</button>
        <button className="btn primary" onClick={() => { setEditing(null); setAdding(true); setForm({ input: '', output: '', time_limit: '', memory_limit: '', is_sample: false, subtask: '', score: '' }); }}>
          {dataMode === 'generated' ? '新增生成式测试点' : '新增测试点'}
        </button>
      </div>
    </div>

    <Card title="数据模式" extra={<span className="meta">{MODE_LABEL[dataMode]}</span>}>
      <div className="row wrap" style={{ gap: 16 }}>
        {['static', 'generated'].map(m => <label key={m} className="row" style={{ gap: 6, cursor: 'pointer', margin: 0 }}>
          <input type="radio" name="problem-data-mode" checked={dataMode === m} disabled={switching || dataMode === m}
            onChange={() => switchMode(m)} />
          <span>{MODE_LABEL[m]}</span>
        </label>)}
        {switching && <span className="meta">切换中…</span>}
      </div>
      <p className="meta" style={{ marginBottom: 0 }}>
        传统式数据：上传静态 .in/.out 测试点文件。生成式数据：由生成器 gen 在评测时于沙箱内按「测试点序号 + seed」实时生成输入与标准答案；每次提交使用新的随机 seed，单次评测内确定可复现。
        切换数据模式会自动删除旧配置（样例保留）。
      </p>
    </Card>

    {dataMode === 'generated' && <>
      <Card title="生成式数据生成器（gen）" extra={<span className="meta">沙箱内运行</span>}>
        <div className="meta" style={{ marginBottom: 10 }}>
          协议：评测时以 <code>gen &lt;测试点序号&gt; &lt;seed&gt;</code> 执行（测试点序号从 1 开始；seed 为 0~4294967295 的整数），
          程序需在当前工作目录写出 <code>input.txt</code> 与 <code>output.txt</code>，分别作为该测试点的输入数据与标准答案。
          每次提交随机生成基础 seed，再按题目与测试点序号确定派生各点 seed；生成器运行在 bubblewrap 沙箱内，限时 15 秒、内存 256MB。
        </div>
        <div className="form-grid-2">
          <label className="field"><span>生成器语言</span>
            <select className="select" value={gen.language} onChange={e => setGen(g => ({ ...g, language: e.target.value }))}>
              {GEN_LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select></label>
          <label className="field"><span>导入源文件（按扩展名识别 .py / .cpp / .cqq）</span>
            <input type="file" accept=".cpp,.cc,.cxx,.py,.cqq,.txt" onChange={readGenSourceFile} /></label>
        </div>
        <label className="field"><span>生成器源码</span>
          <textarea className="input" value={gen.source} onChange={e => setGen(g => ({ ...g, source: e.target.value }))}
            style={{ ...MONO, minHeight: 260 }} spellCheck={false}
            placeholder={'例如 Python：\nimport sys, random\npoint, seed = int(sys.argv[1]), int(sys.argv[2])\nr = random.Random(seed)\na, b = r.randint(1, 100), r.randint(1, 100)\nopen("input.txt", "w").write(f"{a} {b}\\n")\nopen("output.txt", "w").write(f"{a + b}\\n")'} /></label>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn primary" disabled={genSaving} onClick={saveGen}>{genSaving ? '保存中…' : '保存生成器'}</button>
        </div>
      </Card>

      <Card title="批量添加生成式测试点" extra={<span className="meta">沿用题目时空限制</span>}>
        <p className="meta" style={{ marginTop: 0 }}>
          每个新增测试点的时限与空间沿用题目设置（{problemLimits.time_limit} ms · {fmt(problemLimits.memory_limit)}），输入与标准答案由生成器 gen 按测试点序号与 seed 实时生成。
        </p>
        <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
          <label className="field" style={{ margin: 0, width: 140 }}><span>添加数量</span>
            <input className="input" type="number" min="1" max="1000" value={batchCount}
              onChange={e => setBatchCount(e.target.value)} /></label>
          <button className="btn primary" disabled={batchAdding} onClick={addCasesBatch}>
            {batchAdding ? '添加中…' : `批量添加${Number(batchCount) > 0 ? ` ${batchCount} 个` : ''}`}
          </button>
        </div>
      </Card>

      <Card title="生成数据预览" extra={<span className="meta">使用已保存的生成器源码</span>}>
        <div className="row wrap" style={{ gap: 10, alignItems: 'flex-end' }}>
          <label className="field" style={{ margin: 0, width: 130 }}><span>测试点序号</span>
            <input className="input" type="number" min="1" value={previewPoint}
              onChange={e => setPreviewPoint(e.target.value)} /></label>
          <label className="field" style={{ margin: 0, width: 180 }}><span>Seed（留空随机）</span>
            <input className="input" inputMode="numeric" value={previewSeed} placeholder="例如 123456"
              onChange={e => setPreviewSeed(e.target.value)} /></label>
          <button className="btn primary" disabled={previewLoading} onClick={previewGen}>{previewLoading ? '生成中…' : '生成预览'}</button>
        </div>
        {previewResult && <div style={{ marginTop: 12 }}>
          <div className="meta">
            测试点 #{previewResult.point} · seed <code>{previewResult.seed}</code> · 用时 {previewResult.runtime || 0} ms ·
            输入 {fmt(previewResult.input_size || 0)} · 输出 {fmt(previewResult.output_size || 0)}
            {previewResult.truncated ? ' · 内容较长，仅显示前 20000 字符' : ''}
          </div>
          <div className="split-edit" style={{ marginTop: 8 }}>
            <label className="field"><span>input.txt</span>
              <textarea className="input" readOnly rows={10} value={previewResult.input || ''} style={MONO} /></label>
            <label className="field"><span>output.txt</span>
              <textarea className="input" readOnly rows={10} value={previewResult.output || ''} style={MONO} /></label>
          </div>
        </div>}
      </Card>
    </>}

    {(adding || editing !== null) && <Card title={adding ? (dataMode === 'generated' ? '新增生成式测试点' : '新增测试点') : `编辑测试点 #${editing + 1}`}>
      <div className="form-grid-2">
        <label className="field"><span>时间限制（ms，留空沿用题目设置）</span>
          <input className="input" type="number" value={form.time_limit} onChange={e => setForm(f => ({ ...f, time_limit: e.target.value }))} /></label>
        <label className="field"><span>空间限制（MB，留空沿用题目设置）</span>
          <input className="input" type="number" value={form.memory_limit} onChange={e => setForm(f => ({ ...f, memory_limit: e.target.value }))} /></label>
      </div>
      {(adding ? !form.is_sample : !editingCase?.is_sample) && <div className="form-grid-2" style={{ marginTop: 0 }}>
        <label className="field"><span>子任务编号（可选；正整数，最多 16 位）</span>
          <input className="input" list="subtask-id-options" inputMode="numeric" maxLength={16} value={form.subtask || ''}
            placeholder="例如 1；留空表示不归入子任务"
            onChange={e => setForm(f => ({ ...f, subtask: e.target.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 16) }))} />
          <datalist id="subtask-id-options">{subtaskIdList.map(id => <option key={id} value={id} />)}</datalist>
        </label>
        <label className="field"><span>分值（整数，留空=按默认规则分配）</span>
          <input className="input" type="number" min="0" step="1" value={form.score}
            placeholder="例如 10；留空按 100/点数 默认分配"
            onChange={e => setForm(f => ({ ...f, score: e.target.value.replace(/[^\d]/g, '') }))} />
        </label>
      </div>}
      {showSampleToggle && <label className="row" style={{ gap: 8, marginBottom: 12 }}>
        <input type="checkbox" checked={form.is_sample} onChange={e => setForm(f => ({ ...f, is_sample: e.target.checked }))} />
        <span>作为样例展示在题目页</span>
      </label>}
      {showDataFields ? <div className="split-edit">
        <label className="field"><span>输入数据</span>
          <MdEditor value={form.input} onChange={v => setForm(f => ({ ...f, input: v }))} minHeight={220} preview={false} placeholder="粘贴输入数据，或选择文件" />
          <input type="file" style={{ marginTop: 6 }} onChange={e => e.target.files?.[0] && readFile(e.target.files[0], 'input')} />
        </label>
        <label className="field"><span>输出数据</span>
          <MdEditor value={form.output} onChange={v => setForm(f => ({ ...f, output: v }))} minHeight={220} preview={false} placeholder="粘贴输出数据，或选择文件" />
          <input type="file" style={{ marginTop: 6 }} onChange={e => e.target.files?.[0] && readFile(e.target.files[0], 'output')} />
        </label>
      </div> : <p className="meta">生成式测试点的输入与答案由生成器 gen 在评测时按测试点序号与 seed 生成，这里只配置时限、空间等元数据。</p>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={() => { setAdding(false); setEditing(null); }}>取消</button>
        <button className="btn primary" onClick={() => adding ? addCase() : saveEdit(editing)}>{adding ? '添加' : '保存'}</button>
      </div>
    </Card>}

    <Card title="Special Judge 校验器（checker.cpp）" extra={<span className={`tag ${!specialJudge ? 'grey' : checkerExists ? 'green' : 'orange'}`}>{!specialJudge ? '未启用' : checkerExists ? '已配置' : '未配置'}</span>}>
      {!specialJudge ? <p className="meta" style={{ marginTop: 0 }}>
        需要先在 <Link to={`/problem/${pid}/edit`} target="_blank" rel="noreferrer">编辑题面</Link> 的标签中勾选「Special Judge」标签，才能写入 checker.cpp 或通过 ZIP 自动导入 checker.cpp。
      </p> : <>
        <p className="meta" style={{ marginTop: 0 }}>
          格式与测试方式同洛谷：使用 <code>testlib.h</code> 的 C++ 校验器，编译参数 <code>g++ -fno-asm -std=c++14 -O2</code>；
          评测时按 <code>checker &lt;输入文件&gt; &lt;选手输出&gt; &lt;标准答案&gt;</code> 调用。返回 <code>_ok</code> 通过、<code>_wa</code> 答案错误、<code>quitp(0.5, ...)</code> 给部分分。
        </p>
        <div className="row wrap" style={{ gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <input type="file" accept=".cpp,.cc,.cxx,.txt" onChange={readCheckerFile} />
          {checkerExists && <span className="meta">当前已配置 checker.cpp（{Math.max(1, Math.round(new Blob([checkerSource || '']).size / 1024))} KB）</span>}
        </div>
        <label className="field"><span>checker.cpp 源码</span>
          <textarea className="input" value={checkerSource} onChange={e => setCheckerSource(e.target.value)}
            style={{ ...MONO, minHeight: 320 }} spellCheck={false}
            placeholder={'#include "testlib.h"\n\nint main(int argc, char* argv[]) {\n    registerTestlibCmd(argc, argv);\n    // inf / ouf / ans 分别对应输入、选手输出、标准答案\n    quitf(_ok, "The answer is correct.");\n}'} />
        </label>
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          {checkerExists && <button className="btn danger" disabled={checkerBusy} onClick={deleteChecker}>删除 checker</button>}
          <button className="btn primary" disabled={checkerBusy} onClick={saveChecker}>{checkerBusy ? '保存中…' : '保存 checker'}</button>
        </div>
      </>}
    </Card>

    <Card title="交互题 / 通信题交互库（interactive_lib.cpp）" extra={<span className={`tag ${!interactive ? 'grey' : !specialJudge ? 'orange' : libExists ? 'green' : 'orange'}`}>{!interactive ? '未启用' : !specialJudge ? '需同时勾选 Special Judge' : libExists ? '已配置' : '未配置'}</span>}>
      {!interactive ? <p className="meta" style={{ marginTop: 0 }}>
        交互题 / 通信题需要先在 <Link to={`/problem/${pid}/edit`} target="_blank" rel="noreferrer">编辑题面</Link> 的标签中勾选「交互题」或「通信题」，并同时勾选「Special Judge」标签，才能写入 interactive_lib.cpp 与 checker.cpp。
      </p> : !specialJudge ? <p className="meta" style={{ marginTop: 0 }}>
        已勾选{communication ? '「通信题」' : '「交互题」'}标签，还需要同时勾选「Special Judge」标签，才能配置 checker.cpp（testlib 交互器）与 interactive_lib.cpp（选手交互库）。
      </p> : <>
        <p className="meta" style={{ marginTop: 0 }}>
          {communication ? '通信题' : '交互题'}：同时勾选{communication ? '「通信题」' : '「交互题」'}与「Special Judge」，并配置 checker.cpp（使用 testlib 的 <code>registerInteraction</code> 作为交互器）与 interactive_lib.cpp（选手交互库）。
          评测时交互库会预包含在选手源码之前一起编译，交互器与选手程序通过标准输入输出实时交互；{communication ? '通信题允许选手进程内 fork 子进程（兼容洛谷式通信库），测试点按先后顺序单核评测；' : ''}仅支持 C++14 提交。
        </p>
        <div className="row wrap" style={{ gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <input type="file" accept=".cpp,.cc,.cxx,.txt" onChange={readLibFile} />
          {libExists && <span className="meta">当前已配置 interactive_lib.cpp（{Math.max(1, Math.round(new Blob([libSource || '']).size / 1024))} KB）</span>}
        </div>
        <label className="field"><span>interactive_lib.cpp 源码</span>
          <textarea className="input" value={libSource} onChange={e => setLibSource(e.target.value)}
            style={{ ...MONO, minHeight: 220 }} spellCheck={false}
            placeholder={'// 提供给选手代码调用的交互库（会预包含在选手源码之前）\n#include <bits/stdc++.h>\nusing namespace std;\n\nint ask(int x) {\n    cout << x << endl;\n    int r; cin >> r;\n    return r;\n}'} />
        </label>
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          {libExists && <button className="btn danger" disabled={libBusy} onClick={deleteLib}>删除交互库</button>}
          <button className="btn primary" disabled={libBusy} onClick={saveLib}>{libBusy ? '保存中…' : '保存交互库'}</button>
        </div>
      </>}
    </Card>

    {dataMode === 'static' && <Card title="ZIP 批量导入">
      <p className="meta" style={{ marginTop: 0 }}>
        按同名配对测试点，例如 <code>1.in</code> 与 <code>1.out</code> 或 <code>sample.in</code> 与 <code>sample.ans</code>；
        输出支持 <code>.out</code> 和 <code>.ans</code>（同名两者都有时以 <code>.out</code> 为准）。导入会替换全部正式测试点，样例保留；正式测试点分值会按默认规则（满分 100 均分，余数均摊到最后 r 个测试点）重新分配。
        {specialJudge ? ' 压缩包内的 checker.cpp 会被自动识别并保存（也可只上传包含 checker.cpp 的压缩包来单独更新校验器）。' : ' 压缩包内若包含 checker.cpp，需先在编辑题面勾选「Special Judge」标签才能导入。'}
        {interactive && specialJudge ? ' 压缩包内的 interactive_lib.cpp 也会被自动识别并保存。' : interactive ? ' 已勾选「交互题」或「通信题」但未勾选「Special Judge」，ZIP 内的 interactive_lib.cpp 需两标签同时勾选后才能导入。' : ''}
      </p>
      <div className="row wrap" style={{ gap: 8 }}>
        <input type="file" accept=".zip" onChange={e => setZipFile(e.target.files?.[0] || null)} />
        <button className="btn primary" disabled={!zipFile || importing} onClick={importZip}>
          {importing ? '导入中…' : '导入并覆盖正式测试点'}
        </button>
        {zipFile && <span className="meta">{zipFile.name}</span>}
      </div>
    </Card>}

    {subtaskIdList.length > 0 && <Card title="子任务设置" extra={<span className="meta">捆绑 / 依赖</span>}>
      <p className="meta" style={{ marginTop: 0 }}>
        子任务编号可在测试点列表中勾选多个正式测试点后批量设置/移出，也可在新增或编辑测试点时逐个填写；未填写编号的正式测试点按原方式独立评测。
        「捆绑」子任务内按测试点序号依次评测，遇到第一个非 AC 的测试点后跳过该子任务剩余测试点；
        「依赖」所选的每个子任务都通过时才会评测本子任务，任一依赖未通过则整个子任务跳过。
        被跳过的测试点记为 SKIP、得 0 分。子任务得分 = 其内 AC / 部分分测试点的分值总和（不是按点数平均）。配置了子任务的题目评测时不启用二分评测。修改下方设置后点击「保存子任务设置」生效。
      </p>
      {subtaskIdList.map(id => {
        const def = subDef(id);
        const own = formalCases.filter(c => c.subtask === id).map(c => c.seq + 1);
        const ownScore = formalCases.filter(c => c.subtask === id).reduce((s, c) => s + (Number(c.score) || 0), 0);
        const others = subtaskIdList.filter(x => x !== id);
        return <div key={id} className="card tight" style={{ marginBottom: 10 }}>
          <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8 }}>
            <b>子任务 #{id}</b>
            <span className="meta">测试点 {own.join('、')}（共 {own.length} 个，分值合计 {ownScore} 分）</span>
          </div>
          <label className="row" style={{ gap: 8, marginTop: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" checked={def.bundled} onChange={e => setSubDef(id, { bundled: e.target.checked })} />
            <span>启用捆绑<span className="meta">（按序号评测，遇首个非 AC 后跳过该子任务剩余测试点；得分按分值总和计算）</span></span>
          </label>
          <div className="row wrap" style={{ gap: 10, marginTop: 8, alignItems: 'center' }}>
            <span className="meta">依赖子任务：</span>
            {others.length ? others.map(o => <label key={o} className="row" style={{ gap: 5, margin: 0, cursor: 'pointer' }}>
              <input type="checkbox" checked={def.depends_on.includes(o)} onChange={e => toggleDep(id, o, e.target.checked)} />
              <span>#{o}</span>
            </label>) : <span className="meta">没有其他子任务可依赖</span>}
          </div>
          {def.depends_on.length > 0 && <div className="meta" style={{ marginTop: 6 }}>
            仅在子任务 {def.depends_on.map(x => `#${x}`).join('、')} 全部通过时评测；任一依赖未通过则整个子任务跳过。
          </div>}
        </div>;
      })}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn primary" disabled={savingSubtasks} onClick={saveSubtasks}>{savingSubtasks ? '保存中…' : '保存子任务设置'}</button>
      </div>
    </Card>}

    <Card title="测试点列表" extra={formalCases.length > 0 && <span className="meta">已选 {effectiveSeqs.length} / {formalCases.length}</span>}>
      {formalCases.length > 0 && <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end', marginBottom: 12 }}>
        <label className="field" style={{ margin: 0, width: 230 }}>
          <span>测试点编号范围</span>
          <input className="input" value={caseRange} placeholder="如 1-10, 15, 20-30"
            onChange={e => { setCaseRange(e.target.value); setSelectedSeqs([]); }} />
        </label>
        <button className="btn sm" onClick={selectAllFormal}>全选正式测试点</button>
        <button className="btn sm" disabled={!effectiveSeqs.length} onClick={clearSelection}>清空选择</button>
        <label className="field" style={{ margin: 0, width: 190 }}>
          <span>子任务编号（数字，留空=移出）</span>
          <input className="input" list="subtask-batch-options" inputMode="numeric" maxLength={16} value={batchSubtask}
            placeholder="例如 1" onChange={e => setBatchSubtask(e.target.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 16))} />
          <datalist id="subtask-batch-options">{subtaskIdList.map(id => <option key={id} value={id} />)}</datalist>
        </label>
        <button className="btn sm primary" disabled={!effectiveSeqs.length || !batchSubtask || batchSubtaskBusy}
          onClick={() => applyBatchSubtask(batchSubtask)}>
          {batchSubtaskBusy ? '处理中…' : `设为子任务${batchSubtask ? ` #${batchSubtask}` : ''}`}
        </button>
        <button className="btn sm" disabled={!effectiveSeqs.length || batchSubtaskBusy} onClick={() => applyBatchSubtask('')}>
          移出子任务
        </button>
        <label className="field" style={{ margin: 0, width: 150 }}>
          <span>分值（整数）</span>
          <input className="input" type="number" min="0" step="1" value={batchScore} placeholder="例如 10"
            onChange={e => setBatchScore(e.target.value.replace(/[^\d]/g, ''))} />
        </label>
        <button className="btn sm primary" disabled={!effectiveSeqs.length || batchScore === '' || batchScoreBusy} onClick={applyBatchScore}>
          {batchScoreBusy ? '处理中…' : `设为 ${batchScore || '?'} 分`}
        </button>
        <button className="btn sm" disabled={resettingScores} onClick={resetScores}>
          {resettingScores ? '重置中…' : '按默认重置分值'}
        </button>
        <div className="meta" style={{ flexBasis: '100%', margin: 0, color: rangeError ? 'var(--danger)' : undefined }}>{rangeHint}</div>
      </div>}
      {cases?.length ? <div className="table-wrap case-list"><table className="tbl">
        <thead><tr>
          <th style={{ width: 34 }}>
            <input type="checkbox" aria-label="全选正式测试点" checked={allFormalSelected}
              disabled={!formalCases.length}
              ref={el => { if (el) el.indeterminate = effectiveSeqs.length > 0 && !allFormalSelected; }}
              onChange={e => e.target.checked ? selectAllFormal() : clearSelection()} />
          </th>
          <th>#</th><th>类型</th><th>子任务</th><th>分值</th><th>时限</th><th>空间</th><th>输入</th><th>输出</th><th>操作</th>
        </tr></thead>
        <tbody>{cases.map(c => <tr key={c.seq}>
          <td>
            <input type="checkbox" aria-label={`选择测试点 ${c.seq + 1}`} disabled={!!c.is_sample}
              title={c.is_sample ? '样例测试点不参与子任务' : '选择该测试点'}
              checked={effectiveSeqs.includes(c.seq)}
              onChange={e => toggleSelect(c.seq, e.target.checked)} />
          </td>
          <td className="num">{c.seq + 1}</td>
          <td>{c.generated ? <span className="tag blue">生成式</span> : c.is_sample ? <span className="tag green">样例</span> : <span className="tag grey">正式</span>}</td>
          <td>{c.subtask ? <span className="tag blue">#{c.subtask}</span> : <span className="meta">—</span>}</td>
          <td className="num">{c.is_sample ? <span className="meta">0</span> : <b>{Number(c.score) || 0}</b>}</td>
          <td className="num">{c.time_limit}ms</td>
          <td className="num">{fmt(c.memory_limit)}</td>
          <td className="meta">{c.generated ? '由 gen 生成' : fmt(c.input_size)}</td>
          <td className="meta">{c.generated ? '由 gen 生成' : fmt(c.output_size)}</td>
          <td><div className="row wrap" style={{ gap: 6 }}>
            <button className="btn sm" onClick={() => beginEdit(c)}>编辑</button>
            {!c.generated && <>
              <a className="btn sm" href={`/api/problems/${pid}/data/${c.seq}/in`}>下载 in</a>
              <a className="btn sm" href={`/api/problems/${pid}/data/${c.seq}/out`}>下载 out</a>
            </>}
            <button className="btn sm danger" onClick={async () => {
              if (!(await appConfirm(`删除测试点 #${c.seq + 1}？`, { title: '删除测试点', danger: true, confirmText: '删除' }))) return;
              try { await del(`/problems/${pid}/cases/${c.seq}`); toast('已删除', 'success'); load(); }
              catch (e) { toast(e.message, 'error'); }
            }}>删除</button>
          </div></td>
        </tr>)}</tbody>
      </table></div> : <Empty text={dataMode === 'generated' ? '还没有生成式测试点' : '还没有测试数据'} />}
    </Card>
  </div>;
}
