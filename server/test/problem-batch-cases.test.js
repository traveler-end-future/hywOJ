import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerProblemRoutes } from '../src/routes/problems.js';
import { PERM_BITS } from '../src/permissions.js';
import { createTicket } from '../src/core/content.js';
import { approvePublishTicket } from '../src/core/extra.js';
import {
  createProblem, deleteProblem, addCase, addCases, getCaseView, loadCaseCfg, problemDir,
} from '../src/core/problems.js';

// 生成式数据模式下批量添加测试点：沿用题目时空限制，按顺序追加元数据；
// 传统式数据模式或数量越界时拒绝。

initDb();

const router = new Router();
registerProblemRoutes(router);

const created = [];
const tag = `batchtest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

function purge(prefix) {
  const rows = db.prepare('SELECT id FROM problems WHERE title LIKE ?').all(`${prefix}%`);
  for (const r of rows) {
    db.prepare('DELETE FROM problems WHERE id=?').run(r.id);
    try { fs.rmSync(problemDir(r.id), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${prefix}%`);
}

purge('BATCHTEST ');
purge('batchtest_');

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(Number(info.lastInsertRowid));
}

function makeProblem(owner, dataMode = 'generated') {
  const pid = createProblem(owner, {
    title: `BATCHTEST ${tag} ${owner.username}`,
    description: 'batch add cases',
    sample_in: '1 2',
    sample_out: '3',
    time_limit: 1234,
    memory_limit: 128 * 1048576,
    data_mode: dataMode,
    domain: 'private',
  });
  created.push(pid);
  return pid;
}

function call(url, user, method = 'POST', body = {}) {
  const matched = router.match(method, url);
  if (!matched) throw new Error(`接口不存在: ${method} ${url}`);
  return matched.handler({ user, params: matched.params, query: {}, body, req: {}, res: {} });
}

test.after(() => {
  for (const pid of created) {
    try {
      const row = db.prepare('SELECT owner_uid FROM problems WHERE id=?').get(pid);
      if (row) deleteProblem({ uid: row.owner_uid }, pid);
    } catch { /* ignore */ }
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  db.prepare('DELETE FROM users WHERE username LIKE ?').run(`${tag}_%`);
});

test('生成式模式下批量添加沿用题目时空限制并追加在现有测试点之后', () => {
  const owner = makeUser('owner');
  const pid = makeProblem(owner, 'generated');
  addCase(pid, '', '');
  const seqs = addCases(pid, 4);
  assert.deepEqual(seqs, [2, 3, 4, 5]);
  const cfg = loadCaseCfg(pid).cfg;
  assert.equal(cfg.length, 6);
  for (const seq of seqs) {
    const t = cfg.find(c => c.seq === seq);
    assert.equal(t.is_sample, 0);
    assert.equal(t.time_limit, 1234);
    assert.equal(t.memory_limit, 128 * 1048576);
    // 5 个正式测试点：默认按 floor(100/5)=20 分均分
    assert.equal(t.score, 20);
    // 生成式点不落静态 in/out 文件
    assert.equal(fs.existsSync(`${problemDir(pid)}/data/${seq}.in`), false);
  }
  const view = getCaseView(pid);
  assert.equal(view.filter(c => c.generated).length, 5);
});

test('传统式模式不允许批量添加', () => {
  const owner = makeUser('staticowner');
  const pid = makeProblem(owner, 'static');
  assert.throws(() => addCases(pid, 3), /生成式数据模式/);
  assert.throws(
    () => call(`/api/problems/${pid}/cases/batch`, owner, 'POST', { count: 3 }),
    e => e.status === 400 && /生成式数据模式/.test(e.message),
  );
  assert.equal(loadCaseCfg(pid).cfg.length, 1);
});

test('批量添加接口校验数量并返回新增序号', () => {
  const owner = makeUser('routeowner');
  const pid = makeProblem(owner, 'generated');
  const before = loadCaseCfg(pid).cfg.length;
  const res = call(`/api/problems/${pid}/cases/batch`, owner, 'POST', { count: 3 });
  assert.equal(res.status, 201);
  assert.equal(res.json.added, 3);
  assert.deepEqual(res.json.seqs, [before, before + 1, before + 2]);
  const cfg = loadCaseCfg(pid).cfg;
  assert.equal(cfg[before].time_limit, 1234);
  assert.equal(cfg[before].memory_limit, 128 * 1048576);
});

test('批量添加数量越界时拒绝', () => {
  const owner = makeUser('limitowner');
  const pid = makeProblem(owner, 'generated');
  for (const count of [0, -1, 1.5, 1001, 'abc', null]) {
    assert.throws(() => addCases(pid, count), /1 ~ 1000/);
    assert.throws(
      () => call(`/api/problems/${pid}/cases/batch`, owner, 'POST', { count }),
      e => e.status === 400 && /1 ~ 1000/.test(e.message),
    );
  }
});

test('题目级时空限制修改会同步到所有测试点与 config.json', () => {
  const owner = makeUser('syncowner');
  const pid = makeProblem(owner, 'static');
  addCase(pid, '1', '1');
  call(`/api/problems/${pid}`, owner, 'PUT', { time_limit: 2500, memory_limit: 512 * 1048576 });
  const row = db.prepare('SELECT time_limit,memory_limit FROM problems WHERE id=?').get(pid);
  assert.equal(row.time_limit, 2500);
  assert.equal(row.memory_limit, 512 * 1048576);
  const cfg = loadCaseCfg(pid).cfg;
  assert.ok(cfg.length >= 2);
  for (const t of cfg) {
    assert.equal(t.time_limit, 2500);
    assert.equal(t.memory_limit, 512 * 1048576);
  }
  const conf = JSON.parse(fs.readFileSync(`${problemDir(pid)}/config.json`, 'utf8'));
  assert.equal(conf.time_limit, 2500);
  assert.equal(conf.memory_limit, 512 * 1048576);
});

test('普通用户可新建题目但不能直接加入主题库，需通过公开申请工单；空限非法值仍被拒绝', () => {
  const owner = makeUser('memguard');
  const adminInfo = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_memadmin`, 'memadmin', 'salt', 'hash', PERM_BITS.problem, 0);
  const admin = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(adminInfo.lastInsertRowid));
  const bad = [268435456 * 1048576, 281474976710656, 295147905179352830000, -1048576, 0, 1048575, 65 * 1024 * 1048576, 'abc'];
  // 普通用户可以新建题目，默认隐藏
  const createdRes = call('/api/problems', owner, 'POST', { title: 'BATCHTEST user create', description: 'x', memory_limit: 128 * 1048576 });
  assert.equal(createdRes.status, 201);
  const userPid = createdRes.json.id;
  created.push(userPid);
  assert.equal(db.prepare('SELECT domain FROM problems WHERE id=?').get(userPid).domain, 'private');
  // 允许选择仅链接可见
  const linkRes = call('/api/problems', owner, 'POST', { title: 'BATCHTEST user link', description: 'x', domain: 'link' });
  assert.equal(linkRes.status, 201);
  created.push(linkRes.json.id);
  assert.equal(db.prepare('SELECT domain FROM problems WHERE id=?').get(linkRes.json.id).domain, 'link');
  // 普通用户不能直接创建公开题
  assert.throws(
    () => call('/api/problems', owner, 'POST', { title: 'BATCHTEST denied public', description: 'x', domain: 'public' }),
    /主题库/,
  );
  // 修改也不能直接把非公开题改为公开
  assert.throws(() => call(`/api/problems/${userPid}`, owner, 'PUT', { domain: 'public' }), /主题库/);
  // 提交「申请进入主题库」工单并由管理员审核通过后才公开
  const tid = createTicket(owner, {
    kind: 'publish', problem_id: userPid,
    title: '申请将 BATCHTEST 加入主题库', content: '申请审核',
  });
  assert.throws(
    () => createTicket(owner, { kind: 'publish', problem_id: userPid, title: 'again', content: 'dup' }),
    /已经在工单/,
  );
  const [approved, msg] = approvePublishTicket(tid, admin);
  assert.equal(approved, true, msg);
  assert.equal(db.prepare('SELECT domain FROM problems WHERE id=?').get(userPid).domain, 'public');
  db.prepare('DELETE FROM tickets WHERE id=?').run(tid);
  for (const memory_limit of bad) {
    assert.throws(
      () => call('/api/problems', admin, 'POST', { title: `BATCHTEST bad ${memory_limit}`, description: 'x', memory_limit }),
      e => e.status === 400 && /空间限制/.test(e.message),
    );
  }
  const pid = makeProblem(owner, 'generated');
  for (const memory_limit of bad) {
    assert.throws(
      () => call(`/api/problems/${pid}`, owner, 'PUT', { memory_limit }),
      e => e.status === 400 && /空间限制/.test(e.message),
    );
    assert.throws(
      () => call(`/api/problems/${pid}/cases`, owner, 'POST', { memory_limit }),
      e => e.status === 400 && /空间限制/.test(e.message),
    );
  }
  // 合法的字节值不受影响
  const res = call(`/api/problems/${pid}/cases`, owner, 'POST', { time_limit: 777, memory_limit: 64 * 1048576 });
  assert.equal(res.status, 201);
  const t = loadCaseCfg(pid).cfg[res.json.seq];
  assert.equal(t.time_limit, 777);
  assert.equal(t.memory_limit, 64 * 1048576);
});

test('普通用户批量添加受整题总时限 60s 约束，管理员豁免', () => {
  const user = makeUser('timeuser');
  const adminInfo = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_admin`, 'admin', 'salt', 'hash', PERM_BITS.problem, 0);
  const admin = db.prepare('SELECT * FROM users WHERE uid=?').get(Number(adminInfo.lastInsertRowid));
  const pid = makeProblem(user, 'generated');
  // 题目时限 1234ms，添加 60 个总时限 74040ms > 60000ms：普通用户被拒，管理员通过
  assert.throws(
    () => call(`/api/problems/${pid}/cases/batch`, user, 'POST', { count: 60 }),
    e => e.status === 400 && /60s/.test(e.message),
  );
  assert.equal(loadCaseCfg(pid).cfg.length, 1);
  const res = call(`/api/problems/${pid}/cases/batch`, admin, 'POST', { count: 60 });
  assert.equal(res.status, 201);
  assert.equal(res.json.added, 60);
});

test('新增测试点支持直接标记为样例（含接口传入 is_sample）', () => {
  const owner = makeUser('sampleadd');
  const pid = makeProblem(owner, 'static');
  // 通过 addCase 直接新增样例：is_sample=1 且不写入子任务
  const seq = addCase(pid, '10 20', '30', { is_sample: true, subtask: '1' });
  const cfg = loadCaseCfg(pid).cfg;
  const added = cfg.find(c => c.seq === seq);
  assert.equal(added.is_sample, 1);
  assert.equal(added.subtask, undefined);
  const view = getCaseView(pid);
  const v = view.find(c => c.seq === seq);
  assert.equal(v.is_sample, true);
  // 通过接口新增样例
  const res = call(`/api/problems/${pid}/cases`, owner, 'POST', { input: '1', output: '2', is_sample: true });
  assert.equal(res.status, 201);
  assert.equal(loadCaseCfg(pid).cfg[res.json.seq].is_sample, 1);
  // 不传 is_sample 仍为正式测试点
  const res2 = call(`/api/problems/${pid}/cases`, owner, 'POST', { input: '3', output: '4' });
  assert.equal(loadCaseCfg(pid).cfg[res2.json.seq].is_sample, 0);
});
