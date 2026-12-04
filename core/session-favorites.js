const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');
const { validId } = require('./session-links');

// Keep top-level session timestamps readable by earlier panels. Folder metadata
// shares their replicated file so a move and its favorite mark commit together.
const metadata = '@folders';
function createSessionFavorites(dir) {
  const file = path.join(dir, 'panel-session-favorites.json');
  function snapshot() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; raw = {}; }
    const { revision = 0, folders = [], placements = {} } = raw[metadata] || {};
    delete raw[metadata];
    const locations = {};
    for (const [id, entry] of Object.entries(placements)) {
      if (raw[id] && entry.at === raw[id]) locations[id] = entry.folder;
    }
    return { revision, folders, marks: raw, locations };
  }
  function save(state) {
    const placements = Object.fromEntries(Object.entries(state.locations).map(([id,folder])=>[id,{folder,at:state.marks[id]}]));
    state.revision++;
    atomicWriteJson(file, { ...state.marks, [metadata]: { revision:state.revision, folders:state.folders, placements } });
  }
  function edit({ action, id, name, sessions = [] } = {}) {
    const state = snapshot(), { marks, locations, folders } = state;
    if (!Array.isArray(sessions) || sessions.some(key => !validId(key) || Object.hasOwn(Object.prototype,key))) throw Error('无效的会话 ID');
    let folder = folders.find(row => row.id === id), changed = false;
    if (action === 'create' || action === 'rename') {
      name = typeof name === 'string' ? name.normalize('NFKC').trim() : '';
      if (!name || name.length > 48 || /[\x00-\x1f\x7f]/.test(name)) throw Error('文件夹名称须为 1 至 48 个字符，且不能含控制字符');
      const existing = folders.find(row => row.name.toLowerCase() === name.toLowerCase());
      if (action === 'create') {
        folder = existing;
        if (!folder) { folder = { id:randomUUID(), name }; folders.push(folder); changed = true; }
      } else {
        if (!folder) throw Error('文件夹不存在');
        if (existing && existing !== folder) throw Error('已有同名文件夹');
        changed = folder.name !== name;
        folder.name = name;
      }
    } else if (action === 'delete') {
      if (!folder) return state;
      state.folders = folders.filter(row => row !== folder);
      for (const key of Object.keys(locations)) if (locations[key] === id) delete locations[key];
      changed = true;
    } else if (!['move','remove'].includes(action)) throw Error('未知收藏操作');

    if (action === 'move' || action === 'remove' || (action === 'create' && sessions.length)) {
      if (!sessions.length) throw Error('请选择对话');
      if (action === 'move' && id !== '' && !folder) throw Error('目标文件夹不存在');
      const [root,...stages] = [...new Set(sessions)];
      const at = Math.max(0,...sessions.map(key => marks[key] || 0)) || Date.now();
      const target = folder?.id || '';
      if (action !== 'remove' && (!marks[root] || (locations[root] || '') !== target)) {
        marks[root] = at;
        if (target) locations[root] = target; else delete locations[root];
        changed = true;
      }
      for (const key of action === 'remove' ? sessions : stages) {
        if (Object.hasOwn(marks,key)) { delete marks[key]; delete locations[key]; changed = true; }
      }
    }
    if (changed) save(state);
    return state;
  }
  function set({id,favorite}) {
    if (!validId(id) || Object.hasOwn(Object.prototype,id) || typeof favorite !== 'boolean') throw Error('无效的收藏请求');
    const { marks } = snapshot();
    if (Object.hasOwn(marks,id) === favorite) return { favoriteAt: marks[id] || 0 };
    const saved = edit({action: favorite ? 'move' : 'remove', id:'', sessions:[id]});
    return { favoriteAt:saved.marks[id] || 0 };
  }
  return { read: () => snapshot().marks, set, snapshot, edit };
}
module.exports = { createSessionFavorites };
