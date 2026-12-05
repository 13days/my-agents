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
const { git } = require('./node-update');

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

  async function waitConfirmed(id, target, since) {
    const deadline = now() + waitMs;
    while (now() < deadline) {
      await sleep(pollMs);
      let s; try { s = await call(id, 'selfheal.status', {}, { timeout: 8000 }); } catch { continue; } // restarting
      if (['rolled_back', 'rollback_failed'].includes(s?.phase)) throw new Error(s.reason || '节点已自动回退');
      if (s?.phase === 'waiting_idle_timeout') throw new Error('节点长时间有任务在跑，未能重启');
      if (s?.commit === target && s?.phase === 'confirmed' && (s.confirmedAt || 0) >= since) return s;
    }
    throw new Error('等待节点确认超时');
  }

  async function rollbackAll(done, reason) {
    const results = [];
    for (const item of done.reverse()) {
      try {
        if (item.id === selfId) await local.rollback({ to: item.previous, reason });
        else await call(item.id, 'selfheal.rollback', { to: item.previous, reason }, { timeout: 30000 });
        results.push(`${item.label} 已回退到 ${short(item.previous)}`);
      } catch (error) { results.push(`${item.label} 回退失败：${error.message}`); }
    }
    return results;
  }

  async function execute() {
    const { target, id: rolloutId } = state;
    const peers = members().filter(m => m.id !== selfId);
    const done = state.done || [];
    const order = [...peers.filter(m => !done.some(d => d.id === m.id))];
    const skipped = [];
    for (const member of order) {
      if (!member.online) { skipped.push(member.label); continue; }
      save({ phase: 'node', current: member.id });
      const since = now();
      try {
        const status = await call(member.id, 'selfheal.status', {}, { timeout: 8000 });
        const bundle = await bundleFor(status.commit, target);
        const timeout = Math.min(300000, 20000 + Math.ceil((bundle?.length || 0) / (64 * 1024)) * 1000);
        const result = await call(member.id, 'selfheal.update', { bundle, target, rolloutId, coordinator: selfId }, { timeout });
        done.push({ id: member.id, label: member.label, previous: result.previous || status.commit });
        save({ done });
        if (!result.already) await waitConfirmed(member.id, target, since);
        await notify({ stage: 'node', text: `${member.label} 已更新到 ${short(target)} 并确认运行正常${done.length === 1 ? '（灰度节点）' : ''}` });
      } catch (error) {
        const rolled = await rollbackAll(done, `${member.label} 更新失败：${error.message}`);
        save({ phase: 'failed', error: `${member.label}：${error.message}`, rolledBack: rolled });
        await notify({ stage: 'failed', text: `上线停止：${member.label} ${error.message}\n${rolled.join('\n') || '其他节点未改动'}` });
        return;
      }
    }
    let pushed = '';
    if (push) {
      try { await git(root, ['push', '--quiet', 'origin', `${target}:refs/heads/main`], 60000); pushed = '已推送到 GitHub main'; }
      catch (error) { pushed = 'GitHub 推送失败（' + error.message.slice(0, 120) + '），各节点已一致，稍后需手动推送'; }
    }
    save({ phase: 'self', pushed, skipped });
    const result = await local.update({ target, rolloutId, coordinator: selfId });
    if (result.already) return finish();
    done.push({ id: selfId, label: members().find(m => m.id === selfId)?.label || selfId, previous: result.previous });
    save({ done });
    // The process restarts when idle; resume() in the next process sends the final notice.
  }

  async function finish() {
    const nodes = await Promise.all(members().map(async m => {
      try { return { label: m.label, commit: m.id === selfId ? (await local.status()).commit : (await call(m.id, 'selfheal.status', {}, { timeout: 8000 })).commit }; }
      catch { return { label: m.label, commit: '' }; }
    }));
    const consistent = nodes.every(n => n.commit === state.target);
    save({ phase: 'done', nodes, consistent });
    await notify({ stage: 'done', text: `已全部上线 ${short(state.target)}${state.skipped?.length ? `（离线未更新：${state.skipped.join('、')}）` : ''}\n${nodes.map(n => `${n.label}：${short(n.commit) || '无法读取'}`).join('\n')}\n${consistent ? '各节点提交一致。' : '注意：有节点提交不一致。'}${state.pushed ? '\n' + state.pushed : ''}`, consistent });
  }

  function start({ target, reason = '', fixId = '' }) {
    if (!SHA.test(target || '')) throw new Error('目标提交无效');
    if (active || ['node', 'self'].includes(state?.phase) && now() - (state.updatedAt || 0) < waitMs) throw Object.assign(new Error('已有上线在进行中'), { status: 409 });
    state = null;
    save({ id: crypto.randomUUID(), target, reason, fixId, from: runningCommit, phase: 'starting', startedAt: now(), done: [] });
    active = execute().catch(error => { save({ phase: 'failed', error: error.message }); return notify({ stage: 'failed', text: '上线异常：' + error.message }); }).finally(() => { active = null; });
    return state;
  }

  // Called once at startup: finish a rollout whose last step restarted this process.
  async function resume() {
    if (state?.phase !== 'self') return;
    if (runningCommit !== state.target) {
      const s = await local.status().catch(() => ({}));
      if (s.phase === 'rolled_back' || s.rollback) { save({ phase: 'failed', error: '协调节点新版本启动失败，已回退' }); return notify({ stage: 'failed', text: '协调节点启动新版本失败并已自动回退，其他节点仍在新版本，请检查。' }); }
      return;
    }
    for (let i = 0; i < 60; i++) { const s = await local.status().catch(() => ({})); if (s.phase === 'confirmed') return finish(); if (s.phase === 'rolled_back') break; await sleep(pollMs); }
  }

  return { start, resume, status: () => state, busy: () => !!active };
}

module.exports = { createRollout };
