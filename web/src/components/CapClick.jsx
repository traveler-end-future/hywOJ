import React, { useEffect, useRef, useState } from 'react';
import { get, post } from '../api.js';
import { loadCapWidget, markCapActionVerified } from '../capAction.js';

// 点击式 Cap：不设 window.CAP_SILENT，widget 会显示「点一下确认你是真人」的勾选框。
// 敏感操作把 token 换成 10 分钟 Cookie 通行证；发布内容换成一次性 ticket（每次都要点）。
export default function CapClick({ purpose = 'action', onDone }) {
  const hostRef = useRef(null);
  const doneRef = useRef(false);
  const isPublish = purpose === 'publish';
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    let widget = null;
    (async () => {
      try {
        const cfg = await get('/cap/status');
        if (cancelled) return;
        if (!cfg.configured || !cfg.enabled) {
          setState('error'); setError('人机验证未开启或未配置');
          return;
        }
        window.CAP_LANG = 'zh-cn';
        window.CAP_SILENT = false;
        window.CAP_CUSTOM_WASM_URL = '/static/cap/cap_wasm_bg.wasm';
        window.CAP_CUSTOM_HASHWX_URL = '/static/cap/hashwx.wasm';
        await loadCapWidget();
        if (cancelled || !hostRef.current) return;
        widget = document.createElement('cap-widget');
        widget.setAttribute('data-cap-api-endpoint', `/cap-api/${encodeURIComponent(cfg.site_key)}/`);
        widget.setAttribute('data-cap-lang', 'zh-cn');
        hostRef.current.appendChild(widget);
        setState('idle');
        widget.addEventListener('solve', async e => {
          if (doneRef.current) return;
          const token = e.detail && e.detail.token;
          if (!token) return;
          doneRef.current = true;
          setState('verifying');
          try {
            if (isPublish) {
              const r = await post('/cap/publish-verify', { token });
              setState('done');
              onDone?.({ ok: true, ticket: r.ticket });
            } else {
              const r = await post('/cap/action-verify', { token });
              markCapActionVerified(r.expires_in);
              setState('done');
              onDone?.({ ok: true });
            }
          } catch (err) {
            doneRef.current = false;
            setState('error');
            setError(err.message || '验证失败，请重试');
            try { widget.reset?.(); } catch { /* ignore */ }
          }
        });
        widget.addEventListener('error', e => {
          if (doneRef.current) return;
          setState('error');
          setError((e.detail && e.detail.message) || '验证失败，请重试');
        });
      } catch (err) {
        if (cancelled) return;
        setState('error');
        setError(err.message || 'Cap 组件加载失败');
      }
    })();
    return () => {
      cancelled = true;
      try { widget?.remove?.(); } catch { /* ignore */ }
    };
  }, []);

  return <div className="cap-click">
    <div className="cap-click-widget" ref={hostRef} />
    {state === 'loading' && <div className="meta">正在加载人机验证…</div>}
    {state === 'verifying' && <div className="meta">正在核验，请稍候…</div>}
    {state === 'done' && <div className="meta" style={{ color: 'var(--green, #16a34a)' }}>验证通过</div>}
    {state === 'error' && <div className="err-text">{error}</div>}
    <div className="meta" style={{ marginTop: 8 }}>
      {isPublish
        ? '请点击上方方框完成验证，本次发布需要验证（每次发布均需点击）。'
        : '请点击上方方框完成验证，之后 10 分钟内的敏感操作无需重复验证。'}
    </div>
  </div>;
}
