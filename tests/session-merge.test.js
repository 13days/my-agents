'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMergePayload } = require('../core/session-merge');

test('short source session merges in full with metadata, tool paths, and links', () => {
  const out = buildMergePayload({
    source: { id: 'src-1111', title: '方案讨论', engine: 'codex', machineId: 'devbox', cwd: '/repo', gitBranch: 'feat/a' },
    target: { id: 'tgt-2222', title: '主实现' },
    messages: [
      { role: 'user', text: '我们对比一下方案 A 和 B' },
      { role: 'assistant', text: '结论是选方案 B，延迟更低。', tools: [{ name: 'Read', input: { file_path: 'core/router.js' } }] },
    ],
    links: [{ label: '评测文档', url: 'https://example.com/doc/1' }],
    note: '合进来后按方案 B 改代码',
  });
  assert.equal(out.stats.mode, 'full');
  assert.equal(out.stats.totalMessages, 2);
  assert.equal(out.stats.omittedMiddle, 0);
  assert.match(out.context, /\[my-agents 会话合入上下文\]/);
  assert.match(out.context, /源会话标题：方案讨论/);
  assert.match(out.context, /引擎：codex · 机器：devbox/);
  assert.match(out.context, /core\/router\.js/);
  assert.match(out.context, /https:\/\/example\.com\/doc\/1/);
  assert.match(out.context, /结论是选方案 B/);
  assert.match(out.prompt, /合进来后按方案 B 改代码/);
});

test('oversized source session switches to 3-part window preserving head, middle index, and tail within budget', () => {
  const messages = [];
  messages.push({ role: 'user', text: 'INITIAL_GOAL_CONSTRAINT_KEEP_ME: 必须兼容旧版节点' });
  messages.push({ role: 'assistant', text: 'INITIAL_ACK: 收到，兼容旧版节点。' });
  for (let i = 1; i <= 40; i++) {
    messages.push({ role: 'user', text: `中间提问第 ${i} 轮：` + 'a'.repeat(500) });
    messages.push({ role: 'assistant', text: `中间结论第 ${i} 轮：` + 'b'.repeat(500) });
  }
  messages.push({ role: 'user', text: 'FINAL_QUESTION_KEEP_ME: 最后确认发布步骤' });
  messages.push({ role: 'assistant', text: 'FINAL_DECISION_KEEP_ME: 先灰度 sgdev 再发 devbox 和 Mac。' });

  const out = buildMergePayload({
    source: { id: 'src-long', title: '超长讨论', engine: 'claude', machineId: 'mac' },
    messages,
    maxChars: 10000,
  });
  assert.equal(out.stats.mode, 'windowed');
  assert.ok(out.context.length <= 10000, `expected <= 10000, got ${out.context.length}`);
  assert.ok(out.stats.omittedMiddle > 0);
  assert.match(out.context, /INITIAL_GOAL_CONSTRAINT_KEEP_ME/);
  assert.match(out.context, /中间过程索引/);
  assert.match(out.context, /FINAL_DECISION_KEEP_ME/);
  assert.match(out.context, /src-long/);
});

test('incremental repeated merges deliver only new turns and return empty when nothing changed', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { createSessionMergeStore } = require('../core/session-merge');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-store-'));
  const store = createSessionMergeStore(dir);
  const initial = [
    { role: 'user', text: '第一轮问题' },
    { role: 'assistant', text: '第一轮结论' },
  ];
  const first = buildMergePayload({ source: { id: 's1', title: '讨论' }, messages: initial, sinceIndex: 0 });
  assert.equal(first.empty, false);
  assert.equal(first.stats.incremental, false);
  store.record('t1', 's1', { mergedCount: first.stats.totalMessages, sourceTitle: '讨论' });

  // No new messages -> empty
  const prev = store.get('t1', 's1');
  const dup = buildMergePayload({ source: { id: 's1', title: '讨论' }, messages: initial, sinceIndex: prev.mergedCount });
  assert.equal(dup.empty, true);
  assert.equal(dup.stats.newMessages, 0);
  assert.equal(dup.stats.alreadyMerged, 2);

  // Two new messages added -> only #3 and #4 included
  const grown = [...initial, { role: 'user', text: '第二轮补充' }, { role: 'assistant', text: '第二轮新结论' }];
  const second = buildMergePayload({ source: { id: 's1', title: '讨论' }, messages: grown, sinceIndex: prev.mergedCount });
  assert.equal(second.empty, false);
  assert.equal(second.stats.incremental, true);
  assert.equal(second.stats.newMessages, 2);
  assert.equal(second.stats.alreadyMerged, 2);
  assert.doesNotMatch(second.context, /第一轮问题/);
  assert.match(second.context, /【#3 用户】/);
  assert.match(second.context, /第二轮新结论/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildDuplicatePayload wraps source history as an independent forked session copy', () => {
  const { buildDuplicatePayload } = require('../core/session-merge');
  const out = buildDuplicatePayload({
    source: { id: 'orig-999', title: '线上排查', engine: 'claude', machineId: 'sgdev', cwd: '/repo' },
    messages: [
      { role: 'user', text: '先查一下日志' },
      { role: 'assistant', text: '已定位到上游超时。' },
    ],
    note: '沿着方案二验证一下',
  });
  assert.equal(out.stats.mode, 'full');
  assert.equal(out.stats.totalMessages, 2);
  assert.match(out.context, /\[my-agents 会话副本上下文\]/);
  assert.match(out.context, /已定位到上游超时/);
  assert.match(out.prompt, /创建的独立副本/);
  assert.match(out.prompt, /沿着方案二验证一下/);
});
