const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');

const validId = id => typeof id === 'string' && /^[\w-]{8,100}$/.test(id);
function webUrl(raw) {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || /[\s\\<>"'`]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    return !url.username && !url.password ? url : null;
  } catch { return null; }
}
function urlName(url) {
  const tail = url.pathname.split('/').filter(Boolean).at(-1);
  if (!tail) return url.host;
  try { return decodeURIComponent(tail); } catch { return tail; }
}
function mergeLink(map, entry) {
  const old = map.get(entry.url);
  if (!old) { map.set(entry.url, { ...entry, sources: [...entry.sources] }); return; }
  if (entry.name && (!old.name || entry.rank > old.rank || (entry.rank === old.rank && entry.lastSeen >= old.lastSeen))) {
    old.name = entry.name; old.rank = entry.rank;
  }
  if (entry.firstSeen && (!old.firstSeen || old.firstSeen > entry.firstSeen)) old.firstSeen = entry.firstSeen;
  old.lastSeen = Math.max(old.lastSeen, entry.lastSeen);
  for (const source of entry.sources) if (!old.sources.includes(source)) old.sources.push(source);
}
function scanText(value, source, at, map, hint = '') {
  if (typeof value !== 'string' || !/https?:\/\//i.test(value)) return;
  const urls = /https?:\/\/[^\s<>\x00-\x1f"'\x60\\，。；！？、（）【】]+/gi;
  let match;
  while ((match = urls.exec(value))) {
    let raw = match[0], depth = 0;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === '(') depth++;
      if (raw[i] === ')' && --depth < 0) { raw = raw.slice(0, i); urls.lastIndex = match.index + i; break; }
    }
    raw = raw.replace(/[.,;:!?}]+$/, '');
    if (raw.endsWith(']') && !raw.includes('[')) raw = raw.slice(0, -1);
    const url = webUrl(raw);
    if (!url) continue;
    const label = value.slice(Math.max(0, match.index - 250), match.index).match(/\[([^\[\]\n]{1,230})\]\(<?$/)?.[1];
    const caption = value.slice(Math.max(0, match.index - 100), match.index).match(/(?:^|\n)\s*(?:[-*] )?([^\s:{}"'<>][^\n:{}"'<>]{0,60}?)\s*[：:]\s*$/)?.[1];
    const descriptive = label && !/^https?:\/\//i.test(label) ? label : hint || caption;
    const name = (descriptive || urlName(url)).replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, 230);
    const time = typeof at === 'number' ? at : Date.parse(at) || 0;
    mergeLink(map, { url: url.href, name, rank: descriptive === label && label ? 3 : hint ? 2 : caption ? 1 : 0, firstSeen: time, lastSeen: time, sources: [source] });
  }
}
function scanTool(value, at, map) {
  if (typeof value === 'string') {
    if (/^\s*(?:\{|\[)/.test(value) && /https?:\/\//i.test(value)) {
      let parsed;
      try { parsed = JSON.parse(value); } catch {}
      if (parsed && typeof parsed === 'object') return scanTool(parsed, at, map);
    }
    return scanText(value, 'tool', at, map);
  }
  if (!value || typeof value !== 'object' || ['image', 'image_url', 'audio'].includes(value.type)) return;
  const title = [value.title, value.name, value.label].find(x => typeof x === 'string');
  for (const [key, item] of Object.entries(value)) {
    if (title && typeof item === 'string' && /^(?:url|href|link)$/i.test(key)) scanText(item, 'tool', at, map, title);
    else scanTool(item, at, map);
  }
}
function scanMessages(messages, map) {
  for (const message of messages || []) {
    scanText(message.text, message.role, message.timestamp, map);
    for (const tool of message.tools || []) {
      scanTool(tool.input, message.timestamp, map);
      scanTool(tool.output, message.timestamp, map);
    }
  }
}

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
