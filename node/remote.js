const crypto = require('crypto');
const { inputClosed } = require('../core/turn-queue');
const { serveRelay } = require('./relay');

// Hub side of the hub ↔ node protocol (see node/agent.js). A connected node
// becomes a registry node whose engines are proxy adapters with the same
// interface as local ones, so the session manager does not know the difference.
const recoveries = new WeakMap();
const MODEL = /^[\w.\/:\[\]-]{1,100}$/;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const probeLabels = {
  'host.resolveDir': '工作目录',
  'engine.owns': '原会话',
  'engine.nativeSession': '原终端状态',
  'session.find': '执行器上的任务',
};

// `pin` fixes the id/label for nodes the hub launched itself (saved SSH nodes).
// `routing` lets remote engines use the hub's proxy: { target: proxy URL, engines: { [id]: options => env | null } }.
// A hook with `accounts = false` routes without offering the hub's account picker.
async function attachRemoteNode({ peer, registry, transport = 'ws', recoverRead = null, pin = null, routing = null, log = console }) {
  const info = { ...await peer.call('hello', {}, { timeout: 15000 }), ...(pin?.id ? { id: pin.id } : {}), ...(pin?.label ? { label: pin.label } : {}) };
  const id = String(info?.id || '').trim();
  if (!/^[\w.-]{1,64}$/.test(id) || id === 'local') throw new Error(`节点名称无效：${id || '(空)'}`);
  if (registry.node(id)) throw new Error(`节点 ${id} 已连接`);

  if (!recoveries.has(registry)) recoveries.set(registry, new Map());
  const saved = recoveries.get(registry).get(id);
  const sessions = saved?.sessions || new Map(); // sid → proxy state
  const connection = saved?.connection || {}; connection.peer = peer; connection.stopReceipt = !!info.runtimeCapabilities?.stopReceipt;
  if (info.runtimeCapabilities?.sessionRecovery) recoveries.get(registry).set(id, { sessions, connection });
  // Only retry reads before submission. A recovering executor rebinds connection.peer
  // after hello. Never replay open, createWorktree or submit on an ambiguous failure.
  async function probe(method, params) {
    const recover = transport === 'cluster' && info.runtimeCapabilities?.sessionRecovery && recoverRead;
    const timeouts = recover ? [3500, 6000] : [8000, 12000, 20000];
    for (const [attempt, timeout] of timeouts.entries()) {
      const link = connection.peer;
      try { return await link.call(method, params, { timeout }); }
      catch (error) {
        const dropped = error.code === 'NODE_DISCONNECTED' || error.message === '节点连接已断开';
        if (!dropped && error.code !== 'NODE_TIMEOUT' && !error.message?.startsWith('节点响应超时：')) throw error;
        if (attempt === timeouts.length - 1 || (connection.peer.closed && !info.runtimeCapabilities?.sessionRecovery)) {
          const reason = dropped ? '连接中断' : '响应超时';
          throw Object.assign(new Error(`执行机器「${info.label || id}」${reason}，未能确认${probeLabels[method]}。本次消息未投递，请等待连接恢复后重试`, { cause: error }), { status: 503, delivery: 'not_sent' });
        }
        const result = recover && !dropped ? await recover(id, link, method, params) : undefined;
        // Even if a neighbour answered, wait for the direct executor to bind
        // before sending any session mutations. False is a valid read result.
        if (connection.peer.closed) {
          const deadline = Date.now() + 5000;
          while (connection.peer.closed && Date.now() < deadline) await wait(100);
        } else if (!dropped && result === undefined) await wait(500 * (attempt + 1));
        if (result !== undefined && !connection.peer.closed) return result;
      }
    }
  }
  const host = {
    id, label: info.label || id, platform: info.platform, remote: true,
    homeDir: () => info.home || '~',
    validatesResumeDir: transport === 'cluster' && info.runtimeCapabilities?.validatesResumeDir === true,
    resolveDir: dir => probe('host.resolveDir', { dir }),
    listDirectories: options => connection.peer.call('host.listDirectories', options),
    createWorktree: info.worktrees ? async (dir, options = {}) => {
      const cancel = () => connection.peer.call('host.cancelWorktree', { operationId: options.operationId }).catch(() => {});
      options.signal?.addEventListener('abort', cancel, { once: true });
      try { return await connection.peer.call('host.createWorktree', { dir, operationId: options.operationId }, { timeout: require('../core/worktrees').WORKTREE_TIMEOUT_MS + 30000 }); }
      finally { options.signal?.removeEventListener('abort', cancel); }
    } : undefined,
    join: (...parts) => parts.join('/').replace(/\/+/g, '/'),
  };
  const recovery = info.runtimeCapabilities?.recovery || {
    controlReconnect: !!info.runtimeCapabilities?.sessionRecovery,
    executorReattach: !!info.runtimeCapabilities?.sessionRecovery,
    executorRestart: false,
    machineRestart: false,
  };
  const node = registry.addNode({ id, label: info.label || id, host, remote: true, info: { recovery, directExecution: transport === 'cluster' && info.runtimeCapabilities?.directExecution === 1, sessionRecovery: !!info.runtimeCapabilities?.sessionRecovery, reports: Array.isArray(info.runtimeCapabilities?.reports) ? info.runtimeCapabilities.reports : [], toolbox: info.runtimeCapabilities?.toolbox === true, build: info.build, platform: info.platform, version: info.version, transport, home: info.home, lanOrigin: info.lanOrigin || '', projects: Array.isArray(info.projects) ? info.projects : [] } });
  node.peer = peer;

  if (routing?.target) serveRelay({ peer, target: routing.target });

  // Mixed-version peers may send a small terminal event ahead of an earlier
  // fragmented frame. Commit only a contiguous cursor, including across reconnects.
  const route = (method, apply) => peer.on(method, params => {
    let fn = apply;
    if (connection.peer !== peer) return;
    const proxy = sessions.get(params.sid);
    if (!proxy) return;
    const last = proxy.lastSeq || 0;
    if (params.seq && params.seq <= last) return;
    if (params.seq > last + 1) {
      if (!proxy.gaps) {
        proxy.gaps = new Map(); proxy.gapBytes = 0;
        proxy.gapTimer = setTimeout(() => { if (connection.peer === peer) peer.close(); }, 30000);
        proxy.gapTimer.unref?.();
      }
      if (proxy.gaps.has(params.seq)) return;
      const bytes = Buffer.byteLength(JSON.stringify(params));
      if (proxy.gaps.size >= 512 || (proxy.gapBytes += bytes) > 4 * 1024 * 1024) return peer.close();
      proxy.gaps.set(params.seq, { fn, params, bytes });
      return;
    }
    for (;;) {
      if (params.seq) proxy.lastSeq = params.seq;
      if (params.state) Object.assign(proxy.state, params.state);
      fn(proxy, params);
      const next = proxy.gaps?.get(proxy.lastSeq + 1);
      if (!next) break;
      proxy.gaps.delete(proxy.lastSeq + 1);
      proxy.gapBytes -= next.bytes;
      if (!proxy.gaps.size) proxy.clearGap();
      fn = next.fn; params = next.params;
    }
    if (proxy.closedSnapshot && !proxy.gaps) proxy.closed();
  });
  route('session.event', (proxy, { event, data }) => proxy.options.emit(event, data));
  route('session.idle', (proxy, {background}) => {
    proxy.background = background;
    proxy.options.onIdle();
  });
  route('session.ready', (proxy, { id: realId }) => proxy.resolveReady(realId));
  route('session.failed', (proxy, { error, code, status, delivery }) => proxy.rejectReady(Object.assign(new Error(error), { code, status, delivery })));
  route('session.accepted', (proxy, { turnId }) => { const accept = proxy.accepts.get(turnId); proxy.accepts.delete(turnId); accept?.(); });
  route('session.closed', (proxy, data) => proxy.closed(data));

  const probeNative = (engine, id) => probe('engine.nativeSession', { engine, id });
  for (const engine of info.engines || []) {
    // Engines with a routing hook use the hub's accounts through the relay; others keep the node's own login.
    const routeEnv = routing?.target && routing.engines?.[engine.id];
    registry.register({
      id: engine.id,
      meta: { ...engine.meta },
      capabilities: { ...engine.capabilities, accounts: !!routeEnv && routeEnv.accounts !== false, capture: !!routeEnv },
      detect: () => engine.cli,
      validModel: model => MODEL.test(model),
      owns: sessionId => probe('engine.owns', { engine: engine.id, id: sessionId }),
      // A picker can ask again. Opening a session still uses the recovery probe.
      nativeSessionAvailable: (sessionId, { preview = false } = {}) => preview
        ? connection.peer.call('engine.nativeSession', {engine:engine.id, id:sessionId}, { timeout:2000 })
        : probeNative(engine.id, sessionId),
      async open(options) {
        if (options.effort && !info.runtimeCapabilities?.reasoningEffort) throw new Error('请先更新执行节点，或将推理强度设为默认');
        const retained = options.resume && info.runtimeCapabilities?.sessionRecovery ? await probe('session.find', { engine: engine.id, sessionId: options.sessionId }) : null;
        // A changed default must not strand a live turn. Older executors do not
        // report busy, so prefer attaching unless idle was positively confirmed.
        // session.open rechecks ownership in runtime.claim before replacing idle work.
        const changed = retained && ((retained.model || '') !== (options.model || '') || (retained.effort || '') !== (options.effort || ''));
        const existing = changed && retained.busy === false ? null : retained;
        if (options.recoveringWriter && existing) {
          throw Object.assign(new Error('原执行连接仍在释放，请稍后重试'), { status:409, delivery:'not_sent', code:'CODEX_WRITER_BUSY' });
        }
        // Do not register a not-yet-opened sid for recovery during these async checks.
        const nativeOnly = !existing && (options.nativeOnly || (!!options.resume && !!options.sessionId && await probeNative(engine.id, options.sessionId)));
        const routed = !existing && routeEnv && !nativeOnly;
        // Capability negotiation keeps SSH, standalone and older cluster nodes compatible.
        const plan = routed && transport === 'cluster' && info.runtimeCapabilities?.executorProxy === 1
          ? await routing.plan?.(engine.id, options) : null;
        const env = routed && !plan ? await routeEnv(options) : null;
        const sid = existing?.sid || crypto.randomUUID();
        let resolveReady, rejectReady, done = false;
        const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
        ready.catch(() => {});
        const submissions = new AbortController();
        const proxy = {
          options, state: { currentId: '', pendingCount: 0, busy: false }, accepts: new Map(), resolveReady, rejectReady,
          clearGap() { clearTimeout(proxy.gapTimer); proxy.gaps = null; },
          applySnapshot(snapshot) {
            proxy.background = snapshot.background;
            if (snapshot.sessionId) resolveReady(snapshot.sessionId);
            if (snapshot.state) Object.assign(proxy.state, snapshot.state);
            if (!snapshot.closed) return;
            if (proxy.gaps) proxy.closedSnapshot = true;
            else proxy.closed();
          },
          closed(receipt) {
            if (done) return;
            proxy.clearGap(); done = true; sessions.delete(sid);
            if (receipt?.stopped) submissions.abort();
            rejectReady(new Error('会话已结束'));
            const stopped = receipt?.stopped === true || (!!receipt && !connection.stopReceipt && !!proxy.confirmStop);
            proxy.confirmStop?.(stopped);
            options.onClosed({ stopped });
          },
        };
        sessions.set(sid, proxy);
        let opened;
        try {
          if (existing) {
            opened = await connection.peer.call('session.attach', { sid, after: 0 });
            proxy.applySnapshot(opened);
          } else {
            opened = await connection.peer.call('session.open', { sid, engine: engine.id, sessionId: options.sessionId, resume: options.resume, cwd: options.cwd, model: options.model, effort: options.effort, useAccountModel: options.useAccountModel, nativeOnly, ...(plan ? { proxyPlan: plan } : {}), ...(env ? { routeEnv: env } : {}) }, { timeout: 60000 });
          }
        }
        catch (e) {
          proxy.clearGap();
          sessions.delete(sid);
          if (e.delivery !== 'not_sent' && (e.code === 'NODE_TIMEOUT' || e.code === 'NODE_DISCONNECTED')) {
            e.delivery = 'unknown';
            e.message += '；执行器启动或接续结果未知，请先核对任务，未自动重发';
          }
          throw e;
        }
        const send = (method, params = {}) => connection.peer.call(method, { sid, ...params }).catch(e => { if (!done) options.emit('warning', { warning: `${host.label}：${e.message}` }); });
        return {
          ready, proxyMode: opened?.proxyMode, routed: !!opened?.routed, nativeAttached: !!opened?.nativeAttached,
          ...(info.runtimeCapabilities?.steerQueued && engine.id === 'codex' && !opened?.nativeAttached ? {
            steerQueued: (messageId,activeMessageId) => !done && connection.peer.call('session.steerQueued',
              {sid,messageId,activeMessageId},{timeout:6000}),
          } : {}),
          ...(info.runtimeCapabilities?.liveEffort ? {
            setEffort: effort => connection.peer.call('session.effort', { sid, effort }, { timeout:5000 }),
          } : {}),
          ...(existing && changed ? { retainedModel: existing.model || '', retainedEffort: existing.effort || '' } : {}),
          submit(turnId, input, steer, onAccept, waitForDelivery = false) {
            if (done) throw inputClosed();
            // Optimistic state until the node reports back, so busy checks stay accurate.
            if (proxy.state.currentId) proxy.state.pendingCount++; else proxy.state.currentId = turnId;
            proxy.state.busy = true;
            let accepted = false;
            const confirm = !!onAccept || !!info.runtimeCapabilities?.sessionRecovery;
            if (confirm) proxy.accepts.set(turnId, () => { accepted = true; onAccept?.(); });
            // A rejected turn (e.g. images sent to a native terminal) must end that turn, not look like a retry.
            const delivery = connection.peer.call('session.submit', { sid, turnId, input, steer, accept: confirm }, { signal:submissions.signal }).then(state => {
              if (!onAccept) proxy.accepts.delete(turnId);
              if (state) Object.assign(proxy.state, state);
            }, e => {
              if (e.delivery !== 'not_sent' && (e.code === 'NODE_TIMEOUT' || e.code === 'NODE_DISCONNECTED')) {
                // A sequenced acceptance is authoritative even if the RPC reply was lost.
                if (accepted) return;
                e.delivery = 'unknown';
                e.message += '；投递结果未知，请先核对会话，未自动重发';
              }
              // Retain callbacks and optimistic state for replay on a recoverable link.
              if (e.delivery !== 'unknown' || !info.runtimeCapabilities?.sessionRecovery) {
                proxy.accepts.delete(turnId);
                if (proxy.state.currentId === turnId) { proxy.state.currentId = ''; proxy.state.busy = proxy.state.pendingCount > 0; }
                else proxy.state.pendingCount = Math.max(0, proxy.state.pendingCount - 1);
              }
              if (waitForDelivery && !accepted && (e.status === 404 || e.status === 410)) {
                if (e.status === 404) proxy.closed();
                throw inputClosed();
              }
              if (!done) options.emit('error', { messageId: turnId, error: `${host.label}：${e.message}`, ...(e.delivery && {delivery:e.delivery}) });
              if (e.delivery === 'unknown') proxy.rejectReady(e);
              if (waitForDelivery) throw e;
            });
            if (waitForDelivery) return delivery;
          },
          async stopConfirmed() {
            if (done) return false;
            let timer;
            const confirmed = new Promise(resolve => { proxy.confirmStop = resolve; });
            const signal = connection.peer.call('session.stop', { sid, currentId:proxy.state.currentId || '' }, { timeout:6000 });
            try {
              return await Promise.race([
                confirmed, signal.then(accepted => accepted === true ? confirmed : false),
                new Promise((_, reject) => { timer = setTimeout(() => reject(Error('等待执行器退出超时')), 7000); timer.unref?.(); }),
              ]);
            } finally { clearTimeout(timer); delete proxy.confirmStop; }
          },
          stop() { submissions.abort(); return send('session.stop'); },
          close: () => send('session.close'),
          respondPermission: (requestId, behavior) => send('session.permission', { requestId, behavior }),
          get currentId() { return proxy.state.currentId; },
          get pendingCount() { return proxy.state.pendingCount; },
          get backgroundOnly() {
            return !done && !connection.peer.closed && !!proxy.state.busy && !proxy.state.currentId &&
              !proxy.state.pendingCount && Array.isArray(proxy.background?.ids) && proxy.background.ids.length > 0;
          },
          get backgroundTaskIds() { return this.backgroundOnly ? proxy.background.ids : []; },
          get schedules() { return this.backgroundOnly ? proxy.background.schedules : []; },
          get busy() { return proxy.state.busy; },
        };
      },
    }, id);
  }

  if (saved) for (const [sid, proxy] of [...sessions]) {
    try {
      const snapshot = await peer.call('session.attach', { sid, after: proxy.lastSeq || 0 });
      if (connection.peer !== peer || peer.closed) break;
      proxy.applySnapshot(snapshot);
    } catch (error) {
      if (connection.peer !== peer || peer.closed) break;
      if (error.code === 'NODE_TIMEOUT' || error.status === 503) { peer.close(); break; }
      proxy.options.emit('warning', { kind: 'recovery_unknown', warning: error.message });
      proxy.closed();
    }
  }
  peer.onClose(() => {
    if (connection.peer !== peer) return;
    for (const proxy of [...sessions.values()]) { proxy.clearGap(); proxy.closedSnapshot = false; if (info.runtimeCapabilities?.sessionRecovery) proxy.options.emit('warning', { kind: 'node_reconnecting', warning: `节点 ${host.label} 控制连接暂时断开，任务保留在执行器，正在等待重连` }); else { proxy.options.emit('error', { error: `节点 ${host.label} 连接已断开` }); proxy.closed(); } }
    if (registry.node(id) === node) registry.removeNode(id);
    log.warn?.(`节点 ${id} 已断开`);
  });
  return node;
}
module.exports = { attachRemoteNode };
