const { buildInfo } = require('./build-info');

const protocol = 1, silenceMs = 3000;
const channels = ['feishu', 'wecom'];
const methods = new Set([
  'cluster.preVote', 'cluster.requestVote', 'cluster.heartbeat', 'cluster.snapshot',
  'cluster.release', 'cluster.transfer', 'cluster.move', 'cluster.imPreferences',
  'cluster.imReceivers', 'cluster.imRead', 'cluster.imCopy', 'cluster.imWrite',
  'cluster.imRevoke', 'cluster.imLease',
]);
// Same-host monotonic milliseconds. Never send these values to a remote node.
const clock = () => Number(process.hrtime.bigint()) / 1e6;
const unavailable = (message = '集群协调进程不可用，请刷新后重试') => Object.assign(Error(message), { status: 503 });
function checkProtocol(hello) {
  if (hello?.protocol !== protocol || hello.build?.protocolVersion !== buildInfo.protocolVersion) {
    throw unavailable('集群协调进程协议版本不匹配');
  }
}

// One ordered, private fork pipe per generation. No registration, target or
// method from a network packet is interpreted as an IPC command. In particular,
// a revocation view travels *in* the frame that requests stop or sends an ACK.
function bridge(endpoint, { handlers, context, receive, failed }) {
  const pending = new Map();
  let next = 0, sent = 0, received = 0, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    endpoint.off('message', onMessage);
    for (const job of pending.values()) job.finish(unavailable());
  }
  function send(frame) {
    if (closed) return;
    try {
      endpoint.send({ ...frame, seq: ++sent, at: clock(), context: context?.() }, error => { if (error && !closed) failed(error); });
    } catch (error) { failed(error); }
  }
  async function onMessage(frame) {
    if (closed) return;
    try {
      // Never install a replay, skip a fence, or revive a silent pipe with
      // queued frames. A fresh process must re-establish its own authority.
      if (frame.seq !== ++received || !(clock() < frame.at + silenceMs)) return failed(unavailable('协调 IPC 已失序或超时'));
      receive?.(frame.context, frame.at);
      if (closed) return;
      if (!frame.method) {
        const error = frame.error && Object.assign(Error(frame.error.message), { status: frame.error.status });
        pending.get(frame.id)?.finish(error, frame.value);
        return;
      }
      if (!Object.hasOwn(handlers, frame.method) || !(clock() < frame.until)) throw unavailable('协调请求未知或已过期');
      const value = await handlers[frame.method](frame.input);
      send({ id: frame.id, value });
    } catch (error) {
      if (!frame.method) return failed(error);
      send({ id: frame.id, error: { message: error.message, status: error.status } });
    }
  }
  function request(method, input, timeout = 30000) {
    if (closed || pending.size >= 1024) return Promise.reject(unavailable());
    const id = ++next, until = clock() + timeout;
    return new Promise((resolve, reject) => {
      const finish = (error, value) => {
        clearTimeout(timer); pending.delete(id);
        if (error) reject(error);
        else if (clock() >= until) reject(unavailable('协调请求超时，结果未知'));
        else resolve(value);
      };
      const timer = setTimeout(() => finish(unavailable('协调请求超时，结果未知')), timeout);
      timer.unref();
      pending.set(id, { finish });
      send({ id, method, input, until });
    });
  }
  endpoint.on('message', onMessage);
  return { request, close };
}
module.exports = { protocol, checkProtocol, channels, methods, clock, silenceMs, unavailable, bridge };
