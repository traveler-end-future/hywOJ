import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card } from '../components/Common.jsx';
import { post } from '../api.js';
import { useApp } from '../context.jsx';

const BOARD_W = 2500;
const BOARD_H = 500;
const OP_PAINT = 0xfe;
const OP_EVENT = 0xfa;
const OP_RESULT = 0xff;
const OP_PING = 0xfc;
const OP_PONG = 0xfb;
const ACK_OK = 0xef;
const ACK_INVALID = 0xed;

const PALETTE = [
  '#ffffff', '#000000', '#ff0000', '#ff7f00', '#ffff00', '#00ff00', '#00ffff', '#0000ff',
  '#7f00ff', '#ff00ff', '#ffb6c1', '#a0522d', '#8b4513', '#808080', '#c0c0c0', '#1e90ff',
  '#32cd32', '#ffd700', '#ff69b4', '#00ced1', '#9932cc', '#ff4500', '#2f6fe8', '#7cfc00',
];

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

// Embedded in the admin panel's paintboard tab: cooldown-free painting over the
// paintboard WebSocket plus batch Access Key lookup.
export default function PaintAdminTools({ enabled }) {
  const { toast } = useApp();
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const wsRef = useRef(null);
  const boardRef = useRef(new Uint8Array(BOARD_W * BOARD_H * 3));
  const imageDataRef = useRef(null);
  const reconnectRef = useRef(null);
  const stoppedRef = useRef(false);
  const hadConnRef = useRef(false);
  const reqIdRef = useRef(1);
  const lastErrAtRef = useRef(0);
  const drawRafRef = useRef(0);
  const paintQueueRef = useRef([]);
  const flushRafRef = useRef(0);
  const retriesRef = useRef(0);
  const connectRef = useRef(null);
  const lastPixRef = useRef(null);

  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [color, setColor] = useState('#ff0000');
  const [hover, setHover] = useState(null);
  const [pan, setPan] = useState(null);
  const [panMode, setPanMode] = useState(false);
  const [conn, setConn] = useState('未连接');
  const [uidText, setUidText] = useState('');
  const [batch, setBatch] = useState([]);
  const [busy, setBusy] = useState(false);
  const [imgFile, setImgFile] = useState(null);
  const [imgMeta, setImgMeta] = useState(null);
  const [imgPreview, setImgPreview] = useState('');
  const [imgScale, setImgScale] = useState('100');
  const [imgX, setImgX] = useState('');
  const [imgY, setImgY] = useState('');
  const [imgImporting, setImgImporting] = useState(false);
  const [imgProgress, setImgProgress] = useState('');
  const [imgShowPreview, setImgShowPreview] = useState(true);
  const imgAbortRef = useRef(false);
  const imgInputRef = useRef(null);
  const previewElRef = useRef(null);
  const overlayRef = useRef({ placement: null });

  const colorRgb = useMemo(() => hexToRgb(color), [color]);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const imgTarget = useMemo(() => {
    if (!imgMeta) return null;
    // 不限制 400%：允许放大更大比例（如小图放大），最终仍受画板尺寸约束（超出自动等比缩小）。
    const scale = Math.max(1, Math.min(1000000, parseFloat(imgScale) || 100)) / 100;
    let width = Math.max(1, Math.round(imgMeta.width * scale));
    let height = Math.max(1, Math.round(imgMeta.height * scale));
    const fit = Math.min(1, BOARD_W / width, BOARD_H / height);
    width = Math.max(1, Math.floor(width * fit));
    height = Math.max(1, Math.floor(height * fit));
    const rawX = imgX === '' ? NaN : Number(imgX);
    const rawY = imgY === '' ? NaN : Number(imgY);
    let x = Number.isFinite(rawX) ? Math.round(rawX) : Math.floor((BOARD_W - width) / 2);
    let y = Number.isFinite(rawY) ? Math.round(rawY) : Math.floor((BOARD_H - height) / 2);
    x = Math.max(0, Math.min(BOARD_W - width, x));
    y = Math.max(0, Math.min(BOARD_H - height, y));
    return { width, height, shrunk: fit < 1, x, y };
  }, [imgMeta, imgScale, imgX, imgY]);

  useEffect(() => () => { if (imgPreview) URL.revokeObjectURL(imgPreview); }, [imgPreview]);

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
    // 选中本地图片后，在画布上按目标位置叠加半透明预览和虚线框（不写入 boardRef）。
    const placement = overlayRef.current.placement;
    const pv = previewElRef.current;
    if (placement && pv && pv.complete !== false && pv.naturalWidth) {
      const { x, y, width, height } = placement;
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(pv, x, y, width, height);
      ctx.globalAlpha = 1;
      ctx.lineWidth = Math.max(2, Math.round(Math.max(width, height) / 120));
      ctx.strokeStyle = '#2f6fe8';
      ctx.setLineDash([16, 10]);
      ctx.strokeRect(x + 1, y + 1, Math.max(1, width - 2), Math.max(1, height - 2));
      ctx.restore();
    }
  }, []);

  // Re-rendering the whole 2500x500 canvas costs several milliseconds per
  // frame, so coalesce bursts of pixel events into one animation frame.
  const scheduleDraw = useCallback(() => {
    if (drawRafRef.current) return;
    drawRafRef.current = requestAnimationFrame(() => {
      drawRafRef.current = 0;
      draw();
    });
  }, [draw]);

  // 预加载选中的本地图片用于画布叠加预览；清除或更换图片时释放旧元素。
  useEffect(() => {
    if (!imgPreview) { previewElRef.current = null; scheduleDraw(); return; }
    const el = new Image();
    el.onload = () => { previewElRef.current = el; scheduleDraw(); };
    el.onerror = () => { previewElRef.current = null; };
    el.src = imgPreview;
    return () => { el.onload = null; el.onerror = null; };
  }, [imgPreview, scheduleDraw]);

  useEffect(() => {
    overlayRef.current.placement = (imgShowPreview && !imgImporting && imgTarget) ? imgTarget : null;
    scheduleDraw();
  }, [imgShowPreview, imgImporting, imgTarget, imgPreview, scheduleDraw]);

  const loadBoard = useCallback(async () => {
    try {
      const res = await fetch('/paint-api/api/paintboard/getboard', { cache: 'no-store' });
      if (!res.ok) throw new Error(await res.text());
      const bmp = await createImageBitmap(await res.blob());
      const scratch = document.createElement('canvas');
      scratch.width = BOARD_W; scratch.height = BOARD_H;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      sctx.drawImage(bmp, 0, 0, BOARD_W, BOARD_H);
      bmp.close?.();
      const rgba = sctx.getImageData(0, 0, BOARD_W, BOARD_H).data;
      const dst = boardRef.current;
      for (let i = 0, j = 0; i < dst.length; i += 3, j += 4) {
        dst[i] = rgba[j]; dst[i + 1] = rgba[j + 1]; dst[i + 2] = rgba[j + 2];
      }
      draw();
    } catch (e) {
      toast('读取画板失败：' + e.message, 'error');
    }
  }, [draw, toast]);

  const handleMessage = useCallback(ev => {
    if (typeof ev.data === 'string') return;
    const b = new Uint8Array(ev.data);
    let i = 0;
    let dirty = false;
    while (i < b.length) {
      const op = b[i];
      if (op === OP_EVENT && i + 7 <= b.length) {
        const packed = b[i + 1] | (b[i + 2] << 8) | (b[i + 3] << 16);
        const x = packed & 0x0fff, y = (packed >>> 12) & 0x01ff;
        if (x < BOARD_W && y < BOARD_H) {
          const idx = (y * BOARD_W + x) * 3;
          boardRef.current[idx] = b[i + 4];
          boardRef.current[idx + 1] = b[i + 5];
          boardRef.current[idx + 2] = b[i + 6];
          dirty = true;
        }
        i += 7;
      } else if (op === OP_RESULT && i + 3 <= b.length) {
        const status = b[i + 2];
        if (status !== ACK_OK) {
          const now = Date.now();
          if (now - lastErrAtRef.current > 1500) {
            lastErrAtRef.current = now;
            toast(status === ACK_INVALID
              ? '无绘版管理权限或登录已失效，请刷新页面后重试'
              : `绘制失败（${status.toString(16)}）`, 'error');
          }
        }
        i += 3;
      } else if (op === OP_PING) {
        if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(new Uint8Array([OP_PONG]));
        i += 1;
      } else break;
    }
    if (dirty) scheduleDraw();
  }, [scheduleDraw, toast]);

  const connect = useCallback(() => {
    if (stoppedRef.current) return;
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try { ws = new WebSocket(`${proto}//${location.host}/paint-api/api/paintboard/ws`); }
    catch { return; }
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;
    setConn('连接中…');
    ws.onopen = () => {
      retriesRef.current = 0;
      setConn('已连接（可绘制 · 实时同步）');
      if (hadConnRef.current) loadBoard();
      hadConnRef.current = true;
    };
    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      if (stoppedRef.current) { setConn('已断开'); return; }
      setConn('连接已断开，正在重连…');
      clearTimeout(reconnectRef.current);
      const delay = Math.min(5000, 500 * 2 ** retriesRef.current++);
      reconnectRef.current = setTimeout(() => connectRef.current?.(), delay);
    };
    ws.onerror = () => {};
    ws.onmessage = handleMessage;
  }, [handleMessage, loadBoard]);
  connectRef.current = connect;

  const fitZoom = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return 1;
    return Math.min(12, Math.max(0.08, Math.round(((wrap.clientWidth - 48) / BOARD_W) * 1000) / 1000));
  }, []);

  // Load the board and subscribe to events only while the board is enabled.
  useEffect(() => {
    if (!enabled) {
      setConn('未启用');
      return;
    }
    stoppedRef.current = false;
    retriesRef.current = 0;
    loadBoard();
    connect();
    // Background tabs throttle timers; retry as soon as the tab is visible or
    // the network comes back instead of waiting for the backoff timer.
    const wake = () => {
      if (stoppedRef.current || document.visibilityState === 'hidden') return;
      if (!wsRef.current) {
        clearTimeout(reconnectRef.current);
        connectRef.current?.();
      }
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      stoppedRef.current = true;
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      clearTimeout(reconnectRef.current);
      cancelAnimationFrame(drawRafRef.current);
      drawRafRef.current = 0;
      cancelAnimationFrame(flushRafRef.current);
      flushRafRef.current = 0;
      paintQueueRef.current = [];
      imgAbortRef.current = true;
      const ws = wsRef.current;
      wsRef.current = null;
      try { ws?.close(); } catch { /* ignore */ }
    };
  }, [enabled, loadBoard, connect]);

  useEffect(() => { setZoom(fitZoom()); }, [fitZoom]);

  function toBoardCoords(ev) {
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = BOARD_W / rect.width, scaleY = BOARD_H / rect.height;
    return { x: Math.floor((ev.clientX - rect.left) * scaleX), y: Math.floor((ev.clientY - rect.top) * scaleY) };
  }

  // Coalesce queued 0xFE paint frames into one WebSocket message per animation
  // frame. The server recognizes the admin session cookie at upgrade time, so
  // these need no token and bypass the 1-second cooldown; the broadcast 0xFA
  // echo updates the canvas.
  function flushPaints() {
    flushRafRef.current = 0;
    const pixels = paintQueueRef.current;
    paintQueueRef.current = [];
    if (!pixels.length) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) { toast('连接尚未就绪，请稍后再试', 'error'); return; }
    const buf = new Uint8Array(pixels.length * 8);
    for (let i = 0; i < pixels.length; i++) {
      const [x, y, r, g, b] = pixels[i];
      const packed = ((y << 12) | x) >>> 0;
      const o = i * 8;
      buf[o] = OP_PAINT;
      buf[o + 1] = packed & 0xff;
      buf[o + 2] = (packed >>> 8) & 0xff;
      buf[o + 3] = (packed >>> 16) & 0xff;
      buf[o + 4] = r; buf[o + 5] = g; buf[o + 6] = b;
      buf[o + 7] = reqIdRef.current++ & 0xff;
    }
    try { ws.send(buf); } catch { toast('发送失败，请检查连接', 'error'); }
  }

  function paintPixels(pixels) {
    if (!enabledRef.current) { toast('请先启用画板', 'error'); return; }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) { toast('连接尚未就绪，请稍后再试', 'error'); return; }
    paintQueueRef.current.push(...pixels);
    if (!flushRafRef.current) flushRafRef.current = requestAnimationFrame(flushPaints);
  }

  function onCanvasDown(ev) {
    if (imgImporting) return;
    if (panMode) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    ev.preventDefault();
    const p = toBoardCoords(ev);
    if (p.x < 0 || p.y < 0 || p.x >= BOARD_W || p.y >= BOARD_H) return;
    canvasRef.current.setPointerCapture?.(ev.pointerId);
    setPan({ x: p.x, y: p.y });
    lastPixRef.current = p;
    paintPixels([[p.x, p.y, ...colorRgb]]);
  }

  function onCanvasMove(ev) {
    const p = toBoardCoords(ev);
    setHover(p.x >= 0 && p.y >= 0 && p.x < BOARD_W && p.y < BOARD_H ? p : null);
    if (imgImporting || !pan || panMode) return;
    // Only paint when crossing into a new pixel. Keep the last painted pixel
    // in a ref so dragging does not trigger a React render per pixel.
    if (lastPixRef.current && p.x === lastPixRef.current.x && p.y === lastPixRef.current.y) return;
    if (p.x < 0 || p.y < 0 || p.x >= BOARD_W || p.y >= BOARD_H) return;
    lastPixRef.current = p;
    paintPixels([[p.x, p.y, ...colorRgb]]);
  }

  function onCanvasUp() { setPan(null); lastPixRef.current = null; }

  function onViewportDown(ev) {
    if (panMode && ev.target === wrapRef.current) {
      ev.preventDefault();
      setPan({ px: ev.clientX, py: ev.clientY, ox: offset.x, oy: offset.y, viewport: true });
    }
  }
  function onViewportMove(ev) {
    if (!pan?.viewport) return;
    setOffset({ x: pan.ox + (ev.clientX - pan.px), y: pan.oy + (ev.clientY - pan.py) });
  }

  function clearPickedImage() {
    setImgFile(null); setImgMeta(null); setImgPreview('');
    setImgProgress('');
    if (imgInputRef.current) imgInputRef.current.value = '';
  }

  async function onPickImage(e) {
    const f = e.target.files?.[0] || null;
    if (imgImporting) { e.target.value = ''; return; }
    setImgProgress('');
    if (!f) { clearPickedImage(); return; }
    if (!/^image\//.test(f.type) && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)) {
      toast('请选择 PNG / JPEG / WebP / GIF / BMP 图片文件', 'error');
      e.target.value = '';
      return;
    }
    if (f.size > 20 * 1024 * 1024) {
      toast('图片过大（最多 20MB）', 'error');
      e.target.value = '';
      return;
    }
    const url = URL.createObjectURL(f);
    try {
      const im = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片无法解码'));
        el.src = url;
      });
      if (!im.naturalWidth || !im.naturalHeight) throw new Error('图片尺寸无效');
      if (im.naturalWidth > 12000 || im.naturalHeight > 12000) throw new Error('图片尺寸过大（每边最多 12000 像素）');
      setImgFile(f);
      setImgMeta({ name: f.name, width: im.naturalWidth, height: im.naturalHeight });
      setImgPreview(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      setImgFile(null); setImgMeta(null); setImgPreview('');
      e.target.value = '';
      toast('读取图片失败：' + err.message, 'error');
    }
  }

  async function decodeLocalImage(file, tw, th) {
    const off = document.createElement('canvas');
    off.width = tw; off.height = th;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    let bitmap = null;
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'high' });
        ctx.drawImage(bitmap, 0, 0, tw, th);
      } catch { bitmap = null; }
    }
    if (bitmap) { bitmap.close?.(); return ctx.getImageData(0, 0, tw, th).data; }
    const url = URL.createObjectURL(file);
    try {
      const el = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('图片解码失败'));
        img.src = url;
      });
      ctx.drawImage(el, 0, 0, tw, th);
    } finally {
      URL.revokeObjectURL(url);
    }
    return ctx.getImageData(0, 0, tw, th).data;
  }

  function waitWsDrain(ws) {
    return new Promise(resolve => {
      const check = () => {
        if (imgAbortRef.current || wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return resolve();
        if (ws.bufferedAmount <= 512 * 1024) return resolve();
        setTimeout(check, 20);
      };
      check();
    });
  }

  async function importLocalImage() {
    if (!imgFile || !imgMeta || !imgTarget) { toast('请先选择本地图片', 'error'); return; }
    if (!enabledRef.current) { toast('请先启用画板', 'error'); return; }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) { toast('连接尚未就绪，请稍后再试', 'error'); return; }
    const { width: tw, height: th, x: ox, y: oy } = imgTarget;
    const total = tw * th;
    const CHUNK = 2000; // 2000 × 8B = 16KB，远低于服务端 128KB 单帧上限
    let buf = new Uint8Array(CHUNK * 8);
    let bufPixels = 0;
    let changed = 0;
    let processed = 0;
    imgAbortRef.current = false;
    setImgImporting(true);
    setImgProgress(`正在解码图片：${tw}×${th}…`);
    try {
      const rgba = await decodeLocalImage(imgFile, tw, th);
      if (imgAbortRef.current) throw new Error('已取消');
      const board = boardRef.current;
      const flushChunk = async () => {
        if (!bufPixels) return;
        if (imgAbortRef.current || wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) throw new Error('连接已断开或已取消');
        const payload = buf.subarray(0, bufPixels * 8);
        buf = new Uint8Array(CHUNK * 8);
        const count = bufPixels;
        bufPixels = 0;
        try { ws.send(payload); } catch { throw new Error('发送失败，请检查连接'); }
        changed += count;
        setImgProgress(`正在绘制：已处理 ${processed}/${total} 像素，已发送 ${changed} 像素（${Math.floor(100 * processed / Math.max(1, total))}%）`);
        await waitWsDrain(ws);
        await new Promise(r => setTimeout(r, 0));
      };
      for (let y = 0; y < th; y++) {
        if (imgAbortRef.current || wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) throw new Error('连接已断开或已取消');
        const by = oy + y;
        for (let x = 0; x < tw; x++) {
          const bx = ox + x;
          const si = (y * tw + x) * 4;
          processed++;
          const a = rgba[si + 3];
          if (!a) continue;
          let r = rgba[si], g = rgba[si + 1], b = rgba[si + 2];
          const di = (by * BOARD_W + bx) * 3;
          if (a !== 255) {
            const inv = 255 - a;
            r = Math.round((r * a + board[di] * inv) / 255);
            g = Math.round((g * a + board[di + 1] * inv) / 255);
            b = Math.round((b * a + board[di + 2] * inv) / 255);
          }
          if (board[di] === r && board[di + 1] === g && board[di + 2] === b) continue;
          const o = bufPixels * 8;
          const packed = ((by << 12) | bx) >>> 0;
          buf[o] = OP_PAINT;
          buf[o + 1] = packed & 0xff;
          buf[o + 2] = (packed >>> 8) & 0xff;
          buf[o + 3] = (packed >>> 16) & 0xff;
          buf[o + 4] = r; buf[o + 5] = g; buf[o + 6] = b;
          buf[o + 7] = reqIdRef.current++ & 0xff;
          bufPixels++;
          if (bufPixels >= CHUNK) await flushChunk();
        }
      }
      await flushChunk();
      if (changed) {
        setImgProgress(`完成：位置 (${ox}, ${oy})，尺寸 ${tw}×${th}，共绘制 ${changed} 像素`);
        toast(`已绘制到画板（${tw}×${th}）`, 'success');
      } else {
        setImgProgress(`完成：目标区域已与图片一致（${tw}×${th}，无需绘制）`);
        toast('目标区域已与图片一致', 'success');
      }
    } catch (e) {
      if (imgAbortRef.current) {
        setImgProgress(`已停止导入：已发送 ${changed} 像素`);
        toast('已停止导入', 'success');
      } else {
        setImgProgress('绘制失败：' + (e?.message || '未知错误'));
        toast('绘制失败：' + (e?.message || '未知错误'), 'error');
      }
    } finally {
      setImgImporting(false);
    }
  }

  async function doBatch() {
    const uids = uidText.split(/[\s,，、]+/).map(s => s.trim()).filter(Boolean);
    if (!uids.length) { toast('请输入 UID', 'error'); return; }
    setBusy(true);
    try {
      const r = await post('/admin/paint/keys/batch', { uids: uids.slice(0, 200) });
      setBatch(r.items || []);
    } catch (e) {
      toast(e.message, 'error');
    } finally { setBusy(false); }
  }

  async function copyAll() {
    const lines = batch.filter(x => x.access_key).map(x => `${x.uid} ${x.access_key}`);
    if (!lines.length) { toast('没有可复制的 Access Key', 'error'); return; }
    try { await navigator.clipboard.writeText(lines.join('\n')); toast(`已复制 ${lines.length} 条`); }
    catch { toast('复制失败', 'error'); }
  }

  const canvasStyle = {
    width: BOARD_W * zoom, height: BOARD_H * zoom,
    transform: `translate(${offset.x}px, ${offset.y}px)`,
    imageRendering: 'pixelated', cursor: 'crosshair',
    touchAction: 'none', display: 'block',
  };

  return (
    <>
      <Card title="无冷却绘制" extra={<span className="meta">绘版管理权限 · WebSocket 直绘，免 Token 无冷却 · WS：{conn}</span>}>
        <div className="paint-toolbar">
          <div className="row wrap" style={{ gap: 6 }}>
            {PALETTE.map(c => <button key={c} title={c} onClick={() => setColor(c)}
              aria-label={'颜色 ' + c}
              style={{ width: 22, height: 22, padding: 0, border: color === c ? '2px solid var(--primary)' : '1px solid var(--border)', borderRadius: 4, background: c }} />)}
          </div>
          <div className="row" style={{ gap: 8, marginLeft: 'auto' }}>
            <span className="meta">缩放</span>
            <button className="btn sm" onClick={() => setZoom(z => Math.max(0.08, +(z / 1.25).toFixed(3)))}>−</button>
            <span className="meta" style={{ minWidth: 42, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
            <button className="btn sm" onClick={() => setZoom(z => Math.min(12, +(z * 1.25).toFixed(3)))}>+</button>
            <button className="btn sm" onClick={() => { setZoom(fitZoom()); setOffset({ x: 0, y: 0 }); }}>适应长度</button>
            <button type="button" className={`btn sm${panMode ? ' primary' : ''}`} onClick={() => setPanMode(v => !v)}>
              <i className={`fa-solid ${panMode ? 'fa-hand-pointer' : 'fa-hand'}`} aria-hidden="true" /> {panMode ? '平移中' : '平移模式'}
            </button>
          </div>
        </div>
        <div className="paint-hint meta">
          点击或拖动画布绘画（经 WebSocket 发送绘画帧，免冷却、免 Token，写入后由服务端广播回显）· 平移模式下拖拽移动画布
          {hover && <span> · 坐标 ({hover.x}, {hover.y})</span>}
        </div>
      </Card>

      <div className="paint-viewport" ref={wrapRef}
        onWheel={e => { e.preventDefault(); setZoom(z => Math.min(12, Math.max(0.08, z * (e.deltaY > 0 ? 0.9 : 1.1)))); }}
        onPointerDown={onViewportDown} onPointerMove={onViewportMove} onPointerUp={() => setPan(null)} onPointerLeave={() => setPan(null)}>
        <canvas ref={canvasRef} width={BOARD_W} height={BOARD_H} style={canvasStyle}
          onPointerDown={onCanvasDown} onPointerMove={onCanvasMove}
          onPointerUp={onCanvasUp} onPointerLeave={onCanvasUp} />
      </div>

      <Card title="导入本地图片" extra={<span className="meta">浏览器本地读取 · 经绘版 WebSocket 管理连接逐块绘制</span>}>
        <div className="meta" style={{ marginBottom: 10 }}>
          选择本地图片（PNG / JPEG / WebP / GIF / BMP，最多 20MB、每边最多 12000 像素），按缩放比例绘制到画板；超出画板时自动等比例缩小。
          透明像素不绘制，半透明像素按当前画板颜色混合。位置留空则居中，填写左上角 X / Y 可指定位置；绘制期间请保持管理连接在线。
        </div>
        <div className="row wrap" style={{ gap: 10, alignItems: 'flex-end' }}>
          <label className="field" style={{ margin: 0 }}>
            <span>本地图片</span>
            <input ref={imgInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
              disabled={imgImporting} onChange={onPickImage} />
          </label>
          <label className="field" style={{ margin: 0, width: 130 }}>
            <span>缩放（%）</span>
            <input className="input" type="number" min="1" step="10" value={imgScale}
              disabled={imgImporting} onChange={e => setImgScale(e.target.value)} />
          </label>
          <label className="field" style={{ margin: 0, width: 120 }}>
            <span>左上角 X</span>
            <input className="input" type="number" value={imgX} placeholder="居中"
              disabled={imgImporting} onChange={e => setImgX(e.target.value)} />
          </label>
          <label className="field" style={{ margin: 0, width: 120 }}>
            <span>左上角 Y</span>
            <input className="input" type="number" value={imgY} placeholder="居中"
              disabled={imgImporting} onChange={e => setImgY(e.target.value)} />
          </label>
          <label className="row" style={{ gap: 6, alignItems: 'center', margin: 0 }}>
            <input type="checkbox" checked={imgShowPreview} disabled={imgImporting}
              onChange={e => setImgShowPreview(e.target.checked)} />
            <span className="meta">在画板上叠加预览</span>
          </label>
          <button className="btn primary" disabled={!imgFile || !imgMeta || !imgTarget || imgImporting}
            onClick={importLocalImage}>{imgImporting ? '绘制中…' : '绘制到画板'}</button>
          {imgImporting
            ? <button className="btn danger" onClick={() => { imgAbortRef.current = true; }}>停止</button>
            : (imgFile && <>
              <button className="btn ghost" onClick={() => { setImgScale('100'); setImgX(''); setImgY(''); }}>重置参数</button>
              <button className="btn ghost" onClick={clearPickedImage}>清除图片</button>
            </>)}
        </div>
        {imgMeta && imgTarget && <div className="row wrap" style={{ gap: 12, marginTop: 10, alignItems: 'center' }}>
          {imgPreview && <div className="img-preview-box">
            <img src={imgPreview} alt="本地图片预览" />
          </div>}
          <div className="meta">
            {imgMeta.name} · 原图 {imgMeta.width}×{imgMeta.height} → 目标 {imgTarget.width}×{imgTarget.height}
            {imgTarget.shrunk ? '（已按画板大小自动缩小）' : ''} · 位置 ({imgTarget.x}, {imgTarget.y})
            {imgTarget.width * imgTarget.height > 200000 ? ' · 像素较多，发送需要一些时间' : ''}
            {imgShowPreview && !imgImporting ? ' · 画板上已叠加半透明预览，确认后再点「绘制到画板」' : ''}
          </div>
        </div>}
        {imgProgress && <div className="meta" style={{ marginTop: 8 }}>{imgProgress}</div>}
      </Card>

      <Card title="批量获取 Access Key" extra={<button className="btn sm" onClick={copyAll}>复制全部</button>}>
        <div className="meta" style={{ marginBottom: 10 }}>
          输入 UID（空格、逗号或换行分隔，最多 200 个）。已有有效 Key 会直接复用；旧格式 Key 已自动作废并换发 UUID。
        </div>
        <textarea className="input" rows={3} style={{ width: '100%', marginBottom: 10 }}
          placeholder="例如：1 2 3, 100, 200" value={uidText} onChange={e => setUidText(e.target.value)} />
        <button className="btn primary" disabled={busy} onClick={doBatch}>批量获取</button>
        {batch.length > 0 && <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="tbl">
            <thead><tr><th>UID</th><th>Access Key</th><th>结果</th><th>操作</th></tr></thead>
            <tbody>{batch.map((x, i) => <tr key={i}>
              <td className="num">{x.uid}</td>
              <td><code>{x.access_key || '—'}</code></td>
              <td className="meta">{x.error ? x.error : (x.created ? '新签发' : '复用已有')}</td>
              <td>{x.access_key && <button className="btn sm" onClick={async () => {
                try { await navigator.clipboard.writeText(x.access_key); toast('已复制'); } catch { toast('复制失败', 'error'); }
              }}>复制</button>}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </Card>
    </>
  );
}
