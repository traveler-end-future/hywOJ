// 统一的时间显示格式化工具。
// 后端返回的时间形如 "YYYY-MM-DD HH:mm:ss"（本地时间，无时区），
// 页面上统一把年份压缩成两位，避免四位年份过长：如 "27-01-01 12:34"。
// 仅影响显示，接口与表单提交值保持原样。

const pad2 = n => String(n).padStart(2, '0');

// 把可能的输入解析成本地 Date；失败返回 null。
export function parseTime(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const s = String(value == null ? '' : value).trim();
  if (!s) return null;
  // "YYYY-MM-DD HH:mm:ss" 直接按本地时间解析（避免 Safari 对空格分隔解析失败）。
  // 带最后一段时区标记（Z / ±hh:mm）的 ISO 串交给 Date 处理。
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (m) {
    const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtFromDate(d, { seconds = true, withYear = true } = {}) {
  if (!d) return '';
  const date = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const ss = seconds ? `:${pad2(d.getSeconds())}` : '';
  if (!withYear) return `${date} ${hm}${ss}`;
  return `${pad2(d.getFullYear() % 100)}-${date} ${hm}${ss}`;
}

// 完整时间：YY-MM-DD HH:mm:ss（或 HH:mm）。无法解析时原样返回。
export function fmtTime(value) {
  if (value == null || value === '') return '';
  const d = parseTime(value);
  if (!d) return String(value);
  return fmtFromDate(d);
}

// 只显示到分钟：YY-MM-DD HH:mm。
export function fmtMinute(value) {
  if (value == null || value === '') return '';
  const d = parseTime(value);
  if (!d) return String(value);
  return fmtFromDate(d, { seconds: false });
}

// 短时间：本年显示 "MM-DD HH:mm"，非本年显示两位年份 "YY-MM-DD HH:mm"。
// now 可传入以固定参照时间（默认当前时间），用于首页卡片与比赛时间。
export function fmtShort(value, { now = new Date() } = {}) {
  if (value == null || value === '') return '';
  const d = parseTime(value);
  if (!d) return String(value);
  const sameYear = d.getFullYear() === now.getFullYear();
  return fmtFromDate(d, { seconds: false, withYear: !sameYear });
}

// 兼容旧命名：ISO 时间（快照文件 mtime 等）转本地可读的两位年份格式。
export function fmtDateTime(iso) {
  return fmtTime(iso);
}
