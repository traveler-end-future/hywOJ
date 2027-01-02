import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// 打开站点时自动弹出的「2026 → 2027」新年动画。
// 不依赖登录态：直接挂在 main.jsx 里，首屏即可出现；点击「开启 2027」、
// 关闭按钮、遮罩或按 Esc 都能跳过，约 11 秒后也会自动淡出。
const FROM_YEAR = 2026;
const TO_YEAR = 2027;
const FLIP_DELAY_MS = 1250;
const AUTO_CLOSE_MS = 11000;
const CLOSE_FADE_MS = 420;
// 每个浏览器只弹一次：首次展示即写入，之后打开/刷新站点都不再出现。
const SEEN_KEY = 'hywoj_newyear_2027_seen';

function hasSeen() {
  try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; }
}
function markSeen() {
  try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* 隐私模式等存储不可用时忽略 */ }
}

// 固定种子的星点，避免每次渲染位置变化。
const STARS = Array.from({ length: 56 }, (_, i) => {
  const frac = (n) => n - Math.floor(n);
  const a = frac(Math.sin((i + 1) * 12.9898) * 43758.5453);
  const b = frac(Math.sin((i + 7) * 78.233) * 12543.123);
  const c = frac(Math.sin((i + 13) * 39.346) * 3371.13);
  return {
    left: `${(a * 100).toFixed(2)}%`,
    top: `${(b * 82).toFixed(2)}%`,
    size: 1 + Math.round(c * 2),
    delay: `${(c * 3.2).toFixed(2)}s`,
    duration: `${(1.8 + a * 2.4).toFixed(2)}s`,
  };
});

const PALETTES = [
  ['#ffd166', '#ff9f1c', '#fff3c4', '#ff6b6b'],
  ['#7ae7ff', '#4cc9f0', '#b8f2ff', '#ffffff'],
  ['#ff8ad8', '#f15bb5', '#ffc6f0', '#fee440'],
  ['#b8f28b', '#80ed99', '#e9ffdb', '#ffd166'],
  ['#c4b5fd', '#a78bfa', '#e9d5ff', '#7ae7ff'],
];

// 全屏 Canvas 烟花：只画在弹层内部，随弹层卸载/关闭一起回收。
function startFireworks(canvas, isOpen) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  let width = 0;
  let height = 0;
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize);

  const particles = [];
  let raf = 0;
  let last = performance.now();
  let elapsed = 0;
  let nextBurst = 0;

  const burst = (x, y, count, power, palette) => {
    if (particles.length > 1100) return;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = power * (0.18 + Math.pow(Math.random(), 0.7) * 0.82);
      particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0,
        maxLife: 46 + Math.random() * 52,
        size: 1.3 + Math.random() * 2.1,
        color: palette[Math.floor(Math.random() * palette.length)],
        gravity: 0.045,
        drag: 0.972 + Math.random() * 0.012,
        phase: Math.random() * Math.PI * 2,
      });
    }
  };

  const randomBurst = () => {
    const palette = PALETTES[Math.floor(Math.random() * PALETTES.length)];
    burst(
      width * (0.12 + Math.random() * 0.76),
      height * (0.12 + Math.random() * 0.42),
      44 + Math.random() * 30,
      4.2 + Math.random() * 2.2,
      palette,
    );
  };

  // 开场三连发，正好在数字翻面时炸开。
  burst(width * 0.5, height * 0.36, 110, 7.2, PALETTES[0]);
  burst(width * 0.22, height * 0.3, 70, 5.6, PALETTES[1]);
  burst(width * 0.78, height * 0.3, 70, 5.6, PALETTES[2]);
  nextBurst = 420;

  const frame = (now) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(now - last, 50);
    last = now;
    if (dt <= 0) return;
    const f = dt / 16.667;
    elapsed += dt;

    // 用 destination-out 擦除旧帧，留下拖尾又不遮住底下的星光与渐变。
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0,0,0,${Math.min(0.28, 0.2 * f)})`;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';

    if (isOpen() && elapsed >= nextBurst) {
      randomBurst();
      nextBurst = elapsed + 380 + Math.random() * 320;
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += f;
      if (p.life >= p.maxLife) { particles.splice(i, 1); continue; }
      const drag = Math.pow(p.drag, f);
      p.vx *= drag;
      p.vy = p.vy * drag + p.gravity * f;
      p.x += p.vx * f;
      p.y += p.vy * f;

      const k = p.life / p.maxLife;
      const alpha = Math.max(0, (1 - k) * (0.65 + 0.35 * Math.sin(p.life * 0.55 + p.phase)));
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.size * (1 - k * 0.5);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.x - p.vx * 1.4, p.y - p.vy * 1.4);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };
  raf = requestAnimationFrame(frame);

  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
  };
}

export default function NewYearPopup() {
  const [visible, setVisible] = useState(() => !hasSeen());
  const [flipped, setFlipped] = useState(false);
  const [closing, setClosing] = useState(false);
  const canvasRef = useRef(null);
  const reducedRef = useRef(false);
  const closingRef = useRef(false);
  const flipTimer = useRef(null);
  const autoTimer = useRef(null);
  const closeTimer = useRef(null);
  // 弹层打开时暂存的 body 滚动样式；关闭/滚轮跳过时立刻恢复，不等淡出结束。
  const lockedOverflowRef = useRef(null);

  const releaseScrollLock = useCallback(() => {
    if (lockedOverflowRef.current === null) return;
    document.body.style.overflow = lockedOverflowRef.current;
    lockedOverflowRef.current = null;
  }, []);

  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    clearTimeout(flipTimer.current);
    clearTimeout(autoTimer.current);
    // 先解除页面滚动锁定：点击跳过或在弹层上滚动时，页面立刻可以继续滚动。
    releaseScrollLock();
    setFlipped(true);
    setClosing(true);
    closeTimer.current = setTimeout(() => setVisible(false), CLOSE_FADE_MS);
  }, [releaseScrollLock]);

  useEffect(() => {
    if (!visible) return undefined;
    markSeen();
    const mq = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    reducedRef.current = !!mq?.matches;
    if (reducedRef.current) setFlipped(true);
    else flipTimer.current = setTimeout(() => setFlipped(true), FLIP_DELAY_MS);
    autoTimer.current = setTimeout(close, AUTO_CLOSE_MS);

    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    if (lockedOverflowRef.current === null) {
      lockedOverflowRef.current = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    return () => {
      clearTimeout(flipTimer.current);
      clearTimeout(autoTimer.current);
      clearTimeout(closeTimer.current);
      window.removeEventListener('keydown', onKey);
      releaseScrollLock();
    };
  }, [close, visible, releaseScrollLock]);

  // 翻面后点燃烟花；关闭时停止继续发射，让已有粒子自然消散到卸载。
  useEffect(() => {
    if (!flipped || reducedRef.current) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    return startFireworks(canvas, () => !closingRef.current);
  }, [flipped]);

  if (!visible || typeof document === 'undefined') return null;

  const stateClass = `${flipped ? ' is-flipped' : ''}${closing ? ' is-closing' : ''}`;

  return createPortal(
    <div
      className={`ny-overlay${stateClass}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${FROM_YEAR} 到 ${TO_YEAR} 新年快乐动画`}
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}
      onWheel={(e) => { if (e.deltaX !== 0 || e.deltaY !== 0) close(); }}
      onTouchMove={close}
    >
      <div className="ny-stars" aria-hidden="true">
        {STARS.map((s, i) => (
          <span
            key={i}
            className="ny-star"
            style={{
              left: s.left,
              top: s.top,
              width: s.size,
              height: s.size,
              animationDelay: s.delay,
              animationDuration: s.duration,
            }}
          />
        ))}
      </div>
      <canvas ref={canvasRef} className="ny-fireworks" aria-hidden="true" />
      <button type="button" className="ny-close" onClick={close} aria-label="关闭新年动画">
        <i className="fa-solid fa-xmark" aria-hidden="true" />
      </button>

      <div className="ny-stage">
        <div className="ny-kicker">HAPPY NEW YEAR · {TO_YEAR}</div>
        <div className="ny-year-wrap" role="img" aria-label={`${FROM_YEAR} 变为 ${TO_YEAR}`}>
          <span className="ny-ring" aria-hidden="true" />
          <span className="ny-year ny-year-from" aria-hidden="true">{FROM_YEAR}</span>
          <span className="ny-year ny-year-to" aria-hidden="true">{TO_YEAR}</span>
        </div>
        <h2 className="ny-title">新年快乐</h2>
        <p className="ny-sub">{FROM_YEAR} 已成序章，{TO_YEAR} 万事可期 · 愿新的一年 AC 不断，所愿皆成真</p>
        <button type="button" className="ny-btn" onClick={close}>
          开启 {TO_YEAR}
          <i className="fa-solid fa-arrow-right" aria-hidden="true" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
