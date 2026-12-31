const os = require('os');
const { createRelayClient } = require('./relay');
const { backgroundSnapshot } = require('./execution-runtime');
const VERSION = require('../package.json').version;

// Node side of the hub ↔ node protocol: serves this machine's engine adapters
// over an RPC peer. session.* is the legacy hub protocol, not a shared
// controller for executor-owned jobs (execution.*).
//
// Calls (hub → node): hello, engine.owns, host.resolveDir, session.open,
// session.submit, session.steerQueued, session.stop, session.close, session.permission.
// `session.open` may carry `routeEnv` pointing the engine at the hub's proxy; its base
// URL (ANTHROPIC_BASE_URL, or the MY_AGENTS_CODEX_BASE path) is put on this node's relay (node/relay.js) back over the same link.
// Notifications (node → hub): session.event, session.idle, session.ready,
// session.failed, session.accepted, session.closed. Each carries the session
// state so the hub can answer currentId / busy synchronously.
function serveNode({ peer, host, engines, id = os.hostname(), label = id, beforeOpen = () => {}, admitWork = () => {}, history = null, toolbox = null, reports = null, nativeLogins = null, runtime = null, directExecution = false, executorProxy = null, ownerId = 'hub' }) {
  const byId = new Map(engines.map(engine => [engine.id, engine]));
  const retained = runtime?.bind(ownerId, peer);
  const worktrees = retained ? (retained.worktrees ||= new Map()) : new Map();
  peer.onClose(() => { if (!retained || !retained.peer || retained.peer === peer) for (const controller of worktrees.values()) controller.abort(); });
  const sessions = retained?.sessions || new Map();
  const stopping = retained ? (retained.stopping ||= new WeakSet()) : new WeakSet();
  const engineOf = name => { const engine = byId.get(name); if (!engine) throw Object.assign(new Error(`节点上没有引擎：${name}`), { status: 400 }); return engine; };
  const writable = sid => {
    const record = runtime?.record(ownerId, sid);
    if (record?.closing || (retained && retained.peer !== peer)) throw Object.assign(Error('原执行连接正在释放或已被替换'), {status:409, delivery:'not_sent'});
    return record;
  };
  const relay = retained?.relay || createRelayClient(peer);
  const state = session => ({ currentId: session?.currentId || '', pendingCount: session?.pendingCount || 0, busy: !!session?.busy });
  const handlePreparation = (method, handler) => peer.handle(method, async input => {
    admitWork();
    if (!retained) return handler(input);
    retained.preparing++;
    try { return await handler(input); } finally { retained.preparing--; }
  });

  const recovery = {
    controlReconnect: !!runtime,
    executorReattach: !!runtime,
    executorRestart: false,
    machineRestart: false,
  };
  peer.handle('hello', () => ({
    runtimeCapabilities: { steerQueued:true, directExecution: directExecution ? 1 : 0, stopReceipt:true, validatesResumeDir: !!runtime, liveEffort: !!runtime, reasoningEffort: true, executorProxy: executorProxy && runtime ? 1 : 0, sessionRecovery: !!runtime, recovery, toolbox: !!toolbox, reports: Object.keys(reports || {}) }, build: require('../core/build-info').buildInfo, nativeAccounts:!!nativeLogins, id, label, platform: host.platform, version: VERSION, home: host.homeDir(), worktrees: typeof host.createWorktree === 'function',
    ...(typeof host.lanOrigin === 'function' ? { lanOrigin: host.lanOrigin() || '' } : {}),
    engines: engines.map(engine => {
      let cli = null;
      try { const info = engine.detect?.(); if (info) cli = { path: info.path, version: info.version }; } catch {}
      return { id: engine.id, meta: engine.meta, capabilities: engine.capabilities, cli };
    }),
    projects: typeof host.projects === 'function' ? host.projects() : [],
  }));
  if (reports) peer.handle('reports.run', request => require('../core/machine-reports').callReport(reports, request));
  if (toolbox) peer.handle('toolbox.read', toolbox);
  if (nativeLogins) {
    const transport=require('../core/account-transport').createAccountTransport('my-agents/runtime-native-accounts/v1');
    peer.handle('accounts.native', peerKey => transport.packet(nativeLogins(), peerKey, 'native.reply'));
  }
  peer.handle('engine.nativeSession', async ({ engine, id: sessionId }) => !!await engineOf(engine).nativeSessionAvailable?.(sessionId));
  peer.handle('engine.owns', async ({ engine, id: sessionId }) => !!await engineOf(engine).owns(sessionId));
  if (history) {
    if (history.media) peer.handle('history.media', input => require('../core/session-media').mediaBlock(history.media, input));
    peer.handle('history.messages', ({ id, before, limit, since, inputsOnly, replyProxies }) => history.messages(id, {
      before, limit, since, ...(inputsOnly === true && { inputsOnly }),
      ...(directExecution && !inputsOnly && replyProxies === true && { replyProxies:true }),
    }));
    if (history.document) peer.handle('history.document', ({ id, kind, lang }) => history.document({ id, kind, lang }));
    if (history.links) {
      peer.handle('history.links', ({ id }) => history.links(id));
      peer.handle('history.replyLinks', async ({ id }) => ({
        scope: require('../conversation-state').links.scope, sessionId: id, items: await history.links(id),
      }));
    }
    if (history.search) peer.handle('history.search', input => history.search(input));
    peer.handle('history.list', async ({ since } = {}) =>
      require('../core/session-directory').directoryReply(await history.list(), id, since));
    peer.handle('history.previews', async ({ items }) => history.previews ? history.previews(items) : Promise.all(items.map(async item => require('../core/session-previews').sessionPreview(await history.messages(item.id), item))));
    peer.handle('history.userPage', async ({ item, page }) => history.userPage ? history.userPage({ item, page }) : require('../core/session-previews').userMessagePage(await history.messages(item.id), page, item));
  }
  peer.handle('host.resolveDir', ({ dir }) => host.resolveDir(dir));
  if (host.listDirectories) peer.handle('host.listDirectories', options => host.listDirectories(options));
  handlePreparation('host.createWorktree', async ({ dir, operationId }) => {
    const controller = new AbortController(); if (operationId) worktrees.set(operationId, controller);
    try { return await host.createWorktree(await host.resolveDir(dir), { signal: controller.signal }); }
    finally { if (operationId) worktrees.delete(operationId); }
  });
  peer.handle('host.cancelWorktree', ({ operationId }) => { worktrees.get(operationId)?.abort(); return true; });

  handlePreparation('session.open', async ({ sid, engine: name, sessionId, resume, cwd, model, effort: requestedEffort, useAccountModel, routeEnv, proxyPlan, nativeOnly = false }) => {
    const effort = require('../core/reasoning-effort').sessionEffort(name, requestedEffort);
    const engine = engineOf(name);
    if (sessions.has(sid) && !writable(sid)?.closed) return { proxyMode: sessions.get(sid).proxyMode, routed: !!sessions.get(sid).routed, nativeAttached: !!sessions.get(sid).nativeAttached };
    let directory;
    const prepare = async () => {
      if (nativeOnly && !await engine.nativeSessionAvailable?.(sessionId)) throw new Error('原终端会话已退出或切换，未另起执行进程');
      directory = await host.resolveDir(cwd);
      if (runtime && resume && directory !== cwd) throw Object.assign(Error('原会话工作目录已变化，请重新核对路径'), {status:400});
      await beforeOpen(sessionId, { engine: name });
      writable(sid);
    };
    if (runtime) await runtime.prepareOpen(ownerId, sid, { engine:name, sessionId, cwd, model, effort }, prepare);
    else await prepare();
    let session = null;
    const notify = (method, extra = {}) => { const data = { sid, ...extra, state: state(session) }; if (runtime) runtime.emit(ownerId, sid, method, data); else peer.notify(method, data); };
    try {
      if (proxyPlan) {
        if (!runtime || !executorProxy || nativeOnly || routeEnv) throw new Error('执行机不支持此代理方案');
        routeEnv = await executorProxy(name, { sessionId, model }, proxyPlan);
      }
      const codexPath = String(routeEnv?.MY_AGENTS_CODEX_BASE || '');
      if (routeEnv?.ANTHROPIC_BASE_URL || /^\/(?!\/)/.test(codexPath)) {
        // The relay is on loopback; a corporate HTTP(S)_PROXY in the shell must not swallow it.
        const noProxy = [...new Set([...String(process.env.NO_PROXY || process.env.no_proxy || '').split(','), '127.0.0.1', 'localhost'].map(s => s.trim()).filter(Boolean))].join(',');
        const url = proxyPlan ? executorProxy.target : await relay.url();
        routeEnv = { ...routeEnv, NO_PROXY: noProxy, no_proxy: noProxy };
        if (routeEnv.ANTHROPIC_BASE_URL) routeEnv.ANTHROPIC_BASE_URL = url;
        if (codexPath) routeEnv.MY_AGENTS_CODEX_BASE = url + codexPath;
      } else routeEnv = null;
      // A slow handover or relay setup can outlive the requesting peer.
      writable(sid);
      session = await engine.open({
        host, sessionId, resume, nativeOnly, useAccountModel: useAccountModel === true, cwd: directory, effort, model: model && engine.validModel(model) ? model : '', routeEnv: routeEnv || null,
        emit: (event, data) => notify('session.event', { event, data }),
        onIdle: () => notify('session.idle', { background:backgroundSnapshot(session) }),
        onClosed: () => { if (!runtime) sessions.delete(sid); notify('session.closed', stopping.has(session) ? { stopped:true } : {}); },
      });
    } catch (error) { notify('session.failed', { error: error.message }); notify('session.closed'); throw error; }
    if (routeEnv && !session.nativeAttached) session.proxyMode = proxyPlan ? 'executor' : 'relay';
    sessions.set(sid, session);
    Promise.resolve(session.ready).then(realId => notify('session.ready', { id: realId }), e => notify('session.failed', { error: e?.message || String(e), ...(e?.delivery === 'not_sent' && { delivery:e.delivery, code:e.code, status:e.status }) }));
    return { proxyMode: session.proxyMode, routed: !!session.routed, nativeAttached: !!session.nativeAttached };
  });
  peer.handle('session.submit', ({ sid, turnId, input, steer, accept }) => {
    admitWork();
    const session = sessions.get(sid);
    if (!session) throw Object.assign(new Error('节点上的会话已结束'), { status: 404 });
    if (stopping.has(session)) throw Object.assign(Error('原执行正在停止'), { status:409 });
    const record = writable(sid);
    if (record?.closed) throw Object.assign(Error('原执行已结束'), { status:410 });
    if (record) record.idle = false;
    session.submit(turnId, input, !!steer, accept ? () => {
      // Acceptance can precede the queue updating currentId. The reply or
      // reattach snapshot carries the authoritative post-submit state.
      if (runtime) runtime.emit(ownerId, sid, 'session.accepted', { sid, turnId });
      else peer.notify('session.accepted', { sid, turnId, state: state(session) });
    } : undefined);
    return state(session);
  });
  peer.handle('session.steerQueued', ({sid,messageId,activeMessageId}) => {
    admitWork();
    const record = writable(sid), session = sessions.get(sid);
    if (record?.closed || !session?.steerQueued || stopping.has(session) || session.nativeAttached ||
        !activeMessageId || session.currentId !== activeMessageId) return false;
    return session.steerQueued(messageId,activeMessageId);
  });
  if (runtime) peer.handle('session.effort', ({ sid, effort }) => {
    const record = writable(sid), session = sessions.get(sid);
    if (!record || record.closed || !session?.routed || session.nativeAttached || session.proxyMode !== 'executor') {
      throw Object.assign(new Error('原代理会话已结束或不支持切换推理强度'), { status:409 });
    }
    if (typeof effort !== 'string') throw new Error('请指定推理强度');
    record.liveEffort = record.effort = require('../core/reasoning-effort').sessionEffort(record.engine, effort);
    return true;
  });
  if (runtime) peer.handle('session.find', ({ engine, sessionId }) => {
    const record = [...retained.records.values()].find(row => row.engine === engine && row.sessionId === sessionId && !row.closed && sessions.has(row.sid));
    if (!record) return null;
    writable(record.sid); // Reject new writers, but allow session.attach to replay the actual exit.
    const snapshot = state(sessions.get(record.sid));
    return { sid: record.sid, model: record.model, effort: record.effort, busy: !!(snapshot.busy || snapshot.currentId || snapshot.pendingCount) };
  });
  if (runtime) peer.handle('session.attach', ({ sid, after }) => runtime.attach(ownerId, sid, peer, after));
  peer.handle('session.stop', ({ sid, currentId }) => {
    const session = sessions.get(sid);
    const record = runtime?.record(ownerId, sid);
    if (!session || record?.closed || record?.closing) return false;
    if (stopping.has(session)) return true;
    if (currentId !== undefined && currentId !== (session.currentId || '')) return false;
    stopping.add(session);
    try { session.stop(); } catch (error) { stopping.delete(session); throw error; }
    return true;
  });
  peer.handle('session.close', ({ sid }) => {
    const session = sessions.get(sid), record = runtime?.record(ownerId, sid);
    if (session && !record?.closed && !record?.closing && !stopping.has(session)) {
      if (record) record.closing = true;
      session.close();
    }
    return true;
  });
  peer.handle('session.permission', ({ sid, requestId, behavior }) => {
    const session = sessions.get(sid);
    if (!session || writable(sid)?.closed) throw Object.assign(new Error('节点上的会话已结束'), { status:409 });
    session.respondPermission(requestId, behavior); return true;
  });

  // A lost hub cannot receive events any more: stop everything this node started.
  if (!runtime) peer.onClose(() => { for (const session of sessions.values()) { try { session.stop(); } catch {} } sessions.clear(); });
  return { sessions };
}
module.exports = { serveNode };
