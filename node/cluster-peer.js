const crypto = require('crypto');
const { createPeer } = require('./rpc');
const { wsTransport } = require('./transports');

// History, checkpoint and relay traffic shares the link with execution RPCs.
// Compress large frames independently so control frames stay cheap and no
// compression dictionary is shared across requests.
const perMessageDeflate = {
  serverNoContextTakeover: true, clientNoContextTakeover: true,
  threshold: 2048, zlibDeflateOptions: { level: 1 },
};

// The default reachability probe: any HTTP answer (even 401/403) proves the panel is listening there.
async function probeOrigin(url, timeoutMs = 4000) {
  try { await fetch(new URL('/api/health', url), { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' }); return true; }
  catch { return false; }
}

function createClusterNetwork({ token, selfId, members = [], WebSocket = require('ws'), log = console, retryMs = 2000, onPeer = () => {},
  advertise = () => [], probe = probeOrigin, onAddress = () => {}, advertiseMs = 30000, controlTimeout = 2000, controlInterval = 10000 }) {
  const peers = new Map(), handlers = new Map(), timers = new Map();
  const reports = new Map(), initiators = new Map(), sockets = new Set();
  let wss = null, stopped = false;
  const member = id => members.find(item => item.id === id);
  const authorized = req => {
    const value = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const actual = Buffer.from(value), expected = Buffer.from(token || '');
    return !!token && actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  };
  const keepAlive = ws => {
    sockets.add(ws); let alive = true;
    ws.on('pong', () => { alive = true; });
    let missed = 0; const timer = setInterval(() => { if (!alive && ++missed >= 6) return ws.terminate(); if (alive) missed = 0; alive = false; if (ws.readyState === WebSocket.OPEN) ws.ping(); }, 4000); timer.unref?.();
    ws.on('close', () => { clearInterval(timer); sockets.delete(ws); });
  };
  const installHandlers = (id, peer) => {
    for (const [method, fn] of [...Object.entries(internal), ...handlers]) {
      // A peer still negotiating its identity must not be able to use a relay.
      peer.handle(method, params => {
        if (method === 'cluster.readProbe' && peers.get(id) !== peer) {
          throw Object.assign(Error('中转连接尚未确认'), { status: 403 });
        }
        return fn(id, params);
      });
    }
  };
  // A member whose network changed (office LAN -> home Wi-Fi + VPN) tells its peers where it can be reached now.
  // The receiver only switches to an address it can reach itself, keeps the scheme (no HTTPS downgrade), and never
  // replaces a configured address that still works.
  const sameEndpoint = (current, candidate) => {
    try { return new URL(current).protocol === new URL(candidate).protocol; } catch { return false; }
  };
  let resolvingAddress = new Map();
  async function adoptAddress(id, origins) {
    const item = member(id);
    if (!item || item.id === selfId || !Array.isArray(origins)) return { url: item?.url || '' };
    const candidates = [...new Set(origins.filter(o => typeof o === 'string' && /^https?:\/\/[^/\s]+$/.test(o)))].filter(o => o !== item.url && sameEndpoint(item.url, o)).slice(0, 8);
    if (!candidates.length || await probe(item.url)) return { url: item.url };
    for (const url of candidates) {
      if (!await probe(url)) continue;
      const previous = item.url; item.url = url;
      reports.set(id, { ...reports.get(id), address: url, addressChangedAt: Date.now() });
      log.info?.(`集群节点 ${id} 地址已从 ${previous} 更新为 ${url}`);
      try { onAddress(id, url, previous); } catch (error) { log.warn?.('保存集群地址失败：' + error.message); }
      return { url, changed: true };
    }
    return { url: item.url };
  }
  // Only stateless executor probes may cross a third member. session.find is
  // scoped to the caller, and a relay must never act as the session owner.
  const worker = id => !!member(id) && !member(id).witness;
  function readParams(method, params) {
    const text = (s, max) => typeof s === 'string' && s.length <= max;
    if (method === 'host.resolveDir' && text(params?.dir, 8192)) return { dir: params.dir };
    if (['engine.owns','engine.nativeSession'].includes(method) && text(params?.engine, 64) && text(params?.id, 128)) {
      return { engine: params.engine, id: params.id };
    }
  }
  const checks = new WeakMap(), controls = new Map(), links = new WeakMap();
  function checkControl(id, peer, recovering = false) {
    const previous = checks.get(peer);
    if (previous?.pending) {
      if (recovering) previous.recovering = true;
      return previous.pending;
    }
    const state = controls.get(id), start = Date.now();
    const check = { recovering };
    checks.set(peer, check);
    const current = () => peers.get(id) === peer && !stopped && checks.get(peer) === check;
    // Keep only this read-only probe observable until the next decision. The
    // short deadline still counts a miss and never delays recovery of a dead link.
    const reply = peer.call('cluster.controlPing', {}, { timeout: controlInterval + controlTimeout }).then(() => {
      if (!current()) return;
      Object.assign(state, { lastAckAt: Date.now(), latencyMs: Date.now() - start, failures: 0 });
    }, error => {
      // Older peers answer with a method error. That's still a live RPC path.
      if (current() && error.code !== 'NODE_TIMEOUT' && error.code !== 'NODE_DISCONNECTED') state.failures = 0;
    });
    check.floor = peer.lastRequestId;
    let timer;
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => resolve(true), controlTimeout);
      timer.unref?.();
    });
    check.pending = Promise.race([reply, deadline]).then(missed => {
      if (!missed || !current()) return;
      state.lastFailureAt = Date.now();
      // Only a matched reply to a call issued since the preceding probe can
      // break the streak. Inbound heartbeats, pongs and old work don't count.
      // A failed read + its explicit check are independent evidence of a stall.
      if (state.failures && !check.recovering && previous && peer.lastReplyId >= previous.floor) {
        // A reply during this check must not also excuse the next failure.
        check.floor = Math.max(check.floor, peer.lastReplyId + 1);
        state.lastProgressAt = Date.now();
        state.failures = 0;
      }
      if (++state.failures >= 2) {
        state.lastResetAt = Date.now();
        const socket = links.get(peer);
        // Wait for close so callers cannot race the redial on a dying link.
        return new Promise(resolve => { peer.onClose(resolve); socket.terminate(); });
      }
    }).finally(() => { clearTimeout(timer); check.pending = null; });
    return check.pending;
  }
  async function recoverRead(id, peer, method, params) {
    if (!worker(selfId) || !worker(id) || peers.get(id) !== peer) return;
    const state = controls.get(id);
    state.lastProbe = method; state.lastProbeAt = Date.now();
    state.failures = Math.max(1, state.failures);
    const check = checkControl(id, peer, true);
    const clean = readParams(method, params);
    const via = clean && [...peers.keys()].find(key => key !== id && worker(key) && !controls.get(key)?.failures);
    if (!via) return check;
    const result = await peers.get(via).call('cluster.readProbe', { target:id, method, params:clean }, {timeout:4000})
      .catch(error => { if (error.status === 400) throw error; });
    await check;
    if (result !== undefined) {
      const current = controls.get(id);
      current.lastVia = via; current.lastViaAt = Date.now();
    }
    return result;
  }
  const internal = {
    'cluster.controlPing': () => true,
    'cluster.readProbe': (from, {target, method, params}) => {
      const clean = readParams(method, params);
      if (!clean || !worker(selfId) || !worker(from) || !worker(target) || from === target || target === selfId) {
        throw Object.assign(Error('不允许中转此探测'), {status:403});
      }
      const next = peers.get(target);
      if (!next) throw Object.assign(Error('目标控制连接不可用'), {status:503});
      return next.call(method, clean, {timeout:3000});
    },
    'cluster.address': (id, params) => {
      // Coalesce repeated announcements while a probe is running.
      if (resolvingAddress.has(id)) return resolvingAddress.get(id);
      const job = adoptAddress(id, params?.origins).finally(() => resolvingAddress.delete(id));
      resolvingAddress.set(id, job); return job;
    },
  };
  let lastAdvertised = '';
  const currentOrigins = () => { try { return [...new Set(advertise() || [])]; } catch { return []; } };
  // When a peer verifies and adopts one of our addresses, record it for ourselves too, so this
  // node's own member list (and the panel's display) does not keep an address it no longer has.
  const announce = (peer, origins = currentOrigins()) => {
    if (!origins.length) return;
    peer.call('cluster.address', { origins }, { timeout: 20000 }).then(reply => {
      const self = member(selfId);
      if (!self || !reply?.url || reply.url === self.url || !origins.includes(reply.url)) return;
      const previous = self.url; self.url = reply.url;
      log.info?.(`本机集群地址已从 ${previous} 更新为 ${reply.url}`);
      try { onAddress(selfId, reply.url, previous); } catch (error) { log.warn?.('保存集群地址失败：' + error.message); }
    }).catch(() => {});
  };
  const wire = (id, peer, initiator) => {
    if (stopped) { peer.close(); return; }
    const old = peers.get(id);
    if (old && old !== peer && initiators.get(id) <= initiator) { peer.close(); return; }
    peers.set(id, peer);
    initiators.set(id, initiator);
    if (old && old !== peer) old.close();
    reports.set(id, { ...reports.get(id), connectedAt: Date.now(), error: '' });
    controls.set(id, { ...controls.get(id), failures:0, lastAckAt:0, lastProgressAt:0, latencyMs:null });
    const heartbeat = setInterval(() => {
      if (peers.get(id) === peer && !stopped) checkControl(id, peer);
    }, controlInterval);
    heartbeat.unref?.();
    peer.onClose(() => clearInterval(heartbeat));
    installHandlers(id, peer);
    announce(peer);
    // Whoever initiated the lost link, both ends redial: a member whose address changed may not be able
    // to reach us at our old address, so waiting for it to call back can leave the pair split forever.
    peer.onClose(() => { if (peers.get(id) !== peer) return; peers.delete(id); const item = member(id); if (item) schedule(item); });
    try { Promise.resolve(onPeer(id, peer)).catch(error => { reports.set(id, { error: error.message }); log.warn?.('集群运行通道：' + error.message); }); }
    catch (error) { reports.set(id, { error: error.message }); }
    return peer;
  };
  function upgrade(req, socket, head) {
    if (new URL(req.url, 'http://x').pathname !== '/api/cluster/connect') return false;
    if (!authorized(req)) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return true; }
    if (!wss) { const { WebSocketServer } = require('ws'); wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, perMessageDeflate }); }
    wss.handleUpgrade(req, socket, head, ws => {
      keepAlive(ws);
      const peer = createPeer(wsTransport(ws));
      links.set(peer, ws);
      peer.handle('cluster.hello', ({ id }) => { if ([...peers.values()].includes(peer) || !member(id) || id === selfId) throw new Error('未知集群成员'); wire(id, peer, id); return { id: selfId }; });
    });
    return true;
  }
  function connect(item) {
    // Either direction may work through a firewall. If both work, both ends
    // retain the connection initiated by the lexicographically smaller id.
    if (stopped || item.id === selfId || peers.has(item.id) || !item.url) return;
    let ws;
    reports.set(item.id, { ...reports.get(item.id), lastAttemptAt: Date.now(), error: '' });
    try { ws = new WebSocket(new URL('/api/cluster/connect', item.url.replace(/^http/, 'ws')), { handshakeTimeout: 5000, perMessageDeflate, headers: { authorization: `Bearer ${token}` } }); }
    catch (e) { return schedule(item, e); }
    ws.on('open', async () => {
      if (stopped) { ws.close(); return; }
      keepAlive(ws);
      const peer = createPeer(wsTransport(ws));
      links.set(peer, ws);
      // The accepting side may send control RPCs before its hello reply.
      // Install registered handlers first; publish membership and expose the
      // execution runtime only after verifying the returned node identity.
      installHandlers(item.id, peer);
      try { const hello = await peer.call('cluster.hello', { id: selfId }, { timeout: 5000 }); if (hello.id !== item.id) throw new Error('集群节点身份不匹配'); wire(item.id, peer, selfId); }
      catch (e) { reports.set(item.id, { error: e.message }); peer.close(); }
    });
    ws.on('error', error => { reports.set(item.id, { ...reports.get(item.id), error: error.message.replace(/Bearer\s+\S+/g, 'Bearer [redacted]') }); });
    ws.on('close', () => schedule(item));
  }
  function schedule(item) { if (stopped || timers.has(item.id)) return; const timer = setTimeout(() => { timers.delete(item.id); connect(item); }, retryMs); timer.unref?.(); timers.set(item.id, timer); }
  return {
    upgrade, recoverRead,
    start() {
      stopped = false; members.forEach(connect);
      lastAdvertised = JSON.stringify(currentOrigins());
      clearInterval(this._advertiseTimer);
      this._advertiseTimer = setInterval(() => {
        const origins = currentOrigins(), key = JSON.stringify(origins);
        if (key === lastAdvertised) return;
        lastAdvertised = key;
        for (const peer of peers.values()) announce(peer, origins);
      }, advertiseMs);
      this._advertiseTimer.unref?.();
    },
    stop() { stopped = true; clearInterval(this._advertiseTimer); timers.forEach(clearTimeout); timers.clear(); peers.forEach(peer => peer.close()); peers.clear(); sockets.forEach(ws => ws.close()); wss?.clients.forEach(ws => ws.close()); },
    handle(method, fn) { handlers.set(method, fn); for (const [id, peer] of peers) peer.handle(method, params => fn(id, params)); },
    call(id, method, params = {}, options = {}) { const peer = peers.get(id); return peer ? peer.call(method, params, options) : Promise.reject(new Error(`集群节点离线：${id}`)); },
    async broadcast(method, params = {}, options = {}) { return Promise.allSettled(members.filter(item => item.id !== selfId).map(async item => ({ id: item.id, value: await this.call(item.id, method, params, options) }))); },
    connected: () => [...peers.keys()],
    peer: id => peers.get(id),
    status: () => members.filter(item => item.id !== selfId).map(item => ({ id: item.id, connected: peers.has(item.id), control: controls.get(item.id), ...reports.get(item.id), ...(peers.has(item.id) ? { error: '' } : {}) })),
  };
}
module.exports = { probeOrigin, createClusterNetwork };
