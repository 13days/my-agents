'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteJson } = require('../safe-fs');

// Local capabilities only: never use the replicated session directory or configuration export.
function createStore(dir, now) {
  const file = path.join(dir, 'collaboration.json');
  let state = { hosted:[], joined:[] };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(saved.hosted) || !Array.isArray(saved.joined)) throw new Error('协作记录不可用');
    state = saved;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const live = row => row.expiresAt > now();
  const list = side => state[side].filter(live);
  const get = (side, id) => state[side].find(row => row.id === id && live(row));

  // Synchronous copy-on-write. Do not publish a key rotation or decision until durable.
  function commit(next) {
    atomicWriteJson(file, next, { mode:0o600, dirMode:0o700, fsync:true });
    state = next;
  }
  function configure(relay) {
    // Disabling must revoke every relay capability in the same durable write.
    const hosted = list('hosted').filter(row => relay || row.mode !== 'relay');
    commit({ hosted, joined:list('joined'), relay });
  }
  function put(side, id, row) {
    const next = { hosted:list('hosted'), joined:list('joined'), relay:state.relay };
    const rows = next[side];
    const index = rows.findIndex(item => item.id === id);
    if (index < 0) {
      if (row) rows.push(row);
    } else if (row) rows[index] = row;
    else rows.splice(index, 1);
    if (rows.length > 32) throw Object.assign(new Error('协作数量已达上限，请先移除旧协作'), { status:429 });
    commit(next);
  }
  for (const member of list('hosted')) {
    if (member.requests.some(item => item.state === 'sending')) {
      const requests = member.requests.map(item => item.state === 'sending' ? { ...item, state:'unknown' } : item);
      put('hosted', member.id, { ...member, requests });
    }
  }
  return { get, list, put, configure, relay:() => state.relay };
}
module.exports = { createStore };
