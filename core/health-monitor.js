const fs = require('node:fs');
const v8 = require('node:v8');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const LEVEL_RANK = { green: 0, yellow: 1, red: 2 };

function defaultThresholds(env = process.env) {
  return {
    diskYellowFreeMb: Number(env.MY_AGENTS_DISK_YELLOW_MB) || 2048,
    diskYellowExitMb: Number(env.MY_AGENTS_DISK_YELLOW_EXIT_MB) || 2560,
    diskRedFreeMb: Number(env.MY_AGENTS_DISK_RED_MB) || 1024,
    diskRedExitMb: Number(env.MY_AGENTS_DISK_RED_EXIT_MB) || 1536,
    diskYellowUsedRatio: 0.85,
    diskYellowExitUsedRatio: 0.80,
    diskYellowUsedCapMb: Number(env.MY_AGENTS_DISK_YELLOW_CAP_MB) || 20480,
    diskRedUsedRatio: 0.92,
    diskRedExitUsedRatio: 0.88,
    diskRedUsedCapMb: Number(env.MY_AGENTS_DISK_RED_CAP_MB) || 5120,
    heapYellowRatio: 0.75,
    heapYellowExitRatio: 0.65,
    heapRedRatio: 0.88,
    heapRedExitRatio: 0.78,
    rssYellowMb: Number(env.MY_AGENTS_RSS_YELLOW_MB) || 1024,
    rssYellowExitMb: Number(env.MY_AGENTS_RSS_YELLOW_EXIT_MB) || 850,
    rssRedMb: Number(env.MY_AGENTS_RSS_RED_MB) || 1536,
    rssRedExitMb: Number(env.MY_AGENTS_RSS_RED_EXIT_MB) || 1200,
    loopYellowP99Ms: 200,
    loopYellowExitP99Ms: 100,
    loopRedP99Ms: 800,
    loopRedExitP99Ms: 400,
    yellowConfirm: 3,
    redConfirm: 2,
    exitConfirm: 2,
  };
}

function createHealthMonitor({
  dir,
  intervalMs = 15000,
  diskIntervalMs = 60000,
  thresholds = {},
  statfs = fs.promises.statfs,
  memoryUsage = () => process.memoryUsage(),
  heapStatistics = () => v8.getHeapStatistics(),
  probes = {},
  onLevelChange = null,
  now = Date.now,
} = {}) {
  const cfg = { ...defaultThresholds(), ...thresholds };
  let loopDelay = null;
  try { loopDelay = monitorEventLoopDelay({ resolution: 20 }); loopDelay.enable(); } catch {}

  let timer = null, lastDiskAt = 0, sampling = false;
  let level = 'green', yellowStreak = 0, redStreak = 0, recoverStreak = 0;
  let lastDisk = { freeMb: null, totalMb: null, usedRatio: null };
  let lastMem = { rssMb: 0, heapUsedMb: 0, heapLimitMb: 0, heapRatio: 0 };
  let lastLoop = { p99Ms: 0, maxMs: 0 };
  let reasons = [];
  const faults = { enospcCount: 0, lastEnospcAt: 0, unhandledRejections: 0, workerRestarts: 0, persistenceErrors: 0, recentWorkerRestarts: [] };
  const degradation = { capturesPaused: false, worktreesBlocked: false, heartflowPaused: false, janitorEmergency: false };

  async function refreshDisk(force = false) {
    const ts = now();
    if (!force && ts - lastDiskAt < diskIntervalMs && lastDisk.freeMb !== null) return;
    if (typeof statfs !== 'function' || !dir) return;
    try {
      const st = await statfs(dir);
      const total = st.blocks * st.bsize, avail = st.bavail * st.bsize;
      lastDisk = {
        freeMb: Math.floor(avail / (1024 * 1024)),
        totalMb: Math.floor(total / (1024 * 1024)),
        usedRatio: total > 0 ? Number(((total - avail) / total).toFixed(3)) : 0,
      };
      lastDiskAt = ts;
    } catch {}
  }

  function evaluateRaw() {
    const ts = now();
    const currentReasons = [];
    let raw = 'green';
    const escalate = (next, reason) => {
      if (LEVEL_RANK[next] > LEVEL_RANK[raw]) raw = next;
      currentReasons.push(reason);
    };

    const enospcActive = faults.lastEnospcAt > 0 && ts - faults.lastEnospcAt < 5 * 60 * 1000;
    if (enospcActive) escalate('red', '磁盘写入遇到空间不足');

    if (lastDisk.freeMb !== null) {
      // Percentage thresholds only apply when absolute free space is also low;
      // a 500GB/1TB disk with 85GB free is not running out of space.
      const diskRedRatioActive = lastDisk.usedRatio !== null && lastDisk.freeMb < cfg.diskRedUsedCapMb;
      const diskYellowRatioActive = lastDisk.usedRatio !== null && lastDisk.freeMb < cfg.diskYellowUsedCapMb;
      const diskRedEnter = lastDisk.freeMb < cfg.diskRedFreeMb || (diskRedRatioActive && lastDisk.usedRatio > cfg.diskRedUsedRatio);
      const diskRedStay = level === 'red' && (lastDisk.freeMb < cfg.diskRedExitMb || (diskRedRatioActive && lastDisk.usedRatio > cfg.diskRedExitUsedRatio));
      const diskYellowEnter = lastDisk.freeMb < cfg.diskYellowFreeMb || (diskYellowRatioActive && lastDisk.usedRatio > cfg.diskYellowUsedRatio);
      const diskYellowStay = level !== 'green' && (lastDisk.freeMb < cfg.diskYellowExitMb || (diskYellowRatioActive && lastDisk.usedRatio > cfg.diskYellowExitUsedRatio));
      if (diskRedEnter || diskRedStay) escalate('red', `磁盘可用空间仅剩 ${lastDisk.freeMb} MiB`);
      else if (diskYellowEnter || diskYellowStay) escalate('yellow', `磁盘可用空间偏低（余 ${lastDisk.freeMb} MiB）`);
    }

    const memRedEnter = lastMem.heapRatio > cfg.heapRedRatio || lastMem.rssMb > cfg.rssRedMb;
    const memRedStay = level === 'red' && (lastMem.heapRatio > cfg.heapRedExitRatio || lastMem.rssMb > cfg.rssRedExitMb);
    const memYellowEnter = lastMem.heapRatio > cfg.heapYellowRatio || lastMem.rssMb > cfg.rssYellowMb;
    const memYellowStay = level !== 'green' && (lastMem.heapRatio > cfg.heapYellowExitRatio || lastMem.rssMb > cfg.rssYellowExitMb);
    if (memRedEnter || memRedStay) escalate('red', `内存占用过高（${lastMem.rssMb} MiB）`);
    else if (memYellowEnter || memYellowStay) escalate('yellow', `内存占用偏高（${lastMem.rssMb} MiB）`);

    const loopRedEnter = lastLoop.p99Ms > cfg.loopRedP99Ms;
    const loopRedStay = level === 'red' && lastLoop.p99Ms > cfg.loopRedExitP99Ms;
    const loopYellowEnter = lastLoop.p99Ms > cfg.loopYellowP99Ms;
    const loopYellowStay = level !== 'green' && lastLoop.p99Ms > cfg.loopYellowExitP99Ms;
    if (loopRedEnter || loopRedStay) escalate('red', `服务响应明显卡顿（${lastLoop.p99Ms} ms）`);
    else if (loopYellowEnter || loopYellowStay) escalate('yellow', `服务响应偏慢（${lastLoop.p99Ms} ms）`);

    faults.recentWorkerRestarts = faults.recentWorkerRestarts.filter(at => ts - at < 10 * 60 * 1000);
    if (faults.recentWorkerRestarts.length >= 3) escalate('red', '后台历史工作线程反复重启');
    else if (faults.recentWorkerRestarts.length >= 2) escalate('yellow', '后台历史工作线程近期重启多次');

    return { raw, currentReasons, enospcActive };
  }

  function applyLevel(nextLevel, nextReasons, rawDiskRed) {
    const prev = level;
    level = nextLevel;
    reasons = nextReasons;
    degradation.capturesPaused = level === 'red' && rawDiskRed;
    degradation.worktreesBlocked = level === 'red' && rawDiskRed;
    degradation.heartflowPaused = level === 'red';
    degradation.janitorEmergency = level === 'red';
    if (prev !== level) {
      try { onLevelChange?.(level, prev, snapshot()); } catch {}
    }
  }

  async function sample({ forceDisk = false } = {}) {
    if (sampling) return snapshot();
    sampling = true;
    try {
      const m = memoryUsage();
      const hs = heapStatistics();
      const heapLimit = hs.heap_size_limit || (4096 * 1024 * 1024);
      lastMem = {
        rssMb: Math.round((m.rss || 0) / (1024 * 1024)),
        heapUsedMb: Math.round((m.heapUsed || 0) / (1024 * 1024)),
        heapLimitMb: Math.round(heapLimit / (1024 * 1024)),
        heapRatio: Number(((m.heapUsed || 0) / heapLimit).toFixed(3)),
      };
      if (loopDelay) {
        const p99 = Number.isFinite(loopDelay.percentile(99)) ? Math.round(loopDelay.percentile(99) / 1e6) : 0;
        const max = Number.isFinite(loopDelay.max) ? Math.round(loopDelay.max / 1e6) : 0;
        lastLoop = { p99Ms: Math.max(0, p99), maxMs: Math.max(0, max) };
        loopDelay.reset();
      }
      await refreshDisk(forceDisk);

      const { raw, currentReasons, enospcActive } = evaluateRaw();
      const diskRed = enospcActive || (lastDisk.freeMb !== null && (lastDisk.freeMb < cfg.diskRedFreeMb || (lastDisk.usedRatio !== null && lastDisk.usedRatio > cfg.diskRedUsedRatio)));

      if (enospcActive) {
        redStreak = cfg.redConfirm; yellowStreak = 0; recoverStreak = 0;
        applyLevel('red', currentReasons, true);
      } else if (raw === 'red') {
        redStreak++; yellowStreak++; recoverStreak = 0;
        if (level === 'red' || redStreak >= cfg.redConfirm) applyLevel('red', currentReasons, diskRed);
        else if (level === 'green' && yellowStreak >= cfg.yellowConfirm) applyLevel('yellow', currentReasons, false);
      } else if (raw === 'yellow') {
        redStreak = 0; yellowStreak++;
        if (level === 'red') {
          recoverStreak++;
          if (recoverStreak >= cfg.exitConfirm) { recoverStreak = 0; applyLevel('yellow', currentReasons, false); }
          else reasons = currentReasons;
        } else if (level === 'yellow' || yellowStreak >= cfg.yellowConfirm) {
          recoverStreak = 0;
          applyLevel('yellow', currentReasons, false);
        }
      } else {
        redStreak = 0; yellowStreak = 0;
        if (level !== 'green') {
          recoverStreak++;
          if (recoverStreak >= cfg.exitConfirm) { recoverStreak = 0; applyLevel('green', [], false); }
        } else {
          reasons = [];
        }
      }
      return snapshot();
    } finally {
      sampling = false;
    }
  }

  function recordFault(kind, error) {
    const ts = now();
    if (kind === 'enospc' || kind === 'capture_enospc') {
      faults.enospcCount++;
      faults.lastEnospcAt = ts;
      applyLevel('red', ['磁盘写入遇到空间不足'], true);
    } else if (kind === 'unhandled_rejection') {
      faults.unhandledRejections++;
    } else if (kind === 'worker_restart') {
      faults.workerRestarts++;
      faults.recentWorkerRestarts.push(ts);
    } else if (kind === 'persistence_error') {
      faults.persistenceErrors++;
    }
    return error?.message || kind;
  }

  function snapshot() {
    const janitorStatus = probes.janitor?.() || null;
    const dirty = janitorStatus?.dirtyWorktrees || [];
    return {
      level,
      at: now(),
      uptimeSec: Math.round(process.uptime()),
      memory: { ...lastMem },
      eventLoop: { ...lastLoop },
      disk: { ...lastDisk },
      degradation: { ...degradation },
      faults: {
        enospcCount: faults.enospcCount,
        unhandledRejections: faults.unhandledRejections,
        workerRestarts: faults.workerRestarts,
        persistenceErrors: faults.persistenceErrors,
      },
      dirtyWorktrees: {
        count: dirty.length,
        totalMb: dirty.some(item => item.reviewOnly) ? null : Math.round(dirty.reduce((sum, item) => sum + (item.bytes || 0), 0) / (1024 * 1024)),
      },
      reasons: [...reasons],
    };
  }

  return {
    start() {
      if (timer) return;
      sample({ forceDisk: true }).catch(() => {});
      timer = setInterval(() => { sample().catch(() => {}); }, intervalMs);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer); timer = null;
      try { loopDelay?.disable(); } catch {}
    },
    sample,
    snapshot,
    recordFault,
    isDegraded: feature => !!degradation[feature],
  };
}

module.exports = { createHealthMonitor, defaultThresholds };
