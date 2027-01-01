import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, post, del } from '../api.js';
import { useApp } from '../context.jsx';
import { Card, Empty, LoadError, DifficultyTag, TagPill, UserLink } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { appConfirm } from '../alert.js';
import { parseProblemTags } from '../tagUtils.js';
import { fmtTime } from '../time.js';

const LIST_TABS = [['desc', '题单简介'], ['problems', '题目列表']];

// List detail (/list/<id>): v2 风格选项卡（简介 / 题目列表）。
// 题单主人或管理员可增删题目、调整顺序、编辑与删除题单。
export default function List() {
  const { id } = useParams();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const { me, toast } = useApp();
  const tab = sp.get('tab') === 'problems' ? 'problems' : 'desc';
  const setTab = k => setSp(k === 'desc' ? {} : { tab: k });
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [tagColors, setTagColors] = useState({});
  const [newPid, setNewPid] = useState('');
  const [newNote, setNewNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [solved, setSolved] = useState(null);
  const [dragIndex, setDragIndex] = useState(-1);

  const load = () => {
    setLoadError(null);
    return get(`/problem-lists/${id}`).then(r => {
      setData(r); setLoadError(null);
    }).catch(e => { setData(null); setLoadError(e); });
  };

  useEffect(() => { load(); }, [id]);
  useEffect(() => {
    get('/tags').then(r => setTagColors(Object.fromEntries((r.tags || []).map(t => [t.name, t.color])))).catch(() => {});
  }, []);
  useEffect(() => {
    if (!me) { setSolved(null); return; }
    let cancelled = false;
    get('/me/ac-problems').then(r => { if (!cancelled) setSolved(new Set((r.ids || []).map(Number))); }).catch(() => { if (!cancelled) setSolved(null); });
    return () => { cancelled = true; };
  }, [me?.uid]);

  const canManage = useMemo(() => {
    if (!data || !me) return false;
    return !!data.can_manage || Number(data.list.owner_uid) === Number(me.uid) || me.level !== 'user';
  }, [data, me]);

  if (loadError) return <Card><LoadError error={loadError} onRetry={load} /></Card>;
  if (!data) return <Card><div className="empty">加载中…</div></Card>;
  const { list, items } = data;
  const done = solved ? items.filter(it => solved.has(Number(it.problem_id))).length : 0;
  const pct = items.length ? Math.round(done * 100 / items.length) : 0;

  async function addItem() {
    const pid = Number(String(newPid).replace(/^[Pp]/, ''));
    if (!Number.isInteger(pid) || pid <= 0) return toast('请输入题目编号，如 1001', 'error');
    setBusy(true);
    try {
      await post(`/problem-lists/${list.id}/items`, { problem_id: pid, note: newNote.trim() });
      setNewPid(''); setNewNote(''); toast('已加入题单', 'success'); load();
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }

  async function removeItem(pid, title) {
    if (!(await appConfirm(`从题单移除「${title || '#' + pid}」？题目本身不会被删除。`, { title: '移除题目', danger: true, confirmText: '移除' }))) return;
    try { await del(`/problem-lists/${list.id}/items/${pid}`); toast('已移除', 'success'); load(); }
    catch (e) { toast(e.message, 'error'); }
  }

  async function move(index, delta) {
    const next = items.map(i => i.problem_id);
    const j = index + delta;
    if (j < 0 || j >= next.length) return;
    [next[index], next[j]] = [next[j], next[index]];
    try { await post(`/problem-lists/${list.id}/order`, { ids: next }); load(); }
    catch (e) { toast(e.message, 'error'); }
  }

  async function dropAt(to) {
    const from = dragIndex;
    setDragIndex(-1);
    if (from < 0 || from === to) return;
    const next = items.map(i => i.problem_id);
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    try { await post(`/problem-lists/${list.id}/order`, { ids: next }); load(); }
    catch (e) { toast(e.message, 'error'); }
  }

  async function removeList() {
    if (!(await appConfirm(`删除题单「${list.title}」？题单内的题目不会被删除。`, { title: '删除题单', danger: true, confirmText: '删除' }))) return;
    try { await del(`/problem-lists/${list.id}`); toast('题单已删除', 'success'); nav('/lists'); }
    catch (e) { toast(e.message, 'error'); }
  }

  return <div className="lg-page">
    <div className="lg-breadcrumb-line">
      <Link to="/lists"><i className="fa-solid fa-arrow-left" aria-hidden="true" /> 题单广场</Link>
      <span>/</span><span>L{list.id}</span>
    </div>

    <section className="lg-list-detail-hero">
      <div className="lg-list-detail-main">
        <div className="lg-list-detail-top">
          <span className="lg-list-id">L{list.id}</span>
          <span className={`tag ${list.domain === 'public' ? 'green' : 'grey'}`}>{list.domain === 'public' ? '公开题单' : '私有题单'}</span>
        </div>
        <h1>{list.title || '无标题题单'}</h1>
        <div className="lg-list-detail-meta">
          <span><i className="fa-regular fa-user" aria-hidden="true" /> 题单主人 <UserLink uid={list.owner_uid} name={list.owner_name} plain /></span>
          {Number(list.source_team_id) > 0 && <span><i className="fa-solid fa-users" aria-hidden="true" /> 来源 <Link to={`/team/${list.source_team_id}`}>{list.source_team_name || `团队 #${list.source_team_id}`}</Link></span>}
          <span><i className="fa-solid fa-book-open" aria-hidden="true" /> {items.length} 道题</span>
          <span><i className="fa-regular fa-clock" aria-hidden="true" /> 更新于 {fmtTime(list.updated_at || list.created_at)}</span>
        </div>
      </div>
      <div className="lg-list-detail-side">
        {me && items.length > 0 && <div className="lg-list-detail-progress">
          <div><span>我的完成度</span><b>{done}/{items.length}</b></div>
          <div className="prog"><i style={{ width: `${pct}%` }} /></div>
        </div>}
        {canManage && <div className="lg-list-detail-actions">
          <a className="btn sm" href={`/list/${list.id}/edit`} target="_blank" rel="noreferrer">编辑题单</a>
          <button className="btn sm danger" onClick={removeList}>删除</button>
        </div>}
      </div>
    </section>

    <div className="lg-tabs" role="tablist">
      <Link className="lg-tab lg-tab-back" to="/lists"><i className="fa-solid fa-arrow-left" aria-hidden="true" /> 题单广场</Link>
      {LIST_TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k}
        className={`lg-tab${tab === k ? ' sel' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
    </div>

    {tab === 'desc' && <div className="grid list-info-layout">
      <Card title="题单说明" className="lg-card lg-list-desc-card">
        {list.description
          ? <div className="md"><Markdown text={list.description} mentions quickLinks /></div>
          : <Empty text="这份题单还没有简介" icon="fa-regular fa-file-lines" />}
      </Card>
      <Card title="题单信息" className="lg-card lg-list-info-card">
        <div className="lg-info-stats">
          <div><b>{items.length}</b><span>题目数</span></div>
          {me && <div><b>{done}</b><span>已完成</span></div>}
          {me && <div><b>{pct}%</b><span>完成度</span></div>}
        </div>
        <div className="grid" style={{ gap: 12 }}>
          <div><div className="meta">创建者</div><UserLink uid={list.owner_uid} name={list.owner_name} /></div>
          <div><div className="meta">创建 / 更新时间</div><span className="meta">{list.created_at ? fmtTime(list.created_at) : '—'} / {list.updated_at ? fmtTime(list.updated_at) : '—'}</span></div>
          <div><button className="btn primary sm" onClick={() => setTab('problems')}>查看题目列表 <i className="fa-solid fa-arrow-right" aria-hidden="true" /></button></div>
        </div>
      </Card>
    </div>}

    {tab === 'problems' && <Card title={`题目列表（${items.length}）`} className="lg-card lg-table-card lg-list-problem-card">
      {canManage && <div className="lg-add-problem">
        <div className="lg-add-problem-head"><i className="fa-solid fa-plus" aria-hidden="true" /> 向题单添加题目</div>
        <div className="row wrap" style={{ gap: 8 }}>
          <input className="input" style={{ maxWidth: 170 }} placeholder="题目编号，如 1001" value={newPid}
            onChange={e => setNewPid(e.target.value)} onKeyDown={e => e.key === 'Enter' && addItem()} />
          <input className="input" style={{ maxWidth: 230 }} placeholder="备注（选填）" value={newNote}
            onChange={e => setNewNote(e.target.value)} onKeyDown={e => e.key === 'Enter' && addItem()} />
          <button className="btn primary sm" onClick={addItem} disabled={busy || !newPid.trim()}>加入题目</button>
        </div>
        <div className="meta" style={{ marginTop: 8 }}>按编号加入；可拖拽整行或用「上移 / 下移」调整顺序。</div>
      </div>}
      {items.length ? <div className="table-wrap"><table className="tbl lg-table lg-problem-list-table tbl-cards">
        <thead><tr>
          <th style={{ width: 52 }}>完成</th>
          <th style={{ width: 56 }} className="hide-sm">序</th>
          <th className="hide-sm" style={{ width: 74 }}>编号</th>
          <th>题目</th>
          <th style={{ width: 130 }}>难度</th>
          <th className="hide-sm">标签</th>
          <th className="hide-sm" style={{ width: 90 }}>出题人</th>
          {canManage && <th style={{ width: 190 }}>操作</th>}
        </tr></thead>
        <tbody>{items.map((it, i) => {
          const isDone = solved ? solved.has(Number(it.problem_id)) : false;
          return <tr key={it.problem_id}
            className={isDone ? 'lg-row-done' : ''}
            draggable={canManage}
            onDragStart={e => { setDragIndex(i); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(i)); } catch { /* ignore */ } }}
            onDragOver={e => { if (canManage && dragIndex >= 0) e.preventDefault(); }}
            onDrop={e => { if (canManage) { e.preventDefault(); dropAt(i); } }}
            onDragEnd={() => setDragIndex(-1)}
            style={dragIndex === i ? { opacity: .5 } : undefined}>
            <td data-label="完成" className="pv-cell">
              {me ? (solved
                ? (isDone ? <span className="pv pv-ac" title="已通过">✓</span> : <span className="pv pv-none" title="未通过">–</span>)
                : <span className="pv pv-none" title="正在读取完成情况">…</span>)
                : <span className="meta">—</span>}
            </td>
            <td data-label="序" className="num meta hide-sm">{canManage && <span title="拖拽排序" style={{ cursor: 'grab', marginRight: 4 }}>≡</span>}{i + 1}</td>
            <td data-label="编号" className="num meta hide-sm"><span className="lg-mono">P{it.problem_id}</span></td>
            <td data-label="题目" className="lg-problem-cell">
              <Link to={`/problem/${it.problem_id}`} className="lg-problem-title">{it.title || '（题目已不存在）'}</Link>
              {it.note && <div className="meta" style={{ marginTop: 2 }}>{it.note}</div>}
            </td>
            <td data-label="难度">{it.contest_hidden ? <span className="meta">赛时隐藏</span> : <DifficultyTag value={it.difficulty} />}</td>
            <td data-label="标签" className="hide-sm">{it.contest_hidden ? <span className="meta">—</span> : (() => {
              const ordered = parseProblemTags(it.tags, name => tagColors[name]);
              return ordered.length
                ? ordered.map(t => <TagPill key={t.name} name={t.name} color={t.color} />)
                : <span className="meta">—</span>;
            })()}</td>
            <td data-label="出题人" className="meta hide-sm">{it.owner_name || (it.owner_uid ? `UID ${it.owner_uid}` : '—')}</td>
            {canManage && <td data-label="操作"><div className="row wrap lg-row-actions">
              <button className="btn sm" disabled={i === 0} onClick={() => move(i, -1)} title="上移">↑</button>
              <button className="btn sm" disabled={i === items.length - 1} onClick={() => move(i, 1)} title="下移">↓</button>
              <button className="btn sm danger" onClick={() => removeItem(it.problem_id, it.title)}>移除</button>
            </div></td>}
          </tr>;
        })}</tbody>
      </table></div> : <Empty text="题单里还没有题目" icon="fa-solid fa-list-ol" />}
    </Card>}
  </div>;
}
