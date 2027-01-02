import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, MdEditor, TagPicker, DifficultyTag, LoadError } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { DIFFICULTY_LEVELS, normalizeDifficulty } from '../difficulty.js';
import { appConfirm } from '../alert.js';

const SECTIONS = [
  ['background', '题目背景'],
  ['description', '题目描述'],
  ['input_desc', '输入格式'],
  ['output_desc', '输出格式'],
  ['data_range', '数据范围'],
  ['hint', '提示'],
];
const DOMAINS = [['public', '主题库（公开）'], ['link', '仅链接可见'], ['private', '隐藏'], ['contest', '比赛赛题']];

// 独立页面：整页编辑 + 右侧实时预览，比弹窗好用（长题面不再被 86vh 截断）。
// 路由 /create_problem 时同一个组件承担「创建题目」（v2 的 + 创建题目 入口）。
export default function ProblemEdit() {
  const { pid } = useParams();
  const isNew = !pid;
  const nav = useNavigate();
  const { toast, me } = useApp();
  const [form, setForm] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loadTick, setLoadTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sourceTeams, setSourceTeams] = useState([]);
  const [origMode, setOrigMode] = useState('static');
  const [files, setFiles] = useState([]);
  const [attFile, setAttFile] = useState(null);
  const [attNote, setAttNote] = useState('');
  const [attBusy, setAttBusy] = useState(false);
  const isProblemAdmin = !!(me && (me.level === 'super' || me.perms?.problem));
  // 普通用户也可以创建题目，只是不能直接加入主题库（需提交「申请进入主题库」工单）。
  const canCreate = !!me;
  const canTransfer = isProblemAdmin;

  useEffect(() => {
    get('/teams/manageable?scope=problem').then(r => setSourceTeams(r.teams || [])).catch(() => {});
  }, [me?.uid]);

  useEffect(() => {
    if (isNew) {
      if (!canCreate) return;
      setOrigMode('static');
      setForm({
        title: '', difficulty: '入门', tags: '', time_limit: 1000, memory_limit: 256,
        domain: 'private', allow_solution: true, data_mode: 'static',
        binary_judge: false, binary_threshold: 3, statement: {},
        owner_uid: '',
      });
      return;
    }
    setLoadError(null);
    get(`/problems/${pid}`).then(r => {
      const mode = r.data_mode === 'generated' ? 'generated' : 'static';
      setOrigMode(mode);
      setFiles(r.files || []);
      setForm({
        title: r.title || '', difficulty: normalizeDifficulty(r.difficulty), tags: r.tags || '',
        owner_uid: String(r.owner_uid || ''),
        source_team_id: Number(r.source_team_id) || 0,
        source_team_name: r.source_team_name || '',
        time_limit: r.time_limit || 1000,
        // 表单内空间限制统一用 MB，仅在读写接口时与后端字节数换算。
        memory_limit: Math.max(1, Math.round((Number(r.memory_limit) || 268435456) / 1048576)),
        domain: r.domain || 'private', allow_solution: r.allow_solution !== false,
        data_mode: mode,
        binary_judge: !!Number(r.binary_judge || 0),
        binary_threshold: Number(r.binary_threshold) || 3,
        statement: { ...(r.statement || {}) },
      });
      setLoadError(null);
    }).catch(e => { setForm(null); setLoadError(e); });
  }, [pid, loadTick, isNew, canCreate]);

  const preview = useMemo(() => {
    if (!form) return '';
    return SECTIONS.filter(([k]) => (form.statement?.[k] || '').trim())
      .map(([k, label]) => `## ${label}\n\n${form.statement[k]}`).join('\n\n');
  }, [form]);

  if (loadError) return <Card><LoadError error={loadError} onRetry={() => setLoadTick(t => t + 1)} /></Card>;
  if (isNew && !canCreate) return <Card>
    <div className="empty">请先登录后再创建题目。<div style={{ marginTop: 12 }}><Link to="/problems">返回题库</Link></div></div>
  </Card>;
  if (!form) return <Card>加载中…</Card>;

  const setS = (k, v) => setForm(f => ({ ...f, statement: { ...f.statement, [k]: v } }));

  async function refreshFiles() {
    try { setFiles((await get(`/problems/${pid}/files`)).files || []); } catch { /* ignore */ }
  }
  async function uploadAttachment() {
    if (!attFile) return toast('请先选择附件文件', 'error');
    setAttBusy(true);
    try {
      const CHUNK = 4 * 1024 * 1024;
      const begin = await post('/upload/begin', {
        kind: 'attach', name: attFile.name, size: attFile.size, chunks: Math.max(1, Math.ceil(attFile.size / CHUNK)),
      });
      const size = begin.chunk_size || CHUNK;
      for (let i = 0, pos = 0; pos < attFile.size; i++, pos += size) {
        await api(`/upload/chunk?token=${begin.token}&index=${i}`, {
          method: 'POST', body: attFile.slice(pos, Math.min(pos + size, attFile.size)),
        });
      }
      await post('/upload/finish', { token: begin.token, pid: Number(pid), note: attNote, name: attFile.name });
      setAttFile(null); setAttNote('');
      toast('附件已上传', 'success');
      refreshFiles();
    } catch (e) { toast(e.message, 'error'); }
    finally { setAttBusy(false); }
  }
  async function removeAttachment(f) {
    if (!(await appConfirm(`删除附件「${f.filename}」？`, { title: '删除附件', danger: true, confirmText: '删除' }))) return;
    try { await del(`/problems/${pid}/files/${f.id}`); toast('附件已删除', 'success'); refreshFiles(); }
    catch (e) { toast(e.message, 'error'); }
  }

  async function save() {
    const binaryJudge = !!form.binary_judge;
    let binaryThreshold;
    if (binaryJudge) {
      const th = Number(form.binary_threshold);
      if (!Number.isFinite(th) || th < 2 || th > 10) return toast('二分评测外推阈值需在 2 ~ 10 倍之间（上限 10 倍）', 'error');
      binaryThreshold = Math.round(th * 100) / 100;
    }
    const body = {
      title: form.title, difficulty: form.difficulty, tags: form.tags,
      time_limit: Number(form.time_limit) || 1000,
      memory_limit: Math.round((Number(form.memory_limit) || 256) * 1048576),
      domain: form.domain, allow_solution: form.allow_solution, data_mode: form.data_mode || 'static',
      source_team_id: Number(form.source_team_id) || 0,
      binary_judge: binaryJudge,
      ...(binaryJudge ? { binary_threshold: binaryThreshold } : {}),
      ...(!isNew && canTransfer && Number(form.owner_uid) > 0 ? { owner_uid: Number(form.owner_uid) } : {}),
      background: form.statement.background || '', description: form.statement.description || '',
      input_desc: form.statement.input_desc || '', output_desc: form.statement.output_desc || '',
      data_range: form.statement.data_range || '', hint: form.statement.hint || '',
    };
    if (!isNew && (form.data_mode || 'static') !== origMode) {
      const ok = await appConfirm(
        `切换数据模式会自动删除旧配置（${origMode === 'static' ? '已上传的正式测试点数据' : '生成器源码与生成式测试点'}），样例保留。确定保存？`,
        { title: '切换数据模式', danger: true, confirmText: '切换并保存' },
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      if (isNew) {
        const r = await post('/problems', body);
        toast('题目已创建，接着上传测试数据', 'success');
        nav(`/problem/${r.id}/cases`);
        return;
      }
      await put(`/problems/${pid}`, body);
      toast('已保存', 'success');
      nav(`/problem/${pid}`);
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  return <div className="wide-page">
    <div className="page-head">
      <div>
        <h1>{isNew ? '创建题目' : `编辑题目 #${pid}`}</h1>
        <p className="meta">{isNew
          ? <><span>填好题面后保存，随后进入测试数据页上传数据。</span> · <Link to="/problems">返回题库</Link></>
          : <>这页在独立标签页里打开，保存后回到题目页。<Link to={`/problem/${pid}`}>返回题目</Link> · <Link to={`/problem/${pid}/cases`}>测试数据</Link></>}</p>
      </div>
      <div className="row">
        <button className="btn" onClick={() => nav(isNew ? '/problems' : `/problem/${pid}`)}>取消</button>
        <button className="btn primary" onClick={save} disabled={busy}>{isNew ? '创建题目' : '保存修改'}</button>
      </div>
    </div>

    <div className="split-edit">
      <div>
        <Card title="基本信息">
          <label className="field"><span>标题</span>
            <input className="input" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} /></label>
          <div className="form-grid-2">
            <label className="field"><span>难度</span>
              <select className="select" value={form.difficulty} onChange={e => setForm(f => ({ ...f, difficulty: e.target.value }))}>
                {DIFFICULTY_LEVELS.map(d => <option key={d.level} value={d.name}>{d.name}</option>)}
              </select></label>
            <label className="field"><span>可见性</span>
              <select className="select" value={form.domain} onChange={e => setForm(f => ({ ...f, domain: e.target.value }))}>
                {DOMAINS
                  .filter(([k]) => isProblemAdmin || k !== 'public' || form.domain === 'public')
                  .filter(([k]) => k !== 'contest' || form.domain === 'contest')
                  .map(([k, l]) => <option key={k} value={k} disabled={!isProblemAdmin && k === 'public'}>{l}</option>)}
              </select></label>
            <label className="field"><span>时间限制（ms，单点）</span>
              <input className="input" type="number" value={form.time_limit} onChange={e => setForm(f => ({ ...f, time_limit: e.target.value }))} /></label>
            <label className="field"><span>空间限制（MB）</span>
              <input className="input" type="number" min="1" max="65536" value={form.memory_limit}
                onChange={e => setForm(f => ({ ...f, memory_limit: Number(e.target.value) }))} /></label>
            <label className="field"><span>测试数据模式</span>
              <select className="select" value={form.data_mode || 'static'} onChange={e => setForm(f => ({ ...f, data_mode: e.target.value }))}>
                <option value="static">传统式数据</option>
                <option value="generated">生成式数据</option>
              </select></label>
            {!isNew && canTransfer && <label className="field"><span>出题人 UID（转让题目）</span>
              <input className="input" type="number" min="1" value={form.owner_uid || ''}
                onChange={e => setForm(f => ({ ...f, owner_uid: e.target.value }))} /></label>}
            <label className="field"><span>来源团队（可选）</span>
              <select className="select" value={Number(form.source_team_id) || 0}
                onChange={e => setForm(f => ({ ...f, source_team_id: Number(e.target.value) || 0 }))}>
                <option value="0">个人 / 不指定团队</option>
                {sourceTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                {Number(form.source_team_id) > 0 && !sourceTeams.some(t => Number(t.id) === Number(form.source_team_id)) &&
                  <option value={form.source_team_id}>{form.source_team_name || `团队 #${form.source_team_id}`}</option>}
              </select></label>
          </div>
          <p className="meta" style={{ marginTop: 0 }}>
            传统式数据：上传静态 .in/.out 测试点文件；生成式数据：由生成器 gen 在沙箱中按测试点与随机 seed 实时生成。
            保存后可再修改，切换数据模式会自动删除旧配置（样例保留）。
            来源团队仅用于标注来源，来源团队的团长/管理员也会获得该题的管理权限。
            {!isProblemAdmin && <> 普通用户创建的题目不能直接加入主题库：可先设为「隐藏」或「仅链接可见」，之后在题目页提交「申请进入主题库」工单，审核通过后公开。</>}
          </p>
          <div className="rulebox" style={{ marginBottom: 14 }}>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={!!form.binary_judge}
                onChange={e => setForm(f => ({ ...f, binary_judge: e.target.checked }))} />
              <span><b>启用二分评测法</b><span className="meta">（可选减负，与赛制无关）</span></span>
            </label>
            <div className="row wrap" style={{ marginTop: 8, alignItems: 'flex-end' }}>
              <label className="field" style={{ marginBottom: 0 }}><span>外推阈值上限（倍，2 ~ 10）</span>
                <input className="input" type="number" step="0.5" min="2" max="10" disabled={!form.binary_judge}
                  value={form.binary_threshold} style={{ maxWidth: 180 }}
                  onChange={e => setForm(f => ({ ...f, binary_threshold: e.target.value }))} /></label>
              <span className="meta">只有启用后才能调整；锚点实测耗时 ≥ 时限 × 阈值才外推更大测试点 TLE</span>
            </div>
            <p className="meta" style={{ marginTop: 6, marginBottom: 0 }}>
              按输入数据字节数作为量级做二分探测：只有「超时且达到阈值倍时限」的锚点才会把输入更大（且时限不高于它）的测试点推断为 TLE 并跳过实跑；其余测试点仍全部实跑。
              外推点会在提交详情标注「推断 TLE」，管理员可点「完整重测（复核）」强制全部实跑。数据规模与耗时非单调的题（如卡常、构造剪枝题）请谨慎开启。
              若题目在「测试数据」页配置了子任务，评测时以子任务规则（捆绑 / 依赖跳过）优先，二分评测不会生效。
            </p>
          </div>
          <label className="field"><span>标签</span>
            <TagPicker value={form.tags} onChange={v => setForm(f => ({ ...f, tags: v }))} /></label>
          <p className="meta" style={{ marginTop: 0 }}>
            Special Judge：在标签中勾选「Special Judge」后，可在「测试数据」页写入 checker.cpp，ZIP 导入时也会自动识别并提取压缩包内的 checker.cpp；
            评测按洛谷 testlib 格式（g++ -fno-asm -std=c++14 -O2，checker &lt;输入&gt; &lt;选手输出&gt; &lt;标准答案&gt;）运行校验器。
            <br />
            交互题：需要同时勾选「交互题」与「Special Judge」标签，并在「测试数据」页配置 checker.cpp（testlib 交互器）与 interactive_lib.cpp（选手交互库）；
            评测时交互库预包含在选手源码之前一起编译，交互器与选手程序通过标准输入输出实时交互。交互题仅支持 C++14 提交。
            <br />
            通信题：勾选「通信题」与「Special Judge」标签（同样配置 checker.cpp 与 interactive_lib.cpp，可将洛谷式通信库粘贴到交互库中）；
            选手进程允许 fork 子进程（各角色按先后顺序运行，兼容先后评测 / 单核），测试点按先后顺序逐个评测。
          </p>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={!!form.allow_solution} onChange={e => setForm(f => ({ ...f, allow_solution: e.target.checked }))} />
            <span>开放题解通道（关闭后仅禁止新提交题解，已有题解仍可查看）</span>
          </label>
        </Card>

        {SECTIONS.map(([k, label]) => <Card key={k} title={label} tight>
          <MdEditor value={form.statement?.[k] || ''} onChange={v => setS(k, v)} minHeight={k === 'description' ? 220 : 110} />
        </Card>)}

        {!isNew && <Card title="题目附件">
          <p className="meta" style={{ marginTop: 0 }}>附件只提供下载，不会在题面里渲染；上传后立即出现在题目页的「附件」卡片中。</p>
          {files.length ? <div className="table-wrap"><table className="tbl">
            <thead><tr><th>文件</th><th>大小</th><th>说明</th><th>下载量</th><th>操作</th></tr></thead>
            <tbody>{files.map(f => <tr key={f.id}>
              <td><a href={`/api/problems/${pid}/files/${f.id}/download`}>{f.filename}</a></td>
              <td className="meta">{f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}</td>
              <td className="meta">{f.note || '—'}</td>
              <td className="meta">{f.downloads || 0} 次</td>
              <td><button className="btn sm danger" onClick={() => removeAttachment(f)}>删除</button></td>
            </tr>)}</tbody>
          </table></div> : <p className="meta">暂无附件。</p>}
          <div className="form-row" style={{ alignItems: 'flex-end', marginTop: 10 }}>
            <label className="field" style={{ margin: 0 }}><span>选择文件</span>
              <input className="input" type="file" onChange={e => setAttFile(e.target.files?.[0] || null)} /></label>
            <label className="field" style={{ margin: 0 }}><span>说明（可选）</span>
              <input className="input" maxLength={200} placeholder="如：大样例包 / 题面 PDF / 图片" value={attNote}
                onChange={e => setAttNote(e.target.value)} /></label>
            <button className="btn primary" disabled={!attFile || attBusy} onClick={uploadAttachment}>{attBusy ? '上传中…' : '上传附件'}</button>
          </div>
        </Card>}
      </div>

      <div className="sticky-side">
        <Card title="实时预览">
          <div style={{ marginBottom: 10 }}><DifficultyTag value={form.difficulty} /></div>
          <div className="md">{preview ? <Markdown text={preview} /> : <span className="meta">左侧填写后会实时出现在这里</span>}</div>
        </Card>
      </div>
    </div>
  </div>;
}
