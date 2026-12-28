import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { initDb } from '../src/db.js';
import {
  addJudgeNode, deleteJudgeNode, runRemoteJob, isRemoteEnvironmentFailure, remoteJudgeCapacity,
} from '../src/core/judgeNodes.js';

// 远程评测节点沙箱环境故障（bwrap 无法启动 ojruns）识别与自动切换：
// 不再把节点环境错误当成用户程序 RE 写库，而是标记节点错误、冷却跳过并换下一台/回退本机。

initDb();

const createdIds = [];
test.after(() => {
  for (const id of createdIds) {
    try { deleteJudgeNode(id); } catch { /* ignore */ }
  }
});

function startNode(handler) {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        let buf = Buffer.concat(chunks);
        try { if (String(req.headers['content-encoding'] || '').includes('gzip')) buf = zlib.gunzipSync(buf); } catch { /* ignore */ }
        let body = {};
        try { body = JSON.parse(buf.toString('utf8') || '{}'); } catch { /* ignore */ }
        const url = new URL(req.url, 'http://x');
        const out = handler({ method: req.method, path: url.pathname, body, headers: req.headers });
        res.writeHead(out.status || 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out.body || {}));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}` }));
  });
}

const health = () => ({
  service: 'hywoj-judge', ok: true, ready: true, version: '3.1.0',
  workers: 1, running: 0, queued: 0, cpus: 1, platform: 'linux',
});

const BWRAP_DETAIL = JSON.stringify({
  results: [{
    case: 1, status: 'RE', score: 0, runtime: 10, memory: 0, limit_ms: 1000, limit_mem: 268435456,
    stderr: 'bwrap: execvp /hywoj-toolchain/ojruns: No such file or directory', returncode: 1,
  }],
  max_score: 100,
});
const AC_DETAIL = JSON.stringify({
  results: [{ case: 1, status: 'AC', score: 100, runtime: 12, memory: 1024, limit_ms: 1000, limit_mem: 268435456 }],
  max_score: 100,
});

test('识别节点沙箱环境故障结果，不误伤用户程序错误与编译错误', () => {
  assert.equal(isRemoteEnvironmentFailure({ status: 'RE', score: 0, runtime: 10, detail: BWRAP_DETAIL }), true);
  // 整体沙箱异常文本
  assert.equal(isRemoteEnvironmentFailure({ status: 'RE', score: 0, runtime: 0, detail: '沙箱异常：unknown bwrap: execvp /hywoj-toolchain/ojruns: No such file or directory' }), true);
  // 正常结果 / 用户程序 RE / 编译错误 / 含 SKIP 但实跑点正常
  assert.equal(isRemoteEnvironmentFailure({ status: 'AC', score: 100, runtime: 12, detail: AC_DETAIL }), false);
  const userRe = JSON.stringify({ results: [{ case: 1, status: 'RE', runtime: 5, stderr: 'Segmentation fault', returncode: 139 }] });
  assert.equal(isRemoteEnvironmentFailure({ status: 'RE', score: 0, runtime: 5, detail: userRe }), false);
  assert.equal(isRemoteEnvironmentFailure({ status: 'CE', score: 0, runtime: 0, detail: 'main.cpp:1: error: x' }), false);
  const withSkip = JSON.stringify({ results: [
    { case: 1, status: 'AC', score: 10, runtime: 1 },
    { case: 2, status: 'SKIP', score: 0, runtime: 0 },
  ] });
  assert.equal(isRemoteEnvironmentFailure({ status: 'AC', score: 10, runtime: 1, detail: withSkip }), false);
  // 只要有一个实跑点不是 bwrap 错误，就不算节点环境故障
  const mixed = JSON.stringify({ results: [
    { case: 1, status: 'RE', runtime: 10, stderr: 'bwrap: execvp /hywoj-toolchain/ojruns: No such file or directory', returncode: 1 },
    { case: 2, status: 'AC', score: 100, runtime: 5 },
  ] });
  assert.equal(isRemoteEnvironmentFailure({ status: 'RE', score: 0, runtime: 10, detail: mixed }), false);
});

test('节点返回 bwrap 故障时自动切换到下一台正常节点，并冷却故障节点', async () => {
  const counts = { aHealth: 0, aRun: 0, bHealth: 0, bRun: 0 };
  const nodeA = await startNode(({ path, method }) => {
    if (path === '/api/judge/health' && method === 'GET') { counts.aHealth++; return { body: health() }; }
    if (path === '/api/judge/run' && method === 'POST') {
      counts.aRun++;
      return { body: { ok: true, node: 'A', result: { status: 'RE', score: 0, runtime: 10, detail: BWRAP_DETAIL } } };
    }
    return { status: 404, body: { error: 'not found' } };
  });
  const nodeB = await startNode(({ path, method }) => {
    if (path === '/api/judge/health' && method === 'GET') { counts.bHealth++; return { body: health() }; }
    if (path === '/api/judge/run' && method === 'POST') {
      counts.bRun++;
      return { body: { ok: true, node: 'B', result: { status: 'AC', score: 100, runtime: 12, detail: AC_DETAIL } } };
    }
    return { status: 404, body: { error: 'not found' } };
  });
  try {
    const a = addJudgeNode({ name: `broken-${Date.now()}`, url: nodeA.url, token: 'token-aaaa', priority: 100, max_concurrent: 1, enabled: true });
    const b = addJudgeNode({ name: `good-${Date.now()}`, url: nodeB.url, token: 'token-bbbb', priority: 1, max_concurrent: 1, enabled: true });
    createdIds.push(a.id, b.id);
    assert.equal(remoteJudgeCapacity(), 2);

    const job = { sid: 900001, code: 'int main(){ return 0; }', language: 'cpp14', scoring: 'average', binary: { enabled: false }, subtasks: [] };
    const cases = [['', '', 1000, 268435456, 100, '']];
    const r1 = await runRemoteJob(job, cases, {});
    assert.equal(r1.status, 'AC');
    assert.equal(r1.score, 100);
    assert.equal(counts.aRun, 1);
    assert.equal(counts.bRun, 1);
    assert.equal(counts.aHealth, 1);
    // 故障节点被记录错误并进入冷却（容量按可用节点计算）
    const rowA = (await import('../src/db.js')).db.prepare('SELECT last_error FROM judge_nodes WHERE id=?').get(a.id);
    assert.match(String(rowA.last_error), /沙箱环境异常/);
    assert.equal(remoteJudgeCapacity(), 1);

    // 冷却期间再次评测直接选择正常节点，不再向故障节点派发/探测
    const r2 = await runRemoteJob(job, cases, {});
    assert.equal(r2.status, 'AC');
    assert.equal(counts.aRun, 1);
    assert.equal(counts.aHealth, 1);
    assert.equal(counts.bRun, 2);
  } finally {
    nodeA.srv.close();
    nodeB.srv.close();
  }
});
