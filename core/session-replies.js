// Artifact history reads only the main assistant's delivery records. Keep tool
// payloads and conversation text out of the incremental archive cache.
const fs = require('node:fs');
const { updateJsonLines } = require('./incremental-jsonl');
const { codexRecord, codexSkipFor, codexAssistantText } = require('../engines/codex/sessions');
const { scanReply, replyLinks, mergeLink } = require('../conversation-state').links;

const skipCodex = codexSkipFor(new Set(['session_meta', 'response_item', 'event_msg']), {
  response_item: new Set(['message']), event_msg: new Set(['task_complete']),
});

function codexReply(state, row, id) {
  const record = codexRecord(row);
  if (!record) return;
  const { kind, p, ts } = record;
  if (kind === 'session_meta') {
    state.ignore = !!p.source?.subagent || !!(p.id && p.id !== id);
    state.phase = '';
  }
  if (state.ignore) return;
  if (kind === 'response_item' && p.type === 'message' && p.role === 'assistant') {
    state.phase = p.phase || p.channel || '';
    if (p.recipient && p.recipient !== 'all') { state.phase = 'tool'; return; }
    if (['final_answer', 'final'].includes(state.phase)) scanReply(codexAssistantText(p.content), ts, state.items);
  }
  // Some older Codex versions only identify the final text on task_complete.
  if (kind === 'event_msg' && p.type === 'task_complete') {
    if (!state.phase) scanReply(p.last_agent_message, ts, state.items);
    state.phase = '';
  }
}
function claudeReply(state, row, id) {
  if (row.isSidechain || row.isMeta || row.parent_tool_use_id || (row.sessionId && row.sessionId !== id)) return;
  if (row.type === 'system' && row.subtype === 'turn_duration') {
    for (const item of state.pending || []) mergeLink(state.items, item);
    state.pending = null;
  }
  if (row.type === 'result' && !row.is_error && row.subtype === 'success') scanReply(row.result, row.timestamp, state.items);
  if (row.type === 'user') state.pending = null;
  const msg = row.message;
  if (row.type !== 'assistant' || !Array.isArray(msg?.content)) return;
  state.pending = null;
  if (msg.content.some(b => b.type === 'tool_use')) return;
  const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  if (['end_turn', 'stop_sequence'].includes(msg.stop_reason)) scanReply(text, row.timestamp, state.items);
  else if (!msg.stop_reason) state.pending = replyLinks(text, row.timestamp);
}

function createReplyReader(claudeFile, codexFile, harnessHistory) {
  const cache = new Map();
  return async (id, since) => {
    const claude = claudeFile(id), file = claude || codexFile(id);
    if (!file) {
      const history = await harnessHistory(id, { since, repliesOnly: true });
      if (!history || history.unchanged) return history;
      const items = new Map();
      for (const m of history.messages) scanReply(m.text, m.timestamp, items);
      return { revision: history.revision, items: [...items.values()] };
    }
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    const revision = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':');
    if (since === revision) return { revision, unchanged: true };
    const parse = claude ? claudeReply : codexReply;
    const state = updateJsonLines(file, cache.get(file), () => ({ items: new Map() }),
      (state, row) => parse(state, row, id), { skip: claude ? undefined : skipCodex });
    if (!state) return null;
    cache.delete(file); cache.set(file, state);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
    return { revision, items: [...state.items.values()] };
  };
}
module.exports = { createReplyReader };
