const LEVEL_RANK = { green: 0, yellow: 1, red: 2 };

// Leader-only cluster health aggregator with 5-layer anti-storm controls:
// 1) Leader-only dispatch; 2) Consecutive confirmation; 3) Fingerprint dedup + 30m cooldown;
// 4) Single batched card per round; 5) Hourly rate limit (6 alerts/hour).
function createClusterAlert({
  leadership = () => true,
  localNode = () => ({ id: 'local', label: '本机', snapshot: null }),
  peers = () => [],
  notify = async () => {},
  intervalMs = 60 * 1000,
  cooldownMs = 30 * 60 * 1000,
  yellowCooldownMs = 6 * 60 * 60 * 1000,
  maxPerHour = 6,
  now = Date.now,
  log = console,
} = {}) {
  let timer = null, checking = false;
  const active = new Map(); // fingerprint -> { nodeId, label, level, reasons, firstAt, lastNotifiedAt }
  const sentTimes = []; // timestamps within last hour
  let mutedUntil = 0, suppressedCount = 0;
  let lastView = { at: 0, overall: 'green', nodes: [] };

  async function collectClusterView() {
    const local = localNode();
    const list = [{ id: local.id, label: local.label || local.id, online: true, stability: local.snapshot }];
    const remoteResults = await Promise.allSettled(peers().map(async peer => {
      const stability = await peer.fetchSnapshot();
      return { id: peer.id, label: peer.label || peer.id, online: true, stability };
    }));
    remoteResults.forEach((res, idx) => {
      const peer = peers()[idx];
      if (!peer) return;
      if (res.status === 'fulfilled' && res.value.stability) list.push(res.value);
      else list.push({ id: peer.id, label: peer.label || peer.id, online: !!peer.online, stability: null });
    });
    let overall = 'green';
    for (const node of list) {
      const lv = node.stability?.level || 'green';
      if (LEVEL_RANK[lv] > LEVEL_RANK[overall]) overall = lv;
    }
    lastView = { at: now(), overall, nodes: list };
    return lastView;
  }

  async function check() {
    if (checking) return lastView;
    checking = true;
    try {
      const view = await collectClusterView();
      if (!leadership()) return view;

      const ts = now();
      const fresh = [], recovered = [];
      const seenFingerprints = new Set();

      for (const node of view.nodes) {
        const st = node.stability;
        if (!st) continue;
        const fp = `${node.id}:stability`;
        if (st.level === 'yellow' || st.level === 'red') {
          seenFingerprints.add(fp);
          const prev = active.get(fp);
          const upgraded = prev && LEVEL_RANK[st.level] > LEVEL_RANK[prev.level];
          const effectiveCooldown = st.level === 'yellow' ? Math.max(cooldownMs, yellowCooldownMs) : cooldownMs;
          const cooled = !prev || (ts - prev.lastNotifiedAt >= effectiveCooldown);
          if (!prev || upgraded || cooled) {
            fresh.push({ nodeId: node.id, label: node.label, level: st.level, reasons: st.reasons || [], degradation: st.degradation || {}, disk: st.disk, memory: st.memory });
            active.set(fp, { nodeId: node.id, label: node.label, level: st.level, reasons: st.reasons || [], firstAt: prev?.firstAt || ts, lastNotifiedAt: ts });
          } else {
            prev.level = st.level;
            prev.reasons = st.reasons || [];
          }
        }
      }

      for (const [fp, prev] of [...active.entries()]) {
        if (!seenFingerprints.has(fp)) {
          const node = view.nodes.find(n => n.id === prev.nodeId);
          if (node?.stability?.level === 'green') {
            recovered.push({ nodeId: prev.nodeId, label: prev.label, prevLevel: prev.level });
            active.delete(fp);
          }
        }
      }

      if (!fresh.length && !recovered.length) return view;

      // Hourly rate limit / storm breaker.
      while (sentTimes.length && ts - sentTimes[0] >= 60 * 60 * 1000) sentTimes.shift();
      if (fresh.length && (sentTimes.length >= maxPerHour || ts < mutedUntil)) {
        suppressedCount += fresh.length;
        if (ts >= mutedUntil) {
          mutedUntil = ts + 60 * 60 * 1000;
          await Promise.resolve(notify({ fresh: [], recovered, stormMuted: true, suppressedCount, clusterView: view })).catch(e => log.warn?.('健康告警发送失败：' + e.message));
        }
        return view;
      }

      const carriedSuppressed = suppressedCount;
      suppressedCount = 0;
      sentTimes.push(ts);
      await Promise.resolve(notify({ fresh, recovered, stormMuted: false, suppressedCount: carriedSuppressed, clusterView: view })).catch(e => log.warn?.('健康告警发送失败：' + e.message));
      return view;
    } finally {
      checking = false;
    }
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => { check().catch(() => {}); }, intervalMs);
      timer.unref?.();
    },
    stop() { clearInterval(timer); timer = null; },
    check,
    clusterSnapshot: () => collectClusterView(),
    status: () => ({ lastView, activeAlerts: [...active.values()], suppressedCount }),
  };
}

module.exports = { createClusterAlert };
