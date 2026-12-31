import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseProblemTags, selectVisibleProblemTags, tagKindByColor,
} from '../../web/src/tagUtils.js';

const COLORS = {
  '镇海': '#6a1b9a',
  '各省省选': '#6A1B9A',
  'Special Judge': '#fdd835',
  '交互题': '#FDD835',
  '字符串': '#43a047',
  '动态规划 DP': '#8e24aa',
  '搜索': '#00acc1',
};
const colorOf = name => COLORS[name];

test('按颜色分类标签：来源 #6A1B9A、特殊 #FDD835、其余算法', () => {
  assert.equal(tagKindByColor('#6a1b9a'), 'source');
  assert.equal(tagKindByColor('#6A1B9A'), 'source');
  assert.equal(tagKindByColor('#fdd835'), 'special');
  assert.equal(tagKindByColor('#FDD835'), 'special');
  assert.equal(tagKindByColor('#43a047'), 'algorithm');
  assert.equal(tagKindByColor(''), 'algorithm');
});

test('标签统一排序为 算法 → 来源 → 特殊，同类保持原顺序', () => {
  const tags = 'Special Judge, 镇海, 搜索, 字符串, 交互题, 动态规划 DP, 各省省选';
  const ordered = parseProblemTags(tags, colorOf).map(t => t.name);
  assert.deepEqual(ordered, [
    '搜索', '字符串', '动态规划 DP',
    '镇海', '各省省选',
    'Special Judge', '交互题',
  ]);
});

test('题库页：默认只显示来源与特殊；展示算法时隐藏来源，特殊始终显示', () => {
  const tags = 'Special Judge, 镇海, 搜索, 字符串, 动态规划 DP';
  const off = selectVisibleProblemTags(tags, colorOf, { showAlgorithm: false, hideSourceForAlgorithm: true });
  assert.deepEqual(off.map(t => t.name), ['镇海', 'Special Judge']);
  const on = selectVisibleProblemTags(tags, colorOf, { showAlgorithm: true, hideSourceForAlgorithm: true });
  assert.deepEqual(on.map(t => t.name), ['搜索', '字符串', '动态规划 DP', 'Special Judge']);
});

test('题目页：展示算法时不隐藏来源，特殊始终显示', () => {
  const tags = 'Special Judge, 镇海, 搜索, 字符串, 交互题';
  const off = selectVisibleProblemTags(tags, colorOf, { showAlgorithm: false, hideSourceForAlgorithm: false });
  assert.deepEqual(off.map(t => t.name), ['镇海', 'Special Judge', '交互题']);
  const on = selectVisibleProblemTags(tags, colorOf, { showAlgorithm: true, hideSourceForAlgorithm: false });
  assert.deepEqual(on.map(t => t.name), ['搜索', '字符串', '镇海', 'Special Judge', '交互题']);
});
