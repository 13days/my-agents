const conversation = require('./conversation-state');

const id = value => typeof value === 'string' && !!value.trim();
function recoverable(panel, saved) {
  return typeof panel.recoverTurn === 'function' && [saved.sessionId, saved.messageId, saved.machineId].every(id) &&
    (saved.jobId == null || id(saved.jobId)) && (saved.machineId !== 'local' || panel.machineId?.() === 'local');
}

// The cursor belongs to this observer, not the session. Start from zero after
// restart so a truncated card preview is never used as the prefix of a reply.
function createTaskReplay(saved) {
  const { machineId, messageId } = saved;
  const target = { machineId, messageId, sessionId: saved.sessionId, jobId: saved.jobId };
  const view = conversation.create();
  let after = 0, changed = false, seen = false;
  function apply(page) {
    if (!id(page?.jobId) || (target.jobId && page.jobId !== target.jobId) ||
        (page.machineId != null && page.machineId !== machineId) || (page.messageId != null && page.messageId !== messageId) ||
        !Array.isArray(page.rows) || !Number.isSafeInteger(page.sequence) || page.sequence < after ||
        typeof page.closed !== 'boolean' || (!page.rows.length && page.sequence !== after) ||
        page.rows.some((row, i) => row?.seq !== after + i + 1 || row.seq > page.sequence)) return 'unknown';
    // Only the executor can resolve a provisional ID after a lost first receipt.
    if (page.sessionId != null && page.sessionId !== target.sessionId) {
      if (!saved.awaitingReceipt || target.jobId || !id(page.sessionId)) return 'unknown';
      target.sessionId = page.sessionId;
    }
    target.jobId = page.jobId;
    for (const { event, data, seq } of page.rows) {
      after = seq;
      const input = event === 'input' || event === 'turn';
      if (!data || (data.messageId || (input && data.id)) !== messageId || data.autonomous) continue;
      seen = changed = true;
      // Do not replay an approval payload, resubmit notStarted inputs or run
      // any of the live listener's other side effects.
      if (event === 'permission') {
        view.phase = '等待授权，请在面板核对当前任务';
      } else if (event === 'error' && data.delivery === 'unknown') {
        view.phase = '结果待核对';
      } else if (event === 'status' && data.kind === 'response_model') {
        view.reportedModel = data.model;
      } else {
        conversation.apply(view, event, data);
      }
      if (view.done) return 'terminal';
    }
    if (after < page.sequence) return 'more';
    if (page.closed || !seen) return 'unknown';
    if (!changed) return 'idle';
    changed = false;
    return 'progress';
  }
  return { view, target, request: () => ({ ...target, after }), apply };
}

module.exports = { recoverable, createTaskReplay };
