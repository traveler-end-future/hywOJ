import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initDb, db } from '../src/db.js';
import { Router } from '../src/routes/router.js';
import { registerAdminRoutes } from '../src/routes/admin.js';
import { PERM_BITS } from '../src/permissions.js';
import { SNAPSHOT_DIR, RUN_DIR } from '../src/config.js';

// 数据快照删除：支持按条目删除全服快照（hywoj_data_*.zip）与数据包快照（snapshot_*.zip / tar.gz），
// 只允许删除快照目录内的快照文件，且需要备份权限。
initDb();
const router = new Router();
registerAdminRoutes(router);

const tag = `snapdel_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const createdUsers = [];
const createdFiles = [];
let uidSeq = 990001;

function makeUser(name, perm_mask = 0) {
  const uid = uidSeq++;
  db.prepare(`INSERT INTO users(uid,username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?,?)`).run(uid, `${tag}_${name}`, name, 'salt', 'hash', perm_mask, 0);
  createdUsers.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

function call(method, url, user, body = {}) {
  const u = new URL(url, 'http://x');
  const matched = router.match(method, u.pathname);
  if (!matched) throw new Error(`接口不存在: ${method} ${url}`);
  return matched.handler({ user, params: matched.params, query: Object.fromEntries(u.searchParams), body, req: {}, res: {} });
}

test.after(() => {
  for (const f of createdFiles) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  for (const uid of createdUsers) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  try { if (!fs.readdirSync(SNAPSHOT_DIR).length) fs.rmdirSync(SNAPSHOT_DIR); } catch { /* ignore */ }
  try { if (!fs.readdirSync(RUN_DIR).length) fs.rmdirSync(RUN_DIR); } catch { /* ignore */ }
});

test('删除快照需要备份权限', () => {
  const plain = makeUser('plain', 0);
  assert.throws(() => call('POST', '/api/admin/snapshots/delete', plain, { names: ['x.zip'] }), /没有权限/);
});

test('按条目删除全服快照与数据包快照，不能删除快照目录外的文件', () => {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const full = `${tag}_hywoj_data.zip`;
  const pack = `${tag}_snapshot.tar.gz`;
  const keep = `${tag}_keep.zip`;
  const other = `${tag}_data.db`;
  const outside = path.join(RUN_DIR, `${tag}_outside.zip`);
  for (const p of [path.join(SNAPSHOT_DIR, full), path.join(SNAPSHOT_DIR, pack), path.join(SNAPSHOT_DIR, keep), path.join(SNAPSHOT_DIR, other), outside]) {
    fs.writeFileSync(p, 'x');
    createdFiles.push(p);
  }
  const admin = makeUser('backup', PERM_BITS.backup);

  const listed = call('GET', '/api/admin/snapshots', admin);
  const names = listed.json.snapshots.map(s => s.name);
  assert.ok(names.includes(full) && names.includes(pack));

  // 目录穿越名会被 basename 规整，无法命中目录外文件；.db 非快照格式被忽略。
  let r = call('POST', '/api/admin/snapshots/delete', admin, { names: [full, pack, `../${tag}_outside.zip`, `../../${path.basename(outside)}`, other] });
  assert.deepEqual(r.json.deleted.sort(), [full, pack].sort());
  assert.equal(fs.existsSync(path.join(SNAPSHOT_DIR, full)), false);
  assert.equal(fs.existsSync(path.join(SNAPSHOT_DIR, pack)), false);
  assert.equal(fs.existsSync(outside), true, '快照目录外文件不能被删除');
  assert.equal(fs.existsSync(path.join(SNAPSHOT_DIR, other)), true);

  // 再删已不存在的条目返回 404；空列表返回 400。
  assert.throws(() => call('POST', '/api/admin/snapshots/delete', admin, { names: [full] }), /快照不存在/);
  assert.throws(() => call('POST', '/api/admin/snapshots/delete', admin, { names: [] }), /请选择/);
});
