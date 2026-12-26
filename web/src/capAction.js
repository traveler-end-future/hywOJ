// 敏感操作的点击 Cap 状态。后端通行证是 HttpOnly Cookie，前端只记录到期时间，
// 用来决定 403 CAP_ACTION_REQUIRED 时是否要弹窗让用户点一下验证。
let opener = null;
let verifiedUntil = 0;

export const CAP_ACTION_CODE = 'CAP_ACTION_REQUIRED';
// 发布内容（帖子/回复/工单/专栏/题单等）每次都要重新点击验证，后端返回一次性通行证。
export const CAP_PUBLISH_CODE = 'CAP_PUBLISH_REQUIRED';

export function setCapOpener(fn) {
  opener = typeof fn === 'function' ? fn : null;
}

export function isCapActionVerified() {
  return Date.now() < verifiedUntil;
}

export function markCapActionVerified(seconds) {
  verifiedUntil = Date.now() + (Number(seconds) || 600) * 1000;
}

export function clearCapAction() {
  verifiedUntil = 0;
}

// 需要验证时唤起全局弹窗；用户点完 Cap 后 resolve(true)，取消则 resolve(false)。
export async function ensureCapAction() {
  if (isCapActionVerified()) return true;
  if (!opener) return false;
  try {
    const res = await opener('action');
    return !!(res && res.ok);
  } catch {
    return false;
  }
}

// 发布内容前的点击验证：不复用缓存，每次都弹窗；成功后返回一次性 ticket。
export async function ensureCapPublish() {
  if (!opener) return null;
  try {
    const res = await opener('publish');
    return (res && res.ticket) || null;
  } catch {
    return null;
  }
}

let scriptPromise = null;
export function loadCapWidget() {
  if (window.customElements?.get('cap-widget')) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/static/cap/widget.js';
    s.onload = () => resolve();
    s.onerror = () => { scriptPromise = null; reject(new Error('Cap 组件加载失败')); };
    document.head.appendChild(s);
  });
  return scriptPromise;
}
