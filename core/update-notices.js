const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');

const day = 24 * 60 * 60 * 1000;
const minute = 60000;
const method = 'updates.reserveNotice';

// One allowance covers all bots. Requiring overlapping majorities to record the
// attempt before sending prevents two successive IM leaders from spending it.
function createUpdateNotices({ dir, cluster, network, now = Date.now, recipient }) {
  const file = path.join(dir, 'panel-update-notice.json');
  let sending = false;
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  }
  function eligible(last, release) {
    return last.sent !== release && !(now() < last.nextAt) && !(now() < last.holdUntil);
  }
  function record({ id, release, stage }) {
    const last = read();
    let next;
    if (stage === 'hold' && eligible(last, release)) {
      next = { ...last, id, release, holdUntil: now() + minute };
    } else if (last.id === id && last.release === release) {
      if (stage === 'attempt' && now() < last.holdUntil) {
        // Include transport acknowledgment time in the allowance if the sender crashes.
        next = { ...last, holdUntil: 0, nextAt: now() + day + minute };
      } else if (stage === 'sent' && last.nextAt && !last.holdUntil) {
        next = { ...last, sent: release, nextAt: now() + day };
      }
    }
    if (!next) return false;
    atomicWriteJson(file, next);
    return true;
  }
  network?.handle(method, (from, input) => {
    if (from !== cluster.status().leader || !input || typeof input.id !== 'string' || input.id.length > 64 ||
        typeof input.release !== 'string' || input.release.length > 100) return false;
    return record(input);
  });
  return async function dispatch(state) {
    if (sending || !state.target || !cluster.canStart()) return;
    const release = (state.source === 'git' ? 'github:' : 'npm:') + state.target;
    if (!eligible(read(), release)) return;
    const send = recipient();
    if (!send) return;
    sending = true;
    try {
      const id = randomUUID(), info = cluster.status();
      const peers = (info.members || []).filter(m => !m.witness && m.id !== info.nodeId);
      async function quorum(stage) {
        const input = { id, release, stage };
        if (!cluster.canStart() || !record(input)) return false;
        const votes = await Promise.all(peers.map(m => network.call(m.id, method, input, { timeout: 4000 }).catch(() => false)));
        return cluster.canStart() && 1 + votes.filter(v => v === true).length > (1 + peers.length) / 2;
      }
      if (!await quorum('hold') || !await quorum('attempt')) return;
      const label = state.source === 'git' ? 'GitHub main · ' + state.target.slice(0, 8) : 'v' + state.target;
      await send('my-agents 有更新（' + label + '）。打开面板，点击左下角「有可用更新」查看并更新。');
      await quorum('sent');
    } finally { sending = false; }
  };
}
module.exports = { createUpdateNotices };
