const fs = require('fs');
const path = require('path');
const { taskTitle, firstTask, preferredTitle, visiblePromptText } = require('./conversation-state');
const normalizeTitle = (...candidates) => preferredTitle(...candidates).slice(0, 80);
function isManualTitle(meta = {}, firstTitle = '') {
  if (meta.titleSource) return meta.titleSource === 'manual';
  if (!meta.title) return false;
  // Pre-titleSource panels clipped raw prompts before extracting the user text.
  if ([meta.initialPrompt, firstTitle].some(text => text && text.replace(/\s+/g, ' ').trim().slice(0, 80) === meta.title) && meta.createdAt) return false;
  if (!normalizeTitle(meta.title)) return false;
  if (!meta.createdAt) return true;
  const original = firstTitle || meta.initialPrompt;
  return !!original && normalizeTitle(meta.title) !== normalizeTitle(original) && normalizeTitle(meta.title) !== normalizeTitle(meta.initialPrompt);
}
function originalTask(meta, firstTitle, messages) {
  return meta.taskTitle || taskTitle(meta.initialPrompt, firstTitle) || firstTask(messages);
}
function autoTitlePatch(meta, prompt, firstTitle = '', messages) {
  const latest = { latestPrompt: normalizeTitle(prompt), latestPromptAt: Date.now() };
  if (isManualTitle(meta, firstTitle)) return { ...latest, titleSource: 'manual' };
  if (meta.taskTitle) return latest;
  const fallback = !prompt || /^(?:<image\b|\[Image #)/i.test(visiblePromptText(prompt)) ? '图片对话' : '未命名对话';
  const task = originalTask(meta, firstTitle, messages) || taskTitle(meta.autoTitle, prompt);
  const title = task || normalizeTitle(meta.title, prompt) || fallback;
  return { ...latest, ...(task && { taskTitle: task }), autoTitle: title, autoTitleAt: latest.latestPromptAt, title, titleSource: 'auto' };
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
module.exports = { originalTask, taskTitle, createSessionStore, normalizeTitle, isManualTitle, autoTitlePatch };
