// 洛谷同款 Markdown 表格单元格合并：
//   单元格内容为 ^ 时与上方单元格合并（rowspan）；
//   单元格内容为 < 时与左侧单元格合并（colspan）。
// 单元格需至少提供 { text } 字段；返回与输入行一一对应的锚点二维表，
// 每行只包含需要输出的单元格（被合并的占位单元格不出现）。
export function mergeTableRows(headerCells, bodyRows) {
  const allRows = [Array.isArray(headerCells) ? headerCells : [], ...(Array.isArray(bodyRows) ? bodyRows : []).map(r => Array.isArray(r) ? r : [])];
  const colCount = allRows.reduce((max, row) => Math.max(max, row.length), 0);
  const grid = allRows.map(() => Array(colCount).fill(null));
  const out = allRows.map(() => []);

  for (let r = 0; r < allRows.length; r++) {
    const row = allRows[r];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c] || {};
      const mark = String(cell.text ?? '').trim();
      let target = null;
      if (mark === '^' && r > 0) target = grid[r - 1][c];
      // '<' 只合并到同一行左侧的锚点；左侧若是上方跨行合并到当前行的锚点，无法横向扩展（会破坏上方行），按普通单元格处理。
      else if (mark === '<' && c > 0) {
        const left = grid[r][c - 1];
        if (left && left.row === r) target = left;
      }
      if (target) {
        if (mark === '^') {
          if (!target.rows.has(r)) { target.rows.add(r); target.rowspan = target.rows.size; }
        } else if (!target.cols.has(c)) {
          target.cols.add(c); target.colspan = target.cols.size;
        }
        grid[r][c] = target;
        continue;
      }
      const anchor = {
        cell,
        row: r,
        col: c,
        tag: r === 0 ? 'th' : 'td',
        align: cell.align || null,
        rowspan: 1,
        colspan: 1,
        rows: new Set([r]),
        cols: new Set([c]),
      };
      grid[r][c] = anchor;
      out[r].push(anchor);
    }
  }
  return out;
}
