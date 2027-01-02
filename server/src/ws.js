import { WebSocketServer, WebSocket } from 'ws';
import { currentUser, setNotifySink } from './auth.js';
import { db } from './db.js';

const HEARTBEAT_MS = 30000;

// The hub keeps one WebSocket server per process and indexes sockets by uid so
// a push never has to scan unrelated connections. Authentication is injectable
// to keep the unit tests independent of the real session database.
// A fresh socket (first connect or auto-reconnect) immediately receives a
// snapshot so the client never has to wait for the next event to learn its
// unread counts; anything missed while offline is reflected at once.
export function defaultSnapshot(uid) {
  const n = Number(uid) || 0;
  if (!n) return { unread_messages: 0, unread_notifications: 0 };
  const unreadMessages = db.prepare('SELECT COUNT(*) n FROM private_messages WHERE receiver_uid=? AND is_read=0').get(n).n
    + (() => {
      // 维护群未读（表尚未创建时忽略，例如极旧的测试库）。
      try {
        return db.prepare(`SELECT COUNT(*) n FROM maint_group_messages g
          JOIN maint_group_members m ON m.uid=? WHERE g.id > COALESCE(m.last_read_id,0) AND g.sender_uid <> ?`).get(n, n).n;
      } catch { return 0; }
    })();
  const unreadNotifications = db.prepare("SELECT COUNT(*) n FROM notifications WHERE uid=? AND is_read=0 AND kind<>'message'").get(n).n;
  return { unread_messages: unreadMessages, unread_notifications: unreadNotifications };
}

export function createWebSocketHub(authenticate = currentUser, snapshot = defaultSnapshot) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const connections = new Map();
  let heartbeat = null;

  function forget(ws, uid) {
    const set = connections.get(uid);
    if (!set) return;
    set.delete(ws);
    if (!set.size) connections.delete(uid);
  }

  wss.on('connection', (ws, req, user) => {
    const uid = Number(user.uid);
    if (!connections.has(uid)) connections.set(uid, new Set());
    connections.get(uid).add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', data => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
      } catch { /* Ignore malformed client frames. */ }
    });
    ws.on('close', () => forget(ws, uid));
    ws.on('error', () => {});
    ws.send(JSON.stringify({ type: 'ready', uid }));
    // Push the current state right away so a reconnected client resyncs
    // without waiting for a new message/notification to arrive.
    try {
      ws.send(JSON.stringify({ type: 'sync', data: snapshot(uid) || {} }));
    } catch {
      // A snapshot failure must never break the socket; events still flow.
    }
  });

  function reject(socket, status) {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  function handleUpgrade(req, socket, head) {
    // A cross-site page could send our HttpOnly cookie along with a WebSocket
    // handshake, so the Origin check mirrors the one used for POST requests.
    const origin = String(req.headers.origin || '');
    if (origin) {
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      try {
        if (new URL(origin).host.toLowerCase() !== host.toLowerCase()) return reject(socket, '403 Forbidden');
      } catch { return reject(socket, '403 Forbidden'); }
    }
    let user = null;
    try { user = authenticate(req); } catch { user = null; }
    if (!user || !Number(user.uid)) return reject(socket, '401 Unauthorized');
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, user));
  }

  function pushToUser(uid, type, data) {
    const set = connections.get(Number(uid));
    if (!set || !set.size) return 0;
    const payload = JSON.stringify({ type, data });
    let sent = 0;
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) { ws.send(payload); sent++; }
    }
    return sent;
  }

  function start() {
    if (heartbeat) return;
    heartbeat = setInterval(() => {
      for (const ws of wss.clients) {
        if (!ws.isAlive) { ws.terminate(); continue; }
        ws.isAlive = false;
        ws.ping();
      }
    }, HEARTBEAT_MS);
    heartbeat.unref();
  }

  function close() {
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
    for (const ws of wss.clients) ws.close(1001, 'server shutdown');
    connections.clear();
  }

  return { handleUpgrade, pushToUser, start, close, connections };
}

export const wsHub = createWebSocketHub();

// Bridge auth.notify() to the socket hub so every notification kind reaches
// the recipient live, not just private messages. Injecting the sink here keeps
// auth.js free of a circular dependency on ws.js.
setNotifySink((uid, type, data) => wsHub.pushToUser(uid, type, data));
