// Artifact history reads only the main assistant's delivery records. Keep tool
// payloads and conversation text out of the incremental archive cache.
const fs = require('node:fs');
const { updateJsonLines, detachString } = require('./incremental-jsonl');
const { codexRecord, codexSkipFor, codexAssistantText } = require('../engines/codex/sessions');
const { scanReply, mergeLink, markdownLinks, replyFilePath, absoluteMedia, mediaType } = require('../conversation-state').links;

const skipCodex = codexSkipFor(new Set(['session_meta', 'turn_context', 'response_item', 'event_msg']), {
  response_item: new Set(['message']), event_msg: new Set(['task_complete']),
});

function collect(state, text, timestamp) {
  scanReply(text, timestamp, state.items);
  collectMedia(state, text);
}

// Progress clips are playable without promoting commentary links to final artifacts.
function collectMedia(state, text, videoOnly = false) {
  if (typeof text !== 'string' || !text.includes('](')) return;
  let fence = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith('```')) { fence = !fence; continue; }
    if (fence || !line.includes('](')) continue;
    for (const match of line.matchAll(markdownLinks)) {
      if (!match[4]) continue;
      const target = match[4].replace(/^<|>$/g, '').trim();
      const file = replyFilePath(target);
      if (!file || (videoOnly && !mediaType(file).startsWith('video/'))) continue;
      const path = detachString(file);
      if (absoluteMedia(path)) state.media.set(path, path);
      else if (state.cwd) {
        const sandbox = /^sandbox:\/mnt\/data\//i.test(target) && path.startsWith('/mnt/data/');
        state.media.set(path, { path, cwd:state.cwd, ...(sandbox && {sandbox:true}) });
      }
    }
  }
}
function emptyReply() { return { items:new Map(), media:new Map(), cwd:'' }; }
function codexReply(state, row, id) {
  const record = codexRecord(row);
  if (!record) return;
  const { kind, p, ts } = record;
  if (kind === 'session_meta') {
    state.cwd = p.cwd || '';
    state.ignore = !!p.source?.subagent || !!(p.id && p.id !== id);
    state.phase = '';
  }
  if (state.ignore) return;
  if (kind === 'turn_context' && p.cwd) state.cwd = p.cwd;
  if (kind === 'response_item' && p.type === 'message' && p.role === 'assistant') {
    state.phase = p.phase || p.channel || '';
    if (p.recipient && p.recipient !== 'all') { state.phase = 'tool'; return; }
    if (['final_answer', 'final'].includes(state.phase)) collect(state, codexAssistantText(p.content), ts);
    else if (state.phase === 'commentary') collectMedia(state, codexAssistantText(p.content), true);
  }
  // Some older Codex versions only identify the final text on task_complete.
  if (kind === 'event_msg' && p.type === 'task_complete') {
    if (!state.phase) collect(state, p.last_agent_message, ts);
    state.phase = '';
  }
}
function claudeReply(state, row, id) {
  if (row.isSidechain || row.isCompactSummary || row.isMeta || row.parent_tool_use_id || (row.sessionId && row.sessionId !== id)) return;
  if (row.cwd) state.cwd = row.cwd;
  if (row.type === 'system' && row.subtype === 'turn_duration') {
    if (state.pendingReply) {
      for (const item of state.pendingReply.items.values()) mergeLink(state.items, item);
      for (const [path, entry] of state.pendingReply.media) state.media.set(path, entry);
    }
    state.pendingReply = null;
  }
  if (row.type === 'result' && !row.is_error && row.subtype === 'success') collect(state, row.result, row.timestamp);
  if (row.type === 'user') state.pendingReply = null;
  const msg = row.message;
  if (row.type !== 'assistant' || !Array.isArray(msg?.content)) return;
  state.pendingReply = null;
  if (msg.content.some(b => b.type === 'tool_use')) return;
  const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  if (['end_turn', 'stop_sequence'].includes(msg.stop_reason)) collect(state, text, row.timestamp);
  else if (!msg.stop_reason) {
    state.pendingReply = emptyReply();
    state.pendingReply.cwd = state.cwd;
    collect(state.pendingReply, text, row.timestamp);
  }
}

function createReplyReader(claudeFile, codexFile, harnessHistory) {
  const cache = new Map();
  return async (id, since) => {
    const claude = claudeFile(id), file = claude || codexFile(id);
    if (!file) {
      const history = await harnessHistory(id, { since, repliesOnly: true });
      if (!history || history.unchanged) return history;
      const state = emptyReply();
      state.cwd = history.project;
      for (const m of history.messages) collect(state, m.text, m.timestamp);
      return { revision: history.revision, items: [...state.items.values()], media: [...state.media.values()] };
    }
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    const revision = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':');
    if (since === revision) return { revision, unchanged: true };
    const parse = claude ? claudeReply : codexReply;
    const state = updateJsonLines(file, cache.get(file), emptyReply,
      (state, row) => parse(state, row, id), { skip: claude ? undefined : skipCodex });
    if (!state) return null;
    cache.delete(file); cache.set(file, state);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
    return { revision, items: [...state.items.values()], media: [...state.media.values()] };
  };
}
module.exports = { createReplyReader };
