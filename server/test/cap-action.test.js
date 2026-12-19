import test from 'node:test';
import assert from 'node:assert/strict';
import {
  needsCapAction, issueActionPass, verifyActionPass, issuePass, capConfigured,
} from '../src/capgate.js';

test('只有列出的敏感写操作需要点击 Cap', () => {
  const yes = [
    ['POST', '/api/auth/login'], ['POST', '/api/auth/register'],
    ['POST', '/api/discussions'], ['POST', '/api/discussions/3/reply'],
    ['POST', '/api/tickets'], ['POST', '/api/tickets/9/reply'],
    ['POST', '/api/problems'], ['PUT', '/api/problems/1'], ['DEL', '/api/problems/1/cases/0'],
    ['POST', '/api/upload/finish'], ['POST', '/api/admin/snapshots/import-upload'],
  ];
  for (const [m, p] of yes) assert.equal(needsCapAction(m, p), true, `${m} ${p}`);
  const no = [
    ['GET', '/api/discussions'], ['GET', '/api/problems/1/cases'],
    ['GET', '/api/cap/status'], ['POST', '/api/cap/action-verify'],
    ['POST', '/api/site'], ['POST', '/api/auth/logout'],
  ];
  for (const [m, p] of no) assert.equal(needsCapAction(m, p), false, `${m} ${p}`);
});

test('点击通行证短期有效、绑定 UA，且不能被当作全站无感通行证', () => {
  if (!capConfigured()) return; // 未配置密钥的环境跳过
  const pass = issueActionPass('test-agent');
  assert.equal(verifyActionPass(pass, 'test-agent'), true);
  assert.equal(verifyActionPass(pass, 'other-agent'), false);
  assert.equal(verifyActionPass(pass.slice(0, -2) + 'xx', 'test-agent'), false);
  assert.equal(verifyActionPass('', 'test-agent'), false);
  // 全站无感通行证不带 act 标记，不能满足点击验证
  assert.equal(verifyActionPass(issuePass('test-agent'), 'test-agent'), false);
});
