const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');
const { validId } = require('./session-links');

// Favorite timestamps and independent folder assignments share one replicated file.
const metadata = '@folders';
function createSessionFavorites(dir) {
  const file = path.join(dir, 'panel-session-favorites.json');
  function snapshot() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; raw = {}; }
    const { revision = 0, folders = [], locations, placements = {} } = raw[metadata] || {};
    delete raw[metadata];
    // Earlier panels recorded a folder against its favorite timestamp. A stale
    // placement belonged to a favorite that had since been removed or re-added.
    const assignments = locations ?? Object.fromEntries(Object.entries(placements)
      .filter(([key, entry]) => raw[key] && entry.at === raw[key])
      .map(([key, entry]) => [key, entry.folder]));
    return { revision, folders, marks:raw, locations:assignments };
  }
  function save(state) {
    state.revision++;
    const { revision, folders, locations } = state;
    atomicWriteJson(file, { ...state.marks, [metadata]: { revision, folders, locations } });
  }
  function assign(index, [root, ...stages], value) {
    let changed = false;
    if (value !== undefined && index[root] !== value) { index[root] = value; changed = true; }
    for (const key of value === undefined ? [root, ...stages] : stages) {
      if (Object.hasOwn(index, key)) { delete index[key]; changed = true; }
    }
    return changed;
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
    } else if (!['move','unfile','favorite','remove'].includes(action)) throw Error('未知的对话分组操作');

    if (['move','unfile','favorite','remove'].includes(action) || (action === 'create' && sessions.length)) {
      if (!sessions.length) throw Error('请选择对话');
      if (action === 'move' && id !== '' && !folder) throw Error('目标文件夹不存在');
      const keys = [...new Set(sessions)];
      if (action === 'move' || action === 'create' || action === 'unfile') {
        changed = assign(locations, keys, action === 'unfile' ? undefined : folder?.id) || changed;
      }
      // Moving to the old empty destination explicitly meant moving to Favorites.
      if (action === 'favorite' || action === 'remove' || (action === 'move' && id === '')) {
        const at = action === 'remove' ? undefined : Math.max(0, ...keys.map(key => marks[key] || 0)) || Date.now();
        changed = assign(marks, keys, at) || changed;
      }
    }
    if (changed) save(state);
    return state;
  }
  function set({id,favorite}) {
    if (!validId(id) || Object.hasOwn(Object.prototype,id) || typeof favorite !== 'boolean') throw Error('无效的收藏请求');
    const saved = edit({action: favorite ? 'favorite' : 'remove', sessions:[id]});
    return { favoriteAt:saved.marks[id] || 0 };
  }
  return { read: () => snapshot().marks, set, snapshot, edit };
}
module.exports = { createSessionFavorites };
