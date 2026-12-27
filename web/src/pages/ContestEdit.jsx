import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, post, put, del } from '../api.js';
import { useApp } from '../context.jsx';
import { appConfirm } from '../alert.js';
import { Card, MdEditor, DifficultyTag, LoadError, Empty } from '../components/Common.jsx';

function toLocalInput(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  const m = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : t;
}
function toServerTime(s) {
  return String(s || '').trim().replace('T', ' ');
}
const DOMAINS = [['public', '公开'], ['link', '仅链接可见'], ['private', '隐藏']];
const LANG_OPTIONS = [['cpp14', 'C++14'], ['python3', 'Python 3'], ['plusc', '++C (cqq)']];

const BLANK_FORM = {
  title: '', description: '', start_time: '', end_time: '', created_at: '', _orig_start: '', rule: 'ioi', domain: 'public',
  source_team_id: 0, source_team_name: '',
  rated: false, guzhi_counted: false, hack_enabled: false, require_signup: false, invite_only: false,
  flexible: false, flexible_minutes: 120,
  allowed_langs: [],
};

// 独立页面：/contests/new 创建比赛，/contest/:cid/edit 编辑比赛（新标签页打开）。
export default function ContestEdit() {
  const { cid } = useParams();
  const isNew = !cid;
  const nav = useNavigate();
  const { me, toast } = useApp();
  const [rules, setRules] = useState([]);
  const [sourceTeams, setSourceTeams] = useState([]);
  const [form, setForm] = useState(isNew ? BLANK_FORM : null);
  const [problems, setProblems] = useState([]);
  const [addPid, setAddPid] = useState('');
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => { get('/contests/rules').then(r => setRules(r.rules || [])).catch(() => {}); }, []);
  useEffect(() => { if (me) get('/teams/manageable').then(r => setSourceTeams(r.teams || [])).catch(() => {}); }, [me?.uid]);

  const load = () => {
    if (isNew) return;
    setLoadError(null);
    get(`/contests/${cid}`).then(r => {
      if (!r.editable) { setForm(null); setLoadError(new Error('没有权限编辑该比赛（仅举办者或比赛管理员可以编辑）')); return; }
      const ct = r.contest || {};
      const s = r.settings || {};
      setForm({
        title: ct.title || '',
        description: ct.description || '',
        start_time: toLocalInput(ct.start_time),
        _orig_start: toLocalInput(ct.start_time),
        created_at: ct.created_at || '',
        end_time: toLocalInput(ct.end_time),
        rule: s.rule || 'ioi',
        domain: ct.domain || 'public',
        source_team_id: Number(ct.source_team_id) || 0,
        source_team_name: ct.source_team_name || '',
        audit_status: r.audit?.status || ct.audit_status || '',
        audit_note: r.audit?.note || '',
        rated: !!s.rated && !(Number(ct.source_team_id) > 0),
        guzhi_counted: !!s.guzhi_counted && !(Number(ct.source_team_id) > 0),
        hack_enabled: !!s.hack_enabled,
        require_signup: !!Number(ct.require_signup || 0) || !!Number(ct.invite_only || 0),
        invite_only: !!Number(ct.invite_only || 0),
        flexible: !!Number(ct.flexible || 0) || !!s.flexible,
        flexible_minutes: parseInt(s.flexible_minutes, 10) || parseInt(ct.flexible_minutes, 10) || 120,
        allowed_langs: Array.isArray(s.allowed_langs) ? s.allowed_langs : [],
      });
      setProblems((r.problems || []).map(p => ({
        id: p.id, title: p.title, difficulty: p.difficulty, tags: p.tags || '',
        score: s.scores?.[p.id] ?? 100,
      })));
    }).catch(e => { setForm(null); setLoadError(e); });
  };
  useEffect(load, [cid]);

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!form) return <Card>加载中…</Card>;

  const isContestAdmin = !!(me && (me.level === 'super' || me.perms?.contest));
  const isTeamContest = Number(form.source_team_id) > 0;
  // 只有公开且通过公开审核的比赛可以计入 Rating / 咕值；管理员直接设为公开视为已审核通过。
  const publicReady = isContestAdmin ? form.domain === 'public' : (!isNew && form.domain === 'public' && form.audit_status === 'approved');
  // 团队比赛永久不能计入 Rating / 咕值（即使通过公开审核）。
  const rateReady = publicReady && !isTeamContest;
  const setF = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const setDomain = (v) => setForm(f => ({ ...f, domain: v, rated: v === 'public' ? f.rated : false, guzhi_counted: v === 'public' ? f.guzhi_counted : false }));
  const letter = idx => (idx < 26 ? String.fromCharCode(65 + idx) : String(idx + 1));

  const setScore = (pid, value) => {
    setProblems(list => list.map(p => p.id === pid ? { ...p, score: value } : p));
  };
  const removeProblem = (pid) => {
    setProblems(list => list.filter(p => p.id !== pid));
  };
  async function addProblem() {
    const pid = parseInt(String(addPid).trim(), 10);
    if (!pid || pid <= 0) return toast('请输入有效的题目编号', 'error');
    if (problems.some(p => Number(p.id) === pid)) return toast('这道题已经在比赛里了', 'error');
    try {
      const p = await get(`/problems/${pid}`);
      setProblems(list => [...list, { id: p.id, title: p.title, difficulty: p.difficulty, tags: p.tags || '', score: 100 }]);
      setAddPid('');
    } catch (e) { toast(e.message || '题目不存在或无权查看', 'error'); }
  }

  async function save() {
    if (!form.title.trim()) return toast('请填写比赛标题', 'error');
    if (!form.start_time || !form.end_time) return toast('请填写开始与结束时间', 'error');
    const startMs = new Date(form.start_time).getTime();
    const endMs = new Date(form.end_time).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return toast('请填写有效的开始与结束时间', 'error');
    if (endMs <= startMs) return toast('结束时间必须晚于开始时间', 'error');
    if (isNew) {
      if (startMs < Date.now()) return toast('比赛开始时间不得早于创建时间（当前时间）', 'error');
    } else {
      const createdMs = form.created_at ? new Date(String(form.created_at).replace(' ', 'T')).getTime() : NaN;
      if (form.start_time !== form._orig_start && Number.isFinite(createdMs) && startMs < createdMs) {
        return toast('比赛开始时间不得早于创建时间', 'error');
      }
    }
    const limit = new Date(startMs);
    const startMonth = limit.getMonth();
    limit.setFullYear(limit.getFullYear() + 1);
    if (limit.getMonth() !== startMonth) limit.setDate(0);
    if (endMs > limit.getTime()) return toast('比赛时长不能超过 1 年', 'error');
    if (form.flexible) {
      const maxMin = Math.max(1, Math.ceil((endMs - startMs) / 60000));
      const minutes = Number(form.flexible_minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > maxMin) return toast(`灵活参赛限定时长需为 1 ~ ${maxMin} 分钟`, 'error');
    }
    const body = {
      title: form.title.trim(),
      description: form.description,
      start_time: toServerTime(form.start_time),
      end_time: toServerTime(form.end_time),
      rule: form.rule,
      source_team_id: Number(form.source_team_id) || 0,
      rated: !isTeamContest && !!form.rated,
      guzhi_counted: !isTeamContest && !!form.guzhi_counted,
      hack_enabled: !!form.hack_enabled,
      require_signup: !!(form.require_signup || form.invite_only || form.flexible),
      invite_only: !!form.invite_only,
      flexible: !!form.flexible,
      flexible_minutes: form.flexible ? Number(form.flexible_minutes) : 0,
      allowed_langs: form.allowed_langs || [],
      problem_ids: problems.map(p => p.id).join(','),
      problem_scores: problems.map(p => Math.max(0, Math.min(100000, parseInt(p.score, 10) || 0))).join(','),
    };
    if (isContestAdmin) body.domain = form.domain;
    setBusy(true);
    try {
      if (isNew) {
        const r = await post('/contests', body);
        toast('比赛已创建', 'success');
        nav(`/contest/${r.id}?tab=problems`);
        return;
      }
      await put(`/contests/${cid}`, body);
      toast('比赛已保存', 'success');
      nav(`/contest/${cid}?tab=problems`);
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  async function removeContest() {
    const ok = await appConfirm(`删除比赛「${form.title}」？该操作不可恢复，提交与榜单数据会保留但不再展示。`, { title: '删除比赛', danger: true, confirmText: '删除' });
    if (!ok) return;
    setDeleting(true);
    try {
      await del(`/contests/${cid}`);
      toast('比赛已删除', 'success');
      nav('/contests');
    } catch (e) { toast(e.message, 'error'); setDeleting(false); }
  }

  return <div className="wide-page">
    <div className="page-head">
      <div>
        <h1>{isNew ? '创建比赛' : `编辑比赛 #${cid}`}</h1>
        <p className="meta">{isNew ? '填写时间、赛制与简介，创建后继续添加赛题。' : <>修改时间、赛制、简介与赛题后保存。<Link to={`/contest/${cid}`}>返回比赛</Link></>}</p>
      </div>
      <div className="row wrap">
        <button className="btn" onClick={() => nav(isNew ? '/contests' : `/contest/${cid}`)}>取消</button>
        <button className="btn primary" onClick={save} disabled={busy}>{busy ? '保存中…' : isNew ? '创建比赛' : '保存修改'}</button>
      </div>
    </div>

    <Card title="基本信息">
      <label className="field"><span>比赛标题</span>
        <input className="input" value={form.title} onChange={e => setF('title', e.target.value)} maxLength={200} /></label>
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 6, fontWeight: 600 }}>比赛简介（支持 Markdown）</div>
        <MdEditor value={form.description} onChange={v => setF('description', v)} rows={8} placeholder="介绍比赛规则、注意事项等" />
      </div>
      <div className="form-grid-2">
        <label className="field"><span>开始时间</span>
          <input className="input" type="datetime-local" value={form.start_time} onChange={e => setF('start_time', e.target.value)} /></label>
        <label className="field"><span>结束时间</span>
          <input className="input" type="datetime-local" value={form.end_time} onChange={e => setF('end_time', e.target.value)} /></label>
        <label className="field"><span>赛制</span>
          <select className="select" value={form.rule} onChange={e => setF('rule', e.target.value)}>
            {rules.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select></label>
        {isContestAdmin && <label className="field"><span>可见性</span>
          <select className="select" value={form.domain} onChange={e => setDomain(e.target.value)}>
            {DOMAINS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></label>}
        <label className="field"><span>来源团队（可选）</span>
          <select className="select" value={Number(form.source_team_id) || 0}
            onChange={e => {
              const teamId = Number(e.target.value) || 0;
              setForm(f => ({ ...f, source_team_id: teamId, rated: teamId > 0 ? false : f.rated, guzhi_counted: teamId > 0 ? false : f.guzhi_counted }));
            }}>
            <option value="0">个人 / 不指定团队</option>
            {sourceTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            {Number(form.source_team_id) > 0 && !sourceTeams.some(t => Number(t.id) === Number(form.source_team_id)) &&
              <option value={form.source_team_id}>{form.source_team_name || `团队 #${form.source_team_id}`}</option>}
          </select></label>
      </div>
      {rules.find(r => r.key === form.rule)?.desc && <div className="rulebox" style={{ marginBottom: 12 }}>
        <span className="meta">{rules.find(r => r.key === form.rule)?.desc}</span>
      </div>}
      <div className="meta" style={{ marginBottom: 10 }}>来源团队仅用于标注来源；来源团队的团长/管理员也会获得该比赛的管理权限。团队比赛不能计入 Rating 或咕值，也不能标记作弊。</div>
      <div className="row wrap" style={{ marginBottom: 4 }}>
        <label title={isTeamContest ? '团队比赛不能计入 Rating 或咕值' : (publicReady ? '' : '只有公开比赛可以计入 Rating')}><input type="checkbox" disabled={!rateReady} checked={rateReady && form.rated} onChange={e => setF('rated', e.target.checked)} /> 计入 Rating</label>
        <label title={isTeamContest ? '团队比赛不能计入咕值' : (publicReady ? '与计入 Rating 相互独立；只有勾选此项且已结束的比赛才计入咕值的「比赛情况」分项' : '只有公开比赛可以计入咕值')}><input type="checkbox" disabled={!rateReady} checked={rateReady && form.guzhi_counted} onChange={e => setF('guzhi_counted', e.target.checked)} /> 计入咕值</label>
        <label><input type="checkbox" checked={form.hack_enabled} onChange={e => setF('hack_enabled', e.target.checked)} /> 启用 Hack</label>
        <label><input type="checkbox" checked={form.require_signup || form.invite_only || form.flexible} disabled={form.flexible}
          onChange={e => setForm(f => ({ ...f, require_signup: e.target.checked, invite_only: e.target.checked ? f.invite_only : false }))} /> 需要报名</label>
        <label><input type="checkbox" checked={form.invite_only}
          onChange={e => setForm(f => ({ ...f, invite_only: e.target.checked, require_signup: e.target.checked ? true : f.require_signup }))} /> 邀请赛（4 位邀请码）</label>
        <label title="与赛制、邀请赛等设置相互独立"><input type="checkbox" checked={form.flexible}
          onChange={e => setForm(f => ({ ...f, flexible: e.target.checked, require_signup: e.target.checked ? true : f.require_signup }))} /> 允许灵活参赛</label>
      </div>
      <div className="meta" style={{ marginBottom: 10 }}>
        「计入咕值」与「计入 Rating」相互独立：咕值的「比赛情况」分项只统计勾选该项且已结束的比赛，按得分占满分的比例与名次百分位综合计算；比赛结束后自动结算。
        <b> 只有公开比赛可以计入 Rating 或咕值</b>，团队比赛永久不能计入；比赛时长最长 1 年。
      </div>
      {isContestAdmin
        ? <div className="meta" style={{ marginBottom: 10 }}>管理员可直接设置可见性；设为公开即视为通过公开审核，后续修改无需再次审核。</div>
        : <div className="rulebox" style={{ marginBottom: 12 }}>
          <div className="meta">
            {isNew
              ? '普通用户创建的比赛默认为未公开，创建后需在比赛页提交公开审核；审核通过后才会进入公开比赛列表。'
              : publicReady
                ? '本比赛已通过公开审核；后续修改比赛信息不会重置公开状态，无需再次提交审核。'
                : form.audit_status === 'pending'
                  ? '本比赛的公开申请正在审核中，请等待管理员处理。'
                  : form.audit_status === 'rejected'
                    ? `公开审核未通过${form.audit_note ? `：${form.audit_note}` : ''}。可修改后在比赛页重新申请公开。`
                    : '本比赛当前未公开，可在比赛页申请公开审核；通过后进入公开比赛列表。'}
          </div>
        </div>}
      {form.flexible && (() => {
        const a = new Date(form.start_time).getTime();
        const b = new Date(form.end_time).getTime();
        const maxMin = Number.isFinite(a) && Number.isFinite(b) && b > a ? Math.max(1, Math.ceil((b - a) / 60000)) : 0;
        return <div className="rulebox" style={{ marginBottom: 12 }}>
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <label className="field" style={{ marginBottom: 0 }}><span>限定时长（分钟）</span>
              <input className="input" type="number" min="1" max={maxMin || undefined} value={form.flexible_minutes}
                style={{ maxWidth: 160 }} onChange={e => setF('flexible_minutes', e.target.value)} /></label>
            {maxMin > 0 && <span className="meta">比赛总时长约 {maxMin} 分钟</span>}
          </div>
          <div className="meta" style={{ marginTop: 6 }}>
            选手须在比赛开始后点击“参加比赛”才开始计时，从参加时刻起连续 {form.flexible_minutes || '—'} 分钟；若距比赛结束不足限定时长，则只能做到比赛结束，不能延长。
            开始前无法参加，参加后不可取消。本选项与赛制、邀请赛等设置相互独立。
          </div>
        </div>;
      })()}
      <div style={{ marginTop: 10 }}>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 6, fontWeight: 600 }}>限定提交语言</div>
        <div className="row wrap" style={{ gap: 14 }}>
          {LANG_OPTIONS.map(([key, label]) => <label key={key}>
            <input type="checkbox" checked={(form.allowed_langs || []).includes(key)}
              onChange={e => setForm(f => {
                const cur = new Set(f.allowed_langs || []);
                if (e.target.checked) cur.add(key); else cur.delete(key);
                return { ...f, allowed_langs: LANG_OPTIONS.map(([k]) => k).filter(k => cur.has(k)) };
              })} /> {label}
          </label>)}
        </div>
        <div className="meta" style={{ marginTop: 4 }}>不勾选表示不限制；勾选后本场比赛只接受所选语言的提交，已入队评测与重测不受影响。</div>
      </div>
    </Card>

    <Card title="赛题管理" extra={<span className="meta">共 {problems.length} 题 · 满分按列表顺序保存</span>}>
      {problems.length ? <div className="table-wrap"><table className="tbl">
        <thead><tr><th style={{ width: 64 }}>题号</th><th>题目</th><th style={{ width: 120 }}>难度</th><th style={{ width: 110 }}>满分</th><th style={{ width: 90 }}>操作</th></tr></thead>
        <tbody>{problems.map((p, i) => <tr key={p.id}>
          <td className="num"><b>{letter(i)}</b></td>
          <td><Link to={`/problem/${p.id}`} style={{ fontWeight: 600 }}>{p.title}</Link> <span className="meta">#{p.id}</span></td>
          <td><DifficultyTag value={p.difficulty} /></td>
          <td><input className="input" type="number" min="0" max="100000" value={p.score}
            style={{ width: 92 }} onChange={e => setScore(p.id, e.target.value)} /></td>
          <td><button className="btn sm danger" onClick={() => removeProblem(p.id)}>移除</button></td>
        </tr>)}</tbody>
      </table></div> : <Empty text="暂无赛题，请在下方添加" />}
      <div className="row wrap" style={{ marginTop: 12 }}>
        <input className="input" type="number" min="1" value={addPid} placeholder="输入题号添加赛题"
          style={{ maxWidth: 220 }} onChange={e => setAddPid(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addProblem(); } }} />
        <button className="btn" onClick={addProblem}>添加赛题</button>
        <span className="meta">添加后会显示题目名称；移除只影响本场比赛，不会删除题目本身。</span>
      </div>
    </Card>

    {!isNew && <Card title="危险操作">
      <div className="row wrap">
        <button className="btn danger" onClick={removeContest} disabled={deleting}>{deleting ? '删除中…' : '删除比赛'}</button>
        <span className="meta">删除后比赛不再展示，提交与榜单数据会保留。</span>
      </div>
    </Card>}
  </div>;
}
