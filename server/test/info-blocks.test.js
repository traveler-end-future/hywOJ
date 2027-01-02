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

test('彩色折叠框 :::success[Code] 包裹代码块，默认折叠、{open} 展开，支持 warning/error 与嵌套', () => {
  const src = '前言\n\n::::success[Code]\n```cpp\nint main() { return 0; }\n```\n::::\n\n后记';
  const out = transformInfoBlocks(src);
  assert.match(out, /<details class="lg-box lg-box-success">/);
  assert.match(out, /<summary>Code<\/summary>/);
  assert.match(out, /```cpp\nint main\(\) \{ return 0; \}\n```/);
  assert.match(out, /<\/details>/);
  // 只生成一个容器，且前后正文没有被吞
  assert.equal((out.match(/<details class="lg-box lg-box-success"/g) || []).length, 1);
  assert.match(out, /前言/);
  assert.match(out, /后记/);
  // 代码块里的冒号标记保留在围栏内，不会被当成容器
  assert.equal(out.includes('::::'), false);
  // 不写 {open} 默认折叠，写 {open} 展开
  assert.equal(out.includes('lg-box-success" open>'), false);
  const opened = transformInfoBlocks('::::success[Code]{open}\n```cpp\nint x;\n```\n::::');
  assert.match(opened, /<details class="lg-box lg-box-success" open>/);
  assert.match(opened, /<summary>Code<\/summary>/);

  // warning / error，以及省略标题时的默认标题
  const warn = transformInfoBlocks(':::warning[注意]\n正文\n:::');
  assert.match(warn, /<details class="lg-box lg-box-warning">/);
  assert.match(warn, /<summary>注意<\/summary>/);
  const err = transformInfoBlocks('::::error\n正文\n::::');
  assert.match(err, /<details class="lg-box lg-box-error">/);
  assert.match(err, /<summary>错误<\/summary>/);

  // 嵌套：success 里套 info 折叠框时不会被内层收尾提前截断
  const nested = transformInfoBlocks('::::success[外层]\n::::info[内层]{open}\ninside\n::::\ntail\n::::');
  assert.equal((nested.match(/<details class="lg-box lg-box-success"/g) || []).length, 1);
  assert.equal((nested.match(/<details class="lg-info" open>/g) || []).length, 1);
  assert.equal((nested.match(/<\/details>/g) || []).length, 2);
  assert.match(nested, /tail/);

  // 代码块里的 :::success 不解析
  const inCode = transformInfoBlocks('```md\n::::success[Code]\nx\n::::\n```');
  assert.equal(inCode.includes('lg-box'), false);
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
