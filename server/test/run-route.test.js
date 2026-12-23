import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerJudgeRoutes } from '../src/routes/judge.js';

// 回归：POST /api/run 的处理函数以前是同步的，直接把 awaitRun() 返回的
// Promise 交给 ok()，响应被序列化成 {}，前端自测结果显示 undefined。
initDb();

function runRoute() {
  const r = new Router();
  registerJudgeRoutes(r);
  return r.match('POST', '/api/run').handler;
}

test('自测接口返回已解析的结果对象而不是 Promise', async () => {
  const handler = runRoute();
  const res = await handler({
    user: { uid: 990001, is_muted: 0 },
    body: { language: 'python3', code: 'print(int(input()) + 1)\n# test', input: '41\n' },
    params: {}, query: {}, ua: 'unit-test',
  });
  assert.ok(res && typeof res === 'object');
  assert.ok(!(res.json instanceof Promise), '响应体不能是未 await 的 Promise');
  assert.equal(typeof res.json.status, 'string');
  assert.ok(res.json.status.length > 0);
  if (res.json.status === 'OK') {
    assert.equal(res.json.output.trim(), '42');
    assert.equal(typeof res.json.runtime, 'number');
  }
});

test('自测接口仍会校验语言与代码长度', async () => {
  const handler = runRoute();
  await assert.rejects(
    handler({
      user: { uid: 990002, is_muted: 0 },
      body: { language: 'ruby', code: 'puts 1' },
      params: {}, query: {}, ua: 'unit-test',
    }),
    /不支持的语言/,
  );
});

test('批量重测路由不会被 /rejudge/:sid 抢先匹配', async () => {
  const r = new Router();
  registerJudgeRoutes(r);
  const match = r.match('POST', '/api/admin/rejudge/batch');
  assert.ok(match);
  const res = await match.handler({
    user: { uid: 1, perm_mask: 0 },
    params: match.params,
    body: { ids: [] },
    query: {}, ua: 'unit-test',
  });
  assert.deepEqual(res.json, { count: 0 });
});
