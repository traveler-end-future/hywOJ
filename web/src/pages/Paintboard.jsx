import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, Markdown } from '../components/Common.jsx';
import { get } from '../api.js';
import { useApp } from '../context.jsx';
import protocolText from '../docs/paintboard-protocol.md?raw';

const BOARD_W = 2500;
const BOARD_H = 500;
const OP_PAINT = 0xFE;
const OP_EVENT = 0xFA;
const OP_RESULT = 0xFF;
const OP_PING = 0xFC;
const OP_PONG = 0xFB;

const PALETTE = [
  '#ffffff', '#000000', '#ff0000', '#ff7f00', '#ffff00', '#00ff00', '#00ffff', '#0000ff',
  '#7f00ff', '#ff00ff', '#ffb6c1', '#a0522d', '#8b4513', '#808080', '#c0c0c0', '#1e90ff',
  '#32cd32', '#ffd700', '#ff69b4', '#00ced1', '#9932cc', '#ff4500', '#2f6fe8', '#7cfc00',
];

function uuidToBytes(uuid) {
  const hex = uuid.replace(/-/g, '');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export default function Paintboard() {
  const { me, toast, site } = useApp();
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const wsRef = useRef(null);
  const boardRef = useRef(new Uint8Array(BOARD_W * BOARD_H * 3));
  const imageDataRef = useRef(null);
  const reqIdRef = useRef(1);
  const pendingRef = useRef(new Map());
  const tokenRef = useRef('');
  const uidRef = useRef(0);

  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [color, setColor] = useState('#ff0000');
  const [status, setStatus] = useState('未连接');
  const [accessKey, setAccessKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [showProtocol, setShowProtocol] = useState(false);
  const [hover, setHover] = useState(null);
  const [pan, setPan] = useState(null);

  const colorRgb = useMemo(() => {
    const h = color.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }, [color]);

  const fitZoom = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return 0.4;
    return Math.min(1, Math.max(0.08, Math.round(((wrap.clientWidth - 48) / BOARD_W) * 1000) / 1000));
  }, []);
  useEffect(() => { setZoom(fitZoom()); }, [fitZoom]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!imageDataRef.current || imageDataRef.current.data.length !== BOARD_W * BOARD_H * 4) {
      imageDataRef.current = ctx.createImageData(BOARD_W, BOARD_H);
    }
    const dst = imageDataRef.current.data;
    const src = boardRef.current;
    for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
      dst[j] = src[i]; dst[j + 1] = src[i + 1]; dst[j + 2] = src[i + 2]; dst[j + 3] = 255;
    }
    ctx.putImageData(imageDataRef.current, 0, 0);
  }, []);

  const handleMessage = useCallback(ev => {
    if (typeof ev.data === 'string') return;
    const b = new Uint8Array(ev.data);
    let i = 0;
    while (i < b.length) {
      const op = b[i];
      if (op === OP_EVENT && i + 9 <= b.length) {
        const x = b[i + 1] | (b[i + 2] << 8);
        const y = b[i + 3] | (b[i + 4] << 8);
        if (x >= 0 && y >= 0 && x < BOARD_W && y < BOARD_H) {
          const idx = (y * BOARD_W + x) * 3;
          boardRef.current[idx] = b[i + 5];
          boardRef.current[idx + 1] = b[i + 6];
          boardRef.current[idx + 2] = b[i + 7];
          draw();
        }
        i += 9;
      } else if (op === OP_RESULT && i + 6 <= b.length) {
        const id = (b[i + 1] | (b[i + 2] << 8) | (b[i + 3] << 16) | (b[i + 4] << 24)) >>> 0;
        const cb = pendingRef.current.get(id);
        pendingRef.current.delete(id);
        if (cb && b[i + 5] !== 0xEF) cb(b[i + 5]);
        i += 6;
      } else if (op === OP_PING) {
        if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(new Uint8Array([OP_PONG]));
        i += 1;
      } else break;
    }
  }, [draw]);

  const loadBoard = useCallback(async () => {
    try {
      const res = await fetch('/paint-api/api/paintboard/getboard');
      if (!res.ok) throw new Error(await res.text());
      const buf = new Uint8Array(await res.arrayBuffer());
      const w = parseInt(res.headers.get('X-Width') || String(BOARD_W), 10);
      const h = parseInt(res.headers.get('X-Height') || String(BOARD_H), 10);
      if (w === BOARD_W && h === BOARD_H && buf.length === BOARD_W * BOARD_H * 3) {
        boardRef.current.set(buf);
        draw();
      }
    } catch (e) {
      toast('画板服务未启动：' + e.message, 'error');
    }
  }, [draw, toast]);

  const connect = useCallback(() => {
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/paint-api/api/paintboard/ws`);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;
    setStatus('连接中…');
    ws.onopen = () => setStatus(tokenRef.current ? '已连接（可绘画）' : '已连接（只读）');
    ws.onclose = () => setStatus('已断开');
    ws.onerror = () => setStatus('连接失败');
    ws.onmessage = handleMessage;
  }, [handleMessage]);

  useEffect(() => {
    loadBoard();
    connect();
    return () => { try { wsRef.current?.close(); } catch { /* ignore */ } };
  }, [loadBoard, connect]);

  const ensureToken = useCallback(async () => {
    if (!me) { toast('请先登录后再绘画', 'error'); return null; }
    if (tokenRef.current) return tokenRef.current;
    try {
      const k = await get('/paint/my-key');
      setAccessKey(k.access_key);
      uidRef.current = Number(k.uid);
      const res = await fetch('/paint-api/api/auth/gettoken', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: uidRef.current, access_key: k.access_key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.code !== 200 || !data.data?.token) {
        throw new Error(data.data?.error || '获取 Token 失败');
      }
      tokenRef.current = data.data.token;
      if (wsRef.current) wsRef.current.close();
      wsRef.current = null;
      connect();
      setStatus('已连接（可绘画）');
      return tokenRef.current;
    } catch (e) {
      toast(e.message, 'error');
      return null;
    }
  }, [me, connect, toast]);

  function toBoardCoords(ev) {
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = BOARD_W / rect.width;
    const scaleY = BOARD_H / rect.height;
    return { x: Math.floor((ev.clientX - rect.left) * scaleX), y: Math.floor((ev.clientY - rect.top) * scaleY) };
  }

  async function handlePaint(ev) {
    if (ev.button !== 0) return;
    const tk = await ensureToken();
    if (!tk) return;
    const { x, y } = toBoardCoords(ev);
    if (x < 0 || y < 0 || x >= BOARD_W || y >= BOARD_H) return;
    const id = reqIdRef.current++;
    const packet = new Uint8Array(31);
    const dv = new DataView(packet.buffer);
    packet[0] = OP_PAINT;
    dv.setUint16(1, x, true);
    dv.setUint16(3, y, true);
    packet[5] = colorRgb[0]; packet[6] = colorRgb[1]; packet[7] = colorRgb[2];
    const uidNum = Number(uidRef.current) & 0xFFFFFF;
    packet[8] = uidNum & 0xFF; packet[9] = (uidNum >> 8) & 0xFF; packet[10] = (uidNum >> 16) & 0xFF;
    packet.set(uuidToBytes(tk), 11);
    dv.setUint32(27, id, true);
    pendingRef.current.set(id, code => toast('绘画失败（' + code.toString(16) + '）', 'error'));
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(packet);
    else toast('连接尚未就绪，请稍后再试', 'error');
  }

  function onWheel(ev) {
    ev.preventDefault();
    setZoom(z => Math.min(12, Math.max(0.08, z * (ev.deltaY > 0 ? 0.9 : 1.1))));
  }

  function onPointerDown(ev) {
    if (ev.button === 1 || ev.shiftKey) { setPan({ x: ev.clientX - offset.x, y: ev.clientY - offset.y }); ev.preventDefault(); }
  }
  function onPointerMove(ev) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = Math.floor((ev.clientX - rect.left) * BOARD_W / rect.width);
    const y = Math.floor((ev.clientY - rect.top) * BOARD_H / rect.height);
    setHover(x >= 0 && y >= 0 && x < BOARD_W && y < BOARD_H ? { x, y } : null);
    if (pan) setOffset({ x: ev.clientX - pan.x, y: ev.clientY - pan.y });
  }
  function onPointerUp() { setPan(null); }

  const canvasStyle = {
    width: BOARD_W * zoom, height: BOARD_H * zoom,
    transform: `translate(${offset.x}px, ${offset.y}px)`,
    imageRendering: 'pixelated', cursor: pan ? 'grabbing' : 'crosshair',
    border: '1px solid #cfd8e6', boxShadow: '0 8px 32px rgba(30,60,120,.16)', background: '#fff',
  };

  return (
    <div className="paint-page">
      <Card title="❄ 冬日绘版" extra={
        <div className="row" style={{ gap: 8 }}>
          <span className="meta">状态：{status}</span>
          <button className="btn sm" onClick={() => { loadBoard(); }}>刷新</button>
          <button className="btn sm" onClick={() => { setZoom(fitZoom()); setOffset({ x: 0, y: 0 }); }}>适应宽度</button>
          <button className="btn sm" onClick={() => setShowProtocol(true)}>协议文档</button>
          {me && <button className="btn sm" onClick={async () => {
            try { const k = await get('/paint/my-key'); setAccessKey(k.access_key); setShowKey(true); }
            catch (e) { toast(e.message, 'error'); }
          }}>我的 Access Key</button>}
        </div>
      }>
        <div className="paint-toolbar">
          <div className="row wrap" style={{ gap: 6 }}>
            {PALETTE.map(c => <button key={c} title={c} onClick={() => setColor(c)}
              className={'swatch' + (color === c ? ' active' : '')} style={{ background: c }} />)}
            <label className="row" style={{ gap: 4, marginLeft: 8 }}>
              <span className="meta">自定义</span>
              <input type="color" value={color} onChange={e => setColor(e.target.value)} style={{ width: 34, height: 28, padding: 0, border: 0, background: 'none' }} />
            </label>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <span className="meta">缩放</span>
            <button className="btn sm" onClick={() => setZoom(z => Math.max(0.08, +(z / 1.25).toFixed(3)))}>−</button>
            <span className="meta" style={{ minWidth: 42, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
            <button className="btn sm" onClick={() => setZoom(z => Math.min(12, +(z * 1.25).toFixed(3)))}>+</button>
            <span className="meta">Shift+拖拽平移</span>
          </div>
        </div>
        {site && site.paint_enabled === false && <div className="paint-hint meta" style={{ color: '#c0392b' }}>
          冬日绘版当前已关闭，请联系超级管理员在管理面板启用。
        </div>}
        <div className="paint-hint meta">
          画布 2500 × 500 · 默认图案在正中且可被覆盖 · 点击像素即可绘画（需登录，每人一个 Access Key）
          {hover && <span> · 坐标 ({hover.x}, {hover.y})</span>}
        </div>
      </Card>
      <div className="paint-viewport" ref={wrapRef}
        onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerLeave={onPointerUp}>
        <canvas ref={canvasRef} width={BOARD_W} height={BOARD_H} style={canvasStyle}
          onMouseDown={handlePaint} />
      </div>
      <Card title="使用的 API 接口" tight>
        <div className="paint-api-list">
          <div className="paint-api-item"><code>GET /api/paint/my-key</code><span className="meta">获取当前账号的 Access Key（需登录，每人一个）</span></div>
          <div className="paint-api-item"><code>GET /paint-api/api/paintboard/getboard</code><span className="meta">读取整块画布像素（RGB24；响应头 X-Width / X-Height 标注尺寸）</span></div>
          <div className="paint-api-item"><code>POST /paint-api/api/auth/gettoken</code><span className="meta">用 UID 与 Access Key 换取绘画 Token</span></div>
          <div className="paint-api-item"><code>WS /paint-api/api/paintboard/ws</code><span className="meta">实时绘画与像素推送（二进制协议，单包上限 128 KB；同源代理至 Rust 画板）</span></div>
        </div>
      </Card>
      {showProtocol && <div className="modal-mask" onClick={() => setShowProtocol(false)}>
        <div className="modal modal-wide" onClick={e => e.stopPropagation()}>
          <div className="card-head"><h3 className="card-title">冬日绘版 · 协议文档</h3>
            <button className="btn sm" onClick={() => setShowProtocol(false)}>关闭</button></div>
          <div className="protocol-doc"><Markdown text={protocolText} /></div>
        </div>
      </div>}
      {showKey && <div className="modal-mask" onClick={() => setShowKey(false)}>
        <div className="modal" onClick={e => e.stopPropagation()}>
          <div className="card-head"><h3 className="card-title">我的 Access Key</h3>
            <button className="btn sm" onClick={() => setShowKey(false)}>关闭</button></div>
          <p className="meta">每个账号仅有一个有效 Access Key，请妥善保管。</p>
          <div className="row" style={{ gap: 8 }}>
            <input className="input" readOnly value={accessKey} onFocus={e => e.target.select()} />
            <button className="btn primary" onClick={async () => {
              try { await navigator.clipboard.writeText(accessKey); toast('已复制到剪贴板'); }
              catch { toast('复制失败，请手动选择', 'error'); }
            }}>复制</button>
          </div>
        </div>
      </div>}
    </div>
  );
}
