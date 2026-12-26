import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post } from '../api.js';
import { useApp } from '../context.jsx';
import { Empty, Loading, Modal, Pager, UserLink } from './Common.jsx';

// 陶片类型元数据：与后端 core/shards.js 的 SHARD_TYPES 保持一致。
export const SHARD_TYPES = [
  { key: 'ban', label: '封禁', icon: 'fa-gavel', tone: 'red', verb: '封禁' },
  { key: 'mute', label: '禁言', icon: 'fa-volume-xmark', tone: 'orange', verb: '禁言' },
  { key: 'brown', label: '棕名', icon: 'fa-palette', tone: 'brown', verb: '棕名' },
  { key: 'perm_add', label: '添加权限', icon: 'fa-user-plus', tone: 'green', verb: '添加权限 / 设为管理' },
  { key: 'perm_revoke', label: '撤销权限', icon: 'fa-user-minus', tone: 'purple', verb: '撤销权限' },
  { key: 'admin_rotate', label: '管理轮换', icon: 'fa-arrows-rotate', tone: 'blue', verb: '管理轮换' },
];
const TYPE_MAP = Object.fromEntries(SHARD_TYPES.map(t => [t.key, t]));
const ADMIN_TYPES = new Set(['perm_add', 'perm_revoke', 'admin_rotate']);
export const shardTypeMeta = key => TYPE_MAP[key] || { key, label: key, icon: 'fa-tag', tone: 'blue', verb: key };

const DEFAULT_PERM_KEYS = ['problem', 'contest', 'discuss', 'ticket', 'solution', 'rejudge', 'submit', 'paint', 'docs'];
const FALLBACK_PERMISSIONS = [
  { key: 'problem', name: '题目管理', super_only: false },
  { key: 'contest', name: '比赛管理', super_only: false },
  { key: 'discuss', name: '讨论管理', super_only: false },
  { key: 'ticket', name: '工单&用户管理', super_only: false },
  { key: 'solution', name: '题解审核', super_only: false },
  { key: 'rejudge', name: '重测管理', super_only: false },
  { key: 'submit', name: '提交管理', super_only: false },
  { key: 'backup', name: '备份权限', super_only: true },
  { key: 'grant', name: '分配权限', super_only: true },
  { key: 'senior', name: '高级管理', super_only: true },
  { key: 'paint', name: '绘版管理', super_only: false },
  { key: 'docs', name: '文档管理', super_only: false },
];

function defaultAction(type) {
  return type === 'perm_revoke' ? 'remove' : 'add';
}

function defaultPermsFor(type, action) {
  if (!ADMIN_TYPES.has(type)) return [];
  if (type === 'perm_revoke' || (type === 'admin_rotate' && action === 'remove')) return [];
  return DEFAULT_PERM_KEYS;
}

function actionOptions(type) {
  if (type === 'perm_add') return [{ value: 'add', label: '添加权限 / 设为管理' }];
  if (type === 'perm_revoke') return [{ value: 'remove', label: '撤销权限' }];
  if (type === 'admin_rotate') return [
    { value: 'add', label: '担任管理（添加管理权限）' },
    { value: 'remove', label: '卸任管理（撤销管理权限）' },
  ];
  const meta = shardTypeMeta(type);
  return [
    { value: 'add', label: `执行${meta.verb}` },
    { value: 'remove', label: `解除${meta.label}` },
  ];
}

// 解析 UID 输入：逗号/空格/换行/顿号分隔，支持 20-30 区间。
export function parseUidText(text) {
  const ids = [];
  const push = n => { const id = Math.trunc(Number(n)); if (id > 0 && !ids.includes(id)) ids.push(id); };
  for (const part of String(text || '').split(/[\s,，、;；]+/)) {
    const s = part.trim();
    if (!s) continue;
    const m = /^(\d+)\s*[-~～]\s*(\d+)$/.exec(s);
    if (m) {
      let a = Number(m[1]); let b = Number(m[2]);
      if (b < a) [a, b] = [b, a];
      for (let i = a; i <= b && ids.length < 200; i++) push(i);
    } else if (/^\d+$/.test(s)) push(s);
  }
  return ids.slice(0, 100);
}

function defaultTitle(s) {
  const meta = shardTypeMeta(s.type);
  const n = s.items?.length || 0;
  if (s.action === 'rotate') return `管理轮换 · ${n} 名用户`;
  if (s.action === 'remove') {
    if (s.type === 'perm_revoke' || s.type === 'perm_add') return `撤销 ${n} 名用户的管理权限`;
    if (s.type === 'admin_rotate') return `卸任 ${n} 名用户的管理职务`;
    return `解除对 ${n} 名用户的${meta.label}`;
  }
  if (s.type === 'perm_add') return `将 ${n} 名用户设为管理员 / 添加权限`;
  if (s.type === 'admin_rotate') return `将 ${n} 名用户设为管理 / 轮换权限`;
  return `${meta.label} ${n} 名用户`;
}

// 陶片卡片：左侧类型色图标，右侧标题/原因/当事人/公示人时间。
export function ShardCard({ s }) {
  const meta = shardTypeMeta(s.type);
  const remove = s.action === 'remove' || s.type === 'perm_revoke';
  const [expanded, setExpanded] = useState(false);
  const items = s.items || [];
  const COLLAPSE = 12;
  const shown = expanded ? items : items.slice(0, COLLAPSE);
  const hidden = items.length - shown.length;
  const actionText = s.action === 'rotate' ? '轮换' : (remove ? '解除' : '');
  return (
    <article className={`tp-card tp-tone-${meta.tone}${remove ? ' is-remove' : ''}`}>
      <div className="tp-icon" aria-hidden="true"><i className={`fa-solid ${meta.icon}`} /></div>
      <div className="tp-body">
        <header className="tp-head">
          <span className={`tag ${meta.tone}`}>{meta.label}{actionText && !['perm_add', 'perm_revoke'].includes(s.type) ? `·${actionText}` : ''}</span>
          <h3 className="tp-title" title={s.title || defaultTitle(s)}>{s.title || defaultTitle(s)}</h3>
          <span className="tp-id">#{s.id}</span>
          <span className="tp-time"><i className="fa-regular fa-clock" />{String(s.created_at || '').slice(0, 16)}</span>
        </header>
        {s.reason ? <p className="tp-reason">{s.reason}</p> : <p className="tp-reason tp-reason-empty">（未填写原因）</p>}
        {items.length > 0 && <div className="tp-users">
          {shown.map(u => (
            <span className="tp-user" key={u.uid}>
              <UserLink uid={u.uid} name={u.username} avatar={u.avatar} size={22} />
              {u.label ? <span className="tp-user-label">{u.label}</span> : null}
            </span>
          ))}
          {hidden > 0 && <button type="button" className="tp-more" onClick={() => setExpanded(true)}>展开其余 {hidden} 人</button>}
          {expanded && items.length > COLLAPSE && <button type="button" className="tp-more" onClick={() => setExpanded(false)}>收起</button>}
        </div>}
        {s.by && <footer className="tp-foot">
          <span className="tp-by">公示人</span>
          <UserLink uid={s.by.uid} name={s.by.username} avatar={s.by.avatar} size={18} />
        </footer>}
      </div>
    </article>
  );
}

// 陶片放逐公开看板（/judgement）。
export function ShardBoard() {
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setData(null); setError('');
    const q = new URLSearchParams({ page: String(page), size: '10' });
    if (type) q.set('type', type);
    get(`/shards?${q.toString()}`).then(setData).catch(e => setError(e.message || '加载失败'));
  }, [type, page]);
  useEffect(() => { load(); }, [load]);

  const counts = data?.counts || {};
  const allCount = Object.values(counts).reduce((a, b) => a + Number(b || 0), 0);
  const tabs = [{ key: '', label: '全部', icon: 'fa-layer-group' }, ...SHARD_TYPES];
  return (
    <div className="tp-board">
      <div className="tp-hero">
        <i className="fa-solid fa-landmark tp-hero-watermark" aria-hidden="true" />
        <div className="tp-hero-seal" aria-hidden="true"><i className="fa-solid fa-scale-balanced" /></div>
        <div className="tp-hero-text">
          <h1>陶片放逐</h1>
          <p>这里公示站点对账号做出的<b>封禁、禁言、棕名、添加权限、撤销权限、管理轮换</b>等处理。每张陶片记录类型、必填原因与同因当事人；处理均由管理员留痕发起，接受全体用户监督。</p>
          {data && <div className="tp-hero-meta">
            <span><i className="fa-solid fa-stamp" /> 共 {allCount || data.total || 0} 张陶片</span>
            <span><i className="fa-solid fa-user-shield" /> 同因多人可合并为同一张陶片</span>
          </div>}
        </div>
      </div>

      <div className="tp-filters" role="tablist">
        {tabs.map(t => {
          const n = t.key ? Number(counts[t.key] || 0) : allCount;
          return (
            <button key={t.key || 'all'} type="button" role="tab" aria-selected={type === t.key}
              className={`tp-filter tp-filter-${t.tone || 'all'}${type === t.key ? ' active' : ''}`}
              onClick={() => { setType(t.key); setPage(1); }}>
              <i className={`fa-solid ${t.icon}`} />{t.label}
              {data ? <span className="tp-filter-count">{n}</span> : null}
            </button>
          );
        })}
      </div>

      {error ? <div className="empty"><div className="icon"><i className="fa-solid fa-triangle-exclamation" /></div><div>{error}</div>
        <button className="btn sm" style={{ marginTop: 12 }} onClick={load}>重试</button></div>
        : !data ? <Loading />
        : data.rows.length ? <>
          <div className="tp-list">{data.rows.map(s => <ShardCard key={s.id} s={s} />)}</div>
          <Pager page={data.page} size={data.size} total={data.total} onChange={setPage} />
        </> : <Empty text={type ? '该类型下暂无陶片' : '暂无陶片，管理员发布处置后会展示在这里'} icon="fa-solid fa-stamp" />}
    </div>
  );
}

// 陶片撰写弹窗：类型 / 动作 / 标题 / 必填原因 / 多名 UID / 天数 / 权限项。
// initial: { type, action, uids, lockType, title, days }
export function ShardComposer({ initial = null, onClose, onSaved }) {
  const { me, toast } = useApp();
  const initType = initial?.type || 'ban';
  const initAction = initial?.action || defaultAction(initType);
  const [type, setType] = useState(initType);
  const [action, setAction] = useState(initAction);
  const [title, setTitle] = useState(initial?.title || '');
  const [reason, setReason] = useState(initial?.reason || '');
  const [days, setDays] = useState(initial?.days ?? 7);
  const [uidText, setUidText] = useState((initial?.uids || []).join(', '));
  const [perms, setPerms] = useState(initial?.perms || defaultPermsFor(initType, initAction));
  const [permRows, setPermRows] = useState(FALLBACK_PERMISSIONS);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let alive = true;
    get('/permissions').then(d => {
      if (!alive) return;
      const rows = (d.permissions || []).filter(p => p.key !== 'superadmin');
      if (rows.length) setPermRows(rows);
    }).catch(() => { /* 使用内置定义回退 */ });
    return () => { alive = false; };
  }, []);

  const meta = shardTypeMeta(type);
  const uids = useMemo(() => parseUidText(uidText), [uidText]);
  const needPermKey = ADMIN_TYPES.has(type) ? 'grant' : 'ticket';
  const allowed = me?.level === 'super' || !!me?.perms?.[needPermKey];
  const reasonMissing = !reason.trim();
  const options = actionOptions(type);
  const isAdminType = ADMIN_TYPES.has(type);
  const permMissing = isAdminType && !perms.length;
  const isSuper = me?.level === 'super';
  const revokeMode = type === 'perm_revoke' || (type === 'admin_rotate' && action === 'remove');

  function changeType(nextType) {
    const nextAction = defaultAction(nextType);
    setType(nextType);
    setAction(nextAction);
    setPerms(defaultPermsFor(nextType, nextAction));
  }

  function togglePerm(key) {
    setPerms(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
  }

  async function submit() {
    if (reasonMissing) { toast('必须填写处置原因，原因会公示在陶片上', 'error'); return; }
    if (!uids.length) { toast('请填写至少一个有效 UID（支持多人与 20-30 区间）', 'error'); return; }
    if (permMissing) { toast('请至少选择一项权限', 'error'); return; }
    let muteDays = 0;
    if (type === 'mute' && action === 'add') {
      muteDays = Number(days);
      if (!Number.isInteger(muteDays) || muteDays < 0 || muteDays > 3650) {
        toast('禁言天数需为 0 ~ 3650 的整数（0 为永久禁言）', 'error'); return;
      }
    }
    setSubmitting(true);
    try {
      const body = { type, action, title: title.trim(), reason: reason.trim(), uids };
      if (type === 'mute' && action === 'add') body.days = muteDays;
      if (isAdminType) body.perms = perms;
      const d = await post('/admin/shards/issue', body);
      toast(d.message || '陶片已发布', 'success');
      onSaved?.(d.shard);
    } catch (e) {
      toast(e.message || '发布失败', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="发布陶片" onClose={onClose} width={660}>
      <div className="shard-form">
        <div className="row wrap" style={{ gap: 12 }}>
          <label className="field shard-field">
            <span className="shard-label">陶片类型 <i className="req">*</i></span>
            <select className="select" value={type} disabled={initial?.lockType}
              onChange={e => changeType(e.target.value)}>
              {SHARD_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}（{t.verb}）</option>)}
            </select>
          </label>
          <label className="field shard-field">
            <span className="shard-label">动作</span>
            <select className="select" value={action} onChange={e => {
              const nextAction = e.target.value;
              setAction(nextAction);
              if (ADMIN_TYPES.has(type)) setPerms(defaultPermsFor(type, nextAction));
            }}
              disabled={options.length <= 1 || initial?.lockAction}>
              {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          {type === 'mute' && action === 'add' && (
            <label className="field shard-field shard-days">
              <span className="shard-label">禁言天数（0 = 永久）</span>
              <input className="input" type="number" min={0} max={3650} value={days}
                onChange={e => setDays(e.target.value)} />
            </label>
          )}
        </div>

        {isAdminType && <div className="shard-perms">
          <div className="shard-label">
            {revokeMode ? '要撤销的管理权限项' : '要添加的管理权限项'} <i className="req">*</i>
            <span className="shard-label-hint">{revokeMode ? '勾选本次要撤销的权限项；超管专属项仅超管可操作。' : '「设为管理」默认勾选常用管理权限；可按需增减。超管专属项仅超管可操作。'}</span>
          </div>
          <div className="shard-perm-grid">
            {permRows.map(p => {
              const locked = p.super_only && !isSuper;
              const on = perms.includes(p.key);
              return <label key={p.key} className={`shard-perm${locked ? ' is-locked' : ''}`} title={p.desc || p.name}>
                <input type="checkbox" checked={on} disabled={locked}
                  onChange={() => togglePerm(p.key)} />
                <span>{p.name}</span>
                {p.super_only && <span className="shard-perm-lock"><i className="fa-solid fa-lock" /></span>}
              </label>;
            })}
          </div>
          {permMissing && <div className="shard-warn"><i className="fa-solid fa-triangle-exclamation" />请至少选择一项权限</div>}
        </div>}

        <label className="field" style={{ display: 'block', marginTop: 12 }}>
          <span className="shard-label">陶片标题（可选，留空自动生成）</span>
          <input className="input" maxLength={80} value={title} onChange={e => setTitle(e.target.value)}
            placeholder="例如：《一抓一大把》——同因多人可共用一张陶片" />
        </label>

        <label className="field" style={{ display: 'block', marginTop: 12 }}>
          <span className="shard-label">处置原因 <i className="req">*</i>
            <span className="shard-label-hint">必填，将原样公示在陶片页，请写清违规事实 / 依据</span>
          </span>
          <textarea className="input" rows={4} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}
            placeholder="例如：在讨论区发布广告并刷屏，经多次提醒未停止，影响讨论区正常秩序。" />
          <span className="shard-count">{reason.length}/500</span>
        </label>

        <label className="field" style={{ display: 'block', marginTop: 12 }}>
          <span className="shard-label">当事人 UID <i className="req">*</i>
            <span className="shard-label-hint">多个 UID 用逗号 / 空格 / 换行分隔，支持 20-30 区间；同原因多人放进同一张陶片</span>
          </span>
          <textarea className="input" rows={2} value={uidText} onChange={e => setUidText(e.target.value)}
            placeholder="例如：12, 18, 25-30" />
        </label>
        {uids.length > 0 && <div className="row wrap shard-uid-preview">
          {uids.slice(0, 40).map(id => <span key={id} className="tag blue">UID {id}</span>)}
          {uids.length > 40 && <span className="meta">…共 {uids.length} 人</span>}
        </div>}

        {!allowed && <div className="shard-warn"><i className="fa-solid fa-lock" />你的账号没有执行「{meta.label}」类陶片的权限（需要{needPermKey === 'grant' ? '「分配权限」' : '「工单 & 用户管理」'}权限）。</div>}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="button" className="btn primary" disabled={submitting || !allowed || reasonMissing || !uids.length || permMissing} onClick={submit}>
            {submitting ? <><i className="fa-solid fa-spinner fa-spin" /> 发布中…</> : <><i className="fa-solid fa-stamp" /> 发布陶片并{action === 'remove' ? '解除' : '执行'}</>}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// 管理后台「陶片放逐」卡片：最近陶片 + 新建入口。
export function ShardAdminPanel({ tick = 0, onCreate }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let alive = true;
    get('/shards?page=1&size=6').then(d => { if (alive) setRows(d.rows || []); }).catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [tick]);
  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title"><i className="fa-solid fa-stamp tp-title-icon" />陶片放逐</h2>
        <div className="row" style={{ gap: 8 }}>
          <Link className="btn sm" to="/judgement" target="_blank" rel="noreferrer">打开公示页</Link>
          <button type="button" className="btn sm primary" onClick={onCreate}><i className="fa-solid fa-plus" /> 新建陶片（多人同因）</button>
        </div>
      </div>
      <p className="meta" style={{ marginTop: 0 }}>
        对用户的<b>禁言、封禁、棕名、设为管理 / 添加权限、撤销权限、管理轮换</b>都必须填写原因并生成陶片；同种原因的多名用户可放进同一张陶片公示。
      </p>
      {!rows ? <Loading /> : rows.length ? <div className="tp-admin-list">{rows.map(s => <ShardCard key={s.id} s={s} />)}</div>
        : <Empty text="还没有陶片，点击右上角新建" icon="fa-solid fa-stamp" />}
    </section>
  );
}
