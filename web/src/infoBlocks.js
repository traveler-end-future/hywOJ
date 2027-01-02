// 洛谷风格折叠框解析：::::info[标题]{open} ... ::::
// 支持多层嵌套（深度计数），不写 {open} 默认折叠；收尾允许 3 个及以上冒号。
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const INFO_OPEN_RE = /^:{4,}info\[([^\]]*)\](?:\{([A-Za-z,]*)\})?\s*$/i;
// 彩色折叠框容器：:::success[标题]{open} / :::warning[...] / :::error[...] ... :::
// （冒号数量 3 个及以上，标题可省略；不写 {open} 默认折叠）
const BOX_OPEN_RE = /^:{3,}(success|warning|error)(?:\[([^\]]*)\])?(?:\{([A-Za-z,]*)\})?\s*$/i;
const BOX_DEFAULT_TITLE = { success: '提示', warning: '注意', error: '错误' };
// 任意容器开头（depth 计数用）：info 折叠框或三类提示框
const CONTAINER_ANY_RE = /^:{3,}(?:info|success|warning|error)(?:\[[^\]]*\])?(?:\{[A-Za-z,]*\})?\s*$/i;
const CLOSE_RE = /^:{3,}\s*$/;
const CUTE_OPEN_RE = /^::cute-table(?:\{([^}]*)\})?\s*$/i;
const CUTE_CLOSE_RE = /^:{2,}\s*$/;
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

    // 可爱表格容器 ::cute-table{variant} ... ::
    const cute = CUTE_OPEN_RE.exec(trimmed);
    if (cute) {
      const variant = String(cute[1] || '').replace(/[^A-Za-z0-9_-]+/g, '');
      const start = i + 1;
      let j = start;
      let fence3 = '';
      for (; j < end; j++) {
        const t = lines[j].trim();
        const f3 = FENCE_RE.exec(lines[j]);
        if (f3) {
          if (!fence3) fence3 = f3[1];
          else if (t.startsWith(fence3)) fence3 = '';
          continue;
        }
        if (!fence3 && CUTE_CLOSE_RE.test(t)) break;
      }
      let bodyEnd;
      let next;
      if (j < end) {
        bodyEnd = j;
        next = j + 1;
      } else {
        // 忘了写收尾 :: 时只吞掉紧随其后的那张表格（含中间空行），不吞后文
        let k = start;
        while (k < end) {
          const cur = lines[k].trim();
          if (cur.startsWith('|')) { k++; continue; }
          if (cur === '') {
            let t = k + 1;
            while (t < end && lines[t].trim() === '') t++;
            if (t < end && lines[t].trim().startsWith('|')) { k = t; continue; }
          }
          break;
        }
        bodyEnd = k;
        next = k;
      }
      const cls = `cute-table${variant ? ` cute-${variant}` : ''}`;
      out.push(`<div class="${cls}">`, '');
      for (const l of transformLines(lines, start, bodyEnd)) out.push(l);
      out.push('', '</div>');
      i = next;
      continue;
    }

    // 彩色折叠框容器：:::success[Code]{open} ... :::
    const box = BOX_OPEN_RE.exec(trimmed);
    if (box) {
      const kind = box[1].toLowerCase();
      const label = (box[2] !== undefined && box[2].trim()) ? box[2] : BOX_DEFAULT_TITLE[kind];
      const boxOpen = /open/i.test(box[3] || '');
      const bodyStart2 = i + 1;
      let depth2 = 1;
      let j = bodyStart2;
      let fence2 = '';
      for (; j < end; j++) {
        const line2 = lines[j];
        const t2 = line2.trim();
        const f4 = FENCE_RE.exec(line2);
        if (f4) {
          if (!fence2) fence2 = f4[1];
          else if (t2.startsWith(fence2)) fence2 = '';
          continue;
        }
        if (fence2) continue;
        if (CONTAINER_ANY_RE.test(t2)) depth2++;
        else if (CLOSE_RE.test(t2)) {
          depth2--;
          if (depth2 === 0) break;
        }
      }
      const inner2 = transformLines(lines, bodyStart2, j);
      out.push(`<details class="lg-box lg-box-${kind}"${boxOpen ? ' open' : ''}>`);
      out.push(`<summary>${esc(label)}</summary>`);
      out.push('');
      for (const l of inner2) out.push(l);
      out.push('');
      out.push('</details>');
      i = j < end ? j + 1 : end;
      continue;
    }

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
        if (CONTAINER_ANY_RE.test(t)) depth++;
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
  if (!src.includes('::::') && !/:{3,}(?:info|success|warning|error)/im.test(src) && !/::cute-table/i.test(src)) return src;
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  return transformLines(lines, 0, lines.length).join('\n');
}
