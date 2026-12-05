// Node side of a cluster rollout. Commits arrive as git bundles over the cluster
// link, so nodes that cannot reach GitHub still update. Before restarting, the
// previous commit is recorded; a boot guard rolls back automatically when the new
// version crash-loops or never rejoins the cluster.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { atomicWriteJson } = require('../safe-fs');

const SHA = /^[a-f0-9]{40}$/;
const CONFIRM_MS = 3 * 60 * 1000, MAX_BOOTS = 3;

function git(root, args, timeout = 60000) {
  return new Promise((resolve, reject) => execFile('git', args, { cwd: root, timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
    if (error) return reject(Object.assign(new Error(`git ${args[0]} 失败：${String(stderr || error.message).trim().slice(0, 300)}`), { code: error.code }));
    resolve(String(stdout).trim());
  }));
}
const childEnv = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env; };
const run = (root, program, args, timeout) => new Promise((resolve, reject) => execFile(program, args, { cwd: root, timeout, maxBuffer: 16 * 1024 * 1024, env: childEnv() }, (error, stdout, stderr) => error ? reject(new Error(`${program} ${args.join(' ')} 失败：${String(stderr || stdout || error.message).slice(-600)}`)) : resolve(String(stdout))));

const stateFile = dir => path.join(dir, 'panel-selfheal-node.json');
const read = dir => { try { return JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')); } catch { return null; } };
const write = (dir, value) => atomicWriteJson(stateFile(dir), value, { mode: 0o600 });

// Runs first thing at startup, before the rest of the panel loads. Synchronous on purpose.
function bootGuard({ dir, root, now = Date.now, exec = require('child_process').execFileSync, log = console }) {
  const state = read(dir);
  if (!state || state.phase !== 'restarting' && state.phase !== 'booting') return state;
  const boots = (state.boots || 0) + 1;
  if (boots > MAX_BOOTS) {
    try {
      exec('git', ['reset', '--keep', state.previous], { cwd: root, stdio: 'ignore', timeout: 60000 });
      write(dir, { ...state, phase: 'rolled_back', reason: `新版本连续 ${MAX_BOOTS} 次启动失败，已回退`, at: now() });
      log.warn?.(`[自愈] 新版本 ${state.target.slice(0, 8)} 连续启动失败，已回退到 ${state.previous.slice(0, 8)}`);
      return { ...read(dir), justRolledBack: true };
    } catch (error) { write(dir, { ...state, phase: 'rollback_failed', reason: error.message, at: now() }); }
    return read(dir);
  }
  write(dir, { ...state, phase: 'booting', boots, bootAt: now() });
  return read(dir);
}

function createNodeUpdater({ dir, root, busy, restart, connected, commit, now = Date.now, log = console, confirmMs = CONFIRM_MS, pollMs = 3000 }) {
  let restartTimer = null, confirmTimer = null;
  const head = () => git(root, ['rev-parse', 'HEAD']);
  async function applyBundle({ bundle, target }) {
    if (!SHA.test(target || '')) throw new Error('目标提交无效');
    const current = await head();
    if (current === target) return { previous: current, target, already: true };
    if (bundle) {
      const file = path.join(os.tmpdir(), `my-agents-selfheal-${process.pid}-${Date.now()}.bundle`);
      fs.writeFileSync(file, Buffer.from(bundle, 'base64'), { mode: 0o600 });
      try { await git(root, ['fetch', '--quiet', '--no-tags', file, '+refs/selfheal/out:refs/selfheal/incoming'], 120000); }
      finally { fs.rmSync(file, { force: true }); }
    }
    await git(root, ['cat-file', '-e', target + '^{commit}']);
    try { await git(root, ['merge-base', '--is-ancestor', current, target]); }
    catch { throw new Error('目标提交不是当前版本的后续版本，拒绝覆盖本机改动'); }
    const status = await git(root, ['status', '--porcelain', '--untracked-files=no']);
    if (status) throw new Error('本机仓库有未提交的改动，请先处理后再更新');
    const changed = (await git(root, ['diff', '--name-only', current, target])).split('\n').filter(Boolean);
    await git(root, ['merge', '--ff-only', '--quiet', target]);
    try {
      for (const file of changed.filter(name => name.endsWith('.js') && fs.existsSync(path.join(root, name)))) await run(root, process.execPath, ['--check', file], 20000);
      if (changed.some(name => name === 'package.json' || name === 'package-lock.json')) await run(root, 'npm', ['install', '--no-package-lock', '--no-audit', '--no-fund'], 300000);
    } catch (error) { await git(root, ['reset', '--keep', current]).catch(() => {}); throw new Error('新版本预检失败，已恢复：' + error.message); }
    return { previous: current, target, changed: changed.length };
  }
  // Waits until no task is running, then restarts into the new commit.
  function scheduleRestart(state) {
    clearTimeout(restartTimer);
    const deadline = now() + 6 * 3600 * 1000;
    const tick = () => {
      if (now() > deadline) { write(dir, { ...read(dir), phase: 'waiting_idle_timeout' }); return; }
      const blockers = busy();
      if (blockers.length) { restartTimer = setTimeout(tick, pollMs); restartTimer.unref?.(); return; }
      write(dir, { ...state, phase: 'restarting', boots: 0, restartAt: now() });
      log.info?.(`[自愈] 空闲，重启到 ${state.target.slice(0, 8)}`);
      Promise.resolve(restart()).catch(error => log.warn?.('[自愈] 重启失败：' + error.message));
    };
    tick();
  }
  async function update({ bundle, target, rolloutId, coordinator }) {
    const result = await applyBundle({ bundle, target });
    if (result.already) return { ok: true, commit: target, restarted: false, already: true };
    const state = { rolloutId, coordinator, previous: result.previous, target, phase: 'waiting_idle', at: now() };
    write(dir, state);
    scheduleRestart(state);
    return { ok: true, previous: result.previous, commit: target, waiting: busy() };
  }
  async function rollback({ to, reason = '协调节点要求回退' }) {
    const state = read(dir) || {};
    const previous = to || state.previous;
    if (!SHA.test(previous || '')) throw new Error('没有可回退的版本');
    await git(root, ['reset', '--keep', previous]);
    const next = { ...state, previous, target: previous, phase: 'waiting_idle', rollback: true, reason, at: now() };
    write(dir, next);
    scheduleRestart(next);
    return { ok: true, commit: previous };
  }
  // After a boot into a new commit: confirm once the node stays up and rejoins the cluster, else roll back.
  function watchBoot() {
    const state = read(dir);
    if (state?.phase !== 'booting') return;
    const startedAt = now();
    const check = async () => {
      const current = read(dir);
      if (current?.phase !== 'booting') return;
      if (connected()) {
        if (now() - startedAt >= confirmMs) { write(dir, { ...current, phase: 'confirmed', confirmedAt: now() }); log.info?.(`[自愈] 新版本 ${current.target.slice(0, 8)} 运行正常`); return; }
      } else if (now() - startedAt >= confirmMs * 2) {
        log.warn?.('[自愈] 新版本长时间未连上集群，自动回退');
        await rollback({ to: current.previous, reason: '新版本启动后长时间未连上集群' }).catch(error => log.warn?.(error.message));
        return;
      }
      confirmTimer = setTimeout(check, Math.min(10000, confirmMs / 6)); confirmTimer.unref?.();
    };
    check();
  }
  return {
    update, rollback, watchBoot,
    status: async () => ({ commit: await head().catch(() => commit || ''), ...(read(dir) || {}), busy: busy() }),
    stop() { clearTimeout(restartTimer); clearTimeout(confirmTimer); },
  };
}

module.exports = { bootGuard, createNodeUpdater, git, run };
