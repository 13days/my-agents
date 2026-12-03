const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');
const { validId } = require('./session-links');

function createSessionTags(dir) {
  const file = path.join(dir, 'panel-session-tags.json');
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return { revision: 0, tags: [] }; throw error; }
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
    if (changed) {
      catalog.revision++;
      atomicWriteJson(file, catalog);
    }
    return catalog;
  }
  return { read, apply };
}
module.exports = { createSessionTags };
