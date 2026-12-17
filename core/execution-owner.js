const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Claim before run-store recovery, not after listen(): even a losing second
// listener could otherwise mark the first daemon's live jobs unknown. Publish
// only nonempty directories; reclaim only the stale owner's unique marker.
function claimExecution(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, '.execution-owner');
  const marker = process.pid + '-' + crypto.randomBytes(12).toString('hex');
  const stage = fs.mkdtempSync(lock + '-');
  function remove(name) {
    try { fs.unlinkSync(path.join(lock, name)); } catch { return; }
    try { fs.rmdirSync(lock); } catch {} // a new nonempty owner cannot be removed
  }
  try {
    fs.writeFileSync(path.join(stage, marker), '', { mode: 0o600 });
    for (let i = 0; i < 3; i++) {
      try { fs.renameSync(stage, lock); return () => remove(marker); }
      catch (e) { if (!['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(e.code)) throw e; }
      let owners;
      try { owners = fs.readdirSync(lock); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      if (!owners.length) { try { fs.rmdirSync(lock); } catch {} continue; }
      const pid = owners.length === 1 && /^(\d+)-[a-f0-9]{24}$/.exec(owners[0])?.[1];
      if (!pid) break;
      try { process.kill(Number(pid), 0); break; }
      catch (e) { if (e.code !== 'ESRCH') break; }
      remove(owners[0]);
    }
    throw Object.assign(new Error('数据目录已有执行服务或无法确认旧进程已退出，拒绝重复启动'), { code: 'EBUSY' });
  } finally {
    try { fs.unlinkSync(path.join(stage, marker)); } catch {}
    try { fs.rmdirSync(stage); } catch {}
  }
}
module.exports = { claimExecution };
