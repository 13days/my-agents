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

// One panel process per data directory. Reserve before the first await; once a
// node update is staged, its journal keeps the gate closed across the restart.
const deployments = new Map();
function reserveDeployment(dir, { parent, rollback = false } = {}) {
  const key = path.resolve(dir);
  if (parent && deployments.get(key) === parent) return () => {};
  if (deployments.has(key) || !rollback && ['waiting_idle', 'restarting', 'booting'].includes(read(dir)?.phase)) {
    throw Object.assign(new Error('已有更新或上线正在进行'), { status: 409 });
  }
  const release = () => { if (deployments.get(key) === release) deployments.delete(key); };
  deployments.set(key, release);
  return release;
}

// Synchronous admission hook. Only an explicitly empty blocker list or false
// means idle. Close ingress, then recheck work that raced us.
function createDrain(busy, setDraining) {
  let draining = false;
  function idle() {
    const blockers = busy();
    return blockers === false || Array.isArray(blockers) && blockers.length === 0;
  }
  function drain(value) {
    if (value === draining) return;
    draining = value;
    setDraining?.(value);
  }
  return { idle, drain };
}

function canRestore(state) {
  return !state.rollback && !state.restartOnly && SHA.test(state.previous) && SHA.test(state.target) && state.previous !== state.target;
}

// Runs first thing at startup, before the rest of the panel loads. Synchronous on purpose.
function bootGuard({ dir, root, now = Date.now, exec = require('child_process').execFileSync, log = console }) {
  const state = read(dir);
  if (!['waiting_idle', 'restarting', 'booting'].includes(state?.phase)) return state;
  const check = args => exec('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','ignore'], timeout: 5000 });
  const boots = (state.boots || 0) + 1;
  try {
    const disk = check(['rev-parse', 'HEAD']).trim();
    if (state.deferred && state.phase === 'waiting_idle' && disk === state.previous) {
      // Objects were fetched but the live checkout was never touched.
      write(dir, { ...state, phase:'restart_failed', reason:'等待排空时服务已重启，未安装目标版本' });
      return read(dir);
    }
    if (disk !== state.target) throw Error('磁盘版本已变化，停止启动保护');
    if (boots > MAX_BOOTS) {
      if (!canRestore(state)) throw Error('本次重启没有可安全回退的提交');
      check(['diff', '--quiet', 'HEAD', '--']);
      exec('git', ['reset', '--keep', state.previous], { cwd: root, stdio: 'ignore', timeout: 60000 });
      write(dir, { ...state, phase: 'rolled_back', reason: `新版本连续 ${MAX_BOOTS} 次启动失败，已回退`, at: now() });
      log.warn?.(`[自愈] 新版本 ${state.target.slice(0, 8)} 连续启动失败，已回退到 ${state.previous.slice(0, 8)}`);
      return { ...read(dir), justRolledBack: true };
    }
    write(dir, { ...state, phase: 'booting', boots, bootAt: now() });
  } catch (error) { write(dir, { ...state, phase: 'rollback_failed', reason: error.message, at: now() }); }
  return read(dir);
}

function createNodeUpdater({ dir, root, components, busy, restart, connected, commit, setDraining, now = Date.now, log = console, confirmMs = CONFIRM_MS, pollMs = 3000 }) {
  let restartTimer, confirmTimer, stopped = false, pending, activating = false;
  const { idle, drain } = createDrain(busy, setDraining);
  const head = () => git(root, ['rev-parse', 'HEAD']);
  async function checkClean() {
    if (await git(root, ['status', '--porcelain', components ? '--untracked-files=normal' : '--untracked-files=no'])) throw new Error('本机仓库有未提交的改动，请先处理后再更新');
  }
  async function restore(state) {
    if (!canRestore(state)) throw Error('没有可回退的版本');
    await checkClean();
    if (await head() !== state.target) throw Error('磁盘版本已变化，拒绝回退');
    await git(root, ['reset', '--keep', state.previous]);
  }
  async function applyBundle({ bundle, target }, install = false) {
    if (!SHA.test(target || '')) throw new Error('目标提交无效');
    const current = await head();
    if (current === target) {
      if ((components?.release() ?? commit ?? current) === target) return { already: true };
      await checkClean();
      return { previous: current, target, restartOnly: true };
    }
    if (bundle) {
      const file = path.join(os.tmpdir(), `my-agents-selfheal-${process.pid}-${Date.now()}.bundle`);
      fs.writeFileSync(file, Buffer.from(bundle, 'base64'), { mode: 0o600 });
      try { await git(root, ['fetch', '--quiet', '--no-tags', file, '+refs/selfheal/out:refs/selfheal/incoming'], 120000); }
      finally { fs.rmSync(file, { force: true }); }
    }
    await git(root, ['cat-file', '-e', target + '^{commit}']);
    try { await git(root, ['merge-base', '--is-ancestor', current, target]); }
    catch { throw new Error('目标提交不是当前版本的后续版本，拒绝覆盖本机改动'); }
    await checkClean();
    // A new lazy worker or crash recovery must never import a shared change
    // from disk while an older daemon still owns live work. Fetch first, but
    // defer the checkout itself until the appropriate admission gate is held.
    if (components && !install) {
      const component = await components.canSwitch(current, target);
      if (!component || !components.available(component)) return { previous:current, target, component, deferred:true };
    }
    const changed = (await git(root, ['diff', '--name-only', current, target])).split('\n').filter(Boolean);
    if (stopped || await head() !== current) throw Error('磁盘版本已变化，停止更新');
    await git(root, ['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', target]);
    if (await head() !== target) throw Error('Git 提交校验失败');
    try {
      for (const file of changed.filter(name => name.endsWith('.js') && fs.existsSync(path.join(root, name)))) await run(root, process.execPath, ['--check', file], 20000);
      if (changed.some(name => name === 'package.json' || name === 'package-lock.json')) await run(root, 'npm', ['install', '--no-package-lock', '--no-audit', '--no-fund'], 300000);
    } catch (error) {
      await restore({ previous: current, target });
      throw new Error('新版本预检失败，已恢复：' + error.message);
    }
    return { previous: current, target };
  }
  // Poll blockers cheaply. Re-read HEAD only when idle; a rollback can cancel
  // the pending restart while that read is in flight.
  function scheduleRestart(state) {
    pending = state;
    const retry = () => { restartTimer = setTimeout(tick, pollMs); restartTimer.unref?.(); };
    const tick = async () => {
      if (stopped || pending !== state) return;
      try {
        if (now() - state.at > 6 * 3600 * 1000) { write(dir, { ...state, phase: 'waiting_idle_timeout' }); return; }
        if (state.component ? !components.available(state.component) : !idle()) return retry();
        const disk = await head();
        if (stopped || pending !== state) return;
        if (state.deferred) {
          if (disk !== state.previous) throw Error('等待期间磁盘版本已变化，取消安装');
          if (state.component) {
            if (!components.available(state.component)) return retry();
          } else {
            drain(true);
            if (!idle()) { drain(false); return retry(); }
          }
          activating = true;
          try {
            await applyBundle({target:state.target}, true);
            state.deferred = false;
            write(dir,state);
          } finally { activating = false; }
          if (stopped || pending !== state) return;
        } else if (disk !== state.target) throw Error('磁盘版本已变化，取消重启');
        if (state.component) {
          activating = true;
          try { if (!await components.activate(state.component, state.target)) return retry(); }
          finally { activating = false; }
          if (stopped || pending !== state) return;
          write(dir, { ...state, phase:state.rollback ? 'rolled_back' : 'confirmed', confirmedAt:now() });
          return;
        }
        drain(true);
        if (!idle()) { drain(false); return retry(); }
        write(dir, { ...state, phase: 'restarting', boots: 0, restartAt: now() });
        log.info?.(`[自愈] 空闲，重启到 ${state.target.slice(0, 8)}`);
        await restart();
      } catch (error) {
        if (pending !== state) return;
        drain(false);
        write(dir, { ...state, phase: 'restart_failed', reason: error.message });
        log.warn?.('[自愈] 重启失败：' + error.message);
      }
    };
    tick();
  }
  async function update({ bundle, target, rolloutId, coordinator }, parent) {
    const release = reserveDeployment(dir, { parent });
    try {
      const from = components?.release();
      const result = await applyBundle({ bundle, target });
      if (result.already) return { ok: true, commit: target, restarted: false, already: true };
      const state = { rolloutId, coordinator, ...result, phase: 'waiting_idle', at: now() };
      if (result.deferred) {
        write(dir, state);
        scheduleRestart(state);
        return { ok:true, ...result, commit:target, waiting:busy() };
      }
      const component = from && (result.restartOnly || result.previous === from) && await components.canSwitch(from, target);
      if (component) {
        state.component = component;
        write(dir, state);
        try {
          if (!await components.activate(component, target)) {
            scheduleRestart(state);
            return { ok:true, ...result, commit:target, component, waiting:busy() };
          }
          write(dir, { ...state, phase:'confirmed', confirmedAt:now() });
          return { ok:true, ...result, commit:target, component, confirmed:true };
        } catch (error) {
          write(dir, { ...state, phase:'restart_failed', reason:error.message });
          throw error;
        }
      }
      write(dir, state);
      scheduleRestart(state);
      return { ok: true, ...result, commit: target, waiting: busy() };
    } finally { release(); }
  }
  async function rollback({ to, target, rolloutId, reason = '协调节点要求回退' }) {
    const release = reserveDeployment(dir, { rollback: true });
    try {
      if (activating) throw Error('组件正在切换，请在确认结果后回退');
      const state = read(dir);
      if (!state || state.rolloutId !== rolloutId || (target && target !== state.target) || (to && to !== state.previous) ||
          !['waiting_idle', 'waiting_idle_timeout', 'restart_failed', 'booting', 'confirmed'].includes(state.phase) || !canRestore(state)) {
        throw Error('回退请求与当前上线不符');
      }
      pending = null;
      clearTimeout(restartTimer);
      clearTimeout(confirmTimer);
      if (state.deferred && await head() === state.previous) {
        write(dir, { ...state, phase:'rolled_back', rollback:true, reason, at:now() });
        return { ok:true, commit:state.previous };
      }
      try { await restore(state); }
      catch (error) { write(dir, { ...state, phase: 'rollback_failed', reason: error.message }); throw error; }
      if (components && state.component && components.release() === state.target && await components.classify(state.previous, state.target) === state.component) {
        try {
          if (!await components.activate(state.component, state.previous)) {
            const next = { ...state, target:state.previous, phase:'waiting_idle', rollback:true, reason, at:now() };
            write(dir, next); scheduleRestart(next);
            return { ok:true, commit:state.previous };
          }
          write(dir, { ...state, phase:'rolled_back', rollback:true, reason, at:now() });
          return { ok:true, commit:state.previous };
        } catch (error) {
          write(dir, { ...state, phase:'rollback_failed', reason:error.message });
          throw error;
        }
      }
      // Cancelling a queued update often restores the very build still running.
      const phase = (components?.release() ?? commit) === state.previous ? 'rolled_back' : 'waiting_idle';
      const next = { ...state, component:undefined, target: state.previous, phase, rollback: true, reason, boots: 0, at: now() };
      write(dir, next);
      if (phase === 'waiting_idle') scheduleRestart(next);
      return { ok: true, commit: next.target };
    } finally { release(); }
  }
  // After a boot into a new commit: confirm once the node stays up and rejoins the cluster, else roll back.
  function watchBoot() {
    const state = read(dir);
    if (state?.phase !== 'booting') return;
    if (commit != null && commit !== state.target) {
      write(dir, { ...state, phase: 'restart_failed', reason: '运行版本与目标不符' });
      return;
    }
    const startedAt = now();
    const check = async () => {
      const current = read(dir);
      if (stopped || current?.phase !== 'booting' || current.rolloutId !== state.rolloutId || current.target !== state.target) return;
      if (connected()) {
        if (now() - startedAt >= confirmMs) { write(dir, { ...current, phase: 'confirmed', confirmedAt: now() }); log.info?.(`[自愈] 新版本 ${current.target.slice(0, 8)} 运行正常`); return; }
      } else if (now() - startedAt >= confirmMs * 2) {
        const reason = '新版本启动后长时间未连上集群';
        if (!canRestore(current)) { write(dir, { ...current, phase: 'rollback_failed', reason }); return; }
        await rollback({ to: current.previous, rolloutId: current.rolloutId, reason }).catch(error => log.warn?.(error.message));
        return;
      }
      confirmTimer = setTimeout(check, Math.min(10000, confirmMs / 6)); confirmTimer.unref?.();
    };
    check();
  }
  return {
    update, rollback, watchBoot,
    async status() {
      const diskCommit = await head().catch(() => '');
      const runningCommit = commit ?? diskCommit;
      return { ...read(dir), commit: runningCommit, runningCommit, diskCommit, busy: busy(),
        ...(components && { releaseCommit:components.release(), components:components.status() }) };
    },
    stop() { stopped = true; pending = null; clearTimeout(restartTimer); clearTimeout(confirmTimer); drain(false); },
  };
}

module.exports = { bootGuard, createNodeUpdater, git, run, reserveDeployment, createDrain };
