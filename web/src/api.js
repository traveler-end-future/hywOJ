const TOKEN_KEY = 'hywoj_token';

export async function api(path, options = {}) {
  const { method = 'GET', body, headers = {}, raw = false, signal } = options;
  const h = { ...headers };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    payload = body;
    h['Content-Type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`/api${path}`, {
    method, headers: h, body: payload, credentials: 'same-origin', signal,
  });
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  if (raw || !ct.includes('application/json')) {
    if (!res.ok) throw new Error(await res.text());
    return res;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

export const get = (p, o) => api(p, { ...o, method: 'GET' });
export const post = (p, b, o) => api(p, { ...o, method: 'POST', body: b });
export const put = (p, b, o) => api(p, { ...o, method: 'PUT', body: b });
export const del = (p, o) => api(p, { ...o, method: 'DELETE' });

export function download(url) {
  const a = document.createElement('a');
  a.href = url;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
