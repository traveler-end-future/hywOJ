import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../src/db.js';
import { pauseJudge, enqueueJob, judgeQueueStatus, stopAllJudges } from '../src/core/judge.js';

initDb();

test('评测队列状态返回等待队列与运行中任务的可视条目', () => {
  pauseJudge(true);
  try {
    enqueueJob({
      sid: 990001, pid: 12, code: 'print(1)', language: 'python3',
      uid: 34, username: 'alice', rejudge: true, no_binary: true,
    });
    enqueueJob({
      sid: 990002, pid: 13, code: 'print(2)', language: 'cpp14',
      uid: 35, username: 'bob',
    });
    const st = judgeQueueStatus();
    assert.equal(st.paused, true);
    assert.equal(st.queued, 2);
    assert.equal(st.queue_items.length, 2);
    assert.equal(st.queue_items[0].sid, 990001);
    assert.equal(st.queue_items[0].pid, 12);
    assert.equal(st.queue_items[0].uid, 34);
    assert.equal(st.queue_items[0].username, 'alice');
    assert.equal(st.queue_items[0].language, 'python3');
    assert.equal(st.queue_items[0].rejudge, true);
    assert.equal(st.queue_items[0].full, true);
    assert.ok(st.queue_items[0].enqueued_at > 0);
    // 队列摘要不泄露源代码
    assert.equal(st.queue_items[0].code, undefined);
    assert.equal(st.queue_items[1].sid, 990002);
    assert.equal(st.queue_items[1].rejudge, false);
    assert.equal(st.queue_items[1].full, false);
    assert.equal(st.queue_items_truncated, 0);
    assert.ok(Array.isArray(st.running_items));
    assert.equal(st.running_items.length, 0);
    stopAllJudges();
    assert.equal(judgeQueueStatus().queued, 0);
  } finally {
    pauseJudge(false);
  }
});
