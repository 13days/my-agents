const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { projectStandardEvent, makeInitEvent, TERMINAL_STATUS, createSubtaskTracker } = require('../core/standard-events');
const { createRunStore } = require('../core/run-store');
const { createChatJob } = require('../core/chat-job');
const { create: createView, apply: applyView } = require('../conversation-state');

test('standard-events projects internal events to init / step_update / result', () => {
  const init = makeInitEvent({ id: 'run-1', sessionId: 'sess-1', engine: 'claude', machineId: 'mac' });
  assert.equal(init.event, 'init');
  assert.equal(init.protocolVersion, 1);

  const toolStart = projectStandardEvent({ seq: 2, event: 'tool', data: { id: 't1', name: 'Bash', input: { command: 'ls' }, messageId: 'm1' } }, { runId: 'run-1' });
  assert.equal(toolStart.event, 'step_update');
  assert.equal(toolStart.state, 'active');
  assert.equal(toolStart.step.type, 'tool');
  assert.equal(toolStart.step.name, 'Bash');

  const toolDone = projectStandardEvent({ seq: 3, event: 'tool_result', data: { id: 't1', output: 'ok', isError: false, messageId: 'm1' } }, { runId: 'run-1' });
  assert.equal(toolDone.state, 'done');
  assert.equal(toolDone.step.isError, false);

  const done = projectStandardEvent({ seq: 4, event: 'done', data: { messageId: 'm1', finalText: 'All good', durationMs: 1200 } }, { runId: 'run-1' });
  assert.equal(done.event, 'result');
  assert.equal(done.status, TERMINAL_STATUS.SUCCESS);
  assert.equal(done.response, 'All good');

  const err = projectStandardEvent({ seq: 5, event: 'error', data: { messageId: 'm1', error: 'boom' } }, { runId: 'run-1' });
  assert.equal(err.status, TERMINAL_STATUS.ERROR);
});

test('run-store tracks parent/child task trees, daemon vs blocking children, and secondary indexes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-tree-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createRunStore({ dir });

  const parent = store.begin({ engine: 'claude', node: 'local' }, { messageId: 'msg-parent-001', prompt: 'run parent' });
  assert.equal(parent.rootRunId, parent.id);
  assert.equal(parent.kind, 'foreground');
  assert.equal(store.byMessage('msg-parent-001').id, parent.id);
  assert.equal(store.hasMessage('msg-parent-001'), true);

  const bgChild = store.begin({ parentRunId: parent.id, kind: 'background', engine: 'claude', node: 'local' }, { messageId: 'msg-child-bg1', prompt: 'bg work' });
  const daemonChild = store.begin({ parentRunId: parent.id, kind: 'daemon', engine: 'claude', node: 'local' }, { messageId: 'msg-child-dm1', prompt: 'dev server' });

  assert.equal(bgChild.rootRunId, parent.id);
  assert.equal(bgChild.blocksParentCompletion, true);
  assert.equal(daemonChild.blocksParentCompletion, false);
  assert.equal(store.childRuns(parent.id).length, 2);
  assert.equal(store.blockingChildren(parent.id).length, 1);
  assert.equal(store.hasBlockingChildren(parent.id), true);

  store.update(bgChild.id, { state: 'completed' });
  assert.equal(store.hasBlockingChildren(parent.id), false);
});

test('chat-job and conversation-state delay completion while blocking subtasks are active but ignore daemon subtasks', () => {
  const tracker = createSubtaskTracker();
  tracker.apply('subtask_started', { taskId: 'bg-1', kind: 'background' });
  tracker.apply('subtask_started', { taskId: 'srv-1', kind: 'daemon' });
  assert.equal(tracker.blockingCount, 1);
  assert.equal(tracker.hasBlocking, true);
  tracker.apply('subtask_finished', { taskId: 'bg-1' });
  assert.equal(tracker.hasBlocking, false);

  const job = createChatJob({ jobId: 'job-1', sessionId: 'sess-1', engine: 'claude' });
  job.publish('subtask_started', { taskId: 'sub-1', kind: 'background' });
  assert.equal(job.canComplete(), false);
  job.publish('subtask_finished', { taskId: 'sub-1' });
  assert.equal(job.canComplete(), true);

  const view = createView();
  applyView(view, 'input', { id: 'm1', prompt: 'hi' });
  applyView(view, 'subtask_started', { taskId: 'sub-1', kind: 'background' });
  applyView(view, 'done', { messageId: 'm1', finalText: 'partial' });
  assert.equal(view.done, false);
  assert.equal(view.phase, '等待后台任务');
  applyView(view, 'subtask_finished', { taskId: 'sub-1' });
  assert.equal(view.done, true);
  assert.equal(view.phase, '已完成');
});

test('standard events show model recovery without adding assistant text and distinguish stop from steer', () => {
  const event=(event,data)=>projectStandardEvent({seq:5,event,data:{messageId:'turn',...data}},{runId:'job'});
  const progress=event('status',{kind:'model_progress',characters:12,text:'private'});
  assert.equal(progress.event,'step_update');
  assert.equal(progress.state,'active');
  assert.deepEqual(progress.step,{type:'status',name:'model_progress',characters:12});
  assert.deepEqual(event('status',{kind:'model_progress',characters:12,phase:'compacting',text:'private'}).step,
    {...progress.step,phase:'compacting'});
  assert.deepEqual(event('status',{kind:'model_progress',characters:12,phase:'untrusted'}).step,progress.step);
  assert.equal(event('done',{interrupted:true,stopped:true}).status,TERMINAL_STATUS.CANCELED);
  assert.equal(event('done',{interrupted:true}).status,TERMINAL_STATUS.INTERRUPTED);
});
