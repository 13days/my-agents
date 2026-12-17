// Coordinator side of a cluster rollout: canary first, then the remaining
// panels, the coordinator itself last. Each node must confirm it came back up
// and rejoined the cluster before the next one starts. A failure rolls back
// every node already updated and stops. State survives the coordinator's own
// restart so the final notice is still sent.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { atomicWriteJson } = require('../safe-fs');
const { git, reserveDeployment } = require('./node-update');

const running = s => s.releaseCommit ?? s.runningCommit ?? s.commit;
const disk = s => s.diskCommit ?? s.commit;
const atTarget = (s, target) => running(s) === target && disk(s) === target;
const failed = s => s.rollback || ['rolled_back', 'rollback_failed', 'restart_failed', 'waiting_idle_timeout'].includes(s.phase);

const SHA = /^[a-f0-9]{40}$/;

function createRollout({ dir, root, selfId, runningCommit, members, call, local, notify = async () => {}, now = Date.now, log = console, pollMs = 5000, waitMs = 6.5 * 3600 * 1000, push = true }) {
  const file = path.join(dir, 'panel-selfheal-rollout.json');
  let state = null; try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  let active = null;
  const save = patch => { state = { ...state, ...patch, updatedAt: now() }; atomicWriteJson(file, state, { mode: 0o600 }); return state; };
  const sleep = ms => new Promise(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });
  const short = sha => String(sha || '').slice(0, 8);

  async function bundleFor(peerCommit, target) {
    if (peerCommit === target) return null;
    if (SHA.test(peerCommit || '')) {
      try { await git(root, ['cat-file', '-e', peerCommit + '^{commit}']); await git(root, ['merge-base', '--is-ancestor', peerCommit, target]); }
      catch { throw new Error(`节点版本 ${short(peerCommit)} 与目标不在同一条历史上，请先手动处理`); }
    }
    await git(root, ['update-ref', 'refs/selfheal/out', target]);
    const out = path.join(os.tmpdir(), `my-agents-rollout-${crypto.randomUUID()}.bundle`);
    try {
      await git(root, ['bundle', 'create', out, 'refs/selfheal/out', ...(SHA.test(peerCommit || '') ? ['^' + peerCommit] : [])], 300000);
      return fs.readFileSync(out).toString('base64');
    } finally { fs.rmSync(out, { force: true }); }
  }

  async function waitConfirmed(id, target, rolloutId) {
    const deadline = now() + waitMs;
    while (now() < deadline) {
      await sleep(pollMs);
      let s; try { s = await call(id, 'selfheal.status', {}, { timeout: 8000 }); } catch { continue; } // restarting
      if (!s || s.rolloutId !== rolloutId) continue;
      if (failed(s)) throw new Error(s.reason || '节点未能重启或已回退');
      if (s.phase === 'confirmed' && atTarget(s, target)) return s;
    }
    throw new Error('等待节点确认超时');
  }

  async function rollbackAll(done, reason) {
    const results = [];
    for (const item of [...done].reverse()) {
      try {
        const s = await call(item.id, 'selfheal.status', {}, { timeout: 8000 });
        if (s.rolloutId !== state.id || s.rollback || (disk(s) !== state.target && !(s.deferred && disk(s) === item.previous)) || s.previous !== item.previous) {
          results.push(`${item.label} 状态已变化，跳过回退`);
          continue;
        }
        await call(item.id, 'selfheal.rollback', { rolloutId: state.id, target: state.target, to: item.previous, reason }, { timeout: 30000 });
        results.push(`${item.label} 已请求回退到 ${short(item.previous)}`);
      } catch (error) { results.push(`${item.label} 回退失败：${error.message}`); }
    }
    return results;
  }

  async function execute(reservation) {
    const { target, id: rolloutId } = state;
    const peers = members().filter(m => m.id !== selfId);
    const done = state.done || [];
    const order = [...peers.filter(m => !done.some(d => d.id === m.id))];
    const skipped = [];
    let canary = true;
    for (const member of order) {
      if (!member.online) { skipped.push(member.label); continue; }
      save({ phase: 'node', current: member.id });
      try {
        const status = await call(member.id, 'selfheal.status', {}, { timeout: 8000 });
        if (!SHA.test(disk(status))) throw Error('无法确认节点磁盘版本');
        const bundle = await bundleFor(disk(status), target);
        const timeout = Math.min(300000, 20000 + Math.ceil((bundle?.length || 0) / (64 * 1024)) * 1000);
        const result = await call(member.id, 'selfheal.update', { bundle, target, rolloutId, coordinator: selfId }, { timeout });
        if (result.already) {
          if (!atTarget(status, target)) throw Error('节点未确认运行目标版本');
          continue;
        }
        if (!result.restartOnly && SHA.test(result.previous) && result.previous !== target) {
          done.push({ id: member.id, label: member.label, previous: result.previous });
          save({ done });
        }
        await waitConfirmed(member.id, target, rolloutId);
      } catch (error) {
        const rolled = await rollbackAll(done, `${member.label} 更新失败：${error.message}`);
        save({ phase: 'failed', error: `${member.label}：${error.message}`, rolledBack: rolled });
        await notify({ stage: 'failed', text: `上线停止：${member.label} ${error.message}\n${rolled.join('\n') || '其他节点未改动'}` });
        return;
      }
      try { await notify({ stage: 'node', text: `${member.label} 已更新到 ${short(target)} 并确认运行正常${canary ? '（灰度节点）' : ''}` }); }
      catch (error) { log.warn?.(error.message); }
      canary = false;
    }
    let pushed = '';
    if (push) {
      try { await git(root, ['push', '--quiet', 'origin', `${target}:refs/heads/main`], 60000); pushed = '已推送到 GitHub main'; }
      catch (error) { pushed = 'GitHub 推送失败（' + error.message.slice(0, 120) + '），各节点已一致，稍后需手动推送'; }
    }
    save({ phase: 'self', pushed, skipped });
    const result = await local.update({ target, rolloutId, coordinator: selfId }, reservation);
    if (result.already || result.confirmed) return finish();
    if (result.component) {
      const deadline = now() + waitMs;
      while (now() < deadline) {
        await sleep(pollMs);
        const current = await local.status();
        if (current.rolloutId !== rolloutId || failed(current)) throw Error(current.reason || '组件更新失败');
        if (current.phase === 'confirmed' && atTarget(current, target)) return finish();
      }
      throw Error('等待本机组件确认超时');
    }
    if (!result.restartOnly && result.previous !== target) {
      done.push({ id: selfId, label: members().find(m => m.id === selfId)?.label || selfId, previous: result.previous });
      save({ done });
    }
    // The process restarts when idle; resume() in the next process sends the final notice.
  }

  async function finish() {
    const nodes = await Promise.all(members().map(async m => {
      try {
        const s = m.id === selfId ? await local.status() : await call(m.id, 'selfheal.status', {}, { timeout: 8000 });
        return { label: m.label, commit: running(s), diskCommit: disk(s) };
      } catch { return { label: m.label, commit: '' }; }
    }));
    const consistent = nodes.every(n => atTarget(n, state.target));
    save({ phase: 'done', nodes, consistent });
    await notify({ stage: 'done', text: `${consistent ? '已全部上线' : '上线核对未通过'} ${short(state.target)}${state.skipped?.length ? `（离线未更新：${state.skipped.join('、')}）` : ''}\n${nodes.map(n => `${n.label}：${short(n.commit) || '无法读取'}`).join('\n')}\n${consistent ? '各节点提交一致。' : '注意：有节点提交不一致。'}${state.pushed ? '\n' + state.pushed : ''}`, consistent });
  }

  function start({ target, reason = '', fixId = '' }) {
    if (!SHA.test(target || '')) throw new Error('目标提交无效');
    if (active || ['node', 'self'].includes(state?.phase) && now() - (state.updatedAt || 0) < waitMs) throw Object.assign(new Error('已有上线在进行中'), { status: 409 });
    const release = reserveDeployment(dir);
    state = null;
    try { save({ id: crypto.randomUUID(), target, reason, fixId, from: runningCommit, phase: 'starting', startedAt: now(), done: [] }); }
    catch (error) { release(); throw error; }
    active = execute(release).catch(error => { save({ phase: 'failed', error: error.message }); return notify({ stage: 'failed', text: '上线异常：' + error.message }); }).finally(() => { release(); active = null; });
    return state;
  }

  // Called once at startup: finish a rollout whose last step restarted this process.
  async function resume() {
    if (active || state?.phase !== 'self') return;
    const { id, target } = state;
    for (let i = 0; i < 60; i++) {
      const s = await local.status().catch(() => ({}));
      if (state.id !== id || state.phase !== 'self' || s.rolloutId !== id) return;
      if (failed(s)) {
        save({ phase: 'failed', error: s.reason || '协调节点新版本启动失败' });
        return notify({ stage: 'failed', text: state.error + '，请核对各节点版本。' });
      }
      if (runningCommit !== target) return;
      if (s.phase === 'confirmed' && atTarget(s, target)) return finish();
      await sleep(pollMs);
    }
  }

  return { start, resume, status: () => state, busy: () => !!active };
}

module.exports = { createRollout };
