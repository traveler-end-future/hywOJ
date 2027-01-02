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
  maintGroupConfig, saveMaintGroupConfig,
  isMaintGroupMember, maintGroupState, maintGroupSummary, maintGroupUnread,
  addMaintGroupMember, leaveMaintGroup, kickMaintGroupMember,
  sendMaintGroupMessage, resolveMaintMentions, isMaintMentionAll,
} from '../src/core/maintGroup.js';

// 维护群（私信里的管理成员群聊）：只对群内成员可见；进群的唯一方式是超级管理员手动拉人进群（任意用户）；
// 站点设置只控制启用开关；进群后可看全部历史，进群有群内通知，群里支持 @ 群内用户。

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

function resetDefaultConfig() {
  saveMaintGroupConfig({ enabled: true });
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
const normalU = makeUser('normal', 0);

test('默认配置：只保留启用开关，不限制可被拉入的人选范围；不会自动进群', () => {
  resetGroup();
  db.prepare('DELETE FROM settings WHERE key=?').run(MAINT_GROUP_SETTING_KEY);
  const cfg = maintGroupConfig();
  assert.deepEqual(cfg, { enabled: true });
  // 有资格 ≠ 已进群：没有任何人自动成为成员
  assert.equal(isMaintGroupMember(superU.uid), false);
  assert.equal(isMaintGroupMember(seniorU.uid), false);
  assert.equal(isMaintGroupMember(adminU.uid), false);
  assert.equal(isMaintGroupMember(normalU.uid), false);

  // 超级管理员可以把任意用户（包括普通用户）拉进群，不再有身份/白名单限制
  addMaintGroupMember(superU, normalU.uid);
  assert.equal(isMaintGroupMember(normalU.uid), true);
  resetGroup();

  // 只有 enabled 开关：旧的范围字段被忽略，不影响启用状态
  setSetting(MAINT_GROUP_SETTING_KEY, JSON.stringify({ enabled: true, allow_admin: false, uids: [99999] }));
  assert.deepEqual(maintGroupConfig(), { enabled: true });

  // 禁用维护群后不可拉人
  saveMaintGroupConfig({ enabled: false });
  assert.equal(maintGroupConfig().enabled, false);
  assert.throws(() => addMaintGroupMember(superU, normalU.uid), /维护群未开启/);

  resetDefaultConfig();
  assert.deepEqual(maintGroupConfig(), { enabled: true });
});

test('只有超级管理员能手动拉人进群；进群写入群内通知，进群后即可查看全部历史消息', () => {
  resetGroup();
  resetDefaultConfig();
  const adminA = makeUser('joinA', PERM_BITS.problem);
  const adminB = makeUser('joinB', PERM_BITS.contest, '二号管理员');
  const plain = makeUser('joinPlain', 0);

  // 普通管理员（非超管）不能拉人，也不能拉自己
  assert.throws(() => addMaintGroupMember(adminA, plain.username), /只有超级管理员/);
  assert.throws(() => addMaintGroupMember(adminA, adminA.uid), /只有超级管理员/);
  assert.equal(isMaintGroupMember(adminA.uid), false);

  // 不存在的用户
  assert.throws(() => addMaintGroupMember(superU, 'no_such_user_zzz'), /用户不存在/);
  assert.equal(isMaintGroupMember(plain.uid), false);

  // 超管可以把普通用户 plain 直接拉进群（无范围限制）
  assert.equal(addMaintGroupMember(superU, plain.username).joined, true);
  assert.equal(isMaintGroupMember(plain.uid), true);
  assert.throws(() => addMaintGroupMember(superU, plain.username), /已在维护群中/);
  leaveMaintGroup(plain.uid);
  db.prepare('DELETE FROM maint_group_messages').run();

  // 超管拉入 adminA：成员生效并写群通知
  const rA = addMaintGroupMember(superU, adminA.uid);
  assert.equal(rA.joined, true);
  assert.equal(isMaintGroupMember(adminA.uid), true);
  // 重复拉入报错
  assert.throws(() => addMaintGroupMember(superU, adminA.username), /已在维护群中/);
  let list = db.prepare('SELECT * FROM maint_group_messages ORDER BY id').all();
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'join');
  assert.equal(list[0].sender_uid, 0);
  assert.match(list[0].content, /加入了维护群/);
  assert.match(list[0].content, /joinA/);
  assert.equal(maintGroupState(adminA.uid).unread, 0);

  // 进群后在群里发一条历史消息
  sendMaintGroupMessage(adminA.uid, '第一条历史消息');

  // 未加入的人看不到任何群消息：
  // 1) 普通管理员 adminB：state 里没有消息、没有成员列表，也不能发言
  const bBefore = maintGroupState(adminB.uid);
  assert.equal(bBefore.joined, false);
  assert.equal(bBefore.is_super, false);
  assert.deepEqual(bBefore.messages, []);
  assert.deepEqual(bBefore.members, []);
  assert.equal(bBefore.visible, false);
  assert.throws(() => sendMaintGroupMessage(adminB.uid, '未加入不能发言'), /请先加入维护群/);
  // 2) 超管未加入：可看成员列表用于管理，但同样看不到消息
  const superBefore = maintGroupState(superU.uid);
  assert.equal(superBefore.joined, false);
  assert.equal(superBefore.is_super, true);
  assert.equal(superBefore.visible, true);
  assert.equal(superBefore.can_add, true);
  assert.deepEqual(superBefore.messages, []);
  assert.deepEqual(superBefore.members.map(m => Number(m.uid)), [Number(adminA.uid)]);

  // 超管用昵称把 adminB 拉进群
  addMaintGroupMember(superU, '二号管理员');
  assert.equal(isMaintGroupMember(adminB.uid), true);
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
  assert.match(after.messages[2].content, /二号管理员/);
  assert.match(after.messages[2].content, /由 super 拉入/);
  // 刚被拉进群时自己的加入通知视为已读
  assert.equal(after.unread, 0);
  assert.equal(maintGroupUnread(adminB.uid), 0);
  // A 的未读：B 被拉入产生的系统消息 1 条
  assert.equal(maintGroupUnread(adminA.uid), 1);
  assert.equal(maintGroupSummary(adminA.uid).joined, true);
  assert.equal(maintGroupSummary(adminA.uid).visible, true);
  assert.equal(maintGroupSummary(adminA.uid).unread, 1);
  assert.equal(maintGroupSummary(adminA.uid).last_kind, 'join');
  // 超管也能把自己拉进群
  addMaintGroupMember(superU, superU.username);
  assert.equal(isMaintGroupMember(superU.uid), true);
  assert.equal(maintGroupState(superU.uid).members.length, 3);
  // 同昵称多人时提示改用 UID/用户名
  const dup1 = makeUser('dupA', PERM_BITS.problem, '同名的人');
  const dup2 = makeUser('dupB', PERM_BITS.problem, '同名的人');
  assert.throws(() => addMaintGroupMember(superU, '同名的人'), /对应多个用户/);
  addMaintGroupMember(superU, dup1.uid);
  assert.equal(isMaintGroupMember(dup1.uid), true);
  assert.equal(isMaintGroupMember(dup2.uid), false);
});

test('未读与已读：打开群聊标记已读；私信未读数合并维护群未读；非成员看不到入口', () => {
  resetGroup();
  resetDefaultConfig();
  const a = makeUser('unreadA', PERM_BITS.problem);
  const b = makeUser('unreadB', PERM_BITS.contest);
  addMaintGroupMember(superU, a.uid);
  addMaintGroupMember(superU, b.uid);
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

  // 未加入者：无入口、无未读、无最后消息
  const c = makeUser('unreadC', PERM_BITS.problem);
  const sum = maintGroupSummary(c.uid);
  assert.equal(sum.joined, false);
  assert.equal(sum.visible, false);
  assert.equal(sum.unread, 0);
  assert.equal(sum.last_message, '');
  // 普通用户（未加入）：无入口
  const plain = makeUser('unreadPlain', 0);
  const sum2 = maintGroupSummary(plain.uid);
  assert.equal(sum2.visible, false);
  assert.equal(sum2.enabled, true);
  // 只有群内成员才显示入口
  assert.equal(maintGroupSummary(a.uid).visible, true);
});

test('@ 提及：解析群成员用户名/昵称并发送提及通知，非成员不通知', () => {
  resetGroup();
  resetDefaultConfig();
  const a = makeUser('mentionA', PERM_BITS.problem, '被提及的人');
  const b = makeUser('mentionB', PERM_BITS.contest);
  const notJoined = makeUser('mentionC', PERM_BITS.solution);
  addMaintGroupMember(superU, a.uid);
  addMaintGroupMember(superU, b.uid);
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
  addMaintGroupMember(superU, a2.uid);
  assert.deepEqual(resolveMaintMentions(`@${a2.username} hi`), [Number(a2.uid)]);
  // 邮箱里 @ 的片段不命中
  assert.deepEqual(resolveMaintMentions(`mail me at foo@${a.username}.com`), []);
});

test('@所有人：解析 @所有人 / @全体成员 / @all，通知群内全部成员（不含发送者与非成员）', () => {
  resetGroup();
  resetDefaultConfig();
  const a = makeUser('allA', PERM_BITS.problem);
  const b = makeUser('allB', PERM_BITS.contest);
  const c = makeUser('allC', 0);
  const outsider = makeUser('allOut', 0);
  addMaintGroupMember(superU, a.uid);
  addMaintGroupMember(superU, b.uid);
  addMaintGroupMember(superU, c.uid);
  const clearNotifs = () => db.prepare('DELETE FROM notifications WHERE uid IN (?,?,?,?)').run(a.uid, b.uid, c.uid, outsider.uid);
  const notifCount = uid => db.prepare("SELECT COUNT(*) c FROM notifications WHERE uid=? AND kind='mention'").get(uid).c;
  const sorted = arr => [...arr].sort((x, y) => x - y);

  clearNotifs();
  const r = sendMaintGroupMessage(b.uid, '@所有人 今晚维护停服');
  assert.equal(r.mention_all, true);
  assert.deepEqual(sorted(r.mentions), sorted([Number(a.uid), Number(b.uid), Number(c.uid)]));
  assert.equal(notifCount(a.uid), 1);
  assert.equal(notifCount(c.uid), 1);
  assert.equal(notifCount(b.uid), 0); // 自己 @所有人 不通知自己
  assert.equal(notifCount(outsider.uid), 0);
  const n = db.prepare("SELECT * FROM notifications WHERE uid=? AND kind='mention'").get(a.uid);
  assert.match(n.title, /@所有人/);
  assert.equal(n.link, '/messages/group');

  // 别名：@全体成员 / @all
  for (const kw of ['@全体成员', '@all']) {
    clearNotifs();
    const rr = sendMaintGroupMessage(a.uid, `${kw} 开会通知`);
    assert.equal(rr.mention_all, true);
    assert.equal(notifCount(b.uid), 1);
    assert.equal(notifCount(c.uid), 1);
    assert.equal(notifCount(a.uid), 0);
  }

  // 关键字识别边界：@allow / 邮箱不算 @所有人；普通 @某人 不触发全体通知
  assert.equal(isMaintMentionAll('@allow 你好'), false);
  assert.equal(isMaintMentionAll('mail foo@all.com'), false);
  assert.equal(isMaintMentionAll('@全体成员开会'), true);
  assert.equal(isMaintMentionAll('@所有人'), true);
  assert.equal(isMaintMentionAll(`@${a.username} 你好`), false);
  clearNotifs();
  const r2 = sendMaintGroupMessage(c.uid, `@${a.username} 单独提醒`);
  assert.equal(r2.mention_all, false);
  assert.deepEqual(r2.mentions, [Number(a.uid)]);
  assert.equal(notifCount(a.uid), 1);
  assert.equal(notifCount(b.uid), 0);
});

test('退出 / 移出维护群：写系统消息并失去群读取与发言权限；退出后需超管重新拉入', () => {
  resetGroup();
  resetDefaultConfig();
  const a = makeUser('leaveA', PERM_BITS.problem);
  const b = makeUser('leaveB', PERM_BITS.contest);
  addMaintGroupMember(superU, a.uid);
  addMaintGroupMember(superU, b.uid);

  leaveMaintGroup(b.uid);
  assert.equal(isMaintGroupMember(b.uid), false);
  const sys = db.prepare("SELECT * FROM maint_group_messages WHERE kind='leave' ORDER BY id DESC LIMIT 1").get();
  assert.ok(sys);
  assert.match(sys.content, /退出了维护群/);
  assert.equal(maintGroupState(b.uid).joined, false);
  assert.deepEqual(maintGroupState(b.uid).messages, []);
  assert.throws(() => sendMaintGroupMessage(b.uid, '退出后不能发'), /请先加入维护群/);
  assert.throws(() => leaveMaintGroup(b.uid), /你不在维护群中/);
  // 退出后不能自助回来，只能由超管重新拉入；普通管理员不行
  assert.throws(() => addMaintGroupMember(a, b.uid), /只有超级管理员/);
  assert.equal(isMaintGroupMember(b.uid), false);
  addMaintGroupMember(superU, b.uid);
  assert.equal(isMaintGroupMember(b.uid), true);

  // 被移出：普通管理员没有踢人权，超管可以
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
  resetDefaultConfig();
  const a = makeUser('rateA', PERM_BITS.problem);
  const plain = makeUser('ratePlain', 0);
  addMaintGroupMember(superU, a.uid);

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

test('站点设置接口：仅超管可读写；只有启用开关，不限制可被拉入的人选；关闭后不可进群', () => {
  resetGroup();
  resetDefaultConfig();
  const normal = makeUser('cfgNormal', 0);
  const normal2 = makeUser('cfgNormal2', 0);
  const normal3 = makeUser('cfgNormal3', 0);
  // 非超管拒绝
  assert.throws(() => callRoute('GET', '/api/admin/maint-group', normal), e => e.status === 403);
  assert.throws(() => callRoute('PUT', '/api/admin/maint-group', seniorU, { body: { enabled: true } }), e => e.status === 403);

  // 超管读取默认配置
  const g = callRoute('GET', '/api/admin/maint-group', superU).json;
  assert.deepEqual(g.config, { enabled: true });
  assert.equal(g.whitelist, undefined);

  // 超管保存：旧的范围/白名单字段不再生效，只保留 enabled
  const res = callRoute('PUT', '/api/admin/maint-group', superU, {
    body: { enabled: true, allow_super: false, allow_senior: false, allow_admin: false, uids: 'no_such_user_xyz' },
  }).json;
  assert.deepEqual(res.config, { enabled: true });
  assert.equal(res.whitelist, undefined);
  // 普通用户（包括原来不在任何范围内的用户）都可以被超管拉进群；不会自动进群
  addMaintGroupMember(superU, adminU.uid);
  addMaintGroupMember(superU, normal.username);
  assert.equal(isMaintGroupMember(adminU.uid), true);
  assert.equal(isMaintGroupMember(normal.uid), true);
  assert.equal(isMaintGroupMember(normal2.uid), false);
  assert.equal(maintGroupSummary(normal2.uid).visible, false);

  // 关闭维护群：已加入者也看不到消息，且不能拉人/发言
  const off = callRoute('PUT', '/api/admin/maint-group', superU, { body: { enabled: false } }).json;
  assert.equal(off.config.enabled, false);
  const st = maintGroupState(normal.uid);
  assert.equal(st.enabled, false);
  assert.deepEqual(st.messages, []);
  assert.throws(() => addMaintGroupMember(superU, normal2.uid), /维护群未开启/);
  assert.throws(() => addMaintGroupMember(superU, normal3.uid), /维护群未开启/);
  assert.throws(() => sendMaintGroupMessage(normal.uid, 'closed'), /维护群未开启/);
  assert.equal(maintGroupSummary(normal.uid).visible, false);

  // 恢复默认配置
  resetDefaultConfig();
  // POST /api/admin/settings 不允许绕过专门接口改动维护群配置
  callRoute('POST', '/api/admin/settings', superU, { body: { [MAINT_GROUP_SETTING_KEY]: '{"enabled":false}' } });
  assert.equal(maintGroupConfig().enabled, true);
});

test('HTTP 路由：没有自助加入接口；/api/messages/group 不被 :uid 抢占；超管 add 拉人后成员可收发', () => {
  resetGroup();
  resetDefaultConfig();
  const a = makeUser('routeA', PERM_BITS.problem);
  const b = makeUser('routeB', PERM_BITS.contest);

  // 已不存在自助加入路由
  assert.equal(router.match('POST', '/api/messages/group/join'), null);
  // 非超管不能拉人
  assert.throws(() => callRoute('POST', '/api/messages/group/add', a, { body: { q: b.username } }), /只有超级管理员/);

  // 非成员的普通管理员：会话列表没有维护群入口
  const listA0 = callRoute('GET', '/api/messages', a).json;
  assert.equal(listA0.group.visible, false);
  assert.equal(listA0.group.joined, false);
  const convA0 = callRoute('GET', '/api/messages/conversations', a).json;
  assert.equal(convA0.group.visible, false);
  // 非成员访问 /api/messages/group：没有任何消息与成员
  const aState0 = callRoute('GET', '/api/messages/group', a).json;
  assert.equal(aState0.joined, false);
  assert.equal(aState0.enabled, true);
  assert.equal(aState0.is_super, false);
  assert.equal(aState0.visible, false);
  assert.deepEqual(aState0.messages, []);
  assert.deepEqual(aState0.members, []);

  // 超管的会话列表可见入口（管理入口），未加入时能看成员列表但看不到消息
  const listSuper0 = callRoute('GET', '/api/messages', superU).json;
  assert.equal(listSuper0.group.visible, true);
  assert.equal(listSuper0.group.joined, false);
  assert.equal(listSuper0.group.is_super, true);
  assert.equal(listSuper0.group.can_add, true);
  const sState0 = callRoute('GET', '/api/messages/group', superU).json;
  assert.equal(sState0.joined, false);
  assert.equal(sState0.is_super, true);
  assert.equal(sState0.can_add, true);
  assert.deepEqual(sState0.messages, []);

  // 超管把自己拉进群
  const joinedSuper = callRoute('POST', '/api/messages/group/add', superU, { body: { q: String(superU.uid) } }).json;
  assert.equal(joinedSuper.joined, true);
  assert.equal(joinedSuper.member_count, 1);
  assert.equal(joinedSuper.messages.length, 1);
  assert.equal(joinedSuper.messages[0].kind, 'join');

  // 超管拉 a、b 进群
  callRoute('POST', '/api/messages/group/add', superU, { body: { q: a.username } });
  callRoute('POST', '/api/messages/group/add', superU, { body: { q: b.uid } });
  const listA1 = callRoute('GET', '/api/messages', a).json;
  assert.equal(listA1.group.visible, true);
  assert.equal(listA1.group.joined, true);
  assert.ok(listA1.group.member_count >= 3);

  // 成员发送消息（@ 超级管理员）
  const sent = callRoute('POST', '/api/messages/group/send', b, { body: { content: `@${superU.username} 路由层发送` } });
  assert.equal(sent.status, 201);
  assert.deepEqual(sent.json.mentions, [Number(superU.uid)]);

  // a 读取群消息并标记已读
  const st1 = callRoute('GET', '/api/messages/group', a, { query: { page: '1' } }).json;
  assert.ok(st1.messages.some(m => m.content.includes('路由层发送')));
  assert.equal(st1.unread, 0);
  assert.ok(st1.members.some(m => Number(m.uid) === Number(b.uid)));

  // 普通私信会话接口仍按 :uid 正常工作
  const dm = callRoute('GET', `/api/messages/${b.uid}`, a).json;
  assert.equal(Number(dm.peer.uid), Number(b.uid));

  // b 退出群：失去读取，且列表入口消失（非超管）
  const left = callRoute('POST', '/api/messages/group/leave', b).json;
  assert.equal(left.joined, false);
  assert.deepEqual(left.messages, []);
  const stB = callRoute('GET', '/api/messages/group', b).json;
  assert.equal(stB.joined, false);
  assert.equal(stB.visible, false);
  assert.deepEqual(stB.messages, []);
  assert.equal(callRoute('GET', '/api/messages', b).json.group.visible, false);
});
