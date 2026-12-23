import test from 'node:test';
import assert from 'node:assert/strict';
import { guzhiColorClass, GUZHI_LEVELS } from '../src/auth.js';
import { guzhiLevel, practiceScore, PRACTICE_WEIGHTS } from '../src/core/extra.js';

test('咕值颜色界限：灰<100 / 蓝100 / 绿120 / 橙170 / 红230', () => {
  assert.equal(guzhiColorClass(0), 'gray');
  assert.equal(guzhiColorClass(99), 'gray');
  assert.equal(guzhiColorClass(100), 'blue');
  assert.equal(guzhiColorClass(119), 'blue');
  assert.equal(guzhiColorClass(120), 'green');
  assert.equal(guzhiColorClass(169), 'green');
  assert.equal(guzhiColorClass(170), 'orange');
  assert.equal(guzhiColorClass(229), 'orange');
  assert.equal(guzhiColorClass(230), 'red');
  assert.equal(guzhiColorClass(500), 'red');
});

test('guzhiLevel 与 guzhiColorClass 的界限一致', () => {
  for (const total of [0, 50, 99, 100, 119, 120, 169, 170, 229, 230, 500]) {
    const lv = guzhiLevel(total);
    const color = guzhiColorClass(total);
    assert.equal(lv.class, `gz-${color}`, `total=${total}`);
  }
  assert.deepEqual(GUZHI_LEVELS.map(l => l[0]), [100, 120, 170, 230]);
  assert.equal(guzhiLevel(99).name, '灰名');
  assert.equal(guzhiLevel(100).name, '蓝名');
  assert.equal(guzhiLevel(230).name, '红名');
});

test('练习情况：低难度 5 题不再满分，按难度权重饱和增长', () => {
  assert.equal(PRACTICE_WEIGHTS.length, 10);
  assert.equal(PRACTICE_WEIGHTS[0], 0);
  assert.equal(practiceScore(0), 0);
  // 5 道低于青的题（如 4 档×3 + 5 档×1 + 2 档×1）权重 25 → 8 分
  assert.equal(practiceScore(25), 8);
  assert.equal(practiceScore(1), 0);
  assert.equal(practiceScore(100) < 35, true);
  assert.equal(practiceScore(100) > practiceScore(25), true);
  assert.equal(practiceScore(10000), 100);
});
