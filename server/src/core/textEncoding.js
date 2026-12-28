// 将上传的源码/文本字节解码为字符串：
//   - 带 BOM 的 UTF-16（Windows 记事本另存为 Unicode）按对应字节序解码；
//   - 合法 UTF-8（含纯 ASCII，绝大多数源码）按 UTF-8 解码；
//   - 非法 UTF-8 时按 GB18030 解码（兼容 GBK / GB2312），
//     避免 Windows 下按 ANSI/GBK 保存的 checker.cpp、生成器源码导入后中文乱码。
export function decodeTextBytes(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : (typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input ?? []));
  if (!bytes.length) return '';
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try { return new TextDecoder('utf-16le').decode(bytes.subarray(2)); } catch { /* fall through */ }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try { return new TextDecoder('utf-16be').decode(bytes.subarray(2)); } catch { /* fall through */ }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { /* 不是合法 UTF-8，尝试 GB18030（GBK 超集） */ }
  try {
    return new TextDecoder('gb18030').decode(bytes);
  } catch { /* 运行环境不支持 GB18030 时退回宽松 UTF-8 */ }
  return new TextDecoder('utf-8').decode(bytes);
}
