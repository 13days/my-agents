const fs = require('node:fs');
const path = require('node:path');

function createSessionPins(dir, kind = 'pin') {
  const favorite = kind === 'favorite';
  const field = favorite ? 'favorite' : 'pinned';
  const timestamp = favorite ? 'favoriteAt' : 'pinnedAt';
  const file = path.join(dir, favorite ? 'panel-session-favorites.json' : 'panel-session-pins.json');
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  }
  function set({ id, [field]: enabled }) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{8,100}$/.test(id) || typeof enabled !== 'boolean') throw new Error('无效的会话标记请求');
    const pins = read(), exists = Object.hasOwn(pins, id);
    if (exists === enabled) return { [timestamp]: exists ? pins[id] : 0 };
    if (enabled) pins[id] = Date.now();
    else delete pins[id];
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(pins), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return { [timestamp]: enabled ? pins[id] : 0 };
  }
  return { read, set };
}
module.exports = { createSessionPins };
