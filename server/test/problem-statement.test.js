import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initDb, db } from '../src/db.js';
import {
  createProblem, updateProblem, problemView, parseStatement, statementMarkdown,
  problemDir, readProblemText,
} from '../src/core/problems.js';

// 题面解析回归：正文里的 ### / #### 子标题（如「滚动的天空」题面中的「### 术语」）
// 属于题目描述内容，不能再被当作分节标题把后半截丢掉。

initDb();
const tag = `stmt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const created = { users: [], problems: [] };

function makeUser(name) {
  const info = db.prepare(`INSERT INTO users(username,nickname,salt,password_hash,perm_mask,is_admin)
    VALUES(?,?,?,?,?,?)`).run(`${tag}_${name}`, name, 'salt', 'hash', 0, 0);
  const uid = Number(info.lastInsertRowid);
  created.users.push(uid);
  return db.prepare('SELECT * FROM users WHERE uid=?').get(uid);
}

test.after(() => {
  for (const pid of created.problems) {
    db.prepare('DELETE FROM problems WHERE id=?').run(pid);
    db.prepare('DELETE FROM testcases WHERE problem_id=?').run(pid);
    try { fs.rmSync(problemDir(pid), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const uid of created.users) db.prepare('DELETE FROM users WHERE uid=?').run(uid);
});

const LONG_DESC = [
  '《滚动的天空》是一款曾经风靡一时的~~优秀~~游戏。',
  '',
  '游戏中，需要操控一个小球，穿过一个 $n \\times 5$ 的地图（地面 $z$ 坐标为 $0$）。',
  '',
  '### 术语',
  '#### 通过某行',
  '在游戏中指小球的行坐标**大于等于**对应行数。',
  '',
  '### 操作',
  '游戏开始后，小球将每秒持续向前 $1$ 格，该力无法被抵消。',
  '每秒，你可以选择使得小球向左/右移动若干整数格。',
  '',
  '### 地块与机关',
  '#### 空地块',
  '不可以通行，否则视为**失败**。',
  '',
  '#### 传送门',
  '**胜利**的标志，位于第 $n$ 行。',
].join('\n');

const FULL_STATEMENT = `# 滚动的天空\n\n## 题目描述\n\n${LONG_DESC}\n\n## 输入格式\n\n第一行两个整数 $n, q$。\n\n## 输出格式\n\n输出答案。\n\n## 数据范围\n\n$1 \\le n \\le 10^5$。\n\n## 提示\n\n本题为交互题。\n`;

test('parseStatement：正文中的 ### / #### 子标题完整保留在题目描述内', () => {
  const st = parseStatement(FULL_STATEMENT);
  assert.ok(st.description.includes('### 术语'), '应保留「### 术语」');
  assert.ok(st.description.includes('在游戏中指小球的行坐标'), '应保留「术语」小节正文');
  assert.ok(st.description.includes('### 操作'), '应保留「### 操作」');
  assert.ok(st.description.includes('每秒，你可以选择使得小球向左/右移动若干整数格。'), '应保留「操作」小节正文');
  assert.ok(st.description.includes('### 地块与机关'), '应保留「### 地块与机关」');
  assert.ok(st.description.includes('#### 传送门'), '应保留四级标题');
  assert.ok(st.description.includes('**胜利**的标志，位于第 $n$ 行。'), '应保留「传送门」小节正文');
  assert.ok(st.description.endsWith('**胜利**的标志，位于第 $n$ 行。'), '描述应完整到最后一个 ### 小节');
  // 其它分节不受影响
  assert.equal(st.input_desc.trim(), '第一行两个整数 $n, q$。');
  assert.equal(st.output_desc.trim(), '输出答案。');
  assert.equal(st.data_range.trim(), '$1 \\le n \\le 10^5$。');
  assert.equal(st.hint.trim(), '本题为交互题。');
});

test('parseStatement：未知标题与无标题纯文本也归入描述，不丢内容', () => {
  // 未知二级标题不应把后文丢掉
  const unknown = parseStatement('## 题目描述\n\n开头\n\n## 自定义小标题\n\n后面内容\n\n### 子小节\n\n更多内容');
  assert.ok(unknown.description.includes('开头'));
  assert.ok(unknown.description.includes('## 自定义小标题'));
  assert.ok(unknown.description.includes('后面内容'));
  assert.ok(unknown.description.includes('### 子小节'));
  assert.ok(unknown.description.includes('更多内容'));
  // 完全没有分节标题的纯文本
  const plain = parseStatement('就是一段没有标题的描述。\n\n第二段。');
  assert.equal(plain.description, '就是一段没有标题的描述。\n\n第二段。');
  // 重复的已知分节合并而不是后者覆盖前者
  const dup = parseStatement('## 题目描述\n\n第一段\n\n## 题目描述\n\n第二段');
  assert.ok(dup.description.includes('第一段'));
  assert.ok(dup.description.includes('第二段'));
});

test('statementMarkdown 往返不丢内容且幂等', () => {
  const first = parseStatement(FULL_STATEMENT);
  const md = statementMarkdown(first);
  const second = parseStatement(md);
  assert.deepEqual(second, first);
  assert.equal(second.description, first.description);
  const third = parseStatement(statementMarkdown(second));
  assert.deepEqual(third, second);
});

test('题目保存往返：描述含 ### 子标题时保存后仍完整，并同步数据库列', () => {
  const owner = makeUser('owner');
  const pid = createProblem(owner, {
    title: `${tag} 滚动的天空`, description: LONG_DESC, input_desc: '第一行两个整数。',
    output_desc: '输出答案。', data_range: '$n \\le 10^5$。', hint: '本题为交互题。',
    time_limit: 1000, memory_limit: 64 * 1048576, domain: 'private', data_mode: 'static',
  });
  created.problems.push(pid);
  // 首次读取：描述完整
  let view = problemView(owner, pid);
  assert.equal(view.statement.description, LONG_DESC.trim());
  assert.ok(view.statement.description.includes('### 地块与机关'));

  // 保存一次（模拟点一下保存）后再读，仍然是完整全文而不是只剩前半截
  updateProblem(owner, pid, {
    title: `${tag} 滚动的天空`, description: LONG_DESC, input_desc: '第一行两个整数。',
    output_desc: '输出答案。', data_range: '$n \\le 10^5$。', hint: '本题为交互题。',
  });
  view = problemView(owner, pid);
  assert.equal(view.statement.description, LONG_DESC.trim());
  assert.ok(view.statement.description.includes('**胜利**的标志，位于第 $n$ 行。'), '保存后仍应保留后半段');
  // 磁盘上的 statement.md 也完整
  assert.ok(readProblemText(pid).statement.description.includes('### 操作'));
  // 数据库 problems 表的题面列与 statement.md 同步
  const row = db.prepare('SELECT description, input_desc, output_desc, data_range, hint FROM problems WHERE id=?').get(pid);
  assert.equal(row.description, LONG_DESC.trim());
  assert.equal(row.input_desc, '第一行两个整数。');
  assert.equal(row.output_desc, '输出答案。');
  assert.equal(row.data_range, '$n \\le 10^5$。');
  assert.equal(row.hint, '本题为交互题。');

  // 只改标题再保存（只更新了 description 之外的字段时，原描述也不丢）
  updateProblem(owner, pid, { title: `${tag} 改名` });
  view = problemView(owner, pid);
  assert.equal(view.statement.description, LONG_DESC.trim());
});
