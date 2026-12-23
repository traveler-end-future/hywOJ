import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCaseRangeText } from '../../web/src/caseRanges.js';

// 测试数据页「测试点编号范围」输入解析。

test('解析单个编号、闭区间与混合表达式', () => {
  assert.deepEqual(parseCaseRangeText('1'), [1]);
  assert.deepEqual(parseCaseRangeText('1-10'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(parseCaseRangeText('1-3, 5, 8-9'), [1, 2, 3, 5, 8, 9]);
  assert.deepEqual(parseCaseRangeText(' 3 , 1-2 '), [1, 2, 3]);
});

test('兼容中文标点、空白与多种范围连接符', () => {
  assert.deepEqual(parseCaseRangeText('1，2、3；4'), [1, 2, 3, 4]);
  assert.deepEqual(parseCaseRangeText('1~3 5'), [1, 2, 3, 5]);
  assert.deepEqual(parseCaseRangeText('1—2,4–5,6－6'), [1, 2, 4, 5, 6]);
});

test('去重并升序输出', () => {
  assert.deepEqual(parseCaseRangeText('3,2,1,2-4,1-2'), [1, 2, 3, 4]);
});

test('空输入返回空数组', () => {
  assert.deepEqual(parseCaseRangeText(''), []);
  assert.deepEqual(parseCaseRangeText('   '), []);
  assert.deepEqual(parseCaseRangeText(null), []);
});

test('非法输入抛出带说明的错误', () => {
  assert.throws(() => parseCaseRangeText('abc'), /无法识别的编号范围/);
  assert.throws(() => parseCaseRangeText('1-'), /无法识别的编号范围/);
  assert.throws(() => parseCaseRangeText('-5'), /无法识别的编号范围/);
  assert.throws(() => parseCaseRangeText('5-1'), /起点大于终点/);
  assert.throws(() => parseCaseRangeText('0'), /从 1 开始/);
  assert.throws(() => parseCaseRangeText('1, 0-2'), /从 1 开始/);
  assert.throws(() => parseCaseRangeText('1-2001'), /单次最多选择 2000 个测试点/);
  assert.throws(() => parseCaseRangeText('1-1500, 1600-2100'), /单次最多选择 2000 个测试点/);
  assert.doesNotThrow(() => parseCaseRangeText('1-2000'));
  assert.throws(() => parseCaseRangeText('1-501', { limit: 500, unit: '提交' }), /单次最多选择 500 个提交/);
  assert.throws(() => parseCaseRangeText('1-99999999999999999999999'), /过大|最多/);
});
