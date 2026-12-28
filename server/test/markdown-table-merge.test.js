import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeTableRows } from '../../web/src/tableMerge.js';

// 洛谷同款表格单元格合并：^ 向上合并（rowspan），< 向左合并（colspan）。
const cells = (...texts) => texts.map(text => ({ text, tokens: [], align: null }));
const plain = rows => rows.map(row => row.map(a => ({ tag: a.tag, text: a.cell.text, rowspan: a.rowspan, colspan: a.colspan })));

test('普通表格没有任何合并时保持原样', () => {
  const rows = plain(mergeTableRows(cells('A', 'B'), [cells('1', '2'), cells('3', '4')]));
  assert.deepEqual(rows, [
    [{ tag: 'th', text: 'A', rowspan: 1, colspan: 1 }, { tag: 'th', text: 'B', rowspan: 1, colspan: 1 }],
    [{ tag: 'td', text: '1', rowspan: 1, colspan: 1 }, { tag: 'td', text: '2', rowspan: 1, colspan: 1 }],
    [{ tag: 'td', text: '3', rowspan: 1, colspan: 1 }, { tag: 'td', text: '4', rowspan: 1, colspan: 1 }],
  ]);
});

test('^ 向上合并为 rowspan，连续多行合并累加', () => {
  const rows = plain(mergeTableRows(cells('A', 'B'), [cells('1', 'x'), cells('^', 'y'), cells('^', 'z')]));
  assert.equal(rows[0].length, 2);
  assert.deepEqual(rows[1], [
    { tag: 'td', text: '1', rowspan: 3, colspan: 1 },
    { tag: 'td', text: 'x', rowspan: 1, colspan: 1 },
  ]);
  assert.deepEqual(rows[2], [{ tag: 'td', text: 'y', rowspan: 1, colspan: 1 }]);
  assert.deepEqual(rows[3], [{ tag: 'td', text: 'z', rowspan: 1, colspan: 1 }]);
});

test('< 向左合并为 colspan，连续多列合并累加', () => {
  const rows = plain(mergeTableRows(cells('A', 'B', 'C'), [cells('1', '<', '<'), cells('2', '3', '4')]));
  assert.deepEqual(rows[1], [{ tag: 'td', text: '1', rowspan: 1, colspan: 3 }]);
  assert.deepEqual(rows[2].map(x => x.text), ['2', '3', '4']);
});

test('横向与纵向合并组合，且跨列/跨行重复引用不重复累加', () => {
  // 第 1 行：1 横跨两列；第 2 行两格都是 ^，都合并到同一个锚点，rowspan 只算 2 行。
  const rows = plain(mergeTableRows(cells('A', 'B'), [cells('1', '<'), cells('^', '^')]));
  assert.deepEqual(rows[1], [{ tag: 'td', text: '1', rowspan: 2, colspan: 2 }]);
  assert.deepEqual(rows[2], []);

  // 先横向合并再纵向合并：第一行的 1 横跨两列且跨两行。
  const combo = plain(mergeTableRows(cells('A', 'B', 'C'), [cells('1', '<', '3'), cells('^', '^', '^')]));
  assert.deepEqual(combo[1].map(x => [x.text, x.rowspan, x.colspan]), [['1', 2, 2], ['3', 2, 1]]);
  assert.deepEqual(combo[2], []);

  // 混合：^ 之后同一行写 <，左侧是上方跨行合并来的锚点，< 无法横向合并，按普通单元格保留。
  const mix = plain(mergeTableRows(cells('A', 'B', 'C'), [cells('1', '2', '3'), cells('^', '<', '^')]));
  assert.deepEqual(mix[1].map(x => [x.text, x.rowspan, x.colspan]), [['1', 2, 1], ['2', 1, 1], ['3', 2, 1]]);
  assert.deepEqual(mix[2], [{ tag: 'td', text: '<', rowspan: 1, colspan: 1 }]);
});

test('表头可以横向合并；首行 ^ / 首列 < 无合并目标时原样保留；带空格或转义的符号不合并', () => {
  const head = plain(mergeTableRows(cells('A', '<', 'C'), [cells('1', '2', '3')]));
  assert.deepEqual(head[0], [
    { tag: 'th', text: 'A', rowspan: 1, colspan: 2 },
    { tag: 'th', text: 'C', rowspan: 1, colspan: 1 },
  ]);

  const edge = plain(mergeTableRows(cells('^', 'B', 'C'), [cells('<', '^', '\\^'), cells('x', 'y', 'z')]));
  // 首行 ^ 无上方单元格：保留为普通表头单元格
  assert.equal(edge[0][0].text, '^');
  assert.equal(edge[0][0].colspan, 1);
  // 表体 ^ 合并到表头 B（rowspan=2）
  assert.equal(edge[0][1].text, 'B');
  assert.equal(edge[0][1].rowspan, 2);
  // 首列 < 无左侧单元格：保留为普通单元格
  assert.equal(edge[1][0].text, '<');
  assert.equal(edge[1][0].colspan, 1);
  // 转义的 \^ 不触发合并
  assert.equal(edge[1].some(x => x.text === '\\^'), true);
  // 带空格的 < 会被 trim 后识别为合并
  const spaced = plain(mergeTableRows(cells('A', 'B', 'C'), [cells('1', '2', '3'), cells('4', ' < ', '6')]));
  assert.deepEqual(spaced[2], [
    { tag: 'td', text: '4', rowspan: 1, colspan: 2 },
    { tag: 'td', text: '6', rowspan: 1, colspan: 1 },
  ]);
});
