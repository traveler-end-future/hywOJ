import test from 'node:test';
import assert from 'node:assert/strict';
import { guzhiColorClass, GUZHI_LEVELS } from '../src/auth.js';
import { guzhiLevel } from '../src/core/extra.js';

test('估值颜色界限：灰<120 / 蓝120 / 绿160 / 橙210 / 红270', () => {
  assert.equal(guzhiColorClass(0), 'gray');
  assert.equal(guzhiColorClass(119), 'gray');
  assert.equal(guzhiColorClass(120), 'blue');
  assert.equal(guzhiColorClass(159), 'blue');
  assert.equal(guzhiColorClass(160), 'green');
  assert.equal(guzhiColorClass(209), 'green');
  assert.equal(guzhiColorClass(210), 'orange');
  assert.equal(guzhiColorClass(269), 'orange');
  assert.equal(guzhiColorClass(270), 'red');
  assert.equal(guzhiColorClass(500), 'red');
});

test('guzhiLevel 与 guzhiColorClass 的界限一致', () => {
  for (const total of [0, 50, 100, 119, 120, 159, 160, 209, 210, 269, 270, 500]) {
    const lv = guzhiLevel(total);
    const color = guzhiColorClass(total);
    assert.equal(lv.class, `gz-${color}`, `total=${total}`);
  }
  assert.deepEqual(GUZHI_LEVELS.map(l => l[0]), [120, 160, 210, 270]);
  assert.equal(guzhiLevel(119).name, '灰名');
  assert.equal(guzhiLevel(120).name, '蓝名');
  assert.equal(guzhiLevel(270).name, '红名');
});
