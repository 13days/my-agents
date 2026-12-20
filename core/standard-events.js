// Standardized agent event protocol (init / step_update / result) projected
// losslessly from my-agents internal run/job events so Web, Feishu, Remote CLI,
// external agents and ACP share one consistent progress and terminal contract.

const { turnOutcome, modelProgress, isModelPhase } = require('../conversation-state');
const STANDARD_PROTOCOL_VERSION = 1;

const TERMINAL_STATUS = Object.freeze({
  SUCCESS: 'SUCCESS',
  ERROR: 'ERROR',
  CANCELED: 'CANCELED',
  INTERRUPTED: 'INTERRUPTED',
  WAITING: 'WAITING',
  UNKNOWN: 'UNKNOWN',
});

const BLOCKING_WARNING_KINDS = new Set(['native_background', 'native_summary', 'waiting_children']);

function mapRunStateToStatus(state, data = {}) {
  if (data.delivery === 'unknown') return TERMINAL_STATUS.UNKNOWN;
  if (data.isError || data.error) return TERMINAL_STATUS.ERROR;
  if (data.terminalInterrupted || data.stopped) return TERMINAL_STATUS.CANCELED;
  if (data.terminalTakeover) return TERMINAL_STATUS.UNKNOWN;
  if (data.interrupted) return TERMINAL_STATUS.INTERRUPTED;
  switch (state) {
    case 'completed': return TERMINAL_STATUS.SUCCESS;
    case 'failed': return TERMINAL_STATUS.ERROR;
    case 'cancelled': return TERMINAL_STATUS.CANCELED;
    case 'unknown': return TERMINAL_STATUS.UNKNOWN;
    case 'preparing':
    case 'preparing_workspace':
    case 'running':
      return TERMINAL_STATUS.WAITING;
    default:
      return TERMINAL_STATUS.UNKNOWN;
  }
}

function makeInitEvent(meta = {}) {
  return {
    event: 'init',
    protocolVersion: STANDARD_PROTOCOL_VERSION,
    runId: meta.jobId || meta.id || null,
    sessionId: meta.sessionId || null,
    engine: meta.engine || null,
    machineId: meta.machineId || meta.node || 'local',
    parentRunId: meta.parentRunId || null,
    rootRunId: meta.rootRunId || meta.jobId || meta.id || null,
    kind: meta.kind || 'foreground',
    timestamp: meta.timestamp || new Date().toISOString(),
  };
}

function isoTime(value) {
  if (!value) return new Date().toISOString();
  if (typeof value === 'number') return new Date(value).toISOString();
  return String(value);
}

// Project a single internal journal/job event into 0..1 standard protocol event.
function projectStandardEvent(raw, ctx = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const event = raw.event;
  const data = raw.data || {};
  const seq = raw.seq || 0;
  const runId = ctx.runId || ctx.jobId || data.jobId || null;
  const turnId = data.messageId || data.id || ctx.turnId || null;
  const timestamp = isoTime(data.timestamp || raw.timestamp);

  if (event === 'meta') {
    return makeInitEvent({ ...ctx, ...data, timestamp });
  }
  if (event === 'input') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'active',
      step: {
        type: 'message',
        role: 'user',
        summary: String(data.prompt || '').slice(0, 200),
      },
      timestamp,
    };
  }
  if (event === 'turn') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'active',
      step: {
        type: 'status',
        name: 'turn',
        summary: data.inserted ? '补充消息已插入' : '开始处理',
      },
      timestamp,
    };
  }
  if (event === 'reasoning') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'active',
      step: {
        type: 'reasoning',
        id: data.id || null,
        summary: String(data.text || '').slice(0, 300),
      },
      timestamp,
    };
  }
  if (event === 'tool') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'active',
      step: {
        type: 'tool',
        id: data.id || null,
        name: data.name || 'tool',
        parameters: data.input || {},
        ...(data.model && { model:data.model, modelSource:data.modelSource }),
      },
      timestamp,
    };
  }
  if (event === 'tool_result') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'done',
      step: {
        type: 'tool',
        id: data.id || null,
        name: data.name || undefined,
        ...(data.model && { model:data.model, modelSource:data.modelSource }),
        isError: !!data.isError,
        output: typeof data.output === 'string' ? data.output.slice(0, 1000) : data.output,
      },
      timestamp,
    };
  }
  if (event === 'subtask_started' || event === 'subtask_finished') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: event === 'subtask_started' ? 'active' : 'done',
      step: {
        type: 'subagent',
        id: data.taskId || data.id || null,
        name: data.name || data.kind || 'subtask',
        kind: data.kind || 'background',
        blocksParentCompletion: data.blocksParentCompletion !== undefined ? !!data.blocksParentCompletion : data.kind !== 'daemon',
        isError: !!data.isError,
        summary: data.summary || '',
      },
      timestamp,
    };
  }
  if (event === 'permission') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'active',
      step: {
        type: 'permission',
        id: data.id || null,
        name: data.tool || 'tool',
        summary: data.description || '',
        parameters: data.input || {},
        ...(data.model && { model:data.model, modelSource:data.modelSource }),
      },
      timestamp,
    };
  }
  if (event === 'permission_resolved') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'done',
      step: {
        type: 'permission',
        id: data.id || null,
        behavior: data.behavior || 'resolved',
        automatic: !!data.automatic,
      },
      timestamp,
    };
  }
  if (modelProgress(event, data)) {
    return {
      event: 'step_update', runId, turnId, seq, timestamp, state: 'active',
      step: { type: 'status', name: 'model_progress', characters: data.characters, ...(isModelPhase(data.phase) && { phase: data.phase }) },
    };
  }
  if (event === 'warning') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'active',
      step: {
        type: BLOCKING_WARNING_KINDS.has(data.kind) ? 'subagent' : 'status',
        name: data.kind || 'warning',
        summary: String(data.warning || '').slice(0, 500),
      },
      timestamp,
    };
  }
  if (event === 'text') {
    return {
      event: 'step_update',
      runId,
      turnId,
      seq,
      state: 'active',
      step: {
        type: 'message',
        role: 'assistant',
        delta: String(data.text || ''),
      },
      timestamp,
    };
  }
  if (event === 'done') {
    const outcome = turnOutcome(data);
    const status = mapRunStateToStatus(outcome.state,data);
    return {
      event: 'result',
      runId,
      turnId,
      seq,
      status,
      response: outcome.finalText,
      artifacts: outcome.artifacts,
      ...(data.error ? { error: data.error } : {}),
      ...(data.usage ? { usage: data.usage } : {}),
      ...(data.durationMs !== undefined ? { durationMs: data.durationMs } : {}),
      ...(data.turns !== undefined ? { numTurns: data.turns } : {}),
      timestamp,
    };
  }
  if (event === 'error') {
    return {
      event: 'result',
      runId,
      turnId,
      seq,
      status: data.delivery === 'unknown' ? TERMINAL_STATUS.UNKNOWN : TERMINAL_STATUS.ERROR,
      error: data.error || '执行失败',
      artifacts: [],
      timestamp,
    };
  }
  if (event === 'stopped') {
    return {
      event: 'result',
      runId,
      turnId,
      seq,
      status: TERMINAL_STATUS.CANCELED,
      artifacts: [],
      timestamp,
    };
  }
  if (event === 'end') {
    return {
      event: 'result',
      runId,
      turnId,
      seq,
      status: data.state === 'unknown' ? TERMINAL_STATUS.UNKNOWN : mapRunStateToStatus(ctx.state || data.state, data),
      artifacts: [],
      timestamp,
    };
  }
  return null;
}

function isBlockingSubtaskWarning(event, data = {}) {
  if (event === 'subtask_started') return data.blocksParentCompletion !== undefined ? !!data.blocksParentCompletion : data.kind !== 'daemon';
  if (event === 'warning') return BLOCKING_WARNING_KINDS.has(data.kind);
  return false;
}

// Create a lightweight tracker for blocking subtasks (foreground/background vs daemon)
// so both chat-job and Feishu cards share identical completion semantics.
function createSubtaskTracker() {
  const active = new Map();
  let warningBlocking = false;
  return {
    apply(event, data = {}) {
      if (event === 'subtask_started') {
        const id = data.taskId || data.id;
        const blocks = data.blocksParentCompletion !== undefined ? !!data.blocksParentCompletion : data.kind !== 'daemon';
        if (id && blocks) active.set(id, { id, name: data.name || data.kind || 'subtask', kind: data.kind || 'background', startedAt: Date.now() });
      } else if (event === 'subtask_finished') {
        const id = data.taskId || data.id;
        if (id) active.delete(id);
      } else if (event === 'warning' && BLOCKING_WARNING_KINDS.has(data.kind)) {
        warningBlocking = true;
      } else if (event === 'done' || event === 'error' || event === 'stopped' || event === 'end') {
        warningBlocking = false;
        active.clear();
      }
    },
    get blockingCount() { return active.size + (warningBlocking && !active.size ? 1 : 0); },
    get hasBlocking() { return active.size > 0 || warningBlocking; },
    list() { return [...active.values()]; },
  };
}

module.exports = {
  STANDARD_PROTOCOL_VERSION,
  TERMINAL_STATUS,
  BLOCKING_WARNING_KINDS,
  mapRunStateToStatus,
  makeInitEvent,
  projectStandardEvent,
  isBlockingSubtaskWarning,
  createSubtaskTracker,
};
