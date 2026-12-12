import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { marked } from 'marked';
import katex from 'katex';
import DOMPurify from 'dompurify';
import 'katex/dist/katex.min.css';
import { Link } from 'react-router-dom';
import { useApp } from '../context.jsx';

marked.setOptions({ gfm: true, breaks: true });

function renderMath(html) {
  return html.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    try { return `<span class="katex-block">${katex.renderToString(tex, { displayMode: true, throwOnError: false })}</span>`; }
    catch { return tex; }
  }).replace(/\$([^$\n]+?)\$/g, (_, tex) => {
    try { return katex.renderToString(tex, { throwOnError: false }); } catch { return tex; }
  });
}

// @mention: cache of username -> display info, shared across all Markdown blocks.
const mentionCache = new Map();
const MENTION_RE = /@([A-Za-z0-9_\-\u4e00-\u9fa5]{2,24})/g;

function levelClass(u) {
  if (u.level === 'super') return 'mention-super';
  if (u.level === 'senior') return 'mention-senior';
  if (u.level === 'admin') return 'mention-admin';
  const r = Number(u.rating) || 1500;
  if (r >= 2000) return 'mention-red';
  if (r >= 1600) return 'mention-orange';
  if (r >= 1200) return 'mention-blue';
  return 'mention-plain';
}

export function Markdown({ text = '', className = '', mentions = false }) {
  const [users, setUsers] = useState(() => {
    if (!mentions) return null;
    const m = new Map();
    for (const name of new Set(String(text || '').match(MENTION_RE) || [])) {
      const key = name.slice(1);
      if (mentionCache.has(key)) m.set(key, mentionCache.get(key));
    }
    return m;
  });

  useEffect(() => {
    if (!mentions) return;
    const names = [...new Set(Array.from(String(text || '').matchAll(MENTION_RE), x => x[1]))];
    const missing = names.filter(n => !mentionCache.has(n));
    if (!missing.length) {
      const m = new Map();
      for (const n of names) if (mentionCache.has(n)) m.set(n, mentionCache.get(n));
      setUsers(m); return;
    }
    let alive = true;
    fetch(`/api/users/lookup?names=${encodeURIComponent(missing.join(','))}`, { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : { users: [] })
      .then(d => {
        for (const u of d.users || []) mentionCache.set(u.username, u);
        // Remember misses too, to avoid re-querying nonexistent names.
        for (const n of missing) if (!d.users?.some(u => u.username === n)) mentionCache.set(n, null);
        if (!alive) return;
        const m = new Map();
        for (const n of names) { const v = mentionCache.get(n); if (v) m.set(n, v); }
        setUsers(m);
      }).catch(() => {});
    return () => { alive = false; };
  }, [text, mentions]);

  let src = String(text || '');
  if (mentions && users && users.size) {
    // Replace @name with a Markdown link before parsing; user text is escaped by marked.
    src = src.replace(MENTION_RE, (full, name) => {
      const u = users.get(name);
      return u ? `@[${u.nickname || name}](/user/${u.uid})` : full;
    });
  }
  let html = DOMPurify.sanitize(renderMath(marked.parse(src)));
  if (mentions && users && users.size) {
    // marked 15 renders "@[name](/user/12)" as '@<a href="/user/12">name</a>' (the @ sits outside the anchor).
    // Match that shape and colour the whole @name as one clickable link.
    html = html.replace(/@?<a href="\/user\/(\d+)">([^<]*)<\/a>/g, (full, uid, label) => {
      const hit = [...users.values()].find(u => String(u.uid) === uid);
      const cls = hit ? levelClass(hit) : 'mention-plain';
      return `<a class="mention ${cls}" href="/user/${uid}">@${label}</a>`;
    });
  }
  return <div className={`md ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function Card({ title, extra, children, className = '', tight = false }) {
  return (
    <motion.section className={`card ${tight ? 'tight' : ''} ${className}`}
      initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .3 }}>
      {(title || extra) && <div className="card-head">
        {title ? <h2 className="card-title">{title}</h2> : <span />}
        {extra}
      </div>}
      {children}
    </motion.section>
  );
}

export function Empty({ text = '暂无数据', icon = 'fa-solid fa-xmark' }) {
  return <div className="empty">
    <div className="icon">{/^fa[bsr]-/.test(icon) ? <i className={icon} aria-hidden="true" /> : icon}</div>
    <div>{text}</div>
  </div>;
}

export function Pager({ page, size, total, onChange }) {
  const pages = Math.ceil((total || 0) / (size || 20));
  if (pages <= 1) return null;
  const cur = Number(page) || 1;
  const list = [];
  for (let i = 1; i <= pages; i++) {
    if (i <= 2 || i >= pages - 1 || Math.abs(i - cur) <= 2) list.push(i);
    else if (list[list.length - 1] !== '…') list.push('…');
  }
  return <div className="pager">
    <button disabled={cur <= 1} onClick={() => onChange(cur - 1)}>‹</button>
    {list.map((p, i) => p === '…' ? <span key={`e${i}`} style={{ padding: '6px' }}>…</span> :
      <button key={p} className={p === cur ? 'active' : ''} onClick={() => onChange(p)}>{p}</button>)}
    <button disabled={cur >= pages} onClick={() => onChange(cur + 1)}>›</button>
  </div>;
}

const STATUS_LABELS = { AC: '通过', WA: '答案错误', TLE: '时间超限', MLE: '内存超限', OLE: '输出超限', CE: '编译错误', RE: '运行错误', PENDING: '等待评测', JUDGING: '评测中', CANCELLED: '已中止' };
export function StatusTag({ value }) {
  const v = STATUS_LABELS[value] ? value : 'PENDING';
  return <span className={`st st-${v}`}>{STATUS_LABELS[v]}</span>;
}

export function UserLink({ uid, name, nickname }) {
  return <Link to={`/user/${uid}`} title={nickname && nickname !== name ? nickname : ''}>{nickname || name}</Link>;
}

// Preset tag picker with keyword search. Tags are stored as a comma-separated string.
export function TagPicker({ value = '', onChange }) {
  const [all, setAll] = useState([]);
  const [filter, setFilter] = useState('');
  useEffect(() => { fetch('/api/tags', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { tags: [] }).then(d => setAll(d.tags || [])).catch(() => {}); }, []);
  const chosen = String(value || '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const toggle = name => {
    const set = new Set(chosen);
    if (set.has(name)) set.delete(name); else set.add(name);
    onChange([...set].join(', '));
  };
  const shown = all.filter(t => (t.name || '').toLowerCase().includes(filter.trim().toLowerCase()));
  return <div className="tag-picker">
    <div className="row" style={{ gap: 6, alignItems: 'center', marginBottom: 6 }}>
      <input className="input tag-filter" placeholder="搜索标签，例如「二分」「DP」" value={filter} onChange={e => setFilter(e.target.value)} />
      <span className="meta">已选 {chosen.length} 个</span>
    </div>
    <div className="row wrap" style={{ gap: 5 }}>
      {shown.map(t => {
        const on = chosen.includes(t.name);
        return <button type="button" key={t.id} className={`tag ${on ? '' : 'grey'}`} style={{ cursor: 'pointer', opacity: on ? 1 : .72 }} onClick={() => toggle(t.name)}>{on ? '✓ ' : ''}{t.name}</button>;
      })}
      {!shown.length && <span className="meta">没有匹配的标签</span>}
    </div>
    <input className="input" style={{ marginTop: 8 }} placeholder="标签（逗号分隔，可直接编辑）" value={value || ''} onChange={e => onChange(e.target.value)} />
  </div>;
}

// Article list preview: long text fades out at the cut and offers a "read more" link.
export function ArticleExcerpt({ id, text = '', preview = false }) {
  const raw = String(text || '');
  const body = preview ? raw : raw.slice(0, 320);
  const truncated = raw.length > 320;
  return <div className={`desc article-excerpt${truncated ? '' : ''}`}>
    <Markdown text={body} />
    {truncated && <Link className="article-more" to={`/article/${id}`}>↓ 查看完整文章</Link>}
  </div>;
}

export function Modal({ title, children, onClose, width = 560 }) {
  return (
    <AnimatePresence>
      <motion.div className="modal-mask" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
        <motion.div className="modal" style={{ width }} initial={{ opacity: 0, y: 24, scale: .96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 14, scale: .97 }} transition={{ type: 'spring', stiffness: 350, damping: 30 }}>
          <div className="card-head"><h3 style={{ margin: 0 }}>{title}</h3><button className="btn sm" onClick={onClose}>关闭</button></div>
          {children}
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}

export function useConfirm() {
  const { toast } = useApp();
  return (msg, fn) => {
    if (window.confirm(msg)) {
      try { const r = fn(); if (r && typeof r.then === 'function') r.catch(e => toast(e.message, 'error')); }
      catch (e) { toast(e.message, 'error'); }
    }
  };
}
