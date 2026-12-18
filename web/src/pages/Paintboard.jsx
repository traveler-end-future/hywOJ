import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Common.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { get } from '../api.js';
import { mergeSnapshot } from '../paintSnapshot.js';
import { useApp } from '../context.jsx';
import protocolText from '../docs/paintboard-protocol.md?raw';

const BOARD_W = 2500;
const BOARD_H = 500;
const OP_PAINT = 0xFE;
const OP_EVENT = 0xFA;
const OP_RESULT = 0xFF;
const OP_PING = 0xFC;
const OP_PONG = 0xFB;
const OP_AUTH = 0xFD;
const ACK_OK = 0xEF;
const ACK_COOLING = 0xEE;
const COOLDOWN_MS = 1000;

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
  const { me, toast } = useApp();
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const wsRef = useRef(null);
  const boardRef = useRef(new Uint8Array(BOARD_W * BOARD_H * 3));
  const imageDataRef = useRef(null);
  // Monotonic paint generation plus per-pixel stamps. A snapshot fetched before
  // a stroke must never overwrite that stroke when it finally decodes.
  const genRef = useRef(0);
  const pixelGenRef = useRef(new Uint32Array(BOARD_W * BOARD_H));
  const loadSeqRef = useRef(0);
  const reqIdRef = useRef(1);
  const pendingRef = useRef(new Map());
  const tokenRef = useRef('');
  const uidRef = useRef(0);
  const meRef = useRef(null);
  meRef.current = me;
  const reconnectTimerRef = useRef(null);
  const retriesRef = useRef(0);
  const stoppedRef = useRef(false);
  const hadConnectionRef = useRef(false);
  const connectRef = useRef(null);
  const drawRafRef = useRef(0);

  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [color, setColor] = useState('#ff0000');
  const [status, setStatus] = useState('未连接');
  const [accessKey, setAccessKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [showProtocol, setShowProtocol] = useState(false);
  const [hover, setHover] = useState(null);
  const [pan, setPan] = useState(null);
  const [panMode, setPanMode] = useState(false);

  const colorRgb = useMemo(() => {
    const h = color.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }, [color]);

  const fitZoom = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return 1;
    // Scale by the board's long horizontal edge (2500px) so it fills the
    // viewport width; the 5:1 aspect ratio keeps the short edge proportional.
    return Math.min(12, Math.max(0.08, Math.round(((wrap.clientWidth - 48) / BOARD_W) * 1000) / 1000));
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

  // Coalesce bursts of pixel events into one animation frame: each redraw
  // rewrites all 3.75M board bytes, so per-event draws make rapid painting lag.
  const scheduleDraw = useCallback(() => {
    if (drawRafRef.current) return;
    drawRafRef.current = requestAnimationFrame(() => {
      drawRafRef.current = 0;
      draw();
    });
  }, [draw]);

  const handleMessage = useCallback(ev => {
    if (typeof ev.data === 'string') return;
    const b = new Uint8Array(ev.data);
    let i = 0;
    let dirty = false;
    while (i < b.length) {
      const op = b[i];
      if (op === OP_EVENT && i + 7 <= b.length) {
        // x/y are packed into 3 bytes little-endian: value = (y << 12) | x.
        const packed = b[i + 1] | (b[i + 2] << 8) | (b[i + 3] << 16);
        const x = packed & 0x0fff;
        const y = (packed >>> 12) & 0x01ff;
        if (x < BOARD_W && y < BOARD_H) {
          const idx = (y * BOARD_W + x) * 3;
          boardRef.current[idx] = b[i + 4];
          boardRef.current[idx + 1] = b[i + 5];
          boardRef.current[idx + 2] = b[i + 6];
          // Stamp this pixel so an in-flight snapshot cannot roll it back.
          pixelGenRef.current[y * BOARD_W + x] = ++genRef.current;
          dirty = true;
        }
        i += 7;
      } else if (op === OP_RESULT && i + 3 <= b.length) {
        const id = b[i + 1];
        const cb = pendingRef.current.get(id);
        pendingRef.current.delete(id);
        if (cb && b[i + 2] !== ACK_OK) cb(b[i + 2]);
        i += 3;
      } else if (op === OP_PING) {
        if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(new Uint8Array([OP_PONG]));
        i += 1;
      } else break;
    }
    if (dirty) scheduleDraw();
  }, [scheduleDraw]);

  // Bind the paint token to this socket once (21 bytes) so every later paint
  // packet can omit the 16-byte token and 3-byte uid. Re-send after each
  // reconnect because the backend keeps auth state per connection.
  const sendAuth = useCallback(ws => {
    if (!ws || ws.readyState !== WebSocket.OPEN || !tokenRef.current) return;
    const uidNum = Number(uidRef.current) >>> 0;
    const frame = new Uint8Array(21);
    frame[0] = OP_AUTH;
    new DataView(frame.buffer).setUint32(1, uidNum, true);
    frame.set(uuidToBytes(tokenRef.current), 5);
    ws.send(frame);
  }, []);

  const loadBoard = useCallback(async () => {
    // Only the newest load may write to the board. Without this token, a slow
    // earlier fetch (e.g. triggered by a toast-driven reconnect) could finish
    // after a later one and roll freshly painted pixels back to old colors.
    const mySeq = ++loadSeqRef.current;
    // Any stroke echoed after this instant is newer than the PNG we are about
    // to request, so its pixel must survive the snapshot merge below.
    const cutoff = genRef.current;
    try {
      // The backend now returns a compressed PNG instead of 3.75 MB of raw
      // RGB24. Decode it through an offscreen canvas back into our RGB24
      // working buffer, which the live paint events still mutate directly.
      const res = await fetch('/paint-api/api/paintboard/getboard', { cache: 'no-store' });
      if (!res.ok) throw new Error(await res.text());
      const blob = await res.blob();
      const bmp = await createImageBitmap(blob);
      const scratch = document.createElement('canvas');
      scratch.width = BOARD_W;
      scratch.height = BOARD_H;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      sctx.drawImage(bmp, 0, 0, BOARD_W, BOARD_H);
      bmp.close?.();
      const rgba = sctx.getImageData(0, 0, BOARD_W, BOARD_H).data;
      // A newer load superseded this one while decoding; discard stale data.
      if (mySeq !== loadSeqRef.current) return;
      // Pixels echoed after the snapshot was requested carry a newer stamp and
      // are preserved; everything else takes the authoritative server colors.
      mergeSnapshot(boardRef.current, rgba, pixelGenRef.current, cutoff);
      draw();
    } catch (e) {
      if (mySeq !== loadSeqRef.current) return;
      toast('画板服务未启动：' + e.message, 'error');
    }
  }, [draw, toast]);

  // Exponential backoff for the paint socket, capped so recovery stays quick.
  // connectRef keeps the timer pointed at the latest connect closure.
  const scheduleReconnect = useCallback(() => {
    if (stoppedRef.current || reconnectTimerRef.current) return;
    const delay = Math.min(5000, 500 * 2 ** retriesRef.current++);
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      connectRef.current?.();
    }, delay);
  }, []);

  const connect = useCallback(() => {
    if (stoppedRef.current) return;
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try { ws = new WebSocket(`${proto}//${location.host}/paint-api/api/paintboard/ws`); }
    catch { scheduleReconnect(); return; }
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;
    setStatus('连接中…');
    ws.onopen = () => {
      retriesRef.current = 0;
      // Pixels painted while offline are not replayed over the socket, so a
      // reconnect reloads the board. The first load is done by the mount effect.
      if (hadConnectionRef.current) loadBoard();
      hadConnectionRef.current = true;
      sendAuth(ws);
      // A logged-in user requests the paint token on mount; show a pending
      // state while that request is in flight instead of a misleading read-only.
      setStatus(tokenRef.current ? '已连接（可绘画）' : (meRef.current ? '正在获取绘画权限…' : '已连接（只读）'));
    };
    ws.onclose = () => {
      // Ignore closures from sockets we replaced on purpose (token refresh,
      // unmount) so they never trigger a duplicate reconnect.
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      if (stoppedRef.current) { setStatus('已断开'); return; }
      setStatus('连接已断开，正在重连…');
      scheduleReconnect();
    };
    ws.onerror = () => { /* onclose handles reconnection; avoid a double retry. */ };
    ws.onmessage = handleMessage;
  }, [handleMessage, loadBoard, scheduleReconnect, sendAuth]);
  connectRef.current = connect;

  useEffect(() => {
    stoppedRef.current = false;
    retriesRef.current = 0;
    loadBoard();
    connect();
    // Background tabs throttle timers; retry as soon as the tab is visible or
    // the network returns rather than waiting out the backoff delay.
    const wake = () => {
      if (stoppedRef.current || document.visibilityState === 'hidden') return;
      if (!wsRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
        connectRef.current?.();
      }
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      stoppedRef.current = true;
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
      cancelAnimationFrame(drawRafRef.current);
      drawRafRef.current = 0;
      const ws = wsRef.current;
      wsRef.current = null;
      try { ws?.close(); } catch { /* ignore */ }
    };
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
      // The socket needs no restart: binding the token to an open connection
      // is enough, and avoids losing a paint sent immediately afterwards.
      if (wsRef.current?.readyState === WebSocket.OPEN) sendAuth(wsRef.current);
      else if (!wsRef.current) connect();
      setStatus('已连接（可绘画）');
      return tokenRef.current;
    } catch (e) {
      toast(e.message, 'error');
      setStatus('已连接（只读）');
      return null;
    }
  }, [me, connect, sendAuth, toast]);

  // A logged-in visitor gets the paint token up front instead of staying
  // read-only until the first click. Keyed on a boolean so background
  // refreshes (which replace `me`) never re-run it or reconnect the socket.
  const isLoggedIn = !!me;
  useEffect(() => {
    if (isLoggedIn) ensureToken();
  }, [isLoggedIn]); // eslint-disable-line react-hooks/exhaustive-deps

  function toBoardCoords(ev) {
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = BOARD_W / rect.width;
    const scaleY = BOARD_H / rect.height;
    return { x: Math.floor((ev.clientX - rect.left) * scaleX), y: Math.floor((ev.clientY - rect.top) * scaleY) };
  }

  async function handlePaint(ev) {
    if (panMode) return;
    // Pointer events unify mouse and touch: touch/pen report button 0, and
    // only a real mouse secondary button should be ignored.
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    ev.preventDefault();
    const tk = await ensureToken();
    if (!tk) return;
    const { x, y } = toBoardCoords(ev);
    if (x < 0 || y < 0 || x >= BOARD_W || y >= BOARD_H) return;
    // Request id is a single byte (0-255) and wraps around; the pending map
    // only holds in-flight paints, so reuse is safe with a 1s cooldown.
    const id = reqIdRef.current++ & 0xff;
    const packet = new Uint8Array(8);
    packet[0] = OP_PAINT;
    const packed = ((y << 12) | x) >>> 0;
    packet[1] = packed & 0xff; packet[2] = (packed >>> 8) & 0xff; packet[3] = (packed >>> 16) & 0xff;
    packet[4] = colorRgb[0]; packet[5] = colorRgb[1]; packet[6] = colorRgb[2];
    packet[7] = id;
    // The server broadcasts accepted pixels back to every client (including
    // this one), so leave the canvas untouched and only draw when the socket
    // echo arrives in handleMessage. Rejected paints are reported here.
    pendingRef.current.set(id, code => {
      if (code === ACK_COOLING) toast('冷却中，请稍后再画（每秒 1 次）', 'error');
      else toast('绘画失败（' + code.toString(16) + '）', 'error');
    });
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(packet);
    } else {
      pendingRef.current.delete(id);
      toast('连接尚未就绪，请稍后再试', 'error');
    }
  }

  function onWheel(ev) {
    ev.preventDefault();
    setZoom(z => Math.min(12, Math.max(0.08, z * (ev.deltaY > 0 ? 0.9 : 1.1))));
  }

  function onPointerDown(ev) {
    // Pan gesture: explicit pan mode (touch), middle mouse, or Shift+drag.
    // Taps on the canvas still paint via onPointerDown on the canvas itself.
    if (panMode || ev.button === 1 || ev.shiftKey) {
      setPan({ x: ev.clientX - offset.x, y: ev.clientY - offset.y });
      ev.preventDefault();
    }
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
    imageRendering: 'pixelated', cursor: pan ? 'grabbing' : (panMode ? 'grab' : 'crosshair'),
    border: '1px solid var(--border)', boxShadow: 'var(--shadow-hover)', background: 'var(--surface)', color: 'var(--text)',
  };

  return (
    <div className="paint-page">
      <Card title="❄ 冬日绘版" extra={
        <div className="row" style={{ gap: 8 }}>
          <span className="meta">状态：{status}</span>
          <button className="btn sm" onClick={() => { loadBoard(); }}>刷新</button>
          <button className="btn sm" onClick={() => { setZoom(fitZoom()); setOffset({ x: 0, y: 0 }); }}>适应长度</button>
          <button className="btn sm" onClick={() => setShowProtocol(true)}>协议文档</button>
          {me && <button className="btn sm" onClick={async () => {
            try { const k = await get('/paint/my-key'); setAccessKey(k.access_key); setShowKey(true); }
            catch (e) { toast(e.message, 'error'); }
          }}>我的 Access Key</button>}
          {(me?.perms?.paint || me?.level === 'super') && <Link className="btn sm" to="/admin?tab=paint">管理台</Link>}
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
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="meta">缩放</span>
            <button className="btn sm" onClick={() => setZoom(z => Math.max(0.08, +(z / 1.25).toFixed(3)))}>−</button>
            <span className="meta" style={{ minWidth: 42, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
            <button className="btn sm" onClick={() => setZoom(z => Math.min(12, +(z * 1.25).toFixed(3)))}>+</button>
            <button type="button" className={`btn sm${panMode ? ' primary' : ''}`} onClick={() => setPanMode(v => !v)}
              title="触屏设备：切换后拖拽画布平移，关闭后点击绘画">
              <i className={`fa-solid ${panMode ? 'fa-hand-pointer' : 'fa-hand'}`} aria-hidden="true" /> {panMode ? '平移中' : '平移模式'}
            </button>
          </div>
        </div>
        <div className="paint-hint meta">
          画布 2500 × 500 · 默认图案在正中且可被覆盖 · 点击像素即可绘画（需登录，每人一个 Access Key，冷却 1 秒）· 触屏请先点「平移模式」拖动画布，关闭后再点击绘画
          {hover && <span> · 坐标 ({hover.x}, {hover.y})</span>}
        </div>
      </Card>
      <div className="paint-viewport" ref={wrapRef}
        onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerLeave={onPointerUp}>
        <canvas ref={canvasRef} width={BOARD_W} height={BOARD_H} style={canvasStyle}
          onPointerDown={handlePaint} />
      </div>
      <Card title="使用的 API 接口" tight>
        <div className="paint-api-list">
          <div className="paint-api-item"><code>GET /api/paint/my-key</code><span className="meta">获取当前账号的 Access Key（需登录，每人一个）</span></div>
          <div className="paint-api-item"><code>GET /paint-api/api/paintboard/getboard</code><span className="meta">读取整块画布像素（PNG 无损压缩，支持 ETag / 304）</span></div>
          <div className="paint-api-item"><code>POST /paint-api/api/auth/gettoken</code><span className="meta">用 UID 与 Access Key 换取绘画 Token</span></div>
          <div className="paint-api-item"><code>WS /paint-api/api/paintboard/ws</code><span className="meta">实时绘画与像素推送（紧凑二进制协议，单包上限 128 KB = 131072 字节，超限以 1009 关闭；连接后先发认证帧，绘画冷却 1 秒）</span></div>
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
