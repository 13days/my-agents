const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function isDiskFullError(error) {
  if (!error) return false;
  const code = error.code || error.cause?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return true;
  return /no space left on device|ENOSPC|EDQUOT/i.test(String(error.message || ''));
}

// Write to a unique sibling temp file and atomically rename into place.
// On ENOSPC or any write failure, removes the temp file so the original file is never truncated to 0 bytes.
function atomicWriteFile(file, content, { mode = 0o600, dirMode = 0o700, fsync = false, fsImpl = fs } = {}) {
  const dir = path.dirname(file);
  fsImpl.mkdirSync(dir, { recursive: true, mode: dirMode });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  let fd;
  try {
    fd = fsImpl.openSync(tmp, 'wx', mode);
    try {
      fsImpl.writeFileSync(fd, content);
      if (fsync) fsImpl.fsyncSync(fd);
    } finally {
      fsImpl.closeSync(fd);
      fd = undefined;
    }
    fsImpl.renameSync(tmp, file);
  } catch (error) {
    if (fd !== undefined) { try { fsImpl.closeSync(fd); } catch {} }
    try { fsImpl.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

function atomicWriteJson(file, value, { spaces = 0, trailingNewline = false, mode = 0o600, dirMode = 0o700, fsync = false, fsImpl = fs } = {}) {
  const encoded = (spaces ? JSON.stringify(value, null, spaces) : JSON.stringify(value)) + (trailingNewline ? '\n' : '');
  return atomicWriteFile(file, encoded, { mode, dirMode, fsync, fsImpl });
}

// Copy-then-truncate log rotation compatible with LaunchAgent / systemd long-lived open fds.
function rotateLogCopyTruncate(file, { maxBytes = 32 * 1024 * 1024, keep = 2, fsImpl = fs } = {}) {
  let stat;
  try { stat = fsImpl.statSync(file); } catch { return { rotated: false, reclaimedBytes: 0 }; }
  if (!stat.isFile() || stat.size <= maxBytes) return { rotated: false, reclaimedBytes: 0 };
  const originalSize = stat.size;
  if (keep > 0) {
    for (let i = keep; i >= 1; i--) {
      const dst = `${file}.${i}`;
      if (i === keep) { try { fsImpl.rmSync(dst, { force: true }); } catch {} }
      const src = i === 1 ? file : `${file}.${i - 1}`;
      if (i === 1) {
        try { fsImpl.copyFileSync(src, dst); } catch {}
      } else {
        try { fsImpl.renameSync(src, dst); } catch {}
      }
    }
  }
  fsImpl.truncateSync(file, 0);
  return { rotated: true, reclaimedBytes: originalSize };
}

module.exports = { isDiskFullError, atomicWriteFile, atomicWriteJson, rotateLogCopyTruncate };
