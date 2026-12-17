const { fork } = require('node:child_process');
const { buildInfo } = require('./build-info');
const { protocol, checkProtocol, channels, methods, clock, silenceMs, unavailable, bridge } = require('./coordination-ipc');

function createCoordination({ dir, config, network, gateway = {}, canTransfer = () => true, ownedSessions = () => [],
  heartbeatMs = 1000, electionMinMs, leaseMs = 12000, receiverStableMs, log = console, forkWorker = fork }) {
  const { nodeId, members } = config;
  const self = members.find(m => m.id === nodeId);
  if (!self) throw Error('本机不在集群成员列表中');
  const peers = new Set(members.filter(m => m !== self).map(m => m.id));
  const voters = members.filter(m => m.voter !== false), required = Math.floor(voters.length / 2) + 1;
  const pulseMs = Math.max(20, Math.min(250, heartbeatMs / 2));
  let running = false, current, generation = 0, retry, starting, lastInfo;
  function owned() {
    try { return [...new Set(ownedSessions())].filter(id => typeof id === 'string' && id).slice(0, 500); }
    catch { return []; }
  }
  let phase, sampleAt = 0;
  function localView() {
    // status() can enumerate inbox contacts for every bot. Report only the
    // phase, and sample at most once a heartbeat, not once per IPC frame.
    if (clock() >= sampleAt) {
      phase = gateway.status?.()?.phase || (gateway.active ? 'connected' : 'disabled');
      sampleAt = clock() + heartbeatMs;
    }
    return { connected: network.connected(), owned: owned(), phase };
  }
  const live = w => running && w === current && w?.ready && !w.closing && w.child.connected && clock() < w.freshUntil;
  const view = () => live(current) && clock() < current.view.until ? current.view : null;
  function canStart() {
    const v = view();
    return !!v?.info.lease.valid && v.info.leader === nodeId;
  }
  function imLeaseRemainingMs(c) {
    const v = view(), grant = v?.grants[c];
    if (grant?.id !== nodeId || !grant.token || current.blocked.has(c)) return 0;
    return Math.max(0, Math.min(grant.until, v.until, current.freshUntil) - clock());
  }
  const canReceive = c => imLeaseRemainingMs(c) > 0;
  function receiver(c) {
    const grant = view()?.grants[c];
    if (!grant || (grant.until !== undefined && !(clock() < grant.until))) return '';
    return grant.id === nodeId && !canReceive(c) ? '' : grant.id || '';
  }
  function ownerOf(id) {
    if (!id) return '';
    if (owned().includes(id)) return nodeId;
    const owner = view()?.owners[id];
    return owner === nodeId || peers.has(owner) ? owner : '';
  }
  function status() {
    const v = view(), info = lastInfo, leader = v?.info.leader || '', valid = canStart();
    const remainingMs = valid ? Math.max(0, v.until - clock()) : 0;
    const leaseUntil = remainingMs ? Date.now() + remainingMs : 0;
    const online = new Set([nodeId, ...network.connected()]);
    const count = voters.filter(m => online.has(m.id)).length;
    return { enabled: true, clusterId: config.clusterId, nodeId, term: 0, snapshotIndex: 0,
      replication: { mode: 'async-snapshot', committedLog: false }, ...info,
      role: self.witness ? 'witness' : valid ? 'leader' : live(current) && info?.role === 'candidate' ? 'candidate' : 'follower',
      leader, hasQuorum: !!leader, leaseUntil, lease: { valid, remainingMs, expiresAt: leaseUntil, clock: 'monotonic' },
      health: leader ? info.health : { status: 'unhealthy', reason: !live(current) ? '集群协调进程未就绪' : info?.health.reason || '主节点租约已过期' },
      automaticFailover: { enabled: voters.length >= 3, ...info?.automaticFailover, ready: voters.length >= 3 && !!leader },
      quorum: { online: count, total: voters.length, required, reachable: count >= required, met: !!leader },
      online: online.size, diagnostics: network.status?.() || [],
      members: members.map((m, i) => ({ ...m, online: online.has(m.id), role: m.id === leader ? 'leader' : m.witness ? 'witness' : 'follower',
        gatewayStatus: online.has(m.id) && info?.members[i]?.gatewayStatus || 'unknown' })),
    };
  }
  function processStatus() {
    const ready = !!live(current);
    return { pid: current?.child.pid || null, ready, generation, build: current?.build || null,
      state: !running ? 'stopped' : ready ? 'ready' : retry ? 'error' : generation > 1 ? 'restarting' : 'starting' };
  }

  // Keep all peer bindings in the parent. Only the fixed coordination methods
  // cross this pipe. A peer cannot choose an outbound RPC method or caller id.
  async function request(method, input, timeout) {
    const w = current;
    if (!live(w)) throw unavailable();
    const result = await w.ipc.request(method, input, timeout);
    if (!live(w)) throw unavailable();
    return result;
  }
  for (const method of methods) network.handle(method, (from, data) => {
    if (!peers.has(from)) return Promise.reject(unavailable('未知集群成员'));
    return request('peer', { method, from, data }, method === 'cluster.snapshot' ? 120000 : 30000);
  });
  function outbound(w, { id, method, data, due }, all) {
    const timeout = Math.ceil(due - clock());
    if (!live(w) || !(timeout > 0) || !methods.has(method) || (!all && !peers.has(id))) throw unavailable();
    // The original clock keeps ticking in the IPC queue. Re-check privileged
    // sends here, not just at the point the worker decided to send them.
    if (method === 'cluster.imWrite') {
      if (!canReceive(data.channel) || view()?.info.leader !== id) throw unavailable();
    } else if (method === 'cluster.imReceivers' || method === 'cluster.move') {
      if (view()?.info.leader !== id) throw unavailable();
    } else if (method.startsWith('cluster.im') && !canStart()) throw unavailable();
    return all ? network.broadcast(method, data, { timeout }) : network.call(id, method, data, { timeout });
  }
  function armExpiry(w, c, deadline) {
    const old = w.timers.get(c);
    if (old?.deadline === deadline) return;
    clearTimeout(old?.timer);
    const check = () => {
      if (w.closing || w.timers.get(c)?.deadline !== deadline) return;
      if (clock() < deadline) return schedule();
      w.timers.delete(c);
      stopGateway(w, c).catch(error => retire(w, error));
    };
    const schedule = () => w.timers.set(c, { deadline, timer: setTimeout(check, Math.max(1, deadline - clock())) });
    schedule();
  }
  function stopGateway(w, c) {
    clearTimeout(w.timers.get(c)?.timer); w.timers.delete(c);
    const target = c ? gateway.channels[c] : gateway;
    const pending = [...w.actions].filter(([, channel]) => channel === c).map(([job]) => job);
    const job = Promise.resolve(w.stops.get(c)).catch(() => {}).then(async () => {
      // Cancel a connection in progress immediately, then fence any late
      // completion before acknowledging a handoff or opening a replacement.
      await target.stop?.();
      if (pending.length) { await Promise.allSettled(pending); await target.stop?.(); }
    });
    w.stops.set(c, job);
    return job;
  }
  async function gatewayAction(w, { channel: c, action }) {
    if (w !== current || w.closing || (c && !channels.includes(c))) throw unavailable();
    const target = c ? gateway.channels[c] : gateway;
    if (action === 'busy') {
      const busy = target.busy?.();
      if (busy?.then ? await busy : busy) return true;
      // No new operation between an idle observation and the stop ACK. The
      // worker will clear the grant before sending its stop request.
      if (!w.closing && canReceive(c)) w.blocked.add(c);
      return false;
    }
    if (action === 'stop') {
      try { await stopGateway(w, c); }
      catch (error) { retire(w, error); throw error; }
      w.blocked.delete(c);
      return;
    }
    const before = w.view;
    await w.stops.get(c);
    if (w.closing || before.info.term !== w.view.info.term) throw unavailable();
    if (action !== 'reload') {
      const granted = c ? canReceive(c) && before.grants[c].token === w.view.grants[c].token && clock() < before.grants[c].until : canStart();
      if (action !== 'start' || !granted || !(clock() < before.until)) throw unavailable();
    }
    const job = Promise.resolve(target[action]?.());
    w.actions.set(job, c);
    try { await job; } finally { w.actions.delete(job); }
  }
  function receive(w, next, at) {
    if (w.closing || w !== current || (w.ready && !live(w))) return retire(w, unavailable());
    w.freshUntil = at + silenceMs;
    if (!next || !w.build) return;
    lastInfo = next.info; w.view = next;
    if (gateway.channels) {
      for (const c of channels) {
        const grant = next.grants[c];
        if (grant?.id === nodeId && grant.token) armExpiry(w, c, Math.min(next.until, grant.until));
      }
    } else if (next.info.lease.valid) armExpiry(w, undefined, next.until);
  }
  function retire(w, error) {
    if (!w || w.closing) return w?.closed;
    w.closing = true; w.ready = false;
    clearInterval(w.timer); w.ipc.close();
    for (const { timer } of w.timers.values()) clearTimeout(timer);
    if (error) log.warn?.('集群协调进程：' + error.message);
    if (w.child.exitCode == null && w.child.signalCode == null) w.child.kill('SIGKILL');
    // Terminate admissions immediately; do not open a replacement over the
    // same state files until both the OS and gateway have acknowledged exit.
    w.closed = (async () => {
      const keys = gateway.channels ? channels : [undefined];
      await Promise.allSettled([w.exit, ...w.stops.values(), ...keys.map(c => stopGateway(w, c))]);
      if (w === current) current = null;
      if (running) scheduleRetry();
    })();
    return w.closed;
  }
  function scheduleRetry() {
    clearTimeout(retry);
    retry = setTimeout(() => { retry = null; if (running) launch().catch(() => {}); }, 500);
  }
  async function boot(expected) {
    const env = {};
    for (const key of ['PATH', 'SystemRoot', 'SYSTEMROOT', 'MY_AGENTS_BUILD_COMMIT']) if (process.env[key]) env[key] = process.env[key];
    const child = forkWorker(require.resolve('./coordination-worker'), [], {
      serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true, execArgv: [], env,
    });
    generation++;
    const w = current = { child, blocked: new Set(), timers: new Map(), stops: new Map(), actions: new Map(), ready: false };
    w.exit = new Promise(resolve => { child.once('exit', resolve); child.once('close', resolve); });
    w.ipc = bridge(child, {
      context: localView, receive: (ctx, at) => receive(w, ctx, at), failed: error => retire(w, error),
      handlers: {
        call: input => outbound(w, input, false), broadcast: input => outbound(w, input, true),
        gateway: input => gatewayAction(w, input), canTransfer: () => canStart() && canTransfer(),
        warn: message => log.warn?.(message),
      },
    });
    child.on('error', error => retire(w, error));
    child.once('disconnect', () => retire(w, unavailable()));
    child.once('exit', () => retire(w, unavailable()));
    try {
      const hello = await w.ipc.request('hello', { protocol, build: buildInfo }, 5000);
      checkProtocol(hello);
      if (hello.pid !== child.pid || (expected && hello.build.gitCommit !== expected)) throw unavailable('协调进程身份或构建不匹配');
      w.build = hello.build;
      if (generation > 1) await gateway.reload?.();
      const options = { dir, heartbeatMs, electionMinMs, leaseMs, receiverStableMs,
        config: { nodeId, members, clusterId: config.clusterId, preferred: config.preferred } };
      await w.ipc.request('start', { options, perChannel: !!gateway.channels });
      if (!running || w.closing || !w.view) throw unavailable();
      w.ready = true;
      w.timer = setInterval(() => {
        if (!live(w)) return void retire(w, unavailable());
        if (w.pulsing) return;
        w.pulsing = true;
        w.ipc.request('pulse', null, silenceMs).catch(error => retire(w, error)).finally(() => { w.pulsing = false; });
      }, pulseMs);
      return processStatus();
    } catch (error) { await retire(w, error); throw error; }
  }
  function launch(expected) {
    if (starting) return starting;
    starting = (async () => {
      await retire(current);
      clearTimeout(retry); retry = null;
      if (!running) throw unavailable();
      return boot(expected);
    })().catch(error => { if (running && !current) scheduleRetry(); throw error; }).finally(() => { starting = null; });
    return starting;
  }
  function start() {
    if (running) return starting || Promise.resolve(processStatus());
    running = true; network.start();
    return launch();
  }
  function restart(expected) { return running ? launch(expected) : Promise.reject(unavailable()); }
  async function stop() {
    if (!running) return current?.closed;
    running = false; clearTimeout(retry); retry = null;
    const closed = retire(current);
    network.stop();
    await closed;
  }
  function authority() {
    const v = view();
    return { leader: v?.info.leader, term: v?.info.term, until: v?.until };
  }
  function grant(c) {
    if (!canReceive(c)) throw Object.assign(Error('IM 接收租约已失效'), { status: 409 });
    const { info, grants } = current.view;
    return { channel: c, term: info.term, token: grants[c].token, until: grants[c].until };
  }
  function imChanged(c) {
    if (!canReceive(c)) return;
    const w = current;
    request('changed', grant(c)).catch(error => { if (!w.closing && error.status !== 409) retire(w, error); });
  }
  async function flushIM(c) { await request('flush', grant(c)); }
  return { start, restart, stop, processStatus, status, ownerOf, owners: () => ({ ...view()?.owners }),
    canStart, canReceive, imLeaseRemainingMs, receiver, imChanged, flushIM,
    campaign: () => request('campaign'), transfer: target => request('transfer', { target, ...authority() }),
    imReceivers: patch => request('settings', { patch, ...authority() }),
  };
}
module.exports = { createCoordination };
