import test from 'node:test';
import assert from 'node:assert/strict';
import { transformInfoBlocks } from '../../web/src/infoBlocks.js';

test('折叠框默认折叠，{open} 默认展开', () => {
  const closed = transformInfoBlocks('::::info[说明]\n内容\n::::');
  assert.match(closed, /<details class="lg-info">/);
  assert.match(closed, /<summary>说明<\/summary>/);
  assert.match(closed, /\n内容\n/);
  assert.match(closed, /<\/details>/);
  const open = transformInfoBlocks('::::info[提示]{open}\n内容\n::::');
  assert.match(open, /<details class="lg-info" open>/);
});

test('折叠框支持嵌套与多冒号收尾', () => {
  const out = transformInfoBlocks('::::info[外层]\n::::info[内层]{open}\ninside\n::::\nafter\n::::');
  assert.equal((out.match(/<details class="lg-info"/g) || []).length, 2);
  assert.equal((out.match(/<\/details>/g) || []).length, 2);
  assert.match(out, /<summary>内层<\/summary>/);
  assert.match(out, /inside/);
  assert.match(out, /after/);
  const longClose = transformInfoBlocks('::::info[标题]\n内容\n:::::');
  assert.match(longClose, /<\/details>/);
});

test('代码块内不解析折叠框，落单收尾标记被忽略', () => {
  const src = '```md\n::::info[示例]\n内容\n::::\n```\n\n::::\n正文';
  const out = transformInfoBlocks(src);
  assert.equal(out.includes('<details'), false);
  assert.equal(out.includes('::::info[示例]'), true);
  assert.equal(out.endsWith('正文'), true);
  const outside = out.split('```').slice(2).join('```');
  assert.equal(outside.includes('::::'), false);
});

test('cute-table 容器包裹表格并支持样式后缀与省略收尾', () => {
  const src = '::cute-table{tuack}\n| a | b |\n| --- | --- |\n| 1 | 2 |\n::\n后文';
  const out = transformInfoBlocks(src);
  assert.match(out, /<div class="cute-table cute-tuack">/);
  assert.match(out, /\| a \| b \|/);
  assert.match(out, /后文/);
  assert.equal((out.match(/<\/div>/g) || []).length, 1);
  const noClose = transformInfoBlocks('::cute-table\n| c | d |\n| --- | --- |\n| 3 | 4 |\n\n正文段落');
  assert.match(noClose, /<div class="cute-table">/);
  assert.match(noClose, /\| 3 \| 4 \|/);
  assert.match(noClose, /正文段落/);
  assert.equal((noClose.match(/<\/div>/g) || []).length, 1);
  // 代码块里的 ::cute-table 不解析
  const inCode = transformInfoBlocks('```md\n::cute-table\n| x | y |\n::\n```');
  assert.equal(inCode.includes('<div class="cute-table"'), false);
});
