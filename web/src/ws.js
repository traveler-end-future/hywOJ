// One shared socket for the whole SPA. Reconnect with exponential backoff so a
// dropped connection does not leave private messages silent.
let socket = null;
let timer = null;
let retries = 0;
let stopped = true;
const listeners = new Set();
const readyListeners = new Set();

function connect() {
  if (stopped || socket) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  try { ws = new WebSocket(`${proto}//${location.host}/api/ws`); }
  catch { scheduleReconnect(); return; }
  socket = ws;
  ws.onopen = () => {
    retries = 0;
    // Fires on every successful connect, including auto-reconnects, so the app
    // can resync data that may have changed while the socket was down.
    for (const fn of [...readyListeners]) {
      try { fn(); } catch (err) { console.error('[ws] ready listener failed', err); }
    }
  };
  ws.onmessage = e => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    for (const fn of [...listeners]) {
      try { fn(msg); } catch (err) { console.error('[ws] listener failed', err); }
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    if (!stopped) scheduleReconnect();
  };
  ws.onerror = () => { /* onclose handles reconnection. */ };
}

function scheduleReconnect() {
  clearTimeout(timer);
  // Cap the backoff at 5s so a brief server restart recovers promptly.
  const delay = Math.min(5000, 500 * 2 ** retries++);
  timer = setTimeout(connect, delay);
}

if (typeof window !== 'undefined') {
  // Background tabs throttle timers; reconnect right away when the tab becomes
  // visible or the network comes back.
  const wake = () => {
    if (!stopped && document.visibilityState !== 'hidden' && !socket) {
      clearTimeout(timer);
      connect();
    }
  };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
}

export function startWebSocket() {
  if (!stopped && socket) return;
  stopped = false;
  clearTimeout(timer);
  connect();
}

export function stopWebSocket() {
  stopped = true;
  clearTimeout(timer);
  if (socket) {
    const ws = socket;
    socket = null;
    ws.close();
  }
}

export function onSocketMessage(fn) {
  listeners.add(fn);
  if (!stopped) connect();
  return () => listeners.delete(fn);
}

// Subscribe to socket establishment (first connect and every reconnect).
export function onSocketReady(fn) {
  readyListeners.add(fn);
  if (!stopped && socket?.readyState === WebSocket.OPEN) fn();
  return () => readyListeners.delete(fn);
}
