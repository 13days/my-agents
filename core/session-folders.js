const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');
const { validId } = require('./session-links');

const metadata = '@folders';
const initialFolder = { id:'favorites', name:'收藏', translations:{ en:'Favorites', ja:'お気に入り' } };

function seedDefault(folders) {
  let folder = folders.find(row => row.id === initialFolder.id || row.name === initialFolder.name);
  if (!folder) {
    folder = { ...initialFolder };
    folders.unshift(folder);
  }
  return folder.id;
}

function createSessionFolders(dir) {
  const file = path.join(dir, 'panel-session-favorites.json');
  function snapshot() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; raw = {}; }
    const catalog = raw[metadata] || {};
    delete raw[metadata];
    const { revision = 0, folders = [], placements = {} } = catalog;
    const locations = catalog.locations ?? Object.fromEntries(Object.entries(placements)
      .filter(([key, entry]) => raw[key] && entry.at === raw[key])
      .map(([key, entry]) => [key, entry.folder]));
    // Older stores could both star and file a session. Keep its explicit folder.
    const migrating = !Object.hasOwn(catalog,'defaultFolderId');
    const defaultFolderId = migrating ? seedDefault(folders) : catalog.defaultFolderId;
    if (migrating) {
      for (const key of Object.keys(raw)) if (!Object.hasOwn(locations,key)) locations[key] = defaultFolderId;
    }
    // locations is authoritative. The legacy API also exposes timestamps for
    // sessions in the default folder. A pre-existing same-name folder may lack them.
    const marks = {};
    let migrationTime;
    for (const [key, folderId] of Object.entries(locations)) {
      if (folderId === defaultFolderId) marks[key] = raw[key] || (migrationTime ??= Math.round(fs.statSync(file).mtimeMs));
    }
    return { revision, defaultFolderId, folders, locations, marks };
  }
  function save(state) {
    state.revision++;
    const { revision, defaultFolderId, folders, locations } = state;
    atomicWriteJson(file, { ...state.marks, [metadata]: { revision, defaultFolderId, folders, locations } });
  }
  function place(state, sessions, target, onlyDefault = false) {
    const { locations, marks, defaultFolderId } = state;
    const [root] = sessions;
    const at = target && target === defaultFolderId ? Math.max(0,...sessions.map(key => marks[key] || 0)) || Date.now() : 0;
    let changed = false;
    for (const key of sessions) {
      if (onlyDefault && locations[key] !== defaultFolderId) continue;
      const next = key === root ? target : undefined;
      if (locations[key] === next) continue;
      if (next) locations[key] = next;
      else delete locations[key];
      delete marks[key];
      changed = true;
    }
    if (at && marks[root] !== at) { marks[root] = at; changed = true; }
    return changed;
  }
  function edit({ action, id, name, sessions = [] } = {}) {
    const state = snapshot(), { folders } = state;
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
        if (folder.name !== name) { folder.name = name; delete folder.translations; changed = true; }
      }
    } else if (action === 'delete') {
      if (!folder) return state;
      state.folders = folders.filter(row => row !== folder);
      for (const key of Object.keys(state.locations)) {
        if (state.locations[key] === id) { delete state.locations[key]; delete state.marks[key]; }
      }
      if (id === state.defaultFolderId) state.defaultFolderId = null;
      changed = true;
    } else if (!['move','unfile','favorite','remove'].includes(action)) throw Error('未知的对话分组操作');

    if (['move','unfile','favorite','remove'].includes(action) || (action === 'create' && sessions.length)) {
      if (!sessions.length) throw Error('请选择对话');
      // Previous CLI versions address the seeded folder by an empty destination
      // or the favorite action. Both are ordinary moves to the same folder.
      let target = folder?.id;
      if (action === 'favorite' || (action === 'move' && id === '')) {
        if (!state.defaultFolderId) {
          state.defaultFolderId = seedDefault(folders);
          const now = Date.now();
          for (const [key, folderId] of Object.entries(state.locations)) {
            if (folderId === state.defaultFolderId) state.marks[key] = now;
          }
          changed = true;
        }
        target = state.defaultFolderId;
      } else if (action === 'move' && !folder) throw Error('目标文件夹不存在');
      if (action === 'unfile' || action === 'remove') target = undefined;
      changed = place(state, [...new Set(sessions)], target, action === 'remove') || changed;
    }
    if (changed) save(state);
    return state;
  }
  function set({id,favorite}) {
    if (!validId(id) || Object.hasOwn(Object.prototype,id) || typeof favorite !== 'boolean') throw Error('无效的收藏请求');
    const saved = edit({action:favorite ? 'favorite' : 'remove', sessions:[id]});
    return { favoriteAt:saved.marks[id] || 0 };
  }
  return { snapshot, edit, favorites:{ read:() => snapshot().marks, set } };
}
module.exports = { createSessionFolders };
