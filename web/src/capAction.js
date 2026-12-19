// 敏感操作的点击 Cap 状态。后端通行证是 HttpOnly Cookie，前端只记录到期时间，
// 用来决定 403 CAP_ACTION_REQUIRED 时是否要弹窗让用户点一下验证。
let opener = null;
let verifiedUntil = 0;

export const CAP_ACTION_CODE = 'CAP_ACTION_REQUIRED';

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
    return !!(await opener());
  } catch {
    return false;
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
