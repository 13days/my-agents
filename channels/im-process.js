const { fork } = require('node:child_process');
const { Readable } = require('node:stream');
const { buildInfo } = require('../core/build-info');

const now = process.hrtime.bigint;
const disconnected = () => Object.assign(new Error('IM 网关连接已断开，投递结果未知，请核对后再操作'), { delivery: 'unknown' });
const expired = () => new Error('IM 接收租约或连接代次已失效');

// One lazy, local worker per execution process. Logical channels survive worker
// replacement, IPC requests and WeCom callback capabilities explicitly do not.
function createIMProcess({ canReceive, leaseRemainingMs, forkWorker = fork }) {
  const slots = new Map();
  let current, generation = 0, nextId = 0, stopped = false, restarting, retry, fault = false;
  function processStatus() {
    const ready = !!current?.build && current.child.connected && !current.closing && !restarting && !stopped;
    const state = stopped ? 'stopped' : restarting ? 'restarting' : ready ? 'ready' : fault ? 'error' : slots.size ? 'starting' : 'idle';
    return { pid: current?.child.pid || null, ready, generation, state, build: current?.build || null,
      channels: slots.size, pending: current?.pending.size || 0 };
  }
  function deadline(channel) {
    // hrtime is shared by processes on this machine. Sample it BEFORE reading
    // the remaining lease, so IPC queueing and a paused parent cannot extend it.
    const start = now();
    try {
      if (stopped || !canReceive(channel)) return 0n;
      const ms = Math.floor(Math.min(4000, leaseRemainingMs(channel)));
      if (ms > 0) return start + BigInt(ms) * 1_000_000n;
    } catch {} // Fail closed during startup/shutdown and on a bad clock source.
    return 0n;
  }
  function owns(slot) { return slots.get(slot.id) === slot && deadline(slot.channel) > now(); }
  function active(slot, worker) {
    return worker && worker === current && worker.child.connected && !worker.closing && slot.worker === worker && slot.until > now() && owns(slot);
  }
  function send(worker, frame) {
    const failed = error => { if (error) terminate(worker); };
    try { worker.child.send(frame, failed); } catch (error) { failed(error); }
  }
  function request(worker, slot, payload, timeout = 20000) {
    if (worker.closing || !worker.build) return Promise.reject(disconnected());
    if (payload.type === 'call' && worker.pending.size >= 256) return Promise.reject(new Error('IM 网关繁忙'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const finish = (error, value) => {
        clearTimeout(timer); worker.pending.delete(id);
        if (error) reject(error); else resolve(value);
      };
      const timer = setTimeout(() => finish(disconnected()), timeout);
      worker.pending.set(id, { slot, type: payload.type, finish });
      send(worker, { id, slot: slot.id, ...payload });
    });
  }
  function receive(worker, msg) {
    if (current !== worker || worker.closing) return;
    if (!worker.build) {
      if (msg?.type !== 'ready' || msg.pid !== worker.child.pid || msg.protocol !== 1 || msg.build?.protocolVersion !== buildInfo.protocolVersion ||
          (worker.expected && msg.build.gitCommit !== worker.expected)) {
        fault = true;
        return void terminate(worker);
      }
      worker.build = msg.build; worker.lastPulse = now(); fault = false;
      worker.ready(); return;
    }
    if (msg.type === 'result') {
      const item = worker.pending.get(msg.id);
      if (!item) return;
      if (item.type !== 'close' && !active(item.slot, worker)) return item.finish(expired());
      if (!msg.failed) return item.finish(null, msg.value);
      const error = new Error(msg.code === 'IMAGE_LIMIT' ? '图片超过 5 MB，请缩小后重试' : 'IM 网关请求失败，请检查机器人配置、权限和网络');
      if (Number.isInteger(msg.code)) error.code = msg.code;
      return item.finish(error);
    }
    if (msg.type === 'pulse') {
      worker.lastPulse = now();
      for (const [id, snapshot] of msg.snapshots) {
        const slot = slots.get(id);
        if (slot && active(slot, worker)) slot.snapshot = snapshot;
      }
      return;
    }
    const slot = slots.get(msg.slot);
    if (!slot || slot.worker !== worker) return;
    if (msg.type === 'expired') return void expire(slot);
    if (msg.type !== 'event' || typeof msg.until !== 'bigint' || msg.until <= now() || !active(slot, worker)) return;
    if (msg.snapshot) slot.snapshot = msg.snapshot;
    // A rejected subscription or duplicate WeCom connection requires explicit
    // reconfiguration. A restart for a different bot must not steal it back.
    if (slot.channel === 'wecom' && msg.name === 'status' && msg.data.phase === 'error') {
      slot.rejected = true;
      void close(slot);
    }
    slot.event(msg.name, msg.data, worker);
  }
  function expire(slot) {
    const closed = close(slot);
    slot.event('failed');
    return closed;
  }
  function pulse(worker) {
    if (worker.closing) return;
    if (now() - worker.lastPulse > 5_000_000_000n) return void terminate(worker);
    if (!worker.build) return;
    const grants = [];
    for (const slot of slots.values()) {
      if (slot.worker !== worker) continue;
      const until = deadline(slot.channel);
      if (!until || slot.until <= now()) { void expire(slot); continue; }
      slot.until = until;
      grants.push([slot.id, until]);
    }
    send(worker, { type: 'pulse', grants });
  }
  function spawn(expected) {
    const env = {};
    for (const key of ['PATH', 'SystemRoot', 'SYSTEMROOT', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    if (/^[\da-f]{7,64}$/i.test(process.env.MY_AGENTS_BUILD_COMMIT || '')) env.MY_AGENTS_BUILD_COMMIT = process.env.MY_AGENTS_BUILD_COMMIT;
    const child = forkWorker(require.resolve('./im-worker'), [], {
      env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', windowsHide: true,
    });
    generation++;
    const worker = current = { child, pending: new Map(), lastPulse: now(), expected };
    worker.started = new Promise(resolve => { worker.ready = resolve; });
    worker.exited = new Promise(resolve => {
      // On Node 26 parent-side disconnect() can suppress 'close' entirely.
      // 'exit' confirms process death; 'close' covers a failed spawn (no PID).
      function exited() {
        child.off('close', exited); child.off('exit', exited);
        terminate(worker);
        if (worker === current) current = null;
        resolve();
        // Only restore subscriptions, never a request, message or callback.
        scheduleRecovery();
      }
      child.once('exit', exited); child.once('close', exited);
    });
    child.on('message', data => receive(worker, data));
    child.on('disconnect', () => terminate(worker));
    child.on('error', () => terminate(worker));
    worker.timer = setInterval(() => pulse(worker), 500);
    send(worker, { type: 'hello', protocol: 1, version: buildInfo.protocolVersion });
    return worker;
  }
  function terminate(worker) {
    if (!worker || worker.closing) return worker?.exited;
    worker.closing = true; clearInterval(worker.timer); worker.ready();
    for (const item of worker.pending.values()) item.finish(disconnected());
    for (const slot of slots.values()) if (slot.worker === worker) {
      slot.worker = null; slot.live = false;
      slot.snapshot = { status: { state: 'reconnecting' } };
      slot.event('reconnecting');
    }
    // A signal/IPC disconnect alone is NOT a stop acknowledgement. Do not
    // start a replacement or release ownership until the OS reports exit.
    if (worker.child.exitCode == null && worker.child.signalCode == null) worker.child.kill('SIGKILL');
    return worker.exited;
  }
  async function open(slot, restoring = false, expected) {
    if (current?.closing) await current.exited;
    if (!restoring && retry) await restart().catch(() => {});
    if (!restoring && restarting) await restarting.catch(() => {});
    if (!owns(slot) || slot.worker) throw expired();
    const worker = current || spawn(expected);
    slot.worker = worker;
    await worker.started;
    if (worker.closing || slot.worker !== worker || !owns(slot)) throw disconnected();
    slot.until = deadline(slot.channel);
    const snapshot = await request(worker, slot, { type: 'open', channel: slot.channel, config: slot.config, until: slot.until }, 35000);
    if (!active(slot, worker)) throw expired();
    if (snapshot) slot.snapshot = snapshot;
    slot.live = slot.subscribed = true;
    if (restoring && slot.channel === 'feishu') slot.event('reconnected');
  }
  async function register(slot) {
    if (stopped || slot.closed || !deadline(slot.channel) || slots.has(slot.id)) throw expired();
    slots.set(slot.id, slot);
    try { await open(slot); }
    catch (error) {
      await close(slot, owns(slot));
      throw error;
    }
  }
  function close(slot, failed = false) {
    if (slot.closed) return slot.closed;
    slots.delete(slot.id); slot.live = false;
    const worker = slot.worker;
    slot.worker = null; slot.snapshot = { status: { state: 'failed' } };
    slot.closed = (async () => {
      if (!slots.size) { clearTimeout(retry); retry = null; fault = failed; return terminate(current); }
      if (!worker || worker.closing) return current?.closing ? current.exited : undefined;
      for (const item of worker.pending.values()) if (item.slot === slot) item.finish(disconnected());
      if (worker.build && slot.until) {
        try { await request(worker, slot, { type: 'close' }, 2000); }
        catch { await terminate(worker); }
      }
    })();
    return slot.closed;
  }
  function scheduleRecovery() {
    if (current || stopped || restarting || retry || ![...slots.values()].some(slot => slot.subscribed)) return;
    fault = true;
    retry = setTimeout(() => restart().catch(() => {}), 1000);
  }
  function restart(expected) {
    if (stopped) return Promise.reject(new Error('IM 网关已停止'));
    if (restarting) return restarting;
    clearTimeout(retry); retry = null;
    // Only a completed subscription may be restored. A failed or interrupted
    // initial open belongs to its caller, never to a replacement generation.
    const subscriptions = [...slots.values()].filter(slot => slot.subscribed);
    restarting = (async () => {
      await terminate(current);
      if (stopped) return;
      const results = await Promise.allSettled(subscriptions.map(async slot => {
        if (slot.closed) return slot.closed;
        if (!owns(slot)) return expire(slot);
        try { await open(slot, true, expected); }
        catch (error) {
          if (!slots.has(slot.id)) return;
          slot.event('failed'); await close(slot);
          throw error;
        }
      }));
      if (results.some(result => result.status === 'rejected')) {
        fault = true;
        throw new Error('IM 网关重启后部分渠道未能恢复，请核对构建和连接状态');
      }
    })().finally(() => { restarting = null; scheduleRecovery(); }).then(processStatus);
    return restarting;
  }
  async function stop() {
    stopped = true; clearTimeout(retry);
    await Promise.all([...slots.values()].map(slot => close(slot)));
    await terminate(current);
  }
  async function call(slot, method, args, worker = slot.worker) {
    if (!active(slot, worker) || !slot.live) throw expired();
    return request(worker, slot, { type: 'call', method, args });
  }

  function channelFactory({ appId, appSecret, domain }) {
    const handlers = new Map();
    const slot = { id: ++nextId, channel: 'feishu', config: { appId, appSecret, domain: domain === 'https://open.larksuite.com' ? 'lark' : 'feishu' },
      event(name, data) {
        if (name === 'failed' || name === 'error') return handlers.get('error')?.(new Error('飞书网关连接异常'));
        handlers.get(name)?.(data);
      } };
    const method = name => (...args) => call(slot, name, args);
    return {
      on(name, handler) { handlers.set(name, handler); return () => handlers.delete(name); },
      get botIdentity() { return slot.snapshot?.bot; },
      get recovering() { return slot.subscribed && !slot.closed && (!slot.live || slot.snapshot?.status?.state === 'reconnecting'); },
      getConnectionStatus: () => slot.snapshot?.status,
      connect: () => register(slot), disconnect: () => close(slot),
      send: method('send'), updateCard: method('updateCard'), getChatInfo: method('getChatInfo'),
      addReaction: method('addReaction'), removeReaction: method('removeReaction'), normalize: method('normalize'),
      rawClient: {
        im: { v1: {
          message: { list: method('list'), get: method('get'), patch: method('patch'), reply: method('reply') },
          chatMembers: { get: method('members') },
          messageResource: { async get(input) {
            const buffer = await call(slot, 'image', [input]);
            return { getReadableStream: () => Readable.from([buffer]) };
          } },
        } },
        contact: { v3: { user: { get: method('user') } } },
      },
    };
  }
  function connectWecom({ botId, secret, onMessage, onEnter, onStatus }) {
    const slot = { id: ++nextId, channel: 'wecom', config: { botId, secret },
      event(name, data, worker) {
        const callback = method => (...args) => call(slot, method, [data.token, ...args], worker);
        if (name === 'status') onStatus(data.phase, data.message);
        if (name === 'message') onMessage(data.body, callback('reply'), callback('fallback'));
        if (name === 'enter') onEnter(data.body, callback('welcome'));
        if (name === 'reconnecting') onStatus('reconnecting', '');
        if (name === 'failed') onStatus('error', '企业微信网关连接失败');
      } };
    onStatus('connecting', '');
    register(slot).catch(() => { if (!slot.rejected) slot.event('failed'); });
    return {
      get expired() { return !slots.has(slot.id) && !slot.rejected; },
      close: () => close(slot), sendMarkdown: (...args) => call(slot, 'sendMarkdown', args),
    };
  }
  return { channelFactory, connectWecom, processStatus, restart, stop };
}
module.exports = { createIMProcess };
