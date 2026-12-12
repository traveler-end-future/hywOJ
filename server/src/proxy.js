import http from 'node:http';

export const PAINT_PORT = parseInt(process.env.HYWOJ_PAINT_PORT || '8775', 10);

function upstream(pathname, search) {
  return { host: '127.0.0.1', port: PAINT_PORT, path: pathname + (search || '') };
}

export function proxyPaintRequest(req, res, url) {
  const target = upstream(url.pathname.replace(/^\/paint-api/, ''), url.search);
  const headers = { ...req.headers };
  delete headers.host;
  headers['x-forwarded-host'] = req.headers.host || '';
  const options = { hostname: target.host, port: target.port, path: target.path, method: req.method, headers };
  const proxyReq = http.request(options, proxyRes => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '冬日绘版服务未启动' }));
  });
  req.pipe(proxyReq);
}

export function proxyPaintUpgrade(req, socket, head, pathname, search) {
  const target = upstream(pathname.replace(/^\/paint-api/, ''), search);
  const headers = { ...req.headers };
  delete headers.host;
  const proxyReq = http.request({
    hostname: target.host, port: target.port, path: target.path, method: 'GET', headers,
  });
  proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\n');
    for (const [k, v] of Object.entries(proxyRes.headers)) {
      if (Array.isArray(v)) socket.write(`${k}: ${v.join(', ')}\r\n`);
      else if (v !== undefined) socket.write(`${k}: ${v}\r\n`);
    }
    socket.write('\r\n');
    if (proxyHead.length) socket.write(proxyHead);
    proxySocket.pipe(socket);
    socket.pipe(proxySocket);
    if (head.length) proxySocket.write(head);
  });
  proxyReq.on('error', () => {
    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    socket.destroy();
  });
  proxyReq.end();
}
