const { createCluster } = require('./cluster');
const { buildInfo } = require('./build-info');
const { protocol, checkProtocol, channels, methods, clock, unavailable, bridge } = require('./coordination-ipc');

// No listen socket, cluster token, execution manager or IM client in this process.
if (!process.send) throw Error('协调进程需要父进程 IPC');
process.once('disconnect', () => process.exit(0));
let cluster, panel, initialized = false;
const handlers = new Map();
const network = {
  start() {}, stop() {}, connected: () => panel.connected,
  handle(method, fn) {
    if (!methods.has(method)) throw Error('未注册的协调方法');
    handlers.set(method, fn);
  },
  call(id, method, data, { timeout }) {
    return ipc.request('call', { id, method, data, due: clock() + timeout }, timeout + 500);
  },
  broadcast(method, data, { timeout }) {
    return ipc.request('broadcast', { method, data, due: clock() + timeout }, timeout + 500);
  },
};
function gateway(channel) {
  const invoke = action => ipc.request('gateway', { channel, action });
  return {
    status: () => ({ phase: panel.phase }), busy: () => invoke('busy'),
    start: () => invoke('start'), stop: () => invoke('stop'), reload: () => invoke('reload'),
  };
}
function checkGrant({ channel, term, token, until }) {
  const view = cluster.coordinationView();
  if (!(clock() < until) || term !== view.info.term || token !== view.grants[channel]?.token || !cluster.canReceive(channel)) {
    throw Object.assign(Error('IM 接收租约已变化'), { status: 409 });
  }
}
function checkLeader({ term, leader, until }) {
  const info = cluster.status();
  if (!(clock() < until) || !leader || leader !== info.leader || term !== info.term) throw Object.assign(Error('集群主节点租约已变化'), { status: 409 });
}
const ipc = bridge(process, {
  failed: () => process.exit(1),
  receive: value => { panel = value; },
  context: () => cluster?.coordinationView(),
  handlers: {
    hello(input) {
      checkProtocol(input);
      initialized = true;
      return { protocol, build: buildInfo, pid: process.pid };
    },
    async start({ options, perChannel }) {
      if (!initialized || cluster) throw unavailable();
      const adapter = gateway();
      if (perChannel) adapter.channels = Object.fromEntries(channels.map(c => [c, gateway(c)]));
      cluster = createCluster({ ...options, gateway: adapter, network, monotonicNow: clock, persistSelfLease: true,
        ownedSessions: () => panel.owned, canTransfer: () => ipc.request('canTransfer'),
        log: { warn: message => ipc.request('warn', message).catch(() => {}) },
      });
      await cluster.start();
    },
    pulse() {},
    peer({ method, from, data }) { return handlers.get(method)(from, data); },
    campaign() { return cluster.campaign(); },
    transfer(input) { checkLeader(input); return cluster.transfer(input.target); },
    settings(input) {
      if (input.patch !== undefined) checkLeader(input);
      return cluster.imReceivers(input.patch);
    },
    changed(input) { checkGrant(input); cluster.imChanged(input.channel); },
    async flush(input) { checkGrant(input); await cluster.flushIM(input.channel); checkGrant(input); },
  },
});
