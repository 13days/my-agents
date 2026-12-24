const { updateJsonLines, detachString } = require('./incremental-jsonl');
const { createBoundedMap } = require('./bounded-map');
const { claudeRelayMessage } = require('./claude-relay-message');
const { codexRecord, codexUserText, codexAssistantText, SKIP_SEARCH } = require('../engines/codex/sessions');
const { messageTimestamp } = require('../message-timing');
const { codexDisplayText } = require('../conversation-state');

const PAGE_SIZE = 80;
// Empty timestamps (`|...`) must sort AFTER dated ISO timestamps (`2026-...`),
// because ASCII `|` (124) > `2` (50). Keep descending order within each group.
function compareKeysDesc(ka, kb) {
  const aEmpty = ka.startsWith('|'), bEmpty = kb.startsWith('|');
  if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
  return ka < kb ? 1 : ka > kb ? -1 : 0;
}
const newest = (a, b) => compareKeysDesc(a.key, b.key);

// Byte-level prefilter for Claude JSONL: skip non-conversational records
// (progress, system, api-request*, queue-operation, metadata latches, and
// non-queued_command attachments) before UTF-8 decoding and JSON.parse.
const CLAUDE_SKIP_TYPES = new Set([
  'progress', 'file-history-snapshot', 'system', 'api-request', 'api-request-shape',
  'api-request-blob', 'queue-operation', 'last-prompt', 'ai-title', 'mode',
  'permission-mode', 'atis-latch', 'tools-used',
]);
function SKIP_CLAUDE_SEARCH(head) {
  const text = head.toString('utf8');
  const m = text.match(/"type"\s*:\s*"([^"]+)"/);
  if (!m) return false;
  const type = m[1];
  if (type === 'user' || type === 'assistant') return false;
  if (type === 'attachment') {
    const sub = text.match(/"attachment"\s*:\s*\{\s*"type"\s*:\s*"([^"]+)"/)?.[1];
    return !!sub && sub !== 'queued_command';
  }
  return CLAUDE_SKIP_TYPES.has(type);
}

const estimateMessagesBytes = data => {
  if (!data) return 256;
  if (typeof data._bytes === 'number') return data._bytes;
  const msgs = data.messages || [];
  let bytes = 256 + (data.joinedLower ? data.joinedLower.length * 2 : 0);
  for (const m of msgs) bytes += String(m?.text || '').length * 2 + String(m?.lower || '').length * 2 + 80;
  data._bytes = bytes;
  return bytes;
};

function normalizeHarnessHistory(raw) {
  if (!raw) return null;
  const messages = [];
  const lowerParts = [];
  for (const msg of raw.messages || []) {
    const role = msg?.role;
    if (!['user', 'assistant'].includes(role)) continue;
    const text = msg.text?.replace(/\s+/g, ' ').trim() || '';
    if (!text) continue;
    const lower = text.toLowerCase();
    lowerParts.push(lower);
    messages.push({ role, text, lower, ts: msg.ts ?? messageTimestamp(msg.timestamp) ?? '' });
  }
  const normalized = {
    project: raw.project || '',
    revision: raw.revision,
    messages,
    joinedLower: lowerParts.join('\n'),
  };
  estimateMessagesBytes(normalized);
  return normalized;
}

function createTranscriptSearch({
  files, claudeUserText, metadata, harnessSessions, harnessHistory,
  maxCacheEntries = 2000, maxCacheBytes = 192 * 1024 * 1024,
  maxHarnessEntries = 400, maxHarnessBytes = 32 * 1024 * 1024,
}) {
  // Keep only human-visible text + pre-lowercased search view in the history worker.
  const cache = createBoundedMap({ maxEntries: maxCacheEntries, maxBytes: maxCacheBytes, sizeOf: estimateMessagesBytes });
  function consume(state, row, engine) {
    let role, text;
    if (engine === 'claude') {
      if (!state.project && row.cwd) state.project = detachString(row.cwd);
      const relay = claudeRelayMessage(row);
      if (relay && row.type === 'attachment') {
        role = 'user'; text = relay.text;
      } else {
        if (row.isSidechain || row.isCompactSummary || (row.isMeta && !relay) || !row.message) return;
        role = row.type;
        const content = row.message.content;
        if (role === 'user') text = relay?.text || claudeUserText(content);
        if (role === 'assistant') text = typeof content === 'string' ? content
          : Array.isArray(content) && content.filter(b => b?.type === 'text').map(b => b.text).join('\n\n');
      }
    } else {
      const record = codexRecord(row);
      if (!record) return;
      const { kind, p } = record;
      if ((kind === 'session_meta' || kind === 'turn_context') && !state.project && p.cwd) state.project = detachString(p.cwd);
      if (kind !== 'response_item' || p.type !== 'message') return;
      role = p.role;
      if (role === 'user') text = codexUserText(p.content);
      if (role === 'assistant') text = codexDisplayText(codexAssistantText(p.content));
    }
    if (!text) return;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    state.messages.push({ role, text: clean, lower, ts: messageTimestamp(row.timestamp) || '' });
    state.lowerParts.push(lower);
    state._dirtyLower = true;
    state._bytes = undefined;
  }

  function ensureJoined(data) {
    if (data._dirtyLower || typeof data.joinedLower !== 'string') {
      data.joinedLower = (data.lowerParts || data.messages.map(m => m.lower || String(m.text || '').toLowerCase())).join('\n');
      data._dirtyLower = false;
    }
    return data.joinedLower;
  }

  const harnessCache = createBoundedMap({ maxEntries: maxHarnessEntries, maxBytes: maxHarnessBytes, sizeOf: estimateMessagesBytes });
  return async function search({ q, engine = 'all', before = '' }) {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const rows = [], visible = metadata(), paths = new Set();
    function collect(session, source, data) {
      if (!data?.messages?.length) return;
      const joined = ensureJoined(data);
      // Session-level fast prefilter: skip sessions that cannot possibly match all words.
      if (!words.every(word => joined.includes(word))) return;
      for (let index = 0; index < data.messages.length; index++) {
        const msg = data.messages[index];
        const text = msg.text;
        const ts = msg.ts ?? messageTimestamp(msg.timestamp) ?? '', role = msg.role;
        if (!text || !['user', 'assistant'].includes(role)) continue;
        const lower = msg.lower ?? text.toLowerCase();
        if (!words.every(word => lower.includes(word))) continue;
        const key = [ts, session, String(index).padStart(12, '0')].join('|');
        if (before && compareKeysDesc({ key }.key, before) <= 0) continue;
        const pos = lower.indexOf(words[0]);
        rows.push({ key, session, role, engine: source, ts, project: data.project, snippet: text.slice(Math.max(0, pos - 40), pos + words[0].length + 100) });
        if (rows.length >= 2 * (PAGE_SIZE + 1)) { rows.sort(newest); rows.length = PAGE_SIZE + 1; }
      }
    }
    for (const file of files()) {
      const { session, path, engine: source } = file;
      paths.add(path);
      if (visible[session]?.deleted || (engine !== 'all' && engine !== source)) continue;
      const prev = cache.get(path);
      const prevOffset = prev?.offset, prevMtime = prev?.mtime, prevIno = prev?.ino;
      const skip = source === 'codex' ? SKIP_SEARCH : SKIP_CLAUDE_SEARCH;
      const data = updateJsonLines(path, prev, () => ({ messages: [], lowerParts: [], joinedLower: '', _dirtyLower: false, project: '' }), (state, row) => consume(state, row, source), { skip });
      if (!data) { cache.delete(path); continue; }
      // Avoid recomputing byte budget / LRU re-insertion when file did not change on disk.
      if (data !== prev || data.offset !== prevOffset || data.mtime !== prevMtime || data.ino !== prevIno) {
        ensureJoined(data);
        data._bytes = undefined;
        cache.set(path, data);
      }
      collect(session, source, data);
    }
    if (harnessSessions && (engine === 'all' || engine === 'deepseek')) {
      const records = harnessSessions(), ids = new Set(records.map(row => row.id));
      for (const row of records) {
        if (visible[row.id]?.deleted) continue;
        const cached = harnessCache.get(row.id);
        const native = await harnessHistory(row.id, { since: cached?.revision });
        let history;
        if (native?.unchanged) history = cached;
        else if (native) { history = normalizeHarnessHistory(native); harnessCache.set(row.id, history); }
        else { harnessCache.delete(row.id); history = normalizeHarnessHistory({ ...row, messages: row.messages || [] }); }
        collect(row.id, 'deepseek', history);
      }
      for (const id of harnessCache.keys()) if (!ids.has(id)) harnessCache.delete(id);
    }
    for (const path of cache.keys()) if (!paths.has(path)) cache.delete(path);
    return rows.sort(newest).slice(0, PAGE_SIZE + 1);
  };
}

async function searchMachines(sources, input) {
  const replies = await Promise.allSettled(sources.map(async source => {
    const rows = await source.search(input);
    return rows.map(row => ({ ...row, machineId: source.id }));
  }));
  const unavailable = [], hits = new Map();
  replies.forEach((reply, index) => {
    if (reply.status === 'rejected') unavailable.push(sources[index].label || sources[index].id);
    else for (const hit of reply.value) if (!hits.has(hit.key)) hits.set(hit.key, hit);
  });
  const sorted = [...hits.values()].sort(newest);
  const results = sorted.slice(0, PAGE_SIZE);
  return { results, unavailable, next: sorted.length > PAGE_SIZE ? results.at(-1).key : null };
}

module.exports = { createTranscriptSearch, searchMachines, SKIP_CLAUDE_SEARCH, compareKeysDesc };
