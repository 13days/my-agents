const path = require('node:path');
const { updateJsonLines, detachString } = require('./incremental-jsonl');

const validId = id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
const filters = {
  // API captures can contain copies of a whole conversation. Only transcript events count.
  skip: head => head.subarray(0, 20).toString().startsWith('{"type":"api-request'),
  acceptLine: line => /"(?:Monitor|TaskStop|taskId|task_id|task-notification|task_notification)"/.test(line),
};

function monitorState(sessionId) { return { sessionId, calls: new Map(), items: new Map() }; }

function consume(state, row) {
  if (row.isSidechain || row.parent_tool_use_id || (row.sessionId && row.sessionId !== state.sessionId)) return;
  const content = row.message?.content;
  if (row.type === 'assistant' && Array.isArray(content)) {
    for (const block of content) {
      if (block?.type !== 'tool_use' || !validId(block.id)) continue;
      if (block.name === 'Monitor') {
        const description = typeof block.input?.description === 'string' ? block.input.description.trim().slice(0, 300) : '';
        state.calls.set(block.id, { description: detachString(description) });
      } else if (block.name === 'TaskStop' && validId(block.input?.task_id)) {
        state.calls.set(block.id, { stop: block.input.task_id });
      }
    }
    return;
  }
  if (row.type !== 'user') return;
  const time = Date.parse(row.timestamp);
  if (!Number.isFinite(time)) return;
  if (row.origin?.kind === 'task-notification' || row.turnOrigin === 'task_notification') {
    const text = Array.isArray(content) ? content.filter(b => b?.type === 'text').map(b => b.text).join('\n') : content;
    if (typeof text !== 'string' || !text.trimStart().startsWith('<task-notification>')) return;
    // The event and summary bodies are tool output, and can mention other tasks or statuses.
    const header = text.split(/<(?:summary|event|output)>/, 1)[0];
    const item = state.items.get(header.match(/<task-id>([\w-]+)<\/task-id>/)?.[1]);
    const status = header.match(/<status>(completed|failed|stopped|cancelled|timed_out)<\/status>/)?.[1];
    if (item && status) {
      item.state = status === 'cancelled' ? 'stopped' : status;
      item.updatedAt = time;
    }
    return;
  }
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (block?.type !== 'tool_result') continue;
    const call = state.calls.get(block.tool_use_id);
    if (!call) continue;
    state.calls.delete(block.tool_use_id);
    const result = row.toolUseResult;
    if (block.is_error || !result) continue;
    if (call.stop) {
      const item = state.items.get(call.stop);
      if (item && result.task_id === call.stop) Object.assign(item, { state: 'stopped', updatedAt: time });
    } else if (validId(result.taskId) && !state.items.has(result.taskId)) {
      const timeout = result.timeoutMs;
      const expiresAt = Number.isSafeInteger(timeout) && timeout > 0 && time + timeout <= 8.64e15 ? time + timeout : null;
      state.items.set(result.taskId, { id: result.taskId, sessionId: state.sessionId, engine: 'claude', description: call.description,
        state: 'started', createdAt: time, updatedAt: time, expiresAt });
    }
  }
}

function monitorAtTime(item, now) {
  return item.state === 'started' && item.expiresAt && item.expiresAt <= now ? { ...item, state: 'deadline_passed' } : { ...item };
}

// Incrementally project native records on the history worker. A launch receipt proves
// the start time only. The deadline alone cannot prove why or when the process exited.
function createClaudeMonitorIndex() {
  const cache = new Map();
  return function list(files, now = Date.now()) {
    const monitors = [];
    const live = new Set(files);
    for (const file of cache.keys()) if (!live.has(file)) cache.delete(file);
    for (const file of live) {
      const sessionId = path.basename(file, '.jsonl');
      const state = updateJsonLines(file, cache.get(file), () => monitorState(sessionId), consume, filters);
      if (!state) { cache.delete(file); continue; }
      cache.set(file, state);
      for (const item of state.items.values()) monitors.push(monitorAtTime(item, now));
    }
    return monitors.sort((a, b) => b.createdAt - a.createdAt);
  };
}

module.exports = { createClaudeMonitorIndex, monitorState, monitorAtTime, consumeMonitorRow: consume };
