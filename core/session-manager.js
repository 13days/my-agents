const crypto = require('crypto');
const { createChatJob } = require('./chat-job');
const { prepareHandoff } = require('./session-handoff');
const { imageContent } = require('./chat-input');
const { turnOutcome } = require('../conversation-state');

const MESSAGE_ID = /^[\w-]{8,100}$/;
const SESSION_ID = /^[a-zA-Z0-9-]{8,100}$/;
const httpError = (status, message) => Object.assign(new Error(message), { status });

// Engine-neutral runtime for panel-started sessions. Channels (web, Feishu, …)
// call these functions directly; engines are reached only through the registry.
//
// Every run publishes the same event vocabulary (see core/events.js) into a
// replayable job so a reconnecting client resumes where it left off.
function createSessionManager({ registry, history, stallMs = 90 * 1000, idleMs = 3 * 60 * 1000, retentionMs = 5 * 60 * 1000, readyTimeoutMs = 90000, ensureNode = async () => {}, resolveLocation = null, releaseLegacy = null, resolveModel = null, resolveToolModel = null, runStore = null, remoteOwner = null, executionEnv = null, confirmLocalStop = false, admitWork = () => {}, log = console }) {
  const runs = new Map(), resumingInputs = new Map();
  const aliases = new Map(), handoffAliases = new Set(), preparations = new Map();
  // Only successful opens establish canonical directories. Never reuse a hint
  // supplied by the browser or a failed preparation as a verified path.
  const verified = new Map();
  // Only live terminal events can create notices. Keep a bounded, volatile
  // window for background tabs and short turns between activity samples.
  const replies = [];
  function recentReplies() {
    const now = Date.now();
    while (replies.length && now - replies[0].at > 120000) replies.shift();
    return replies.map(({at,...row}) => ({...row,ageMs:Math.max(0,now-at)}));
  }
  function rememberDirectory(meta) {
    if (!meta?.sessionId || !meta.cwd || meta.node === 'local') return;
    verified.delete(meta.sessionId);
    verified.set(meta.sessionId, { node:meta.node, engine:meta.engine, cwd:meta.cwd });
    if (verified.size > 500) verified.delete(verified.keys().next().value);
  }
  runStore?.recover();
  for (const row of runStore?.list() || []) {
    if (!row.sessionId) continue;
    if (verified.size < 500 && !verified.has(row.sessionId)) rememberDirectory(row.jobMeta);
    const handoff = row.jobMeta?.handoff;
    for (const source of [row.requestedId, handoff?.previousSessionId]) {
      if (!source || aliases.has(source)) continue;
      aliases.set(source, row.sessionId);
      if (handoff) handoffAliases.add(source);
    }
  }
  // An original with an implicit CLI fork remains addressable; explicit moves follow the chain.
  function resolveId(id) {
    const seen = new Set();
    while (aliases.has(id) && aliases.get(id) !== id && !seen.has(id)) {
      if (!handoffAliases.has(id) && history.isOriginal?.(id)) break;
      seen.add(id);
      id = aliases.get(id);
    }
    return id;
  }
  const live = run => run && !run.job.closed;
  // An engine that reports idle while a turn is still open, with no events for a while, lost
  // that turn (rejected input, crashed writer…). End it rather than let clients wait forever.
  function sweepStalled() {
    for (const run of runs.values()) {
      if (!live(run) || !run.job.openTurns().length) continue;
      let busy = true; try { busy = !!run.session.busy; } catch {}
      if (!busy && Date.now() - run.job.lastEventAt >= stallMs) {
        const error = '引擎已空闲，但本轮没有收到完成结果；请查看最近对话核对后再继续';
        for (const messageId of run.job.openTurns()) { run.job.publish('error', { messageId, error, abandoned: true }); try { history.record?.(run.id, 'error', { messageId, error }); } catch {} }
      }
    }
  }
  const stallTimer = setInterval(sweepStalled, Math.max(1000, Math.min(15000, stallMs / 3))); stallTimer.unref?.();

  const validateInput = input => {
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    const context = typeof input.context === 'string' ? input.context : '';
    if (context.length > 48000) throw httpError(400, '发送上下文过长');
    let images;
    try { images = imageContent(input.images); } catch (e) { throw httpError(400, e.message); }
    if ((!prompt && !images.length) || prompt.length > 20000) throw httpError(400, '请输入不超过 20000 字的内容，或附带图片');
    const messageId = typeof input.messageId === 'string' && MESSAGE_ID.test(input.messageId) ? input.messageId : crypto.randomUUID();
    return { prompt, context, images: input.images || [], messageId };
  };

  const MAX_RECOVERED_RUNS = 64;
  // Historical job IDs and conversation aliases must never replace live owners.
  const snapshots = new Map();
  function get(id) {
    const resolved = resolveId(id), current = runs.get(resolved);
    if (current) return current;
    let saved = runStore?.find(resolved);
    // When a conversation ID equals its native ID, begin() can temporarily
    // shadow the recovered job. Only follow this preparation's exact parent.
    if (saved && !saved.sessionId && saved.requestedId === resolved && saved.conversationId === resolved) {
      const parent = preparations.get(saved.id)?.resumeFrom;
      if (parent) {
        const previous = runStore.byId(parent);
        if (previous?.sessionId === resolved && previous.conversationId === resolved) saved = previous;
      }
    }
    if (!saved?.sessionId) return null;
    const owner = runs.get(saved.sessionId);
    if (owner?.job.meta.jobId === saved.id) return owner;
    if (!handoffAliases.has(id) && history.isOriginal?.(id) && saved.sessionId !== id) return null;
    const now = Date.now();
    for (const [key, cached] of snapshots) {
      if (now - cached.lastAccessAt < retentionMs) break;
      snapshots.delete(key);
    }
    const cached = snapshots.get(saved.id);
    if (cached) {
      cached.lastAccessAt = now;
      snapshots.delete(saved.id); snapshots.set(saved.id, cached);
      return cached;
    }
    const job = createChatJob(saved.jobMeta || { sessionId: saved.sessionId, jobId: saved.id, conversationId: saved.conversationId }, { journal: runStore.journal(saved.id), recovered: true });
    const run = { id: saved.sessionId, engine: saved.engine, node: saved.node, job, recovered: true, lastAccessAt: Date.now() };
    snapshots.set(saved.id, run);
    if (snapshots.size > MAX_RECOVERED_RUNS) snapshots.delete(snapshots.keys().next().value);
    return run;
  }
  function current(id) { return runs.get(resolveId(id)); }
  function busy(id) { const run = current(id); return !!(live(run) && (run.stopping || run.session.currentId || run.session.pendingCount || run.session.busy)); }

  // Starts (or resumes) a session and its first turn. Resolves once the engine
  // knows the real session id, which may differ from the requested one.
  async function start(input, { resumeFrom = '', agentRequest, prepared, authorizeLocation, beforeSubmit, nativeHandoff, execution } = {}) {
    admitWork();
    // A draft identifies only this pending web request. Never treat its UI key
    // as an engine ID, a historical owner or a persistent conversation alias.
    const draftId = !input.sessionId && typeof input.draftId === 'string' && SESSION_ID.test(input.draftId) ? input.draftId : '';
    if (draftId && [...preparations.values()].some(item => item.draftId === draftId)) throw httpError(409, '这条会话已有连接正在启动，请稍后继续');
    const turn = validateInput(input);
    // Check the owner before registering a job, then revalidate the local claim
    // after the only await. No async boundary between this check and set().
    if (input.sessionId && remoteOwner && input.switchMachine !== true && !live(runs.get(resolveId(input.sessionId)))) {
      const owner = await remoteOwner(resolveId(input.sessionId));
      admitWork();
      if (owner) throw Object.assign(httpError(409, `此会话正在「${owner.label || owner.id}」面板上运行，请在该面板继续，或等本轮结束`), { code: 'OWNED_ELSEWHERE', ownerPanel: owner.id });
    }
    if (input.sessionId && [...preparations.values()].some(item => item.requestedId && resolveId(item.requestedId) === resolveId(input.sessionId))) throw httpError(409, '这条会话已有连接正在启动，请稍后继续');
    const requestedId = typeof input.sessionId === 'string' && SESSION_ID.test(input.sessionId) ? input.sessionId : '';
    const conversationId = requestedId ? runStore?.find(requestedId)?.conversationId || requestedId : crypto.randomUUID();
    const record = runStore?.begin({
      ...(agentRequest && { agentRequest }),
      ...(input.parentRunId && { parentRunId: input.parentRunId }),
      ...(input.kind && { kind: input.kind }),
      ...(input.blocksParentCompletion !== undefined && { blocksParentCompletion: input.blocksParentCompletion }),
      conversationId, requestedId, engine: input.engine || registry.defaultId(), node: input.node || 'local',
    }, turn);
    const preparingId = record?.id || crypto.randomUUID();
    const preparation = { execution, id: preparingId, conversationId, resumeFrom, requestedId, draftId, state: 'preparing', messageId: turn.messageId, controller: new AbortController() };
    preparations.set(preparingId, preparation);
    try {
      prepared?.(record);
      return await startActual(input, turn, record, preparation, { resumeFrom, authorizeLocation, beforeSubmit,
        nativeHandoff:agentRequest || authorizeLocation ? null : nativeHandoff });
    } catch (error) {
      // Once submit has been entered even a synchronous exception may have lost an acknowledgement.
      if (!preparation.submitting) error.delivery ??= 'not_sent';
      if (record) runStore.update(record.id, { state: preparation.controller.signal.aborted ? 'cancelled' : error.delivery === 'unknown' ? 'unknown' : 'failed',
        error: error.message, ...(error.delivery && {delivery:error.delivery}), ...(resumeFrom && {resumedFrom:resumeFrom}) });
      throw error;
    }
    finally { preparations.delete(preparingId); }
  }
  async function startActual(input, turn, record, preparation, { resumeFrom, authorizeLocation, beforeSubmit, nativeHandoff }) {
    const requested = resolveId(preparation.requestedId);
    // Keep ownership unless an explicit switch or an offline handoff selects a new execution.
    const { execution } = preparation;
    // This internal option is supplied only by the authenticated direct peer,
    // never copied from the public input. Re-resolve on the destination.
    let owner = null;
    if (requested) {
      try { owner = await history.ownerOf(requested, execution?.owner); }
      catch (error) {
        // This read precedes any engine write. Give RPC an explicit rejection
        // without reclassifying a lost acknowledgement after submission.
        error.status ??= 409;
        error.delivery ??= 'not_sent';
        throw error;
      }
    }
    const engineId = input.switchMachine === true ? input.engine || owner?.engine || registry.defaultId() : owner?.engine || input.engine || registry.defaultId();
    let effort = require('./reasoning-effort').sessionEffort(engineId, input.effort);
    const location = resolveLocation ? await resolveLocation(input, owner, execution) : null;
    if (execution && (location?.node !== 'local' || location.machineId !== execution.target || engineId !== execution.engineId ||
        location.cwd !== execution.location.cwd || location.workspaceId !== execution.location.workspaceId ||
        location.handoff?.from !== execution.location.handoff?.from)) {
      throw Object.assign(httpError(409, '执行机、引擎或项目映射已变化，未投递'), { delivery:'not_sent' });
    }
    if (authorizeLocation) await authorizeLocation(location, owner, requested, engineId);
    const nodeId = location?.node || owner?.node || input.node || 'local';
    if (record) runStore.update(record.id, { node:nodeId, machineId:location?.machineId || (nodeId === 'local' ? undefined : nodeId), engine:engineId });
    await ensureNode(nodeId);
    const engine = registry.adapter(engineId, nodeId);
    if (!engine) throw httpError(400, `节点 ${nodeId} 上没有引擎：${engineId}`);
    const host = registry.node(nodeId).host;
    const cancelled = () => { if (preparation.controller.signal.aborted) throw httpError(409, '任务准备已取消，未开始执行'); };
    cancelled();
    const directory = location?.cwd || owner?.project || input.cwd;
    const saved = requested && verified.get(requested);
    const reuse = host.validatesResumeDir && !location?.handoff && !input.switchMachine && !input.worktree &&
      owner?.node === nodeId && saved?.node === nodeId && saved.engine === engineId && saved.cwd === directory;
    let cwd;
    try { cwd = reuse ? saved.cwd : await host.resolveDir(directory); }
    catch (error) {
      cancelled();
      // Only a directory validation failure warrants changing the project mapping.
      if (error.status !== 400) throw error;
      throw httpError(400, `执行机器「${host.label || nodeId}」无法使用目录 ${directory || '(默认)'}：${error.message}。请在「连接电脑 → 项目文件夹」核对这台电脑上的项目路径`);
    }
    cancelled();

    preparation.cwd = cwd;
    let previous = requested && runs.get(requested);
    if (previous && input.jobId && !location?.handoff && previous.job.meta.jobId !== input.jobId) throw httpError(409, '原执行任务已被替换');
    if (previous?.stopping) throw httpError(409, '上一轮仍在停止，请稍后继续');
    if ((previous?.stopped || previous?.closing) && !previous.job.closed) {
      // SIGTERM and remote stop acknowledgements can precede the actual CLI exit.
      let timer;
      try {
        await Promise.race([previous.closed, new Promise((_, reject) => {
          timer = setTimeout(() => reject(httpError(409, '上一轮仍在停止，请稍后继续')), readyTimeoutMs);
          timer.unref?.();
        })]);
      } finally { clearTimeout(timer); }
      cancelled();
      previous = runs.get(requested);
    }
    if (location?.handoff && requested && (busy(requested) || await remoteOwner?.(requested))) throw httpError(409, '原会话仍在运行，请确认原任务结束后再切机，未重发消息');
    if (live(previous) && !location?.handoff) {
      if (previous.session.currentId || previous.session.pendingCount || previous.session.busy) throw httpError(409, '此会话正在运行，请重新打开会话接续');
      previous.closing = true;
      previous.session.close(); // Do not rediscover our own closing CLI as a native terminal.
      if (confirmLocalStop && previous.node === 'local') await waitClosed(previous);
      cancelled();
    }
    // The preparation fences legacy opens. Routing probes must not close a CLI;
    // wait for its actual exit only after validating the destination and grant.
    if (releaseLegacy && requested && nodeId === 'local') {
      await releaseLegacy(requested);
      cancelled();
    }
    // Engines that discover their own ids treat unknown ids as new sessions.
    let known = !location?.handoff && !!requested && await engine.owns(requested);
    cancelled();
    if ((reuse || resumeFrom) && !known) throw Object.assign(httpError(409, '暂时无法接续原会话，消息尚未投递。请核对执行机器后重试'), { delivery: 'not_sent' });
    // A resumed session keeps its original directory; only fresh tasks isolate.
    let worktree = location?.handoff && (location.handoff.from !== location.handoff.to || location.cwd !== owner?.project) ? null : owner?.worktree || null;
    if (!known && (!owner || location?.handoff) && !worktree && input.worktree === true) {
      if (!host.createWorktree) throw httpError(400, '此节点不支持独立工作区，请更新节点 my-agents');
      if (record) runStore.update(record.id, { state: 'preparing_workspace', cwd, node: nodeId, engine: engineId });
      worktree = await host.createWorktree(cwd, { signal: preparation.controller.signal, operationId: preparation.id });
      cancelled();
      if (worktree) preparation.cwd = cwd = worktree.cwd;
    }
    const handoff = location?.handoff;
    const baseHistory = known || (handoff && requested && owner) ? await history.messages(requested) : null;
    if (handoff && baseHistory && ((baseHistory.id && baseHistory.id !== requested) ||
        (baseHistory.machineId && baseHistory.machineId !== 'local' && baseHistory.machineId !== handoff.from))) {
      throw httpError(409, '无法核对交接历史来源，请刷新后重试，消息未投递');
    }
    cancelled();
    let sessionId = engine.capabilities.sessionId === 'discovered' ? (known ? requested : '') : (handoff ? crypto.randomUUID() : requested || crypto.randomUUID());
    let transfer;
    if (handoff) {
      handoff.previousSessionId = requested;
      if (turn.context.length > 47000) throw httpError(400, '切机需要预留交接说明空间，请缩短来源上下文后重试，消息未投递');
      const eligible = input.switchMachine === true && handoff.reason === 'manual' && requested && owner?.machineId === handoff.from &&
        location.machineId === handoff.to && handoff.from !== handoff.to && owner.engine === 'claude' && engineId === 'claude';
      transfer = await prepareHandoff({ handoff, history: baseHistory, context: turn.context,
        detached: requested ? runStore?.detachedInputs?.(requested) : [],
        clone: eligible && (async () => {
          if (!nativeHandoff) return { reason: 'unavailable' };
          cancelled();
          const copy = await nativeHandoff({ from: handoff.from, to: handoff.to, sourceId: requested, cwd,
            workspaceId: location.workspaceId, signal: preparation.controller.signal });
          if (copy.sessionId && (!await engine.owns(copy.sessionId) || await engine.nativeSessionAvailable?.(copy.sessionId))) return { reason: 'failed' };
          return copy;
        }),
      });
      cancelled();
      turn.context = transfer.context;
      if (transfer.sessionId) { sessionId = transfer.sessionId; known = true; }
    }
    const nativeOnly = !handoff && known && !!await engine.nativeSessionAvailable?.(sessionId);
    try { return await launch(nativeOnly); }
    catch (error) {
      // Codex exited while loading configuration, before creating a thread.
      // Retry startup once in this reservation, with the same turn and fresh guards.
      if (engineId === 'codex' && !nativeOnly && error.code === 'CODEX_CONFIG_TIMEOUT' && error.delivery === 'not_sent') {
        preparation.submitting = false;
        cancelled();
        if (authorizeLocation) await authorizeLocation(location, owner, requested, engineId);
        cancelled();
        admitWork();
        return launch(false);
      }
      // A terminal may load the thread between the initial probe and CLI resume.
      // Only a proven non-delivery can switch to that same thread's native queue.
      if (engineId !== 'codex' || !known || handoff || nativeOnly ||
          error.code !== 'CODEX_WRITER_BUSY' || error.delivery !== 'not_sent') throw error;
      cancelled();
      const loaded = await engine.nativeSessionAvailable?.(sessionId);
      cancelled();
      if (!loaded) throw error;
      return launch(true, true);
    }

    // Each attempt owns its callbacks and pre-ready events. Late events from
    // the rejected CLI must never close or appear in the attached session.
    async function launch(nativeOnly, recoveringWriter = false) {
      let model = typeof input.model === 'string' && input.model.trim() && engine.validModel(input.model.trim()) ? input.model.trim() : '';
      const requestedModel = model;
      if (nativeOnly) { model = ''; effort = ''; }
      else if (!model && resolveModel) model = await resolveModel({ engine: engineId, sessionId: sessionId || requested, accountId: input.accountId, node: nodeId }) || '';
      const buffered = [];
      let run = null, idleTimer;
      const emit = (event, data) => {
        const payload = { timestamp: new Date().toISOString(), ...data, ...(session?.currentId && !data.messageId ? { messageId: session.currentId } : {}) };
        if (!run) return void buffered.push([event, payload]);
        if (run.job.closed || run.stopped) return;
        if ((event === 'tool' || event === 'tool_result') && resolveToolModel) {
          const observed = resolveToolModel(run.id, payload.callId || payload.id);
          if (observed?.model && (observed.modelSource === 'response' || payload.modelSource !== 'response')) Object.assign(payload, observed);
        }
        // Publishing a terminal event removes its input from the open set.
        const scheduledReply = run.engine === 'claude' && payload.autonomous && payload.scheduled &&
          !payload.messageId && typeof payload.finalText === 'string' && !!payload.finalText.trim();
        const notify = event === 'done' && (scheduledReply || (!payload.autonomous && run.job.turnStartedAt(payload.messageId) != null)) &&
          !run.stopping && !payload.stopped && !payload.continued &&
          !payload.notStarted && !payload.notDelivered && !payload.noResponse && turnOutcome(payload).state === 'completed';
        run.job.publish(event, payload);
        if (notify) {
          replies.push({id:crypto.randomUUID(),sessionId:run.id,engine:run.engine,at:Date.now()});
          if (replies.length > 64) replies.shift();
        }
        try { history.record?.(run.id, event, payload); } catch (error) { log.warn?.(error.message); }
      };
      const armIdle = () => {
        clearTimeout(idleTimer);
        if (!session || session.busy) return;
        idleTimer = setTimeout(() => {
          if (!session.busy) {
            if (run) run.closing = true;
            session.close();
          }
        }, idleMs);
        idleTimer.unref?.();
      };
      let resolveClosed, sessionEnded = false;
      const closed = new Promise(resolve => { resolveClosed = resolve; });
      const onClosed = (receipt) => {
        sessionEnded = true; resolveClosed();
        clearTimeout(idleTimer);
        if (!run || run.job.closed) return;
        if (receipt?.stopped || run.localStop) markStopped(run);
        history.record?.(run.id, 'end', {}); run.job.close();
        const current = run;
        const retention = setTimeout(() => { if (current && runs.get(current.id) === current) runs.delete(current.id); }, retentionMs);
        retention.unref?.();
      };
      let session;
      cancelled();
      let routeEnv;
      if (!nativeOnly && execution?.plan) {
        try {
          const resume = known && !handoff && !input.switchMachine && input.accountId === undefined;
          routeEnv = await executionEnv(engineId, { sessionId, model, resume }, execution.plan);
        } catch (error) {
          // No CLI has been opened and no turn was submitted. Preserve this
          // fact across RPC; a lost response after submit is still ambiguous.
          error.status ??= 409;
          error.delivery ??= 'not_sent';
          throw error;
        }
      }
      cancelled();
      // Internal, synchronous guard: opening the CLI may outlive a revocable grant.
      beforeSubmit?.({ sessionId, cwd, nativeAttached:nativeOnly });
      session = await engine.open({ host, sessionId, routeEnv, resume: known, nativeOnly, recoveringWriter, cwd, model, effort, useAccountModel: !requestedModel && !nativeOnly,
        accountId: execution ? undefined : input.accountId, emit, onIdle: armIdle, onClosed });
      if (preparation.controller.signal.aborted) { session.close(); cancelled(); }
      const cancelLaunch = () => session.stop(); preparation.controller.signal.addEventListener('abort', cancelLaunch, { once: true });
      let realId, readyTimer;
      try {
        beforeSubmit?.({ sessionId, cwd, nativeAttached:nativeOnly || !!session.nativeAttached });
        if (transfer) emit('warning', { kind: 'session_handoff', messageId: turn.messageId, warning: transfer.warning });
        emit('input', { id: turn.messageId, prompt: turn.prompt, images: turn.images });
        if (session.retainedModel !== undefined) {
          model = session.retainedModel;
          const effortChanged = effort !== (session.retainedEffort || '');
          effort = session.retainedEffort || '';
          if ((requestedModel || effortChanged) && !nativeOnly) emit('warning', { messageId: turn.messageId, kind: 'retained_model', warning: '已接续正在执行的任务，本次追加沿用原模型和推理强度。任务空闲后可切换。' });
        }
        preparation.submitting = true;
        session.submit(turn.messageId, turn, false);
        realId = await Promise.race([session.ready, new Promise((_, reject) => { readyTimer = setTimeout(() => reject(httpError(503, `${engine.meta.label} 启动超时（${Math.round(readyTimeoutMs / 1000)} 秒内未创建会话）`)), readyTimeoutMs); readyTimer.unref?.(); })]);
      } catch (e) {
        const pending = buffered.find(([event, data]) => event === 'error' && data.delivery === 'unknown' && data.messageId === turn.messageId);
        if (pending) throw Object.assign(httpError(503, pending[1].error), { delivery: 'unknown' });
        if (e.code === 'CODEX_WRITER_BUSY') await session.stop();
        else session.stop();
        throw e.status ? e : httpError(503, e.message);
      } finally { clearTimeout(readyTimer); preparation.controller.signal.removeEventListener('abort', cancelLaunch); }
      cancelled();
      if (handoff && (realId === requested || (transfer.sessionId && realId !== transfer.sessionId))) {
        session.stop();
        throw Object.assign(httpError(409, '目标会话标识不符，投递结果未知，请核对后再继续，未自动重发'), { delivery:'unknown' });
      }
      if (requested && realId !== requested) { aliases.set(requested, realId); if (location?.handoff) handoffAliases.add(requested); }
      history.touch(realId, { engine: engineId, node: host.id, ...(location?.machineId ? { machineId: location.machineId } : {}), cwd, worktree, workspaceId: location?.workspaceId, handoff: location?.handoff, prompt: turn.prompt, priorMessages: baseHistory?.messages, created: !known });

      const jobMeta = { ...(resumeFrom && { resumedFrom: resumeFrom }), conversationId: record?.conversationId || realId, ...(session.proxyMode && {proxyMode:session.proxyMode}), routed: !!session.routed, nativeAttached: !!session.nativeAttached, engine: engineId, node: host.id, machineId: location?.machineId, workspaceId: location?.workspaceId, handoff: location?.handoff, cwd, worktree, effort: session.nativeAttached ? '' : effort, model: session.nativeAttached ? '' : model, requestedModel: session.retainedModel !== undefined && requestedModel ? model : requestedModel, sessionId: realId, jobId: record?.id || crypto.randomUUID() };
      rememberDirectory(jobMeta);
      if (record) runStore.update(record.id, { state: 'running', sessionId: realId, engine: engineId, node: host.id, jobMeta });
      const job = createChatJob(jobMeta, { journal: record ? runStore.journal(record.id) : null });
      run = { id: realId, engine: engineId, node: host.id, job, session, closed, baseHistory, baseMessages: baseHistory?.messages || [], stopped: false, requestedId: requested };
      runs.set(realId, run);
      for (const [event, data] of buffered.splice(0)) emit(event, data);
      if (sessionEnded) onClosed();
      return { sessionId: realId, run };
    }
  }

  // Serialize changes per job. A delayed executor acknowledgement cannot edit its successor.
  async function setEffort(id, { jobId, effort }) {
    const run = current(id);
    const matches = () => live(run) && current(id) === run && run.id === id && !run.stopped && !run.stopping && !run.closing && run.job.meta.jobId === jobId;
    if (!matches()) throw httpError(409, '执行任务已变化，未修改推理强度');
    const meta = run.job.meta;
    if (typeof effort !== 'string') throw httpError(400, '请指定推理强度');
    require('./reasoning-effort').sessionEffort(run.engine, effort);
    if (meta.nativeAttached || !meta.routed) return { applied:false, jobId };
    const update = async () => {
      if (!matches()) throw httpError(409, '执行任务已变化，未修改推理强度');
      if (meta.proxyMode === 'executor') {
        if (!run.session.setEffort) return { applied:false, jobId };
        await run.session.setEffort(effort);
        if (!matches()) throw httpError(409, '原执行任务已结束');
      }
      meta.effort = effort;
      meta.liveEffort = effort;
      runStore?.update(jobId, { jobMeta:meta });
      run.job.publish('effort', { jobId, effort });
      return { applied:true, jobId, effort };
    };
    const pending = (run.effortChange || Promise.resolve()).then(update);
    run.effortChange = pending.catch(() => {});
    return pending;
  }

  // An open tab can lose the event stream while the underlying CLI is still busy.
  // An interrupting web follow-up must identify the exact managed job.
  async function joinRunning(input) {
    const id = input.sessionId, run = current(id);
    if (!live(run) || run.id !== id || run.stopped || run.stopping || run.closing || !busy(id)) return null;
    const meta = run.job.meta;
    if (input.switchMachine || (input.jobId && input.jobId !== meta.jobId) ||
        (input.engine && input.engine !== run.engine) || (input.machineId && meta.machineId && input.machineId !== meta.machineId) ||
        (input.model && input.model !== meta.requestedModel && input.model !== meta.model)) {
      throw Object.assign(httpError(409, '执行设置已变化，未向运行中的任务发送消息'), {delivery:'not_sent'});
    }
    validateInput(input);
    if (input.messageId && run.job.events.some(row => row.event === 'input' && row.data.id === input.messageId)) return run;
    if (input.effort !== undefined && input.effort !== meta.effort && (input.effort || input.jobId)) {
      await setEffort(id, { jobId:meta.jobId, effort:input.effort });
    }
    const capabilities = registry.get(run.engine)?.capabilities;
    const interrupt = input.mode === 'steer' && input.jobId && input.jobId === meta.jobId &&
      run.engine === 'codex' && capabilities?.steer === 'restart' && !meta.nativeAttached;
    const mode = interrupt ? 'steer' : !meta.nativeAttached && capabilities?.liveInput ? 'insert' : 'queue';
    await send(id, { ...input, mode, jobId:meta.jobId }, true);
    return run;
  }

  // Adds input to a live run; steering interrupts the active turn when supported.
  function send(id, input, waitForDelivery = false) {
    admitWork();
    const run = get(id);
    if (!live(run) || run.stopped || run.stopping || run.closing || (input.jobId && run.job.meta.jobId !== input.jobId)) throw httpError(409, '这轮连接已结束，请在当前会话继续发送');
    const turn = validateInput(input);
    if (runStore?.hasMessage(turn.messageId)) {
      if (waitForDelivery && !runStore.acceptedByJob?.(run.job.meta.jobId, turn.messageId)) throw httpError(409, '此消息已有投递记录，请核对原任务');
      return { messageId: turn.messageId };
    }
    const insert = input.mode === 'insert';
    if (insert && !registry.get(run.engine)?.capabilities.liveInput) {
      throw Object.assign(httpError(409, '此连接暂不支持运行中插入消息'), { delivery:'not_sent' });
    }
    const submitted = input.mode ? { ...turn, mode: input.mode } : turn;
    const delivery = run.session.submit(turn.messageId, submitted, !insert && input.mode !== 'queue', () => {
      const data = { id:turn.messageId, prompt:turn.prompt, images:turn.images, mode:input.mode, timestamp:new Date().toISOString() };
      if (input.mode === 'queue' && run.engine === 'codex' && run.session.steerQueued && !run.session.nativeAttached &&
          run.session.currentId && run.session.currentId !== turn.messageId) data.activeMessageId = run.session.currentId;
      run.job.publish('input', data);
      history.record?.(run.id, 'input', data);
    }, waitForDelivery);
    const receipt = () => {
      history.touch(run.id, { prompt: turn.prompt });
      return { messageId: turn.messageId };
    };
    return waitForDelivery && delivery?.then ? delivery.then(receipt) : receipt();
  }

  async function steerQueued(id, {jobId,messageId,activeMessageId} = {}) {
    admitWork();
    const run = runs.get(id);
    if (!jobId || !messageId || !activeMessageId || activeMessageId === messageId ||
        !live(run) || run.id !== id || run.job.meta.jobId !== jobId || run.engine !== 'codex' ||
        run.stopped || run.stopping || run.localStop || run.closing || run.session.nativeAttached ||
        !run.session.steerQueued || run.session.currentId !== activeMessageId ||
        !run.job.queuedInputs().some(input=>input.id===messageId)) {
      throw httpError(409,'当前回复或排队消息已变化，未打断');
    }
    if (!await run.session.steerQueued(messageId,activeMessageId)) {
      throw httpError(409,'当前回复已结束、正在中断或消息已离开队列');
    }
    return {ok:true,jobId,messageId,activeMessageId};
  }

  // A web follow-up carries the job the tab was following. Only a refusal before
  // acceptance may open a replacement. Simultaneous follow-ups share that opening.
  async function continueInput(id, input, authorizeLocation, beforeSubmit) {
    function deliver(turn) {
      if (beforeSubmit) {
        const run = get(id);
        beforeSubmit({ sessionId:run?.id, cwd:run?.job.meta.cwd, nativeAttached:!!run?.session?.nativeAttached });
      }
      return send(id, turn, true);
    }
    if (input.resumeIfClosed !== true || !input.jobId || typeof input.messageId !== 'string' || !MESSAGE_ID.test(input.messageId)) return deliver(input);
    const previous = get(id);
    const receipt = run => ({ messageId: input.messageId, jobId: run.job.meta.jobId, reconnected: true });
    const acceptedBy = run => runStore?.acceptedByJob?.(run.job.meta.jobId, input.messageId) ||
      run.job.events.some(row => row.event === 'input' && row.data.id === input.messageId);
    async function deliverToReplacement(run) {
      if (acceptedBy(run)) return receipt(run);
      await deliver({ ...input, jobId: run.job.meta.jobId });
      return receipt(run);
    }
    if (!previous || previous.id !== id) throw httpError(409, '无法确认原连接，请重新打开会话');
    if (previous.job.meta.jobId !== input.jobId) {
      if (previous.job.meta.resumedFrom === input.jobId) return deliverToReplacement(previous);
      throw httpError(409, '这条会话已由其他连接接手，请重新打开会话');
    }
    if (acceptedBy(previous)) {
      return { messageId: input.messageId };
    }
    if (previous.stopped || previous.job.events.some(row => row.event === 'stopped')) throw httpError(409, '这轮任务已停止，请在当前会话继续发送');
    if (live(previous) && !previous.closing && !resumingInputs.has(id)) {
      try { return await deliver(input); }
      catch (error) {
        if (error.code !== 'INPUT_CLOSED' || acceptedBy(previous)) throw error;
        previous.closing = true;
      }
    }
    const pending = resumingInputs.get(id);
    if (pending?.jobId === input.jobId) {
      const { run } = await pending.open;
      return input.messageId === pending.messageId ? receipt(run) : deliverToReplacement(run);
    }
    // The remote submit may have settled after another call finished reopening the job.
    const latest = current(id);
    if (latest && latest !== previous) {
      if (latest.job.meta.resumedFrom === input.jobId) return deliverToReplacement(latest);
      throw httpError(409, '这条会话已由其他连接接手，请重新打开会话');
    }
    if (previous.stopped) throw httpError(409, '这轮任务已停止，请在当前会话继续发送');
    const meta = previous.job.meta;
    const open = start({ sessionId: id, engine: meta.engine, node: meta.node, machineId: meta.machineId, cwd: meta.cwd, effort: meta.effort, model: meta.requestedModel ?? meta.model,
      ...(beforeSubmit && meta.workspaceId ? { workspaceId:meta.workspaceId } : {}),
      prompt: input.prompt, images: input.images, messageId: input.messageId }, { resumeFrom: input.jobId, authorizeLocation, beforeSubmit });
    resumingInputs.set(id, { jobId: input.jobId, messageId: input.messageId, open });
    try {
      const { run } = await open;
      return receipt(run);
    } finally { resumingInputs.delete(id); }
  }

  function markStopped(run) {
    if (run.stopped || run.job.closed) return;
    run.stopped = true;
    run.job.publish('stopped', {});
    history.record?.(run.id, 'stopped', {});
  }

  async function waitClosed(run) {
    let timer;
    try {
      await Promise.race([run.closed, new Promise((_, reject) => {
        timer = setTimeout(() => reject(httpError(503, '未确认执行器退出，请核对原任务')), 7000);
        timer.unref?.();
      })]);
      return true;
    } finally { clearTimeout(timer); }
  }

  function stop(id, { jobId, messageId, nativeAttached } = {}) {
    const preparing = [...preparations.values()].find(item =>
      (item.id === id || (item.requestedId && item.requestedId === id) ||
       (item.conversationId === id && (!item.requestedId || resolveId(item.requestedId) === resolveId(id))) ||
       (messageId && item.draftId && item.draftId === id)) &&
      (!jobId || item.id === jobId || (messageId && item.resumeFrom === jobId)) && (!messageId || item.messageId === messageId));
    if (preparing) { preparing.state = 'cancelling'; preparing.controller.abort(); return true; }
    const run = current(id);
    if (!live(run) || run.stopped) return false;
    if (jobId && run.job.meta.jobId !== jobId && !(run.job.meta.resumedFrom === jobId && run.job.openTurns().includes(messageId))) return false;
    if (typeof nativeAttached === 'boolean') {
      if (!!run.session.nativeAttached !== nativeAttached || !run.job.openTurns().includes(messageId)) return false;
    } else if (!jobId && messageId && !run.job.events.some(row => row.event === 'input' && row.data.id === messageId)) {
      // Older clients use the first input as a run identifier, including when stopping later turns.
      return false;
    }
    if (run.session.stopConfirmed) {
      if (run.stopping) return run.stopping;
      // A stop RPC acknowledges the signal, not exit. Only session.closed
      // from this execution (also replayable after a disconnect) commits it.
      run.stopping = run.session.stopConfirmed().catch(error => {
        if (run.stopped) return true;
        const warning = `未确认执行机已停止，请核对原任务后重试：${error.message}`;
        run.job.publish('warning', { kind:'stop_unknown', warning });
        throw httpError(503, warning);
      }).finally(() => { run.stopping = null; });
      return run.stopping;
    }
    if (confirmLocalStop && run.node === 'local') {
      if (!run.localStop) {
        run.localStop = true;
        try { run.session.stop(); } catch (error) { run.localStop = false; throw error; }
      }
      return run.stopping ||= waitClosed(run).finally(() => { run.stopping = null; run.closing = true; });
    }
    markStopped(run);
    run.session.stop();
    return true;
  }

  function respondPermission(id, requestId, behavior, jobId) {
    if (!['allow','deny'].includes(behavior)) throw httpError(400, '无效的审批选项');
    const run = current(id);
    if (!live(run) || run.stopping || run.stopped || run.closing || (jobId && jobId !== run.job.meta.jobId) || !run.job.hasPermission(requestId)) throw httpError(409, '会话连接已结束');
    run.session.respondPermission(requestId, behavior);
  }

  function clearPendingInputs(id, { ids, jobId } = {}) {
    if (!Array.isArray(ids) || !ids.length || ids.some(value => typeof value !== 'string' || !MESSAGE_ID.test(value))) throw httpError(400, '缺少有效的待清空消息');
    const run = current(id);
    if (jobId && live(run) && !run.stopped) {
      const confirmed = new Set(run.job.events.filter(row => row.event === 'turn').map(row => row.data.messageId || row.data.id));
      const waiting = run.job.openTurns().filter(key => !confirmed.has(key));
      if (run.id !== id || run.engine !== 'claude' || !run.session.nativeAttached || run.job.meta.jobId !== jobId ||
          !waiting.length || waiting.some(key => !ids.includes(key))) throw httpError(409, '待接收队列已变化，请重新核对后清空');
      const stopped = stop(id, { jobId, messageId: waiting[0], nativeAttached: true });
      if (stopped?.then) return stopped.then(ok => {
        if (!ok) throw httpError(409, '投递状态已变化');
        return runStore.dismissDetachedInputs(id, ids);
      });
      if (!stopped) throw httpError(409, '投递状态已变化');
    }
    return runStore.dismissDetachedInputs(id, ids);
  }

  function pendingPermissions(id) {
    const pending = new Map();
    for (const { event, data } of get(id)?.job.events || []) {
      if (event === 'permission') pending.set(data.id, data);
      if (event === 'permission_resolved') pending.delete(data.id);
    }
    return [...pending.values()];
  }

  function watch(id, listener) {
    const run = get(id);
    if (!run) throw new Error('任务未启动或已结束');
    return run.job.listen(listener);
  }

  // A request can outlive its turn or be superseded by another attempt.
  // Never look up an archived job, redirect an alias or publish on another node.
  function bindModelProgress(id, engine) {
    const run = runs.get(id);
    if (!live(run) || run.engine !== engine || run.node !== 'local' || run.session.nativeAttached) return;
    const compaction = engine === 'claude' ? run.session.compaction : null;
    if (engine === 'claude' && !compaction) return;
    const messageId = run.session.currentId;
    const active = () => runs.get(id) === run && live(run) && !run.closing && !run.stopped && !run.localStop && !run.stopping &&
      run.session.currentId === messageId && run.job.turnStartedAt(messageId) != null;
    if (!messageId || !active()) return;
    const request = run.modelRequest = Symbol();
    return characters => {
      if (run.modelRequest !== request || !active() || !Number.isSafeInteger(characters) || characters < 0) return;
      if (compaction && run.session.compaction !== compaction) return;
      run.job.publish('status', { kind: 'model_progress', messageId, characters, ...(compaction && { phase: 'compacting' }) });
    };
  }

  // Delivers a warning into the active turn of a session (e.g. upstream errors seen by the proxy).
  function warn(id, warning, kind, httpStatus) {
    const run = runs.get(resolveId(id));
    if (live(run) && run.session.currentId) run.job.publish('warning', { messageId: run.session.currentId, warning, ...(kind ? { kind } : {}), ...(httpStatus ? { httpStatus } : {}) });
  }

  return {
    start, send, setEffort, joinRunning, continueInput, steerQueued, stop, clearPendingInputs, respondPermission, pendingPermissions, watch, warn, bindModelProgress, get, current, busy, resolveId, sweepStalled,
    activeWorktreePaths: () => [...preparations.values()].map(p => p.cwd)
      .concat([...runs.values()].filter(live).map(run => run.job.meta.cwd)).filter(Boolean),
    tasks: () => runStore?.list() || [...preparations.values()],
    preparing: () => [...preparations.values()].map(({ controller, execution, ...row }) => row),
    liveSessions: () => { const ids = new Set(); for (const run of runs.values()) if (live(run) && !run.stopped && run.session && (run.session.currentId || run.session.pendingCount || run.session.busy)) { ids.add(run.id); if (run.requestedId) ids.add(run.requestedId); } for (const item of preparations.values()) { if (item.requestedId) ids.add(item.requestedId); } return [...ids]; },
    recentReplies,
    running({ sessionIds = false } = {}) {
      // Preparations block shutdown, but cannot confirm a turn on any session.
      const ids = sessionIds ? [] : [...preparations.values()].map(item => item.requestedId || item.id);
      for (const run of runs.values()) {
        if (live(run) && (run.stopping || run.session.currentId || run.session.pendingCount || run.session.busy)) ids.push(run.id);
      }
      return ids;
    },
    shutdown() { clearInterval(stallTimer); for (const item of preparations.values()) item.controller.abort(); for (const run of runs.values()) if (live(run)) { try { run.session.stop(); } catch (e) { log.warn?.(e.message); } } },
  };
}
module.exports = { createSessionManager, httpError };
