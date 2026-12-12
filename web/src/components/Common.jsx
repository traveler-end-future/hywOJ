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

export function Markdown({ text = '', className = '' }) {
  const html = DOMPurify.sanitize(renderMath(marked.parse(String(text || ''))));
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

export function Empty({ text = '暂无数据', icon = '◇' }) {
  return <div className="empty"><div className="icon">{icon}</div><div>{text}</div></div>;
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
