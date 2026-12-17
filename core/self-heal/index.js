// Self-healing loop: detect → draft fix → owner approves in Feishu → canary
// rollout with automatic rollback. Every panel records failures; the IM leader
// is the coordinator that owns the ledger, runs fixes and drives rollouts.
const fs = require('fs');
const path = require('path');
const { atomicWriteJson } = require('../safe-fs');
const { createIncidents } = require('./incidents');
const { createFixer } = require('./fixer');
const { createRollout } = require('./rollout');
const { createNodeUpdater } = require('./node-update');

const DEFAULTS = { enabled: true, autoFix: true, threshold: 2, maxPerDay: 6, cooldownMs: 6 * 3600 * 1000, engine: 'claude' };

function createSelfHeal({ dir, root, components, selfId, runningCommit, isCoordinator, leader, network, members, startTask, waitTask, notifyOwner, busy, setDraining, restart, connected, log = console, now = Date.now }) {
  const configFile = path.join(dir, 'panel-selfheal.json');
  const readConfig = () => { try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configFile, 'utf8')) }; } catch { return { ...DEFAULTS }; } };
  let config = readConfig();
  const incidentsFile = path.join(dir, 'panel-selfheal-incidents.json');
  const incidents = createIncidents({ load: () => { try { return JSON.parse(fs.readFileSync(incidentsFile, 'utf8')); } catch { return null; } }, save: value => atomicWriteJson(incidentsFile, value, { mode: 0o600 }), now });
  const local = createNodeUpdater({ dir, root, components, busy, setDraining, restart, connected, commit: runningCommit, log });

  const card = async ({ card: build, messageId }) => notifyOwner({ build: owner => build(owner, selfId), messageId });
  const rollout = createRollout({
    dir, root, selfId, runningCommit, members, local, log, now,
    call: (id, method, params, opts) => network.call(id, method, params, opts),
    notify: async event => {
      if (await fixer.onRollout(event, rollout.status()).catch(() => false)) return;
      const title = { done: '上线完成', failed: '上线失败', node: '上线进展' }[event.stage] || '上线';
      await notifyOwner({ build: () => ({ config: { wide_screen_mode: true }, header: { template: event.stage === 'failed' ? 'red' : event.stage === 'done' ? 'green' : 'blue', title: { tag: 'plain_text', content: '自愈 · ' + title } }, elements: [{ tag: 'div', text: { tag: 'plain_text', content: event.text.slice(0, 3000) } }] }) }).catch(() => {});
    },
  });
  const fixer = createFixer({ dir, root, incidents, config: () => config, rollout, log, now,
    startTask: input => startTask({ ...input, engine: config.engine }), waitTask, notify: card });

  // Every panel reports here; followers forward to the coordinator.
  const pending = [];
  let forwarding = false;
  async function forward() {
    if (forwarding) return; forwarding = true;
    try {
      while (pending.length) {
        const to = leader();
        if (!to || to === selfId || !network) break;
        const batch = pending.splice(0, 20);
        try { await network.call(to, 'selfheal.report', { items: batch }, { timeout: 5000 }); }
        catch { pending.unshift(...batch); break; }
      }
    } finally { forwarding = false; }
  }
  function report(input) {
    if (!config.enabled || !input?.message) return;
    if (input.sessionId && fixer.isFixerSession(input.sessionId)) return;
    const item = { ...input, machineId: input.machineId || selfId };
    if (isCoordinator()) { const recorded = incidents.record(item); fixer.consider(recorded); return; }
    pending.push(item); if (pending.length > 200) pending.splice(0, pending.length - 200);
    forward().catch(() => {});
  }
  const retry = setInterval(() => { if (pending.length) forward().catch(() => {}); }, 15000); retry.unref?.();

  function saveConfig(patch) {
    const allowed = ['enabled', 'autoFix', 'threshold', 'maxPerDay', 'engine'];
    const next = { ...config };
    for (const key of allowed) if (key in (patch || {})) next[key] = patch[key];
    if (typeof next.enabled !== 'boolean' || typeof next.autoFix !== 'boolean' || !Number.isInteger(next.threshold) || next.threshold < 1 || !Number.isInteger(next.maxPerDay) || next.maxPerDay < 0) throw Object.assign(new Error('自愈配置无效'), { status: 400 });
    config = next; atomicWriteJson(configFile, config, { mode: 0o600 });
    return config;
  }

  function register(net) {
    if (!net) return;
    net.handle('selfheal.report', (_, { items }) => { for (const item of (items || []).slice(0, 50)) { if (isCoordinator()) fixer.consider(incidents.record(item)); } return { ok: true }; });
    net.handle('selfheal.status', () => local.status());
    net.handle('selfheal.update', (_, input) => local.update(input));
    net.handle('selfheal.rollback', (_, input) => local.rollback(input || {}));
    net.handle('selfheal.review', (_, { id, decision }) => fixer.review(id, decision));
    net.handle('selfheal.config', (_, patch) => saveConfig(patch));
  }

  async function review(value, sender, owner) {
    if (owner && sender !== owner) throw new Error('只有机器人主人可以审批自愈修复');
    if (value.coordinator && value.coordinator !== selfId) return network.call(value.coordinator, 'selfheal.review', { id: value.id, decision: value.decision }, { timeout: 60000 });
    return fixer.review(value.id, value.decision);
  }

  // Rolling out an arbitrary commit (e.g. after a manual merge) uses the same canary path.
  function deploy({ target }) {
    if (!isCoordinator()) throw Object.assign(new Error('请在集群协调节点上发起上线'), { status: 409 });
    return rollout.start({ target, reason: '手动上线' });
  }

  function start() {
    local.watchBoot();
    setTimeout(() => rollout.resume().catch(error => log.warn?.('[自愈] ' + error.message)), 15000).unref?.();
  }

  return {
    report, register, review, deploy, start, saveConfig,
    config: () => config,
    status: async () => ({ config, node: await local.status(), rollout: rollout.status(), incidents: incidents.list().slice(0, 50), fixes: fixer.list().slice(0, 30), coordinator: isCoordinator() }),
    fix: id => fixer.fix(id),
    stop() { clearInterval(retry); local.stop(); incidents.flush(); },
  };
}

module.exports = { createSelfHeal, DEFAULTS };
