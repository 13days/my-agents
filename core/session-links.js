const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');

const validId = id => typeof id === 'string' && /^[\w-]{8,100}$/.test(id);
const { webUrl, mergeLink, scanText, scanTool, scanMessages } = require('../conversation-state').links;

// Only commit a cursor between complete turns. An in-flight delta can end in the
// middle of a URL, including its query string. The next pass can finish that turn.
async function scanJournal(file, cursor, map) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.size) return cursor;
  const revision = stat.size + ':' + stat.mtimeMs;
  if (cursor?.revision === revision) return cursor;
  let offset = cursor?.inode === stat.ino && cursor.size < stat.size ? cursor.offset : 0;
  const turns = new Map();
  let safe = offset;
  const lines = readline.createInterface({ input: fs.createReadStream(file, { start: offset, end: stat.size - 1 }), crlfDelay: Infinity });
  for await (const line of lines) {
    offset += Buffer.byteLength(line) + 1;
    if (offset > stat.size) break;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const { event, data = {}, timestamp } = row, id = data.messageId || data.id;
    const at = data.timestamp || timestamp;
    if (event === 'input') { scanText(data.prompt, 'user', at, map); turns.set(data.id, { chunks: [], at }); }
    if (event === 'text') {
      if (!turns.has(id)) turns.set(id, { chunks: [], at });
      turns.get(id).chunks.push(data.text || ''); turns.get(id).at = at;
    }
    if (event === 'tool') scanTool(data.input, at, map);
    if (event === 'tool_result') scanTool(data.output, at, map);
    const ending = event === 'stopped' || event === 'end' ? [...turns.keys()] : ['done', 'error'].includes(event) ? [id] : [];
    for (const key of ending) {
      const turn = turns.get(key);
      if (turn) scanText(turn.chunks.join(''), 'assistant', turn.at, map);
      turns.delete(key);
    }
    if (!turns.size) safe = offset;
  }
  return { revision, size: stat.size, inode: stat.ino, offset: safe };
}

function createSessionLinks(dir, readHistory) {
  const root = path.join(dir, 'session-links'), pending = new Map();
  async function update({ id, jobs = [], imported = [], checkpoint }) {
    const file = path.join(root, id + '.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const links = new Map((saved.items || []).map(link => [link.url, { ...link, sources: [...link.sources] }]));
    const history = await readHistory(id, { since: saved.history, limit: 0 });
    const cursors = { ...saved.journals };
    if (history?.messages) scanMessages(history.messages, links);
    for (const job of jobs.filter(validId)) {
      const cursor = await scanJournal(path.join(dir, 'runs', job, 'events.jsonl'), cursors[job], links);
      if (cursor) cursors[job] = cursor;
    }
    if (!history?.revision && !jobs.length && checkpoint?.updatedAt !== saved.checkpoint) scanMessages(checkpoint?.messages, links);
    for (const link of imported) if (webUrl(link.url) && Array.isArray(link.sources)) mergeLink(links, link);
    const items = [...links.values()].sort((a,b) => b.lastSeen - a.lastSeen || a.url.localeCompare(b.url));
    const record = { history: history?.revision || saved.history, journals: cursors, checkpoint: checkpoint?.updatedAt, items };
    if ((items.length || history?.revision || jobs.length) && JSON.stringify(record) !== JSON.stringify(saved)) {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      const tmp = file + '.' + crypto.randomUUID() + '.tmp';
      try { fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 }); fs.renameSync(tmp, file); }
      finally { fs.rmSync(tmp, { force: true }); }
    }
    return items;
  }
  return {
    sync(input) {
      if (!validId(input.id)) throw Error('无效的会话 ID');
      // Local observation and a peer import may arrive together.
      const next = (pending.get(input.id) || Promise.resolve()).catch(() => {}).then(() => update(input));
      pending.set(input.id, next);
      return next.finally(() => { if (pending.get(input.id) === next) pending.delete(input.id); });
    },
  };
}
module.exports = { createSessionLinks, validId };
