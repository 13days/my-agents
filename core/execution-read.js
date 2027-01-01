// Read-only recovery on the executor. Never use the session's latest job as
// evidence of delivery, or promote a recovered job to a writable owner.
function createExecutionRead({ store, manager, self, authorize }) {
  function exact(sessionId, jobId) {
    const row = store.byId(jobId);
    const run = row?.sessionId === sessionId && row.node === 'local' && manager.get(jobId);
    const meta = run?.job?.meta;
    if (!meta || meta.jobId !== jobId || meta.sessionId !== sessionId || meta.machineId !== self() || run.node !== 'local') {
      throw Object.assign(Error('原执行任务不存在或不匹配'), {status:409});
    }
    return run;
  }

  function accepted({ messageId, sessionId, jobId, machineId }, im) {
    if (!messageId || (machineId && machineId !== self())) return;
    const row = im && !jobId ? store.uniqueDelivery(messageId) : store.byDelivery(messageId);
    const meta = row?.jobMeta;
    if (!meta || row.node !== 'local' || meta.machineId !== self() || row.id !== meta.jobId ||
        row.sessionId !== meta.sessionId || !row.sessionId || row.uncertainIds?.includes(messageId) ||
        !store.acceptedByJob(row.id, messageId)) return;
    // A newly created session may acquire a different native ID at startup.
    const first = row.messageId === messageId;
    if (sessionId && row.sessionId !== sessionId && !(first && row.requestedId === sessionId)) return;
    if (jobId && row.id !== jobId && (im || meta.resumedFrom !== jobId)) return;
    return meta;
  }

  function receipt(request) {
    const meta = accepted(request, false);
    if (!meta) {
      // A failed reservation is not evidence by itself. Only the executor's
      // explicit pre-delivery refusal may release an untouched draft.
      const {messageId, machineId, sessionId, jobId} = request;
      const row = messageId && store.byDelivery(messageId);
      if (!row || row.delivery !== 'not_sent' || row.state !== 'failed' || row.messageId !== messageId ||
          row.jobMeta || row.messageIds?.length || row.uncertainIds?.length || row.node !== 'local' ||
          row.machineId !== self() || (machineId && machineId !== self()) ||
          (sessionId && sessionId !== row.requestedId) || (jobId && jobId !== row.id && jobId !== row.resumedFrom) ||
          store.uniqueDelivery(messageId)?.id !== row.id) return {delivery:'unknown'};
      authorize(request, 'chat.receipt', {...row,sessionId:row.requestedId,jobId:row.id});
      return {delivery:'not_sent', machineId:self(), messageId, jobId:row.id,
        ...(row.requestedId && {sessionId:row.requestedId}), ...(row.resumedFrom && {resumedFrom:row.resumedFrom})};
    }
    authorize(request, 'chat.receipt', meta);
    const { machineId, sessionId, jobId, resumedFrom } = meta;
    return { delivery:'accepted', machineId, sessionId, jobId, messageId:request.messageId, ...(resumedFrom && {resumedFrom}) };
  }

  async function recoverTurn(request) {
    if (!request.machineId || !request.sessionId || request.grantId) return null;
    const meta = accepted(request, true);
    if (!meta) return null;
    const { jobId, sessionId } = meta;
    const run = exact(sessionId, jobId);
    return { ...await run.job.page(request.after ?? 0), jobId, sessionId };
  }
  return { exact, receipt, recoverTurn };
}
module.exports = { createExecutionRead };
