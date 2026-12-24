// 洛谷风格折叠框解析：::::info[标题]{open} ... ::::
// 支持多层嵌套（深度计数），不写 {open} 默认折叠；收尾允许 3 个及以上冒号。
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const INFO_OPEN_RE = /^:{4,}info\[([^\]]*)\](?:\{([A-Za-z,]*)\})?\s*$/i;
const INFO_ANY_RE = /^:{4,}info\[[^\]]*\](?:\{[A-Za-z,]*\})?\s*$/i;
const CLOSE_RE = /^:{3,}\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;

function transformLines(lines, start, end) {
  const out = [];
  let i = start;
  let inFence = false;
  let fenceChar = '';
  while (i < end) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const fence = FENCE_RE.exec(raw);
    if (fence) {
      if (!inFence) { inFence = true; fenceChar = fence[1]; }
      else if (trimmed.startsWith(fenceChar)) { inFence = false; fenceChar = ''; }
      out.push(raw);
      i++;
      continue;
    }
    if (inFence) { out.push(raw); i++; continue; }

    const m = INFO_OPEN_RE.exec(trimmed);
    if (m) {
      const title = m[1];
      const open = /open/i.test(m[2] || '');
      const bodyStart = i + 1;
      let depth = 1;
      let j = bodyStart;
      let fence2 = '';
      for (; j < end; j++) {
        const line = lines[j];
        const t = line.trim();
        const f2 = FENCE_RE.exec(line);
        if (f2) {
          if (!fence2) fence2 = f2[1];
          else if (t.startsWith(fence2)) fence2 = '';
          continue;
        }
        if (fence2) continue;
        if (INFO_ANY_RE.test(t)) depth++;
        else if (CLOSE_RE.test(t)) {
          depth--;
          if (depth === 0) break;
        }
      }
      const inner = transformLines(lines, bodyStart, j);
      out.push(`<details class="lg-info"${open ? ' open' : ''}>`);
      out.push(`<summary>${esc(title)}</summary>`);
      out.push('');
      for (const l of inner) out.push(l);
      out.push('');
      out.push('</details>');
      i = j < end ? j + 1 : end;
      continue;
    }
    if (CLOSE_RE.test(trimmed)) { i++; continue; }
    out.push(raw);
    i++;
  }
  return out;
}

export function transformInfoBlocks(md) {
  const src = String(md ?? '');
  if (!src.includes('::::')) return src;
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  return transformLines(lines, 0, lines.length).join('\n');
}
