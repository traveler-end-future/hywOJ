import test from 'node:test';
import assert from 'node:assert/strict';
import {
  needsCapAction, needsCapPublish, issueActionPass, verifyActionPass, issuePass, capConfigured,
  issuePublishTicket, verifyPublishTicket,
} from '../src/capgate.js';

const SECRET = 'test-cap-action-secret';

test('只有列出的敏感写操作需要点击 Cap', () => {
  const yes = [
    ['POST', '/api/auth/login'], ['POST', '/api/auth/register'],
    ['POST', '/api/problems'], ['PUT', '/api/problems/1'], ['DEL', '/api/problems/1/cases/0'],
    ['POST', '/api/upload/finish'], ['POST', '/api/admin/snapshots/import-upload'],
  ];
  for (const [m, p] of yes) assert.equal(needsCapAction(m, p), true, `${m} ${p}`);
  const no = [
    ['GET', '/api/discussions'], ['GET', '/api/problems/1/cases'],
    ['GET', '/api/cap/status'], ['POST', '/api/cap/action-verify'], ['POST', '/api/cap/publish-verify'],
    ['POST', '/api/site'], ['POST', '/api/auth/logout'],
    // 发布内容走单独的一次性发布通行证
    ['POST', '/api/discussions'], ['POST', '/api/discussions/3/reply'],
    ['POST', '/api/tickets'], ['POST', '/api/tickets/9/reply'], ['POST', '/api/articles'],
  ];
  for (const [m, p] of no) assert.equal(needsCapAction(m, p), false, `${m} ${p}`);
});

test('发布内容（帖子/回复/工单/专栏/题单/团队讨论）每次都需要点击验证，私信除外', () => {
  const yes = [
    ['POST', '/api/discussions'], ['POST', '/api/discussions/3/reply'], ['PUT', '/api/discussions/3'],
    ['POST', '/api/teams/2/discussions'], ['POST', '/api/teams/2/discussions/5/reply'],
    ['POST', '/api/tickets'], ['POST', '/api/tickets/9/reply'], ['PUT', '/api/tickets/9'],
    ['POST', '/api/articles'], ['PUT', '/api/articles/4'],
    ['POST', '/api/problem-lists'], ['PUT', '/api/problem-lists/4'],
  ];
  for (const [m, p] of yes) assert.equal(needsCapPublish(m, p), true, `${m} ${p}`);
  const no = [
    ['GET', '/api/discussions'], ['POST', '/api/messages/send'], ['POST', '/api/articles/4/like'],
    ['POST', '/api/cap/publish-verify'], ['POST', '/api/polls/1/vote'],
    ['POST', '/api/discussions/3/pin'], ['PUT', '/api/me'],
  ];
  for (const [m, p] of no) assert.equal(needsCapPublish(m, p), false, `${m} ${p}`);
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

test('发布通行证只能使用一次，绑定 UA 且不能与其他通行证互换', () => {
  const ticket = issuePublishTicket('pub-agent', SECRET);
  assert.equal(verifyPublishTicket(ticket, 'pub-agent', SECRET), true);
  // 重放同一张票失败
  assert.equal(verifyPublishTicket(ticket, 'pub-agent', SECRET), false);

  const ticket2 = issuePublishTicket('pub-agent', SECRET);
  assert.equal(verifyPublishTicket(ticket2, 'other-agent', SECRET), false);
  assert.equal(verifyPublishTicket(ticket2.slice(0, -2) + 'xx', 'pub-agent', SECRET), false);
  assert.equal(verifyPublishTicket('', 'pub-agent', SECRET), false);

  // 各类型通行证互不通用
  assert.equal(verifyPublishTicket(issueActionPass('pub-agent', SECRET), 'pub-agent', SECRET), false);
  assert.equal(verifyPublishTicket(issuePass('pub-agent', SECRET), 'pub-agent', SECRET), false);
  assert.equal(verifyActionPass(issuePublishTicket('pub-agent', SECRET), 'pub-agent', SECRET), false);
  assert.equal(verifyPublishTicket(issuePublishTicket('pub-agent', SECRET), 'pub-agent', 'other-secret'), false);
});
