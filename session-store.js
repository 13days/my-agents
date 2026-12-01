const fs = require('fs');
const path = require('path');
const { titleText } = require('./conversation-state');
const normalizeTitle = text => titleText(text).slice(0, 80);
function isManualTitle(meta = {}, firstTitle = '') {
  if (meta.titleSource) return meta.titleSource === 'manual';
  if (!meta.title) return false;
  if (!meta.createdAt) return true;
  const original = firstTitle || meta.initialPrompt;
  return !!original && normalizeTitle(meta.title) !== normalizeTitle(original) && normalizeTitle(meta.title) !== normalizeTitle(meta.initialPrompt);
}
function autoTitlePatch(meta, prompt, firstTitle = '') {
  const title = normalizeTitle(prompt) || '图片对话';
  return { autoTitle: title, autoTitleAt: Date.now(), ...(isManualTitle(meta, firstTitle) ? { titleSource: 'manual' } : { title, titleSource: 'auto' }) };
}

const { atomicWriteJson } = require('./core/safe-fs');

function createSessionStore(dir) {
  const file = path.join(dir, 'panel-sessions.json');
  let cached = {}, revision = '';
  const read = () => {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) { cached = {}; revision = ''; return {}; }
    const next = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    if (next !== revision) { cached = JSON.parse(fs.readFileSync(file, 'utf8')); revision = next; }
    return { ...cached };
  };
  function update(id, patch) {
    if (!/^[a-zA-Z0-9-]{8,100}$/.test(id)) throw new Error('无效的会话 ID');
    const records = read();
    records[id] = { ...records[id], ...patch };
    atomicWriteJson(file, records, { spaces: 2, mode: 0o600, dirMode: 0o700 });
    revision = '';
    return records[id];
  }
  return { read, update };
}
module.exports = { createSessionStore, normalizeTitle, isManualTitle, autoTitlePatch };
