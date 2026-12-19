import test from 'node:test';
import assert from 'node:assert/strict';
import { naturalCompare, parseCaseFiles } from '../src/routes/upload.js';

const entry = (entryName, text, isDirectory = false) => ({
  entryName, isDirectory, data: Buffer.from(text),
});

test('自然排序：数字段按数值，2 排在 10 前面', () => {
  const names = ['10.in', '2.in', '1.in', 'abc.in', 'a2.in', 'a10.in'];
  assert.deepEqual(names.sort(naturalCompare), ['1.in', '2.in', '10.in', 'a2.in', 'a10.in', 'abc.in']);
});

test('同名配对输入与输出，输出支持 .out 和 .ans', () => {
  const pairs = parseCaseFiles([
    entry('foo.in', 'FOO_IN'),
    entry('foo.ans', 'FOO_ANS'),
    entry('bar.in', 'BAR_IN'),
    entry('bar.out', 'BAR_OUT'),
    entry('readme.txt', 'IGNORED'),
  ]);
  assert.deepEqual(pairs.map(p => p.name), ['bar', 'foo']);
  assert.equal(pairs[0].input.toString(), 'BAR_IN');
  assert.equal(pairs[0].output.toString(), 'BAR_OUT');
  assert.equal(pairs[0].hasOutput, true);
  assert.equal(pairs[1].input.toString(), 'FOO_IN');
  assert.equal(pairs[1].output.toString(), 'FOO_ANS');
  assert.equal(pairs[1].hasOutput, true);
});

test('同名同时有 .out 与 .ans 时以 .out 为准', () => {
  const pairs = parseCaseFiles([
    entry('x.in', 'IN'), entry('x.ans', 'ANS'), entry('x.out', 'OUT'),
  ]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].output.toString(), 'OUT');
});

test('缺失输出时留空；忽略目录层级与大小写扩展名', () => {
  const pairs = parseCaseFiles([
    entry('data/sub/one.IN', 'ONE', false),
    entry('data/sub/nope.out', 'NOPE', false),
    { entryName: 'data/sub/', isDirectory: true, data: Buffer.alloc(0) },
  ]);
  assert.deepEqual(pairs.map(p => p.name), ['one']);
  assert.equal(pairs[0].input.toString(), 'ONE');
  assert.equal(pairs[0].output.length, 0);
  assert.equal(pairs[0].hasOutput, false);
});

test('旧的数字命名同样按数值顺序导入', () => {
  const pairs = parseCaseFiles([
    entry('10.in', '10'), entry('10.out', '10o'),
    entry('2.in', '2'), entry('2.ans', '2o'),
    entry('1.in', '1'), entry('1.out', '1o'),
  ]);
  assert.deepEqual(pairs.map(p => p.name), ['1', '2', '10']);
  assert.deepEqual(pairs.map(p => p.output.toString()), ['1o', '2o', '10o']);
});
