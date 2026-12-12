import crypto from 'node:crypto';
import { db } from '../db.js';

function randomKey() {
  return crypto.randomBytes(24).toString('base64url');
}

export function newAccessKey() {
  return randomKey();
}

export function myAccessKey(uid) {
  const row = db.prepare('SELECT access_key FROM paint_access_keys WHERE uid=? AND kind=? AND revoked=0 ORDER BY id DESC LIMIT 1').get(uid, 'user');
  if (row) return row.access_key;
  const key = randomKey();
  db.prepare('INSERT INTO paint_access_keys(access_key,uid,owner_uid,kind) VALUES(?,?,?,?)')
    .run(key, uid, uid, 'user');
  return key;
}

export function listAccessKeys(uid = 0) {
  const rows = uid
    ? db.prepare('SELECT * FROM paint_access_keys WHERE uid=? ORDER BY id DESC').all(uid)
    : db.prepare('SELECT * FROM paint_access_keys ORDER BY id DESC').all();
  return rows.map(({ id, access_key, uid: kuid, owner_uid, kind, revoked, created_at }) => ({
    id, access_key, uid: kuid, owner_uid, kind, revoked: !!revoked, created_at,
  }));
}

export function createAdminKey(uid) {
  const key = randomKey();
  db.prepare('INSERT INTO paint_access_keys(access_key,uid,owner_uid,kind) VALUES(?,?,?,?)')
    .run(key, uid, uid, 'admin');
  return { id: db.prepare('SELECT last_insert_rowid() id').get().id, access_key: key, uid };
}

export function revokeKey(id) {
  const row = db.prepare('SELECT id FROM paint_access_keys WHERE id=?').get(id);
  if (!row) return false;
  db.prepare('UPDATE paint_access_keys SET revoked=1 WHERE id=?').run(id);
  return true;
}
