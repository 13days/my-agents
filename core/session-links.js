const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');

const validId = id => typeof id === 'string' && /^[\w-]{8,100}$/.test(id);
const { scope, isReplyArchive, mergeLink } = require('../conversation-state').links;

// Only successful completed turns carry links explicitly attributed to a final reply.
async function scanJournal(file, cursor, map) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.size) return cursor;
  const revision = stat.size + ':' + stat.mtimeMs;
  if (cursor?.revision === revision) return cursor;
  let offset = cursor?.inode === stat.ino && cursor.size < stat.size ? cursor.offset : 0;
  let complete = offset;
  const lines = readline.createInterface({ input: fs.createReadStream(file, { start: offset, end: stat.size - 1 }), crlfDelay: Infinity });
  for await (const line of lines) {
    offset += Buffer.byteLength(line) + 1;
    if (offset > stat.size) break;
    complete = offset;
    if (!line.includes('"replyArtifacts"')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.event !== 'done' || row.data?.isError || row.data?.interrupted || !Array.isArray(row.data?.replyArtifacts)) continue;
    for (const link of row.data.replyArtifacts) mergeLink(map, link);
  }
  return { revision, size: stat.size, inode: stat.ino, offset: complete };
}

function createSessionLinks(dir, readHistory) {
  const root = path.join(dir, 'session-links'), pending = new Map();
  async function update({ id, jobs = [], imported = [] }) {
    const file = path.join(root, id + '.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const legacy = !isReplyArchive(saved, id) && Array.isArray(saved.items);
    if (!isReplyArchive(saved, id)) saved = {};
    const links = new Map();
    for (const link of saved.items || []) mergeLink(links, link);
    const history = await readHistory(id, saved.history);
    const cursors = { ...saved.journals };
    for (const link of history?.items || []) mergeLink(links, link);
    for (const job of jobs.filter(validId)) {
      const cursor = await scanJournal(path.join(dir, 'runs', job, 'events.jsonl'), cursors[job], links);
      if (cursor) cursors[job] = cursor;
    }
    for (const link of imported) mergeLink(links, link);
    const items = [...links.values()].sort((a,b) => b.lastSeen - a.lastSeen || a.url.localeCompare(b.url));
    const record = { scope, sessionId: id, history: history?.revision || saved.history, journals: cursors, items };
    if ((legacy || items.length || history?.revision || jobs.length) && JSON.stringify(record) !== JSON.stringify(saved)) {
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
