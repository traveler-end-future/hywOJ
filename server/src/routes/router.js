import { ValueError, intOr } from '../util.js';
import { hasPerm } from '../auth.js';

export class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

export class Router {
  constructor() { this.routes = []; }

  add(method, pattern, handler) {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/:[A-Za-z_]\w*/g, m => { keys.push(m.slice(1)); return '([^/]+)'; }).replace(/\//g, '\\/') + '/?$');
    this.routes.push({ method, rx, keys, handler });
    return this;
  }
  get(p, h) { return this.add('GET', p, h); }
  post(p, h) { return this.add('POST', p, h); }
  put(p, h) { return this.add('PUT', p, h); }
  del(p, h) { return this.add('DELETE', p, h); }
  delete(p, h) { return this.del(p, h); }

  match(method, pathname) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.rx.exec(pathname);
      if (!m) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { handler: r.handler, params };
    }
    return null;
  }
}

export function ok(json, extra = {}) { return { json, ...extra }; }
export function fail(msg, status = 400) { throw new HttpError(status, msg); }

export function needLogin(ctx) {
  if (!ctx.user) fail('请先登录', 401);
  return ctx.user;
}

export function needPerm(ctx, perm) {
  const u = needLogin(ctx);
  if (!hasPerm(u, perm)) fail('没有权限执行此操作', 403);
  return u;
}

export function parseId(ctx, name = 'id') { return intOr(ctx.params[name], 0); }
