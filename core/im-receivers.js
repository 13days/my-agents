const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWriteFile } = require('./safe-fs');

const channels = ['feishu', 'wecom'];
const defaults = { defaultMachine: '', feishu: '', wecom: '' };
const botFile = /^panel-feishu-bot-cli_[\w-]{4,100}(-state)?\.json$/;
function channelOf(name) {
  if (botFile.test(name)) return 'feishu';
  return /^panel-(feishu|wecom)(?:-state)?\.json$/.exec(name)?.[1];
}
const newer = (a, b) => !!a && (!b || a.term > b.term || (a.term === b.term && (a.grant > b.grant || (a.grant === b.grant && a.seq > b.seq))));
const fail = (message, status = 409) => Object.assign(new Error(message), { status });

// The coordinator grants each channel separately, *after* a quorum heartbeat. A grant is
// tied to a one-use challenge issued by the receiver in that heartbeat's ACK. The two
// monotonic clocks need no common origin: the ACK precedes the coordinator's send, so
// ACK time + ttl is never later than send time + ttl, even after an RPC timeout.
function createReceivers({ dir, config, network, gateway, leaseMs, stableMs, clock, state, persist,
  isLeader, leader, promised, promiseSelf, eligible, quorum, log }) {
  const self = config.nodeId, members = config.members.filter(m => eligible(m.id));
  const capable = !!gateway.channels && eligible(self);
  const voters = new Set(config.members.filter(m => m.voter !== false).map(m => m.id));
  const majority = replies => 1 + replies.filter(r => r.status === 'fulfilled' && r.value.value === true && voters.has(r.value.id)).length >= quorum;
  const slots = Object.fromEntries(channels.map(c => [c, { receiver: '', until: 0, localUntil: 0, token: 0, serial: Promise.resolve() }]));
  const healthy = new Map();
  let challenge, legacyLeader = false, round = 0, paused = false, epoch = 0, routes = {}, coordinatorTerm = -1;
  const prefs = () => ({ ...defaults, ...state().imPrefs?.value });
  const version = c => state().imVersions?.[c];
  function setVersion(c, value) { persist({ imVersions: { ...state().imVersions, [c]: value } }); }
  const owner = c => {
    const s = slots[c];
    return !!s && s.term === state().term && clock() < s.localUntil && (s.source === self ? isLeader() : promised() && leader() === s.source);
  };
  // Only local grants are write capabilities. A route to a peer is just a hint.
  const remaining = c => owner(c) ? Math.max(0, slots[c].localUntil - clock()) : 0;
  function grants() {
    return Object.fromEntries(channels.map(c => {
      const s = slots[c], id = active(c);
      if (id === self && owner(c)) return [c, { id, token: s.token, until: s.localUntil }];
      return [c, { id, until: isLeader() ? s.confirmedUntil : undefined }];
    }));
  }
  const active = c => {
    if (owner(c)) return self;
    const s = slots[c];
    if (isLeader()) return s.confirmed && s.receiver !== self && clock() < s.confirmedUntil ? s.receiver : '';
    if (!promised() || !leader()) return '';
    return routes[c] === self ? '' : routes[c] || '';
  };
  const view = () => {
    const online = new Set([self, ...network.connected()]);
    return { ...prefs(), active: { feishu: active('feishu'), wecom: active('wecom') }, enabled: true,
      machines: members.map(({ id, label }) => ({ id, label: label || id, online: online.has(id) })) };
  };
  function validate(input) {
    if (!input || Array.isArray(input) || typeof input !== 'object' || Object.entries(input).some(([key, id]) =>
      !Object.hasOwn(defaults, key) || typeof id !== 'string' || (id && !eligible(id)))) throw fail('请选择有效的完整集群面板，或留空自动选择', 400);
  }
  function acceptPrefs(record) {
    if (record && record.term <= state().term && newer(record, state().imPrefs)) persist({ imPrefs: record });
  }
  network.handle('cluster.imPreferences', (from, record) => {
    if (from !== leader() || !promised() || record.term !== state().term) return false;
    acceptPrefs(record);
    return !newer(state().imPrefs, record);
  });
  async function update(input) {
    validate(input);
    if (!isLeader() || paused) throw fail('当前没有有效集群主节点租约');
    const record = { term: state().term, grant: 0, seq: (state().imPrefs?.seq || 0) + 1, value: { ...prefs(), ...input } };
    acceptPrefs(record);
    const replies = await network.broadcast('cluster.imPreferences', record, { timeout: 3000 });
    if (!isLeader() || state().term !== record.term || !majority(replies)) throw fail('接收偏好尚未获多数派确认，请检查集群版本和连接后重试');
    return view();
  }
  network.handle('cluster.imReceivers', (_, { patch, term }) => {
    if (!isLeader() || (term !== undefined && term !== state().term)) throw fail('集群主节点已切换');
    return patch === undefined ? view() : update(patch);
  });
  async function settings(patch) {
    if (patch !== undefined) validate(patch);
    if (isLeader()) return patch === undefined ? view() : update(patch);
    if (leader() && promised() && leader() !== self) {
      try { return await network.call(leader(), 'cluster.imReceivers', { patch, term: state().term }, { timeout: 5000 }); }
      catch (error) { if (patch !== undefined) throw fail(error.message); }
    }
    if (patch !== undefined) throw fail('当前没有有效集群主节点租约');
    return { ...view(), active: { feishu: owner('feishu') ? self : '', wecom: owner('wecom') ? self : '' } };
  }

  // Only the receiver writes its own channel's JSON. Checkpoints include deletions of
  // extra bots. (term, assignment, sequence) fences delayed replies and stale snapshots.
  function read(c) {
    const files = {};
    for (const name of fs.readdirSync(dir).filter(name => channelOf(name) === c).sort()) files[name] = fs.readFileSync(path.join(dir, name), 'utf8');
    return files;
  }
  const checkpoint = c => ({ files: read(c), version: version(c) });
  const serial = (c, fn) => {
    const s = slots[c], job = s.serial.then(fn);
    s.serial = job.catch(error => log.warn?.(`IM ${c}：${error.message}`));
    return job;
  };
  function install(c, data) {
    if (!data || newer(version(c), data.version) || slots[c].localUntil) return false;
    const old = read(c), files = data.files;
    for (const [name, text] of Object.entries(files)) {
      if (channelOf(name) !== c || typeof text !== 'string') throw fail('IM 检查点文件无效');
      JSON.parse(text);
    }
    let changed = false;
    for (const [name, text] of Object.entries(files)) if (old[name] !== text) {
      atomicWriteFile(path.join(dir, name), text); changed = true;
    }
    for (const name of Object.keys(old)) if (!Object.hasOwn(files, name)) {
      fs.rmSync(path.join(dir, name), { force: true }); changed = true;
    }
    if (newer(data.version, version(c))) setVersion(c, data.version);
    if (changed && capable) serial(c, () => gateway.channels[c].reload());
    return true;
  }
  function applySnapshot(files, versions) {
    for (const c of channels) {
      const subset = Object.fromEntries(Object.entries(files).filter(([name]) => channelOf(name) === c));
      // An old coordinator does not stamp its own writes. Once it has won a new
      // term, its authenticated full snapshot supersedes our previous-term copies.
      const v = legacyLeader ? { term: state().term, grant: 0, seq: state().snapshotIndex + 1 } : versions?.[c];
      install(c, { files: subset, version: v });
    }
  }
  network.handle('cluster.imRead', (from, { channel: c, term }) => {
    if (!channels.includes(c) || from !== leader() || !promised() || term !== state().term) throw fail('无权读取 IM 检查点');
    return checkpoint(c);
  });
  function acceptWrite(from, c, data) {
    const s = slots[c], v = data?.version;
    if (!channels.includes(c) || !isLeader() || from !== s.receiver || clock() >= s.until || v?.term !== state().term || v.grant !== s.grant) return false;
    if (newer(v, version(c))) install(c, data);
    return !newer(v, version(c));
  }
  // Shared management operations wait for durable copies on a voting majority.
  // Message checkpoints remain asynchronous and are retried via heartbeat versions.
  network.handle('cluster.imCopy', (from, { term, channel: c, data }) => {
    if (from !== leader() || !promised() || term !== state().term || !channels.includes(c) || data.version?.term !== term) return false;
    if (newer(data.version, version(c))) install(c, data);
    return !newer(data.version, version(c));
  });
  async function replicate(c, data) {
    const term = state().term;
    const replies = await network.broadcast('cluster.imCopy', { term, channel: c, data }, { timeout: 5000 });
    return isLeader() && state().term === term && majority(replies);
  }
  network.handle('cluster.imWrite', (from, { channel, data, confirm }) => {
    if (!acceptWrite(from, channel, data)) return false;
    return confirm ? replicate(channel, data) : true;
  });
  function changed(c) {
    if (!owner(c)) return;
    const s = slots[c];
    setVersion(c, { term: s.term, grant: s.token, seq: ++s.seq });
    if (s.source === self || s.queued) return;
    s.queued = true;
    queueMicrotask(async () => {
      try {
        while (owner(c) && s.source !== self) {
          const seq = s.seq;
          await flush(c, false);
          if (seq === s.seq) break;
        }
      } catch {} // The next heartbeat pulls missed writes.
      finally { s.queued = false; }
    });
  }
  async function flush(c, confirm = true) {
    const s = slots[c];
    if (!owner(c)) throw fail('IM 接收租约已失效');
    const data = checkpoint(c);
    if (data.version?.term !== s.term || data.version.grant !== s.token) return;
    const ok = isLeader() ? await replicate(c, data) : await network.call(s.source, 'cluster.imWrite', { channel: c, data, confirm }, { timeout: 10000 });
    if (!ok || !owner(c) || s.term !== data.version.term || s.token !== data.version.grant) throw fail('IM 检查点回传未确认');
  }
  function fence(c) {
    const s = slots[c];
    clearTimeout(s.timer); s.localUntil = 0;
    if (capable) return serial(c, () => gateway.channels[c].stop());
  }
  function arm(c, source, grant, deadline) {
    const s = slots[c];
    if (s.token !== grant || s.term !== state().term) {
      const v = version(c);
      s.seq = v?.term === state().term && v.grant === grant ? v.seq : 0;
    }
    Object.assign(s, { source, token: grant, term: state().term, localUntil: deadline });
    clearTimeout(s.timer);
    const expire = () => {
      if (!owner(c)) return void fence(c);
      s.timer = setTimeout(expire, Math.max(1, s.localUntil - clock())); s.timer.unref?.();
    };
    expire();
    if (!s.starting && owner(c)) {
      s.starting = Promise.resolve().then(() => { if (owner(c)) return gateway.channels[c].start(); })
        .catch(error => log.warn?.(`IM ${c} 启动失败：${error.message}`)).finally(() => { s.starting = null; });
    }
  }
  async function revoke(c, grant) {
    const s = slots[c];
    if (s.revoking || (s.localUntil && (s.token !== grant || s.starting))) return { busy: true };
    // In the forked coordinator the parent checks busy and closes admission in
    // the same turn. Do not admit a racing grant during that round trip.
    const term = state().term;
    s.revoking = true;
    try {
      if (s.localUntil && await gateway.channels[c].busy?.()) return { busy: true };
      if (term !== state().term || (s.localUntil && s.token !== grant)) return { busy: true };
      if (s.localUntil) await fence(c);
      await s.serial;
      if (term !== state().term || s.localUntil) return { busy: true };
      if (challenge) { challenge.used.add(c); challenge.revoked.add(c); }
      return { stopped: true, data: checkpoint(c) };
    } finally { s.revoking = false; }
  }
  // A successful revocation invalidates any outstanding challenge, including a
  // delayed grant sent before a planned leadership transfer. Busy receivers may renew.
  network.handle('cluster.imRevoke', async (from, { channel: c, term, grant }) => {
    if (!capable || !channels.includes(c) || !promised() || from !== leader() || term !== state().term) throw fail('无效的 IM 租约撤销');
    return revoke(c, grant);
  });
  network.handle('cluster.imLease', async (from, req) => {
    const { channel: c, term, grant, nonce, ttl } = req;
    const valid = () => capable && channels.includes(c) && !slots[c].revoking && promised() && from === leader() && term === state().term && challenge?.nonce === nonce;
    if (!valid() || challenge.used.has(c)) throw fail('无效或过期的 IM 租约');
    challenge.used.add(c);
    if (!(ttl > 0 && ttl <= leaseMs)) throw fail('无效的 IM 租约时长');
    const deadline = challenge.at + ttl, s = slots[c];
    if (!owner(c) || s.token !== grant) {
      if (s.localUntil) await fence(c);
      if (!valid() || clock() >= deadline) return {};
      if (!req.data) return { needState: true };
      if (!install(c, req.data)) return { newer: true };
      await s.serial;
    }
    if (!valid() || clock() >= deadline || challenge.revoked.has(c)) return {};
    arm(c, from, grant, deadline);
    return { accepted: true };
  });
  function ack(message) {
    challenge = { nonce: crypto.randomUUID(), at: clock(), used: new Set(), revoked: new Set() };
    legacyLeader = !message;
    routes = message?.active || {};
    acceptPrefs(message?.prefs);
    return { capable, nonce: challenge.nonce, prefs: state().imPrefs, versions: state().imVersions };
  }
  function message() { return { active: { feishu: active('feishu'), wecom: active('wecom') }, prefs: state().imPrefs }; }
  async function release(c, peer) {
    const s = slots[c], id = s.receiver;
    if (!id) return true;
    const term = state().term, grant = s.grant;
    const result = id === self ? await revoke(c, grant) : peer && await network.call(id, 'cluster.imRevoke',
      { channel: c, term, grant }, { timeout: leaseMs / 3 }).catch(() => null);
    if (s.receiver !== id || s.grant !== grant || !isLeader() || term !== state().term) return false;
    if (result?.busy) return 'busy';
    if (!result?.stopped && clock() < s.until) return false;
    if (id !== self && result?.data) install(c, result.data);
    Object.assign(s, { receiver: '', until: 0, confirmed: false });
    return true;
  }
  async function assign(c, peers, deadline, generation) {
    const s = slots[c], term = state().term;
    const valid = () => !paused && isLeader() && epoch === generation && term === state().term && clock() < deadline;
    // Recover the newest checkpoint before issuing another assignment, including
    // after a coordinator crash between a receiver write and snapshot propagation.
    for (const [id, peer] of peers) if (newer(peer?.versions?.[c], version(c))) {
      const data = await network.call(id, 'cluster.imRead', { channel: c, term }, { timeout: leaseMs / 3 });
      if (!valid()) return;
      if (!newer(data.version, version(c))) continue;
      // A partitioned receiver may return with a last, unsent checkpoint. Never
      // reload over a live turn; a later local write supersedes that old epoch.
      if (s.localUntil && await release(c, null) !== true) continue;
      if (!valid()) return;
      install(c, data);
    }
    if (!valid()) return;
    const p = prefs(), target = p[c] || p.defaultMachine;
    // A broken delegation path can still answer ordinary heartbeats. After a
    // whole unconfirmed lease, stop extending the reservation and fall back.
    if (s.receiver && s.receiver !== self && clock() >= s.retryUntil) s.cooldown = clock() + Math.max(1, stableMs);
    const ready = target && healthy.has(target) && clock() - healthy.get(target) >= stableMs && !(clock() < s.cooldown);
    let next = ready ? target : self;
    if (s.receiver && s.receiver !== next) {
      const old = s.receiver;
      const released = await release(c, peers.get(old));
      if (released !== true) {
        if (released !== 'busy' || !valid() || s.receiver !== old || (old !== self && !peers.has(old))) return;
        next = old; // Busy: continue to renew until the current turn has drained.
      }
    }
    if (!valid()) return;
    if (!s.receiver) Object.assign(s, { receiver: next, grant: ++round, confirmed: false, retryUntil: clock() + leaseMs });
    if (next === self) {
      await s.serial;
      if (!valid()) return;
      s.until = s.confirmedUntil = deadline; s.confirmed = true;
      arm(c, self, s.grant, deadline);
      return;
    }
    const peer = peers.get(next);
    if (!peer?.capable) return;
    const ttl = Math.floor((deadline - clock()) * 0.8);
    if (ttl <= 0) return;
    promiseSelf();
    // Reserve even unacknowledged sends: a lost reply does not mean the grant failed.
    const until = clock() + ttl;
    s.until = Math.max(s.until, until);
    const result = await network.call(next, 'cluster.imLease', { term, channel: c, grant: s.grant, ttl,
      nonce: peer.nonce, data: s.confirmed ? undefined : checkpoint(c) }, { timeout: leaseMs / 3 });
    if (valid()) {
      s.confirmed = !!result?.accepted;
      if (s.confirmed) { s.confirmedUntil = until; s.retryUntil = clock() + leaseMs; }
    }
  }
  let lastPeers = new Map();
  function renew(acks, deadline) {
    if (paused || !capable) return;
    if (coordinatorTerm !== state().term) { coordinatorTerm = state().term; healthy.clear(); }
    const peers = new Map();
    for (const [id, im] of acks) {
      acceptPrefs(im?.prefs);
      if (im?.capable && eligible(id)) peers.set(id, im);
    }
    lastPeers = peers;
    for (const id of healthy.keys()) if (!peers.has(id)) healthy.delete(id);
    for (const id of peers.keys()) if (!healthy.has(id)) healthy.set(id, clock());
    for (const c of channels) {
      const s = slots[c];
      if (s.job) continue;
      s.job = assign(c, acks, deadline, epoch).catch(error => log.warn?.(`IM ${c} 分配失败：${error.message}`)).finally(() => { s.job = null; });
    }
  }
  async function stop() {
    epoch++; challenge = null; routes = {}; healthy.clear(); paused = false;
    for (const c of channels) Object.assign(slots[c], { receiver: '', confirmed: false, until: 0 });
    await Promise.all(channels.map(fence));
  }
  async function drain() {
    paused = true;
    try {
      await Promise.all(channels.map(c => slots[c].job));
      for (const c of channels) {
        const s = slots[c];
        if (await release(c, lastPeers.get(s.receiver)) !== true) throw fail('IM 仍在处理消息，请稍后重试');
      }
    } catch (error) { paused = false; throw error; }
  }
  return { ack, message, renew, stop, drain, settings, active, owner, grants, remaining, changed, flush, applySnapshot };
}
module.exports = { createReceivers, channelOf, defaults };
