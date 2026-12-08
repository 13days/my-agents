const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');
const { validId } = require('./session-links');

function createSessionTags(dir) {
  const file = path.join(dir, 'panel-session-tags.json');
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return { revision: 0, tags: [] }; throw error; }
  }
  function save(catalog) {
    catalog.revision++;
    atomicWriteJson(file, catalog);
    return catalog;
  }
  function attachFeishu({ sessionId, appId, chatId, chatType, chatName, resolveNameOnly = false }) {
    if (!validId(sessionId) || !['group','p2p'].includes(chatType) || !chatId || !appId) throw Error('无效的飞书来源');
    const group = chatType === 'group';
    const origin = group ? createHash('sha256').update(JSON.stringify([appId, chatId])).digest('hex') : 'p2p';
    const catalog = read();
    let tag = catalog.tags.find(row => row.feishuOrigin === origin);
    const title = group && typeof chatName === 'string' && chatName !== chatId
      ? chatName.normalize('NFKC').replace(/[\s\u0000-\u001f\u007f]+/gu, ' ').trim() : '';
    if (resolveNameOnly && (!tag?.awaitingGroupName || !title)) return;
    let changed = false;
    if (!tag || (tag.awaitingGroupName && title)) {
      let snippet = '', count = 0;
      for (const { segment } of new Intl.Segmenter().segment(title)) {
        if (count++ === 12 || snippet.length + segment.length > 32) { snippet += '…'; break; }
        snippet += segment;
      }
      const base = '飞书 · ' + (snippet || (group ? '群聊' : '私聊'));
      let name = base, suffix = 1;
      const names = new Set(catalog.tags.filter(row => row !== tag).map(row => row.name.toLowerCase()));
      while (names.has(name.toLowerCase())) name = base + ' (' + ++suffix + ')';
      if (!tag) { tag = { id: randomUUID(), feishuOrigin: origin, sessions: [] }; catalog.tags.push(tag); }
      tag.name = name;
      tag.awaitingGroupName = group && !title;
      changed = true;
    }
    if (!resolveNameOnly && !tag.sessions.includes(sessionId)) { tag.sessions.push(sessionId); changed = true; }
    if (changed) save(catalog);
  }
  function apply({ action, id, name, sessions = [] }) {
    const catalog = read();
    let tag = catalog.tags.find(tag => tag.id === id);
    if (!['create', 'rename', 'delete', 'attach', 'detach'].includes(action)) throw Error('未知标签操作');
    if (!tag && action !== 'create') throw Error('标签已被删除，请重新打开标签列表');
    if (!Array.isArray(sessions) || sessions.some(key => !validId(key))) throw Error('无效的会话 ID');
    let changed = false;
    if (action === 'create' || action === 'rename') {
      name = typeof name === 'string' ? name.normalize('NFKC').trim() : '';
      if (!name || name.length > 48 || /[\x00-\x1f\x7f]/.test(name)) throw Error('标签名需为 1 到 48 个字符，且不能包含控制字符');
      const existing = catalog.tags.find(t => t.name.toLowerCase() === name.toLowerCase());
      if (action === 'create') {
        tag = existing;
        if (!tag) {
          tag = { id: randomUUID(), name, sessions: [] };
          catalog.tags.push(tag);
          changed = true;
        }
      } else {
        if (existing && existing !== tag) throw Error('已有同名标签');
        changed = tag.name !== name;
        if (changed) delete tag.awaitingGroupName;
        tag.name = name;
      }
    }
    if (action === 'attach' || action === 'detach' || (action === 'create' && sessions.length)) {
      if (!sessions.length) throw Error('请选择一个会话');
      // The first key is the handoff root. Remove old stage bindings in the same write.
      const stages = new Set(sessions);
      const keep = tag.sessions.filter(key => !stages.has(key));
      if (action !== 'detach') keep.push(sessions[0]);
      if (keep.length !== tag.sessions.length || (action !== 'detach' && !tag.sessions.includes(sessions[0]))) {
        tag.sessions = keep;
        changed = true;
      }
    }
    if (action === 'delete') {
      catalog.tags = catalog.tags.filter(t => t !== tag);
      changed = true;
    }
    return changed ? save(catalog) : catalog;
  }
  return { read, apply, attachFeishu };
}

// Derives read-only per-machine tags from the session list so every conversation (including
// existing history) automatically carries its execution machine's name without bloating the
// persisted tag catalog or cluster snapshots.
function mergeMachineTags(catalog, sessions = [], machineLabels = {}) {
  const base = catalog || { revision: 0, tags: [] };
  const existingNames = new Set((base.tags || []).map(tag => String(tag.name || '').toLowerCase()));
  const byMachine = new Map();
  for (const row of sessions || []) {
    const mid = row?.machineId || row?.node || '';
    const sid = row?.key || row?.id || '';
    if (!mid || !sid) continue;
    if (!byMachine.has(mid)) byMachine.set(mid, new Set());
    byMachine.get(mid).add(sid);
  }
  const autoTags = [];
  for (const [mid, set] of byMachine) {
    const rawLabel = String(machineLabels[mid] || mid).trim() || mid;
    let name = rawLabel;
    if (existingNames.has(name.toLowerCase())) name = `机器 · ${rawLabel}`;
    existingNames.add(name.toLowerCase());
    autoTags.push({ id: `machine:${mid}`, name, sessions: [...set], auto: true, machineId: mid });
  }
  autoTags.sort((a, b) => a.name.localeCompare(b.name));
  return { ...base, tags: [...(base.tags || []), ...autoTags] };
}

module.exports = { createSessionTags, mergeMachineTags };
