const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { rotateLogCopyTruncate } = require('./safe-fs');

async function pruneOldFiles(root, maxAgeMs, nowMs) {
  let reclaimedBytes = 0, removed = 0;
  let entries;
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return { removed, reclaimedBytes }; }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const sub = await pruneOldFiles(full, maxAgeMs, nowMs);
      removed += sub.removed; reclaimedBytes += sub.reclaimedBytes;
      try {
        const left = await fs.promises.readdir(full);
        if (!left.length) await fs.promises.rmdir(full);
      } catch {}
    } else if (entry.isFile()) {
      try {
        const st = await fs.promises.stat(full);
        if (nowMs - st.mtimeMs >= maxAgeMs) {
          await fs.promises.rm(full, { force: true });
          removed++; reclaimedBytes += st.size;
        }
      } catch {}
    }
  }
  return { removed, reclaimedBytes };
}

async function pruneCardBackups(dir, keep = 10) {
  const backupsDir = path.join(dir, 'backups');
  let entries;
  try { entries = await fs.promises.readdir(backupsDir); } catch { return { removed: 0, reclaimedBytes: 0 }; }
  const cards = [];
  for (const name of entries) {
    if (!name.startsWith('card-reference-')) continue;
    const full = path.join(backupsDir, name);
    try { const st = await fs.promises.stat(full); cards.push({ full, mtimeMs: st.mtimeMs, size: st.size }); } catch {}
  }
  cards.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let removed = 0, reclaimedBytes = 0;
  for (const item of cards.slice(keep)) {
    try { await fs.promises.rm(item.full, { force: true }); removed++; reclaimedBytes += item.size; } catch {}
  }
  return { removed, reclaimedBytes };
}

async function pruneOrphanTmps(dir, nowMs, maxAgeMs = 60 * 60 * 1000) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return { removed: 0, reclaimedBytes: 0 }; }
  let removed = 0, reclaimedBytes = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.tmp')) continue;
    const full = path.join(dir, entry.name);
    try {
      const st = await fs.promises.stat(full);
      if (nowMs - st.mtimeMs >= maxAgeMs) {
        await fs.promises.rm(full, { force: true });
        removed++; reclaimedBytes += st.size;
      }
    } catch {}
  }
  return { removed, reclaimedBytes };
}

// Workspaces are user data, not a cache. Neither age nor a clean Git status
// proves that a directory is disposable (ignored files, detached HEAD, other
// processes, non-Git projects). Report stale paths without walking their trees.
async function inspectAndCleanWorkspaces(baseDir, { nowMs, worktreeTtlDays = 7, activePaths = new Set() } = {}) {
  const dirtyWorktrees = [], active = [...activePaths].filter(Boolean);
  const removed = 0, reclaimedBytes = 0;
  let totalWorktrees = 0;
  let repos;
  try { repos = await fs.promises.readdir(baseDir, { withFileTypes: true }); } catch { return { removed, reclaimedBytes, totalWorktrees, dirtyWorktrees }; }
  const ttlMs = worktreeTtlDays * 24 * 60 * 60 * 1000;
  for (const repo of repos) {
    if (!repo.isDirectory()) continue;
    const repoDir = path.join(baseDir, repo.name);
    let children;
    try { children = await fs.promises.readdir(repoDir, { withFileTypes: true }); } catch { continue; }
    for (const child of children) {
      if (!child.isDirectory()) continue;
      const target = path.join(repoDir, child.name);
      totalWorktrees++;
      if (active.some(cwd => cwd === target || cwd.startsWith(target + path.sep))) continue;
      let st;
      try { st = await fs.promises.lstat(target); } catch { continue; }
      const ageMs = nowMs - st.mtimeMs;
      if (st.isDirectory() && ageMs >= ttlMs) {
        dirtyWorktrees.push({ path:target, ageDays:Math.floor(ageMs / 86400000), reviewOnly:true });
      }
    }
  }
  return { removed, reclaimedBytes, totalWorktrees, dirtyWorktrees };
}

function createDiskJanitor({ dir, claudeDir = dir, tmpDir = os.tmpdir(), intervalMs = 10 * 60 * 1000, hooks = {}, now = Date.now, log = console } = {}) {
  let timer = null, running = false;
  let lastReport = { at: 0, reclaimedBytes: 0, emergency: false, dirtyWorktrees: [], detail: null, error: '' };

  async function runOnce({ emergency = false } = {}) {
    if (running) return lastReport;
    running = true;
    const nowMs = now();
    let reclaimedBytes = 0;
    const detail = {};
    try {
      // 1. Rotate panel-service.log (LaunchAgent holds open fd -> copytruncate).
      const logResult = rotateLogCopyTruncate(path.join(dir, 'panel-service.log'), { maxBytes: (emergency ? 8 : 32) * 1024 * 1024, keep: 2 });
      reclaimedBytes += logResult.reclaimedBytes;
      detail.serviceLog = logResult;

      // 2. Prune orphan .tmp files, card backups, old images, old codex tmp images.
      const tmps = await pruneOrphanTmps(dir, nowMs);
      const backups = await pruneCardBackups(dir, emergency ? 5 : 10);
      const images = await pruneOldFiles(path.join(claudeDir, 'my-agents-images'), (emergency ? 2 : 7) * 86400000, nowMs);
      const codexTmp = await pruneOldFiles(path.join(tmpDir, 'my-agents-codex'), 24 * 60 * 60 * 1000, nowMs);
      reclaimedBytes += tmps.reclaimedBytes + backups.reclaimedBytes + images.reclaimedBytes + codexTmp.reclaimedBytes;
      detail.files = { tmps, backups, images, codexTmp };

      // 3. Prune terminal runs & executor runs.
      const protectedIds = new Set(hooks.activeRunIds?.() || []);
      if (hooks.pruneRuns) {
        const r = hooks.pruneRuns({ maxAgeMs: (emergency ? 7 : 14) * 86400000, maxRuns: emergency ? 200 : 500, maxBytes: (emergency ? 32 : 64) * 1024 * 1024, protectedIds });
        reclaimedBytes += r?.reclaimedBytes || 0;
        detail.runs = r;
      }
      if (hooks.pruneExecutorRuns) {
        const er = hooks.pruneExecutorRuns({ maxAgeMs: (emergency ? 6 : 24) * 3600000, maxRuns: 100, maxBytes: (emergency ? 16 : 32) * 1024 * 1024, protectedIds });
        reclaimedBytes += er?.reclaimedBytes || 0;
        detail.executorRuns = er;
      }

      // 4. Prune heartflow state.
      if (hooks.pruneHeartflow) {
        try { detail.heartflow = hooks.pruneHeartflow({ maxMessages: emergency ? 1000 : 2000, messageTtlDays: emergency ? 7 : 14 }); } catch {}
      }

      // 5. Enforce capture quota (tighter in emergency).
      if (hooks.enforceCaptureQuota) {
        const capReclaimed = hooks.enforceCaptureQuota((emergency ? 64 : 256) * 1024 * 1024, { includeLegacy: emergency });
        reclaimedBytes += capReclaimed || 0;
        detail.capturesReclaimedBytes = capReclaimed || 0;
      }

      // 6. Report only. Even emergency cleanup must not remove user directories.
      const activePaths = new Set(hooks.activeWorktreePaths?.() || []);
      const ws = await inspectAndCleanWorkspaces(path.join(dir, 'workspaces'), { nowMs, worktreeTtlDays: emergency ? 3 : 7, activePaths });
      reclaimedBytes += ws.reclaimedBytes;
      detail.workspaces = { removed: ws.removed, reclaimedBytes: ws.reclaimedBytes, totalWorktrees: ws.totalWorktrees };

      lastReport = { at: nowMs, reclaimedBytes, emergency, dirtyWorktrees: ws.dirtyWorktrees, detail, error: '' };
      return lastReport;
    } catch (error) {
      log.warn?.('磁盘清理巡检异常：' + error.message);
      lastReport = { ...lastReport, at: nowMs, emergency, error: error.message };
      return lastReport;
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => { runOnce().catch(() => {}); }, intervalMs);
      timer.unref?.();
    },
    stop() { clearInterval(timer); timer = null; },
    runOnce,
    status: () => ({ ...lastReport, dirtyWorktrees: [...lastReport.dirtyWorktrees] }),
  };
}

module.exports = { createDiskJanitor, inspectAndCleanWorkspaces, pruneOldFiles, pruneCardBackups, pruneOrphanTmps };
