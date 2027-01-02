import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb, db, setting, setSetting } from '../src/db.js';
import { PERM_BITS } from '../src/permissions.js';
import { Router } from '../src/routes/router.js';
import { registerMessageRoutes } from '../src/routes/messages.js';
import { registerCoreRoutes } from '../src/routes/core.js';
import { registerAdminRoutes } from '../src/routes/admin.js';
import { userRow } from '../src/auth.js';
import { unreadCount, sendMessage } from '../src/core/messages.js';
import {
  MAINT_GROUP_SETTING_KEY, MAINT_GROUP_RATE_PER_MIN,
  maintGroupConfig, saveMaintGroupConfig, canAccessMaintGroup,
  isMaintGroupMember, maintGroupState, maintGroupSummary, maintGroupUnread,
  joinMaintGroup, leaveMaintGroup, kickMaintGroupMember,
  sendMaintGroupMessage, resolveMaintMentions,
} from '../src/core/maintGroup.js';

// 维护群（私信里的管理成员群聊）：谁能进群由站点设置决定，进群可看全部历史，进群有群内通知，群里支持 @ 群内用户。

initDb();
const router = new Router();
// 与 index.js 一致：core 先注册（/api/messages/conversations 在 /api/messages/:uid 之前），再注册 messages 与 admin。
registerCoreRoutes(router);
registerMessageRoutes(router);
registerAdminRoutes(router);

const tag = `mgtest_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const created = [];
const origSetting = setting(MAINT_GROUP_SETTING_KEY, '');
const origSettingExisted = !!db.prepare('SELECT 1 FROM settings WHERE key=?').get(MAINT_GROUP_SETTING_KEY);

function makeUser(name, perm = 0, nickname = '') {
  const info = db.prepare('INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin,is_senior) VALUES(?,?,?,?,?,?,?)')
    .run(`${tag}_${name}`, nickname || name, 'salt', 'hash', perm, 0, 0);
  const uid = Number(info.lastInsertRowid);
  created.push(uid);
  return userRow(uid);
}

function callRoute(method, url, user, { body = {}, query = {}, params = {} } = {}) {
  const matched = router.match(method, url);
  assert.ok(matched, `路由应存在: ${method} ${url}`);
  return matched.handler({ user, params: { ...matched.params, ...params }, query, body, req: {}, res: {} });
}

function resetGroup() {
  db.prepare('DELETE FROM maint_group_members').run();
  db.prepare('DELETE FROM maint_group_messages').run();
}

test.after(() => {
  db.prepare('DELETE FROM maint_group_members WHERE uid IN (' + created.map(() => '?').join(',') + ')').run(...created);
  db.prepare('DELETE FROM maint_group_messages').run();
  db.prepare('DELETE FROM notifications WHERE title LIKE ?').run('%维护群%');
  for (const uid of created) {
    db.prepare('DELETE FROM private_messages WHERE sender_uid=? OR receiver_uid=?').run(uid, uid);
    db.prepare('DELETE FROM private_conversations WHERE user_a=? OR user_b=?').run(uid, uid);
    db.prepare('DELETE FROM users WHERE uid=?').run(uid);
  }
  if (origSettingExisted) setSetting(MAINT_GROUP_SETTING_KEY, origSetting);
  else db.prepare('DELETE FROM settings WHERE key=?').run(MAINT_GROUP_SETTING_KEY);
});

const superU = makeUser('super', PERM_BITS.superadmin);
const seniorU = makeUser('senior', PERM_BITS.senior);
const adminU = makeUser('admin', PERM_BITS.problem);
const admin2U = makeUser('admin2', PERM_BITS.contest, '管理员二号');
const normalU = makeUser('normal', 0);

test('默认配置：管理成员（超管/高级/任意权限）可进，普通用户不可', () => {
  resetGroup();
  db.prepare('DELETE FROM settings WHERE key=?').run(MAINT_GROUP_SETTING_KEY);
  const cfg = maintGroupConfig();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.allow_super, true);
  assert.equal(cfg.allow_senior, true);
  assert.equal(cfg.allow_admin, true);
  assert.deepEqual(cfg.uids, []);
  assert.equal(canAccessMaintGroup(superU), true);
  assert.equal(canAccessMaintGroup(seniorU), true);
  assert.equal(canAccessMaintGroup(adminU), true);
  assert.equal(canAccessMaintGroup(normalU), false);

  // 关闭「所有管理成员」后普通管理员不可进，但高级管理仍可
  saveMaintGroupConfig({ allow_admin: false });
  assert.equal(canAccessMaintGroup(adminU), false);
  assert.equal(canAccessMaintGroup(seniorU), true);
  assert.equal(canAccessMaintGroup(superU), true);

  // 白名单可加入普通用户
  saveMaintGroupConfig({ allow_admin: false, uids: String(normalU.username) });
  assert.equal(canAccessMaintGroup(normalU), true);
  assert.deepEqual(maintGroupConfig().uids, [Number(normalU.uid)]);

  // 禁用维护群后所有人都不可进
  saveMaintGroupConfig({ enabled: false });
  assert.equal(canAccessMaintGroup(superU), false);
  assert.equal(canAccessMaintGroup(normalU), false);
  assert.equal(maintGroupConfig().enabled, false);

  // 恢复默认
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  assert.deepEqual(maintGroupConfig().uids, []);
});

test('加入需符合条件；进群写入群内通知，加入后可查看全部历史消息', () => {
  resetGroup();
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  const adminA = makeUser('joinA', PERM_BITS.problem);
  const adminB = makeUser('joinB', PERM_BITS.contest);
  const plain = makeUser('joinPlain', 0);

  // 普通用户不在可进群范围
  assert.throws(() => joinMaintGroup(plain.uid), /不在维护群的可进群范围内/);
  assert.equal(isMaintGroupMember(plain.uid), false);

  // 未加入者看不到任何群消息
  const before = maintGroupState(plain.uid);
  assert.equal(before.enabled, true);
  assert.equal(before.joined, false);
  assert.equal(before.allowed, false);
  assert.deepEqual(before.messages, []);
  assert.equal(before.total, 0);

  // A 加入
  joinMaintGroup(adminA.uid);
  assert.equal(isMaintGroupMember(adminA.uid), true);
  // 重复加入幂等，不重复写入成员与系统消息
  const again = joinMaintGroup(adminA.uid);
  assert.equal(again.already, true);
  let list = db.prepare('SELECT * FROM maint_group_messages ORDER BY id').all();
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'join');
  assert.equal(list[0].sender_uid, 0);
  assert.match(list[0].content, /加入了维护群/);
  assert.match(list[0].content, /joinA/);
  assert.equal(maintGroupState(adminA.uid).unread, 0);

  // A 发一条消息；未加入的 B 没有读取权限，也不能发消息
  sendMaintGroupMessage(adminA.uid, '第一条历史消息');
  assert.deepEqual(maintGroupState(adminB.uid).messages, []);
  assert.throws(() => sendMaintGroupMessage(adminB.uid, '未加入不能发言'), /请先加入维护群/);
  assert.match(maintGroupState(adminB.uid).messages.length === 0 ? 'empty' : 'x', /empty/);
  // B 符合条件（管理员）可进群；此时 A 收到未读（B 的加入通知 + 之后的新消息）
  const bState = maintGroupState(adminB.uid);
  assert.equal(bState.joined, false);
  assert.equal(bState.allowed, true);
  assert.equal(bState.can_join, true);

  joinMaintGroup(adminB.uid);
  const after = maintGroupState(adminB.uid);
  assert.equal(after.joined, true);
  assert.equal(after.member_count, 2);
  assert.deepEqual(after.members.map(m => Number(m.uid)).sort((x, y) => x - y), [Number(adminA.uid), Number(adminB.uid)].sort((x, y) => x - y));
  // 加入后可看到全部历史：A 的加入通知、A 的历史消息、B 自己的加入通知
  assert.equal(after.messages.length, 3);
  assert.equal(after.messages[0].kind, 'join');
  assert.equal(after.messages[1].kind, 'text');
  assert.equal(after.messages[1].content, '第一条历史消息');
  assert.equal(after.messages[1].sender.username, adminA.username);
  assert.equal(after.messages[2].kind, 'join');
  assert.match(after.messages[2].content, /加入了维护群/);
  // B 刚进群时自己的加入通知视为已读
  assert.equal(after.unread, 0);
  assert.equal(maintGroupUnread(adminB.uid), 0);
  // A 的未读：B 加入后有一条系统消息未读（A 自己发消息已读）
  assert.equal(maintGroupUnread(adminA.uid), 1);
  assert.equal(maintGroupSummary(adminA.uid).joined, true);
  assert.equal(maintGroupSummary(adminA.uid).unread, 1);
  assert.equal(maintGroupSummary(adminA.uid).last_kind, 'join');
});

test('未读与已读：打开群聊标记已读；私信未读数合并维护群未读', () => {
  resetGroup();
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  const a = makeUser('unreadA', PERM_BITS.problem);
  const b = makeUser('unreadB', PERM_BITS.contest);
  joinMaintGroup(a.uid);
  joinMaintGroup(b.uid);
  // 清掉之前的状态，手动把两人都标为已读
  const maxId = db.prepare('SELECT COALESCE(MAX(id),0) m FROM maint_group_messages').get().m;
  db.prepare('UPDATE maint_group_members SET last_read_id=?').run(maxId);

  sendMaintGroupMessage(b.uid, '给 A 的群消息一');
  sendMaintGroupMessage(b.uid, '给 A 的群消息二');
  assert.equal(maintGroupUnread(a.uid), 2);
  assert.equal(maintGroupUnread(b.uid), 0);

  // A 还收到一条普通私信，私信未读数与群未读合并
  sendMessage(b.uid, a.uid, '普通私信一条');
  assert.equal(maintGroupUnread(a.uid), 2);
  const privateUnread = db.prepare('SELECT COUNT(*) n FROM private_messages WHERE receiver_uid=? AND is_read=0').get(a.uid).n;
  assert.equal(privateUnread, 1);
  assert.equal(unreadCount(a.uid), 3);

  // 打开第 1 页（标记已读）
  const st = maintGroupState(a.uid);
  assert.equal(st.total, 4); // 2 条加入通知 + 2 条消息
  assert.equal(st.unread, 0);
  assert.equal(maintGroupUnread(a.uid), 0);
  // 未读仅剩私信 1 条
  assert.equal(unreadCount(a.uid), 1);

  // 再收到群消息后未读恢复
  sendMaintGroupMessage(b.uid, '又一条新消息');
  assert.equal(maintGroupUnread(a.uid), 1);

  // 未加入但符合条件者的摘要：can_join=true、无未读、无最后消息
  const c = makeUser('unreadC', PERM_BITS.problem);
  const sum = maintGroupSummary(c.uid);
  assert.equal(sum.joined, false);
  assert.equal(sum.allowed, true);
  assert.equal(sum.can_join, true);
  assert.equal(sum.unread, 0);
  assert.equal(sum.last_message, '');
  // 普通用户摘要：都不允许
  const plain = makeUser('unreadPlain', 0);
  const sum2 = maintGroupSummary(plain.uid);
  assert.equal(sum2.allowed, false);
  assert.equal(sum2.can_join, false);
  assert.equal(sum2.enabled, true);
});

test('@ 提及：解析群成员用户名/昵称并发送提及通知，非成员不通知', () => {
  resetGroup();
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  const a = makeUser('mentionA', PERM_BITS.problem, '被提及的人');
  const b = makeUser('mentionB', PERM_BITS.contest);
  const notJoined = makeUser('mentionC', PERM_BITS.solution);
  joinMaintGroup(a.uid);
  joinMaintGroup(b.uid);
  db.prepare('DELETE FROM notifications WHERE uid IN (?,?,?)').run(a.uid, b.uid, notJoined.uid);

  // 用户名提及
  const r1 = sendMaintGroupMessage(b.uid, `@${a.username} 看一下这条消息`);
  assert.deepEqual(r1.mentions, [Number(a.uid)]);
  let n = db.prepare("SELECT * FROM notifications WHERE uid=? AND kind='mention' ORDER BY id DESC").all(a.uid);
  assert.equal(n.length, 1);
  assert.match(n[0].title, /维护群/);
  assert.match(n[0].title, new RegExp(b.nickname || b.username));
  assert.equal(n[0].link, '/messages/group');
  assert.equal(Number(n[0].actor_uid), Number(b.uid));
  assert.match(n[0].body, /看一下这条消息/);

  // 昵称提及
  const r2 = sendMaintGroupMessage(b.uid, '@被提及的人 昵称也能 @ 到');
  assert.deepEqual(r2.mentions, [Number(a.uid)]);
  n = db.prepare("SELECT COUNT(*) c FROM notifications WHERE uid=? AND kind='mention'").get(a.uid);
  assert.equal(n.c, 2);

  // 非成员 / 不存在的名字不产生提及与通知
  const r3 = sendMaintGroupMessage(b.uid, `@${notJoined.username} @不存在的人 普通内容`);
  assert.deepEqual(r3.mentions, []);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM notifications WHERE uid=? AND kind='mention'").get(notJoined.uid).c, 0);

  // 自己 @ 自己不产生通知，但 mentions 仍包含自己
  const r4 = sendMaintGroupMessage(b.uid, `@${b.username} 自己提醒自己`);
  assert.deepEqual(r4.mentions, [Number(b.uid)]);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM notifications WHERE uid=? AND kind='mention'").get(b.uid).c, 0);

  // 前缀不误伤：用户 mentionA2 不应在 @mentionA2 时被当作 @mentionA
  const a2 = makeUser('mentionA2', PERM_BITS.problem);
  joinMaintGroup(a2.uid);
  assert.deepEqual(resolveMaintMentions(`@${a2.username} hi`), [Number(a2.uid)]);
  // 邮箱里 @ 的片段不命中
  assert.deepEqual(resolveMaintMentions(`mail me at foo@${a.username}.com`), []);
});

test('退出 / 移出维护群：写系统消息并失去群读取与发言权限', () => {
  resetGroup();
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  const a = makeUser('leaveA', PERM_BITS.problem);
  const b = makeUser('leaveB', PERM_BITS.contest);
  joinMaintGroup(a.uid);
  joinMaintGroup(b.uid);

  leaveMaintGroup(b.uid);
  assert.equal(isMaintGroupMember(b.uid), false);
  const sys = db.prepare("SELECT * FROM maint_group_messages WHERE kind='leave' ORDER BY id DESC LIMIT 1").get();
  assert.ok(sys);
  assert.match(sys.content, /退出了维护群/);
  assert.equal(maintGroupState(b.uid).joined, false);
  assert.deepEqual(maintGroupState(b.uid).messages, []);
  assert.throws(() => sendMaintGroupMessage(b.uid, '退出后不能发'), /请先加入维护群/);
  assert.throws(() => leaveMaintGroup(b.uid), /你不在维护群中/);

  // 重新加入后可以被移出；普通管理员没有踢人权，超管可以
  joinMaintGroup(b.uid);
  assert.equal(isMaintGroupMember(b.uid), true);
  assert.throws(() => kickMaintGroupMember(userRow(a.uid), b.uid), /只有超级管理员/);
  assert.equal(isMaintGroupMember(b.uid), true);
  const kicked = kickMaintGroupMember(superU, b.uid);
  assert.equal(kicked.joined, false);
  assert.equal(isMaintGroupMember(b.uid), false);
  assert.match(db.prepare("SELECT content FROM maint_group_messages WHERE kind='kick' ORDER BY id DESC LIMIT 1").get().content, /被移出了维护群/);
  assert.throws(() => kickMaintGroupMember(superU, b.uid), /不在维护群中/);
  // 被移出后同样无法读取
  assert.deepEqual(maintGroupState(b.uid).messages, []);
});

test('发送校验与限流：空消息/超长/非成员报错，60 秒最多 10 条', () => {
  resetGroup();
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  const a = makeUser('rateA', PERM_BITS.problem);
  const plain = makeUser('ratePlain', 0);
  joinMaintGroup(a.uid);

  assert.throws(() => sendMaintGroupMessage(plain.uid, 'x'), /请先加入维护群/);
  assert.throws(() => sendMaintGroupMessage(a.uid, '   '), /消息不能为空/);
  assert.throws(() => sendMaintGroupMessage(a.uid, 'a'.repeat(10001)), /消息过长/);

  for (let i = 0; i < MAINT_GROUP_RATE_PER_MIN; i++) {
    const r = sendMaintGroupMessage(a.uid, `限流前第 ${i + 1} 条`);
    assert.ok(r.id > 0);
  }
  assert.throws(() => sendMaintGroupMessage(a.uid, '第 11 条应被限流'), /发送过于频繁/);
  assert.equal(MAINT_GROUP_RATE_PER_MIN, 10);
});

test('站点设置接口：仅超管可读写；白名单支持用户名/UID，未知用户报错；关闭后不可进群', () => {
  resetGroup();
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  const normal = makeUser('cfgNormal', 0);
  const normal2 = makeUser('cfgNormal2', 0);
  // 非超管拒绝
  assert.throws(() => callRoute('GET', '/api/admin/maint-group', normal), e => e.status === 403);
  assert.throws(() => callRoute('PUT', '/api/admin/maint-group', seniorU, { body: { enabled: true } }), e => e.status === 403);

  // 超管读取默认配置
  const g = callRoute('GET', '/api/admin/maint-group', superU).json;
  assert.equal(g.config.enabled, true);
  assert.equal(g.config.allow_super, true);
  assert.deepEqual(g.config.uids, []);
  // 保留现有已加入成员？不清理已有成员会影响统计，这里只校验配置
  // 超管保存：只允许超管 + 白名单（用户名 + UID）
  const res = callRoute('PUT', '/api/admin/maint-group', superU, {
    body: { enabled: true, allow_super: true, allow_senior: false, allow_admin: false, uids: `${normal.username}, ${normal2.uid}` },
  }).json;
  assert.equal(res.config.allow_senior, false);
  assert.equal(res.config.allow_admin, false);
  assert.deepEqual([...res.config.uids].sort((x, y) => x - y), [Number(normal.uid), Number(normal2.uid)].sort((x, y) => x - y));
  assert.deepEqual(res.whitelist.map(w => Number(w.uid)).sort((x, y) => x - y), [Number(normal.uid), Number(normal2.uid)].sort((x, y) => x - y));
  assert.equal(res.whitelist.find(w => Number(w.uid) === Number(normal.uid)).username, normal.username);
  assert.equal(canAccessMaintGroup(normal), true);
  assert.equal(canAccessMaintGroup(adminU), false);

  // 未知用户名保存失败（400），原配置不变
  assert.throws(
    () => callRoute('PUT', '/api/admin/maint-group', superU, { body: { enabled: true, allow_super: true, allow_senior: false, allow_admin: false, uids: 'no_such_user_xyz' } }),
    e => e.status === 400 && /找不到/.test(e.message),
  );
  assert.equal(maintGroupConfig().allow_admin, false);

  // 白名单用户现在可加入；不在范围内者被拒
  assert.equal(canAccessMaintGroup(normal2), true);
  joinMaintGroup(normal2.uid);
  assert.equal(isMaintGroupMember(normal2.uid), true);

  // 关闭维护群：已加入者也看不到消息，且不能加入/发言
  const off = callRoute('PUT', '/api/admin/maint-group', superU, { body: { enabled: false } }).json;
  assert.equal(off.config.enabled, false);
  const st = maintGroupState(normal2.uid);
  assert.equal(st.enabled, false);
  assert.deepEqual(st.messages, []);
  const normal3 = makeUser('cfgNormal3', 0);
  assert.throws(() => joinMaintGroup(normal3.uid), /维护群未开启/);
  assert.throws(() => sendMaintGroupMessage(normal2.uid, 'closed'), /维护群未开启/);

  // 恢复默认配置
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  // POST /api/admin/settings 不允许绕过专门接口改动维护群配置
  callRoute('POST', '/api/admin/settings', superU, { body: { [MAINT_GROUP_SETTING_KEY]: '{"enabled":false}' } });
  assert.equal(maintGroupConfig().enabled, true);
});

test('HTTP 路由：/api/messages/group 不被 :uid 抢占；会话列表带维护群摘要；加入后可收发', () => {
  resetGroup();
  saveMaintGroupConfig({ enabled: true, allow_super: true, allow_senior: true, allow_admin: true, uids: '' });
  const a = makeUser('routeA', PERM_BITS.problem);
  const b = makeUser('routeB', PERM_BITS.contest);

  // GET /api/messages/group 命中群状态（不是把 "group" 当作用户 UID 查）
  const st0 = callRoute('GET', '/api/messages/group', a).json;
  assert.equal(typeof st0.enabled, 'boolean');
  assert.equal(st0.enabled, true);
  assert.equal(st0.joined, false);
  assert.equal(st0.allowed, true);

  // 加入
  const joined = callRoute('POST', '/api/messages/group/join', a).json;
  assert.equal(joined.joined, true);
  assert.equal(joined.members.length, 1);
  assert.equal(joined.messages.length, 1);
  assert.equal(joined.messages[0].kind, 'join');

  // 未加入前会话列表摘要：can_join
  const listB0 = callRoute('GET', '/api/messages/conversations', b).json;
  assert.equal(listB0.group.joined, false);
  assert.equal(listB0.group.can_join, true);
  // 加入后摘要
  callRoute('POST', '/api/messages/group/join', b).json;
  callRoute('POST', '/api/messages/group/send', b, { body: { content: `@${a.username} 路由层发送` } });
  const listA = callRoute('GET', '/api/messages', a).json;
  assert.equal(listA.group.joined, true);
  assert.equal(typeof listA.group.unread, 'number');
  assert.ok(listA.group.member_count >= 2);
  assert.match(listA.group.last_message, /路由层发送/);
  const listConv = callRoute('GET', '/api/messages/conversations', a).json;
  assert.ok(listConv.group);
  assert.equal(listConv.group.joined, true);

  // 读取群消息并标记已读
  const st1 = callRoute('GET', '/api/messages/group', a, { query: { page: '1' } }).json;
  assert.ok(st1.messages.some(m => m.content.includes('路由层发送')));
  assert.equal(st1.unread, 0);

  // 普通私信会话接口仍按 :uid 正常工作
  const dm = callRoute('GET', `/api/messages/${b.uid}`, a).json;
  assert.equal(Number(dm.peer.uid), Number(b.uid));
  // 退出群
  const left = callRoute('POST', '/api/messages/group/leave', b).json;
  assert.equal(left.joined, false);
  assert.deepEqual(left.messages, []);
  // 退出后读取群消息接口返回空（未加入），不再包含历史
  const stB = callRoute('GET', '/api/messages/group', b).json;
  assert.equal(stB.joined, false);
  assert.deepEqual(stB.messages, []);
});
