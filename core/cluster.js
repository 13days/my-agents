const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { createReceivers, channelOf, defaults } = require('./im-receivers');
const { performance } = require('perf_hooks');
const { atomicWriteFile, atomicWriteJson } = require('./safe-fs');

function load(file, fallback) {
  // Unreadable promises must not become an empty vote on a process restart.
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
function atomic(file, value) { atomicWriteJson(file, value, { spaces: 2, trailingNewline: true, mode: 0o600, dirMode: 0o700 }); }
function createCluster({ dir, config, network, gateway = { start: async () => {}, stop: async () => {} }, canTransfer = () => true, ownedSessions = () => [], now = Date.now, monotonicNow = () => performance.now(), random = Math.random, heartbeatMs = 1000, electionMinMs = 6000, leaseMs = 12000, receiverStableMs = leaseMs, log = console, persistSelfLease = false }) {
  const stateFile = path.join(dir, 'panel-cluster-state.json');
  const members = config.members || [], self = members.find(item => item.id === config.nodeId);
  if (!self) throw new Error('本机不在集群成员列表中');
  const voters = members.filter(item => item.voter !== false), quorum = Math.floor(voters.length / 2) + 1;
  const eligible = id => voters.some(item => item.id === id && !item.witness);
  let saved = load(stateFile, { term: 0, votedFor: '', snapshotIndex: 0 });
  // A heartbeat ACK is a promise to one leader, independent of role/term changes. Persist
  // only changes of holder; after restart conservatively wait a full lease on the new clock.
  let promisedUntil = saved.promisedLeader ? monotonicNow() + Math.max(leaseMs, saved.promisedMs || 0) : 0;
  let role = self.witness ? 'witness' : 'follower', leaderId = '', leaseUntil = 0, timer = null, heartbeat = null, leaseTimer = null, stopped = true, campaigning = false;
  let lastLeaderAt = monotonicNow(), preferred = config.preferred || '', snapshotChecksum = '', heartbeatBusy = false;
  const peerReports = new Map();
  // Cluster-wide session ownership: which panel holds the live run of each session. Followers
  // report their sessions in heartbeat replies; the leader merges them and broadcasts the table
  // in the next heartbeat, so every entry point (IM, web, agents, schedules) asks the same table.
  const ownedReports = new Map(); let owners = {};
  const ownedNow = () => { try { return [...new Set(ownedSessions())].filter(id => typeof id === 'string' && id).slice(0, 500); } catch { return []; } };
  const mergeOwners = () => {
    const table = {}, fresh = now() - leaseMs * 3;
    for (const [id, report] of ownedReports) { if (report.at < fresh) { ownedReports.delete(id); continue; } for (const sid of report.sessions) table[sid] = id; }
    for (const sid of ownedNow()) table[sid] = config.nodeId;
    return table;
  };
  // Last election and step-down, kept for diagnosing why a node did or did not become leader.
  let lastCampaign = null, lastStepDown = null;
  // Recent heartbeat rounds and the worst event-loop stall: a blocked loop silently lets the lease lapse.
  const rounds = [];
  let loopDelay = null; try { loopDelay = require('perf_hooks').monitorEventLoopDelay({ resolution: 50 }); loopDelay.enable(); } catch {}
  const stepDown = reason => { lastStepDown = { reason, term: saved.term, at: now(), rounds: rounds.slice(-8), maxLoopStallMs: loopDelay ? Math.round(loopDelay.max / 1e6) : null }; loopDelay?.reset(); };
  const outcome = results => Object.fromEntries(results.map((r, i) => r.status === 'fulfilled' ? [r.value.id, { term: r.value.value?.term, granted: !!r.value.value?.granted, reason: r.value.value?.reason || '' }] : ['#' + i, { error: String(r.reason?.message || r.reason).slice(0, 120) }]));
  const gatewayPhase = () => gateway.status?.().phase || (gateway.active ? 'connected' : 'disabled');
  const baseNames = ['panel-feishu.json', 'panel-feishu-state.json', 'panel-wecom.json', 'panel-wecom-state.json', 'panel-workspaces.json', 'panel-conversations.json', 'panel-session-pins.json', 'panel-session-favorites.json', 'panel-session-tags.json', 'panel-session-merges.json', 'panel-external-agents.json', 'policy-hooks.json'];
  // Additional Feishu bots replicate with the primary one so a new leader brings all of them up.
  const botName = /^panel-feishu-bot-cli_[\w-]{4,100}(-state)?\.json$/;
  const syncable = name => baseNames.includes(name) || botName.test(name);
  const syncNames = () => [...baseNames, ...fs.readdirSync(dir).filter(name => botName.test(name))];
  let snapshotCache = null;
  const localSnapshot = () => {
    const names = syncNames();
    const sigParts = [];
    for (const name of names) {
      const st = fs.statSync(path.join(dir, name), { throwIfNoEntry: false });
      if (st) sigParts.push(`${name}:${st.ino}:${st.size}:${st.mtimeMs}`);
    }
    const sig = sigParts.join('|');
    if (snapshotCache && snapshotCache.snapshot.imVersions === saved.imVersions && snapshotCache.sig === sig && snapshotCache.term === saved.term) return snapshotCache.snapshot;
    const files = Object.fromEntries(names.flatMap(name => {
      try { return [[name, fs.readFileSync(path.join(dir, name), 'utf8')]]; }
      catch (error) { if (error.code !== 'ENOENT') throw error; return []; }
    }));
    const checksum = crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');
    if (checksum !== snapshotChecksum || snapshotCache?.snapshot.imVersions !== saved.imVersions) { persist({ snapshotIndex: saved.snapshotIndex + 1 }); snapshotChecksum = checksum; }
    const snapshot = { term: saved.term, index: saved.snapshotIndex, checksum, files, imVersions: saved.imVersions };
    snapshotCache = { sig, term: saved.term, snapshot };
    return snapshot;
  };
  const applySnapshot = async snapshot => {
    if (!snapshot || snapshot.term < saved.term || snapshot.index <= saved.snapshotIndex) return false;
    if (crypto.createHash('sha256').update(JSON.stringify(snapshot.files || {})).digest('hex') !== snapshot.checksum) throw new Error('集群快照校验失败');
    for (const [name, content] of Object.entries(snapshot.files || {})) { if (!syncable(name) || typeof content !== 'string') throw new Error('集群快照文件无效'); JSON.parse(content); }
    receivers.applySnapshot(snapshot.files || {}, snapshot.imVersions);
    for (const [name, content] of Object.entries(snapshot.files || {})) if (!channelOf(name)) atomicWriteFile(path.join(dir, name), content, { mode: 0o600, dirMode: 0o700 });
    snapshotCache = null;
    persist({ snapshotIndex: snapshot.index }); snapshotChecksum = snapshot.checksum; if (!gateway.channels) await gateway.reload?.(); return true;
  };
  // One snapshot transfer per follower at a time, with a timeout sized to the payload. On a slow link
  // (e.g. a laptop on VPN) a fixed 3s timeout re-sent the full snapshot every heartbeat, stacking
  // megabytes on the socket until keepalives starved and the connection dropped.
  // Followers that support codec 2 receive only files changed since their last applied snapshot, gzip-compressed.
  // Full snapshots still go to older members, which would otherwise treat a partial file set as deletions.
  const snapshotPushes = new Map(), followerManifests = new Map();
  const hashOf = text => crypto.createHash('sha256').update(text).digest('hex');
  const encodeSnapshot = (id, snapshot) => {
    const manifest = Object.fromEntries(Object.entries(snapshot.files || {}).map(([name, text]) => [name, hashOf(text)]));
    const known = followerManifests.get(id) || {};
    const changed = Object.fromEntries(Object.entries(snapshot.files || {}).filter(([name]) => known[name] !== manifest[name]));
    const data = zlib.gzipSync(Buffer.from(JSON.stringify(changed))).toString('base64');
    return { payload: { term: snapshot.term, index: snapshot.index, checksum: snapshot.checksum, codec: 'gzip-delta', manifest, data, imVersions: snapshot.imVersions }, manifest };
  };
  const pushSnapshot = (id, snapshot, delta = false) => {
    if (snapshotPushes.has(id)) return;
    const encoded = delta ? encodeSnapshot(id, snapshot) : null;
    const body = encoded ? encoded.payload : snapshot;
    const bytes = encoded ? body.data.length : Buffer.byteLength(JSON.stringify(snapshot.files || {}));
    const timeout = Math.min(120000, 5000 + Math.ceil(bytes / (64 * 1024)) * 1000);
    const job = network.call(id, 'cluster.snapshot', body, { timeout })
      .then(reply => { if (!encoded) return; if (reply?.applied || reply?.snapshotIndex >= snapshot.index) followerManifests.set(id, encoded.manifest); else if (reply?.needFull) followerManifests.delete(id); })
      .catch(() => { followerManifests.delete(id); })
      .finally(() => snapshotPushes.delete(id));
    snapshotPushes.set(id, job);
  };
  // Rebuild a full snapshot from a delta using this member's current files; any mismatch asks the leader for everything.
  const decodeSnapshot = snapshot => {
    if (snapshot?.codec !== 'gzip-delta') return snapshot;
    if (!snapshot.manifest || typeof snapshot.manifest !== 'object' || typeof snapshot.data !== 'string') throw Object.assign(new Error('集群快照格式无效'), { needFull: true });
    const changed = JSON.parse(zlib.gunzipSync(Buffer.from(snapshot.data, 'base64')).toString('utf8'));
    const files = {};
    for (const [name, hash] of Object.entries(snapshot.manifest)) {
      if (!syncable(name)) throw Object.assign(new Error('集群快照文件无效'), { needFull: true });
      let text = changed[name];
      if (typeof text !== 'string') { try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { text = null; } }
      if (typeof text !== 'string' || hashOf(text) !== hash) throw Object.assign(new Error('本地快照文件与主节点不一致'), { needFull: true });
      files[name] = text;
    }
    return { term: snapshot.term, index: snapshot.index, checksum: snapshot.checksum, files, imVersions: snapshot.imVersions };
  };
  // Do not expose an unpersisted vote/ACK if a write fails.
  function persist(patch) {
    const next = { ...saved, ...patch };
    atomic(stateFile, next);
    saved = next;
  }
  const promised = () => monotonicNow() < promisedUntil;
  function acknowledge(id, duration) {
    const ms = Math.max(leaseMs, Number.isFinite(duration) ? duration : 0, promised() ? saved.promisedMs : 0);
    if (saved.promisedLeader !== id || saved.promisedMs !== ms) persist({ promisedLeader: id, promisedMs: ms });
    promisedUntil = monotonicNow() + ms;
  }
  const gatewayStop = async () => { if (role === 'leader') role = 'fenced'; leaseUntil = 0; clearTimeout(leaseTimer); await receivers.stop(); if (!gateway.channels) await gateway.stop(); };
  const runCampaign = opts => { campaign(opts).catch(error => { campaigning = false; resetElection(); log.warn?.('集群选主异常：' + error.message); }); };
  const resetElection = () => {
    clearTimeout(timer);
    if (stopped || !eligible(config.nodeId) || role === 'leader') return;
    const delay = Math.max(electionMinMs, promisedUntil - monotonicNow()) + Math.floor(random() * electionMinMs);
    timer = setTimeout(() => runCampaign(), delay); timer.unref?.();
  };
  const validLeader = () => !stopped && role === 'leader' && monotonicNow() < leaseUntil;
  const receivers = createReceivers({ dir, config, network, gateway, leaseMs, stableMs: receiverStableMs, clock: monotonicNow,
    state: () => saved, persist, isLeader: validLeader, leader: () => leaderId, promised, eligible, quorum, log,
    // Our implicit vote must survive restart while a delegated grant could still be live.
    promiseSelf: () => acknowledge(config.nodeId, leaseMs) });
  const watchLease = () => {
    clearTimeout(leaseTimer);
    const term = saved.term;
    leaseTimer = setTimeout(async () => {
      if (stopped || role !== 'leader' || term !== saved.term) return;
      if (monotonicNow() < leaseUntil) return watchLease();
      stepDown('lease_expired_without_quorum_acks');
      try { await gatewayStop(); } catch (error) { log.warn?.('网关租约失效：' + error.message); }
      if (saved.term === term && role === 'fenced') { role = 'follower'; leaderId = ''; resetElection(); }
    }, Math.max(1, leaseUntil - monotonicNow()));
    leaseTimer.unref?.();
  };
  const observeTerm = async term => {
    if (!(term > saved.term)) return false;
    persist({ term, votedFor: '' });
    // The parent must never see the previous leader paired with a new term
    // while the old gateways are still stopping.
    leaderId = '';
    await gatewayStop();
    if (saved.term === term && !stopped) { role = self.witness ? 'witness' : 'follower'; leaderId = ''; resetElection(); }
    return true;
  };
  async function heartbeatRound() {
    if (stopped || role !== 'leader' || heartbeatBusy) return;
    heartbeatBusy = true;
    const roundTerm = saved.term, startedAt = monotonicNow();
    try {
    const snapshot = localSnapshot();
    owners = mergeOwners();
    const message = { term: saved.term, leaderId: config.nodeId, leaseMs, snapshotIndex: saved.snapshotIndex, gateway: gatewayPhase(), owners, im: receivers.message() };
    const results = await network.broadcast('cluster.heartbeat', message, { timeout: Math.min(Math.floor(leaseMs / 3), 2000) });
    const higher = Math.max(saved.term, ...results.filter(r => r.status === 'fulfilled').map(r => Number(r.value.value?.term) || 0));
    if (await observeTerm(higher) || stopped || role !== 'leader' || saved.term !== roundTerm) return;
    const imAcks = new Map();
    let acks = 1;
    rounds.push({ at: now(), ms: Math.round(monotonicNow() - startedAt), results: results.map(r => r.status === 'fulfilled' ? `${r.value.id}:${r.value.value?.accepted === false ? 'rejected@' + r.value.value?.term : 'ok'}` : 'error:' + String(r.reason?.message || r.reason).slice(0, 60)) }); if (rounds.length > 12) rounds.shift();
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      const { id, value } = result.value;
      if (value?.term !== saved.term || value.accepted === false || !voters.some(v => v.id === id)) continue;
      acks++; imAcks.set(id, value.im);
      peerReports.set(id, { gateway: value.gateway, at: now() });
      if (Array.isArray(value.owned)) ownedReports.set(id, { sessions: value.owned, at: now() });
      if ((value.snapshotIndex || 0) < snapshot.index) pushSnapshot(id, snapshot, value.snapshotCodec === 2);
    }
    if (acks >= quorum) {
      // A replacement coordinator must not re-use the old process's implicit
      // vote while an authorization issued to the panel can still be live.
      if (persistSelfLease) acknowledge(config.nodeId, leaseMs);
      leaseUntil = startedAt + leaseMs;
      if (monotonicNow() >= leaseUntil) { stepDown('heartbeat_slower_than_lease'); await gatewayStop(); role = 'follower'; resetElection(); return; }
      role = 'leader'; watchLease();
      if (gateway.channels) receivers.renew(imAcks, leaseUntil);
      else Promise.resolve().then(() => { if (validLeader()) return gateway.start(); }).catch(e => log.warn?.('飞书 Leader 启动失败：' + e.message));
    } else if (monotonicNow() >= leaseUntil) { stepDown(`acks ${acks}/${quorum}: ` + JSON.stringify(outcome(results.map(r => r.status === 'fulfilled' ? { ...r, value: { id: r.value.id, value: { ...r.value.value, granted: r.value.value?.accepted !== false } } } : r)))); await gatewayStop(); role = 'follower'; leaderId = ''; resetElection(); }
    } finally { heartbeatBusy = false; }
  }
  async function campaign({ handover = false } = {}) {
    if (stopped || !eligible(config.nodeId) || campaigning || role === 'leader' || role === 'fenced') return;
    if (promised()) { resetElection(); return; }
    clearTimeout(timer);
    const startingTerm = saved.term;
    campaigning = true;
    if (!handover) {
    // A stale rejoining member must not keep increasing everyone else's term.
    const preliminary = await network.broadcast('cluster.preVote', { candidateId: config.nodeId, snapshotIndex: saved.snapshotIndex }, { timeout: 1000 });
    const peerTerm = Math.max(saved.term, ...preliminary.filter(item => item.status === 'fulfilled').map(item => Number(item.value.value?.term) || 0));
    // The implicit self vote must still be free after awaiting the pre-votes.
    if (!stopped && !promised() && saved.term === startingTerm && peerTerm > startingTerm) await observeTerm(peerTerm);
    if (stopped || saved.term !== startingTerm || promised()) { campaigning = false; resetElection(); return; }
    if (1 + preliminary.filter(item => item.status === 'fulfilled' && item.value.value?.granted && voters.some(v => v.id === item.value.id)).length < quorum) { campaigning = false; resetElection(); return; }
    }
    persist({ term: saved.term + 1, votedFor: config.nodeId });
    role = 'candidate'; leaderId = '';
    const electionTerm = saved.term;
    const results = await network.broadcast('cluster.requestVote', { term: saved.term, candidateId: config.nodeId, snapshotIndex: saved.snapshotIndex }, { timeout: 1000 });
    const higher = Math.max(saved.term, ...results.filter(r => r.status === 'fulfilled').map(r => Number(r.value.value?.term) || 0));
    lastCampaign = { term: electionTerm, handover, at: now(), votes: outcome(results) };
    if (await observeTerm(higher) || stopped || role !== 'candidate' || saved.term !== electionTerm) { lastCampaign.result = 'superseded'; campaigning = false; return; }
    let votes = 1;
    for (const result of results) if (result.status === 'fulfilled' && result.value.value?.term === electionTerm && result.value.value?.granted && voters.some(v => v.id === result.value.id)) votes++;
    lastCampaign.result = votes >= quorum ? 'won' : `lost ${votes}/${quorum}`;
    if (votes >= quorum) { role = 'leader'; leaderId = config.nodeId; leaseUntil = 0; clearInterval(heartbeat); heartbeat = setInterval(() => heartbeatRound().catch(error => log.warn?.('集群心跳异常：' + error.message)), heartbeatMs); heartbeat.unref?.(); await heartbeatRound(); }
    else { role = 'follower'; resetElection(); }
    campaigning = false;
  }
  const canVote = (from, request) => !stopped && self.voter !== false && from === request.candidateId && eligible(from) && !validLeader() && !promised();
  network.handle('cluster.preVote', (from, request) => ({ term: saved.term, granted: canVote(from, request) && request.snapshotIndex >= saved.snapshotIndex }));
  network.handle('cluster.requestVote', async (from, request) => {
    // Reject before observing the term: a candidate cannot erase an ACK by raising its term.
    if (!canVote(from, request) || request.term < saved.term) return { term: saved.term, granted: false };
    await observeTerm(request.term);
    if (request.term !== saved.term || !canVote(from, request)) return { term: saved.term, granted: false };
    if (request.snapshotIndex < saved.snapshotIndex) return { term: saved.term, granted: false, reason: 'snapshot_behind' };
    const granted = !saved.votedFor || saved.votedFor === request.candidateId;
    if (granted) { persist({ votedFor: request.candidateId }); resetElection(); }
    return { term: saved.term, granted };
  });
  network.handle('cluster.heartbeat', async (from, request) => {
    const conflict = () => stopped || validLeader() || (promised() && saved.promisedLeader !== from);
    if (from !== request.leaderId || !eligible(from) || request.term < saved.term || conflict()) return { term: saved.term, accepted: false };
    if (request.term > saved.term) await observeTerm(request.term);
    if (request.term !== saved.term || conflict()) return { term: saved.term, accepted: false };
    acknowledge(from, request.leaseMs);
    peerReports.set(request.leaderId, { gateway: request.gateway, at: now() });
    leaderId = request.leaderId; role = self.witness ? 'witness' : 'follower'; lastLeaderAt = monotonicNow(); resetElection();
    if (request.owners && typeof request.owners === 'object') owners = request.owners;
    return { term: saved.term, accepted: true, snapshotIndex: saved.snapshotIndex, gateway: gatewayPhase(), snapshotCodec: 2, owned: ownedNow(), im: receivers.ack(request.im) };
  });
  network.handle('cluster.snapshot', async (from, snapshot) => {
    if (stopped || !promised() || from !== saved.promisedLeader || from !== leaderId || role === 'leader' || snapshot.term !== saved.term) return { term: saved.term, applied: false, snapshotIndex: saved.snapshotIndex };
    if (snapshot.index <= saved.snapshotIndex) return { term: saved.term, applied: false, snapshotIndex: saved.snapshotIndex };
    let full;
    try { full = decodeSnapshot(snapshot); } catch (error) { if (error.needFull) return { term: saved.term, applied: false, needFull: true, snapshotIndex: saved.snapshotIndex }; throw error; }
    return { term: saved.term, applied: await applySnapshot(full), snapshotIndex: saved.snapshotIndex };
  });
  // Only the authenticated leader we acknowledged can release its promise, once, for the
  // next term. Advance the term to reject delayed heartbeats from before gatewayStop().
  function release(from, request) {
    if (stopped || !promised() || from !== leaderId || from !== saved.promisedLeader || request.term !== saved.term + 1 || !eligible(request.target)) return false;
    persist({ term: request.term, votedFor: '', promisedLeader: '', promisedMs: 0 });
    promisedUntil = 0; leaderId = '';
    resetElection();
    return true;
  }
  network.handle('cluster.release', (from, request) => ({ accepted: release(from, request) }));
  network.handle('cluster.transfer', (from, request) => {
    if (request.target !== config.nodeId || campaigning || (request.snapshotIndex || 0) > saved.snapshotIndex || !release(from, request)) return { accepted: false };
    clearTimeout(timer);
    timer = setTimeout(() => runCampaign({ handover: true }), 0);
    return { accepted: true };
  });
  network.handle('cluster.move', (_, request) => {
    if (!validLeader() || (request.term !== undefined && request.term !== saved.term)) throw new Error('当前节点没有有效主节点租约');
    return transfer(request.target);
  });
  async function transfer(target) {
    if (!validLeader()) {
      if (leaderId && leaderId !== config.nodeId && promised() && monotonicNow() - lastLeaderAt < leaseMs) {
        return network.call(leaderId, 'cluster.move', { target, term: saved.term }, { timeout: 5000 });
      }
      throw Object.assign(new Error('当前没有已确认的主节点，请先恢复集群通信'), { status: 409 });
    }
    const term = saved.term;
    if (!await canTransfer()) throw Object.assign(new Error('存在运行中的任务，请等待任务完成后移交 IM 主节点'), { status: 409 });
    if (!validLeader() || term !== saved.term) throw new Error('主节点已切换，请重试');
    if (!eligible(target)) throw new Error('目标节点不存在或不能承载网关');
    if (target === config.nodeId) return status();
    // Leadership transfer (Raft TimeoutNow): stop the gateway first so its last state is final, push
    // that state to the target, then let the target campaign immediately. Followers that recently
    // heard from us would refuse a pre-vote, and a target one snapshot behind would lose every
    // vote, so without this the next leader was whoever won a later election, often us again.
    if (gateway.channels) await receivers.drain();
    if (!validLeader() || term !== saved.term) throw new Error('主节点已切换，请重试');
    preferred = target; await gatewayStop();
    if (saved.promisedLeader === config.nodeId) { persist({ promisedLeader: '', promisedMs: 0 }); promisedUntil = 0; }
    if (stopped || saved.term !== term || role !== 'fenced') throw new Error('主节点已切换，请重试');
    role = 'follower'; leaderId = ''; clearTimeout(timer);
    try {
      const snapshot = localSnapshot();
      const synced = await network.call(target, 'cluster.snapshot', snapshot, { timeout: 15000 });
      if (stopped || saved.term !== term || (synced?.snapshotIndex || 0) < snapshot.index) throw new Error('目标节点未能同步最新状态');
      const handoff = { target, term: term + 1, snapshotIndex: snapshot.index };
      // Larger quorums also need votes from other followers. Let the releases reach them
      // before the target solicits votes over a potentially faster link.
      const others = voters.filter(voter => voter.id !== target && voter.id !== config.nodeId);
      const releases = Promise.allSettled(others.map(voter => network.call(voter.id, 'cluster.release', handoff, { timeout: 1000 })));
      if (quorum > 2) await releases;
      if (stopped || saved.term !== term) throw new Error('主节点已切换，请重试');
      const result = await network.call(target, 'cluster.transfer', handoff, { timeout: 3000 });
      if (!result.accepted) throw new Error('目标节点拒绝接管');
    } catch (error) { resetElection(); throw error; }
    // Stay out of the election long enough for the target to win it.
    timer = setTimeout(() => runCampaign(), electionMinMs * 3); timer.unref?.();
    return status();
  }
  function status() {
    const online = new Set([config.nodeId, ...network.connected()]);
    const hasQuorum = validLeader() || !!leaderId && leaderId !== config.nodeId && monotonicNow() - lastLeaderAt < leaseMs;
    const leader = validLeader() ? config.nodeId : hasQuorum ? leaderId : '';
    const onlineVoters = voters.filter(item => online.has(item.id)).length;
    return { enabled: true, clusterId: config.clusterId, nodeId: config.nodeId, role, leader, term: saved.term,
      health: { status: hasQuorum && leader ? 'healthy' : 'unhealthy', reason: hasQuorum ? '' : onlineVoters < quorum ? '成员连接不足，无法取得多数派确认' : '成员可达，但尚未取得有效主节点租约；检查投票与同步状态' },
      diagnostics: network.status?.() || [], snapshotIndex: saved.snapshotIndex, lastCampaign, lastStepDown, maxLoopStallMs: loopDelay ? Math.round(loopDelay.max / 1e6) : null,
      quorum: { online: onlineVoters, required: quorum, total: voters.length, reachable: onlineVoters >= quorum, met: hasQuorum }, voters: voters.length, online: online.size, hasQuorum,
      lease: { remainingMs: Math.max(0, leaseUntil - monotonicNow()), expiresAt: leaseUntil ? now() + Math.max(0, leaseUntil - monotonicNow()) : 0, valid: validLeader(), clock: 'monotonic' }, leaseUntil: leaseUntil ? now() + Math.max(0, leaseUntil - monotonicNow()) : 0, preferred,
      replication: { mode: 'async-snapshot', committedLog: false },
      automaticFailover: { enabled: voters.length >= 3, ready: voters.length >= 3 && hasQuorum, warning: voters.length < 3 ? '两个投票成员没有独立 witness 时不会自动接管，以避免网络分区双主。' : '' },
      members: members.map(item => ({ ...item, online: online.has(item.id), role: item.id === leader || validLeader() && item.id === config.nodeId ? 'leader' : item.witness ? 'witness' : 'follower', gatewayStatus: item.id === config.nodeId ? gatewayPhase() : !online.has(item.id) ? 'unknown' : peerReports.get(item.id)?.gateway || 'unknown' })) };
  }
  async function start() { stopped = false; network.start(); await gateway.stop(); resetElection(); }
  async function stop() {
    stopped = true; clearTimeout(timer); clearInterval(heartbeat); network.stop();
    await gatewayStop();
    role = self.witness ? 'witness' : 'follower'; leaderId = '';
  }
  // '' when no other panel is known to hold the session. Our own live runs always win over the
  // replicated table, which can lag one heartbeat behind.
  function ownerOf(sessionId) {
    if (!sessionId) return '';
    if (ownedNow().includes(sessionId)) return config.nodeId;
    const hasLeader = validLeader() || !!leaderId && monotonicNow() - lastLeaderAt < leaseMs * 3;
    if (!hasLeader) return '';
    const owner = owners[sessionId] || '';
    return owner && members.some(item => item.id === owner) ? owner : '';
  }
  // These deadlines never leave the host. The IPC peer uses the *same*
  // monotonic clock, not a new lease starting when it receives this view.
  function coordinationView() {
    const info = status();
    const until = info.lease.valid ? leaseUntil : info.leader && info.leader !== config.nodeId
      ? Math.min(promisedUntil, lastLeaderAt + leaseMs) : 0;
    return { info, until, grants: receivers.grants(), owners };
  }
  return { start, stop, status, transfer, campaign, coordinationView, canStart: validLeader, canReceive: receivers.owner, imLeaseRemainingMs: receivers.remaining,
    imReceivers: receivers.settings, receiver: receivers.active, imChanged: receivers.changed, flushIM: receivers.flush, ownerOf, owners: () => ({ ...owners }) };
}
function createStandalone(gateway) { return {
  canReceive: () => true, imLeaseRemainingMs: () => Infinity, receiver: () => 'local', imChanged() {}, async flushIM() {},
  async imReceivers(patch) {
    if (patch !== undefined) throw Object.assign(new Error('未配置集群'), { status: 409 });
    return { ...defaults, active: { feishu: 'local', wecom: 'local' }, enabled: false, machines: [{ id: 'local', label: '本机', online: true }] };
  }, ownerOf: () => '', owners: () => ({}), start: () => gateway.start(), stop: () => gateway.stop(), status: () => ({ enabled: false, role: 'leader', leader: 'local', automaticFailover: false, members: [] }), transfer: async () => { throw new Error('未配置集群'); }, canStart: () => true }; }
function createCoordination(options) { return require('./coordination-process').createCoordination(options); }
module.exports = { createCluster, createStandalone, createCoordination };
