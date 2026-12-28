import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTextBytes as serverDecode } from '../src/core/textEncoding.js';
import { decodeTextBytes as webDecode } from '../../web/src/textEncoding.js';

// 源码/文本上传解码：UTF-8 原样；GBK(GB18030) 中文注释自动转 UTF-8；UTF-16 BOM 按字节序解码。
const GBK_READ_INPUT = Buffer.from([0x2f, 0x2f, 0x20, 0xb6, 0xc1, 0xc8, 0xa1, 0xca, 0xe4, 0xc8, 0xeb]); // "// 读取输入"

test('UTF-8 / ASCII 文本原样解码，UTF-8 BOM 被剥离', () => {
  for (const decode of [serverDecode, webDecode]) {
    assert.equal(decode(Buffer.from('// 中文注释\nint main(){ return 0; }\n', 'utf8')), '// 中文注释\nint main(){ return 0; }\n');
    assert.equal(decode(Buffer.from('\uFEFF#include <bits/stdc++.h>\n', 'utf8')), '#include <bits/stdc++.h>\n');
    assert.equal(decode(Buffer.alloc(0)), '');
  }
});

test('非 UTF-8 的中文源码按 GB18030 解码（GBK 兼容），不再出现替换乱码', () => {
  for (const decode of [serverDecode, webDecode]) {
    assert.equal(decode(GBK_READ_INPUT), '// 读取输入');
    assert.equal(decode(GBK_READ_INPUT).includes('\uFFFD'), false);
    // 传入 Uint8Array 等价
    assert.equal(decode(new Uint8Array(GBK_READ_INPUT)), '// 读取输入');
  }
});

test('带 BOM 的 UTF-16LE / UTF-16BE 源码正确解码', () => {
  const text = '// 中文注释\nchecker\n';
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const body = Buffer.from(text, 'utf16le');
  const beBody = Buffer.alloc(body.length);
  for (let i = 0; i + 1 < body.length; i += 2) { beBody[i] = body[i + 1]; beBody[i + 1] = body[i]; }
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]);
  for (const decode of [serverDecode, webDecode]) {
    assert.equal(decode(le), text);
    assert.equal(decode(be), text);
  }
});
