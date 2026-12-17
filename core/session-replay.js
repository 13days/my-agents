const { forEachLine } = require('./incremental-jsonl');
const { claudeRelayMessage } = require('./claude-relay-message');
const { toolModel } = require('./tool-model');
const { codexRecord, codexUserText, codexAssistantText, toolOutput, SKIP_MESSAGES } = require('../engines/codex/sessions');
const { recentCaptureInputs, requestInputStart } = require('./capture-inputs');
const { replayContextParts, isReplayReminder, replayBlockName } = require('../conversation-state');
const { reasoningText } = require('../engines/codex/runner');

// The delivery header may also be quoted inside a reminder or command input.
function redactDelivery(text) {
  if (!text?.includes('飞书发送上下文')) return text;
  return text.replace(/(\[(my-agents|Claude Panel) 飞书发送上下文，本轮有效\])[\s\S]*?(\[\/\2 飞书发送上下文\]|$)/g,
    (_, open, brand, close) => open + '\n' + close);
}

function blocks(content) {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
}

// Recognize envelopes at the start of a line, outside examples quoted as code.
// Routing credentials are deliberately never copied out of the Feishu envelope.
function replayInput(content, textKind) {
  const body = [], contexts = [];
  function flushInstruction() {
    if (!textKind || !body.length) return;
    const text = body.join('\n').trim();
    body.length = 0;
    if (text) contexts.push({ kind: textKind, text, source: 'transcript' });
  }
  let images = 0;
  for (const b of blocks(content)) {
    if (b?.type === 'image' || b?.type === 'input_image') { images++; continue; }
    if (!['text', 'input_text'].includes(b?.type) || typeof b.text !== 'string') continue;
    const lines = redactDelivery(b.text).split(/\r?\n/);
    let fence = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], s = line.trimStart(), mark = s.match(/^(`{3,}|~{3,})/)?.[1];
      if (mark && !fence) { fence = mark; body.push(line); continue; }
      if (fence) {
        if (mark?.startsWith(fence) && mark === s.trimEnd()) fence = '';
        body.push(line);
        continue;
      }
      const sr = s.match(/^<system-reminder>/);
      const gateway = s.match(/^\[(my-agents|Claude Panel) 飞书发送上下文，本轮有效\]/);
      const topic = s.match(/^\[my-agents 飞书(?:当前话题|当前群聊最近|话题)消息[^\]]*\]/);
      if (!sr && !gateway && !topic) { body.push(line); continue; }
      const opening = (sr || gateway || topic)[0];
      const close = sr ? '</system-reminder>' : gateway ? '[/' + gateway[1] + ' 飞书发送上下文]' : '[/my-agents 飞书话题消息]';
      let part = s.slice(opening.length);
      const collected = [];
      while (!part.includes(close) && i + 1 < lines.length) { collected.push(part); part = lines[++i]; }
      const end = part.indexOf(close);
      if (end < 0 && sr) { body.push(opening + [...collected, part].join('\n')); continue; }
      collected.push(end < 0 ? part : part.slice(0, end));
      flushInstruction();
      contexts.push({ kind: sr ? 'sr' : gateway ? 'feishu' : 'topic', text: gateway ? '' : collected.join('\n').trim(), source: 'transcript' });
      if (end >= 0 && part.slice(end + close.length).trim()) lines.splice(i + 1, 0, part.slice(end + close.length));
    }
  }
  flushInstruction();
  return { text: body.join('\n').trim(), contexts, images };
}

function capturedReminders(cap) {
  const reminders = [];
  for (const p of recentCaptureInputs(cap)) {
    if (typeof p.text !== 'string' || !p.text.includes('<system-reminder>')) continue;
    for (const ctx of replayInput(p.text).contexts) if (ctx.kind === 'sr') reminders.push({ ...ctx, source: 'capture' });
  }
  return reminders;
}

function replayInstructions(engine, role, content) {
  const input = { text: '', contexts: [], images: 0 };
  for (const block of blocks(content)) {
    if (block?.type === 'image' || block?.type === 'input_image') input.images++;
    if (!['text', 'input_text'].includes(block?.type) || typeof block.text !== 'string') continue;
    const ctx = { kind: role, text: redactDelivery(block.text), source: 'transcript' };
    for (const part of replayContextParts(engine, ctx)) {
      // Skill documentation can itself contain examples of system reminders.
      if (isReplayReminder(part)) { input.contexts.push(part); continue; }
      input.contexts.push(...replayInput(part.text, part.kind).contexts);
    }
  }
  if (role === 'developer' || role === 'system') {
    for (const section of input.contexts) {
      const name = replayBlockName(section.text);
      if (name) section.blockName = name;
    }
  }
  return input;
}

function roundInfo(c) {
  return { id: c.id, model: c.responseModel || c.model || '', ts: c.ts, durationMs: c.durationMs,
    messagesCount: c.messagesCount, hasThinking: c.hasThinking, toolCount: c.toolCount };
}
function appendInput(turns, ts, input, meta = false, messageRole) {
  const { text, images, contexts } = input;
  if (text && meta) contexts.push({ kind: 'context', text, source: 'transcript' });
  if ((!meta && text) || (images && !messageRole)) turns.push({ role: 'user', ts, text: meta ? '' : text, images, contexts, rounds: [] });
  else if (contexts.length || images) {
    const turn = { role: 'context', ts, contexts };
    if (messageRole) turn.messageRole = messageRole;
    if (images) turn.images = images;
    turns.push(turn);
  }
}
function readRows(fp, visit, skip) {
  return forEachLine(fp, line => {
    let row;
    try { row = JSON.parse(line); } catch { return; }
    if (row && !row.isSidechain) visit(row);
  }, undefined, { skip });
}

// Newer Claude Code rollouts store request messages by hash. A request keeps
// a prefix of the previous message list and supplies new hashes in its tail.
// Retain only roles and reminder text, never copies of complete request bodies.
function nativeClaudeRequests(trace) {
  const blobs = new Map(), shapes = new Map();
  let previous = [];
  return (row, ts) => {
    if (row.type === 'api-request-blob') {
      const msg = row.message;
      if (!msg || !row.hash) return;
      const reminders = [];
      if (msg.role === 'user') for (const b of blocks(msg.content)) {
        const content = b?.type === 'tool_result' ? b.content : b?.text;
        for (const part of blocks(content)) {
          if (!part?.text?.includes('<system-reminder>')) continue;
          for (const ctx of replayInput(part.text).contexts) if (ctx.kind === 'sr') reminders.push(ctx.text);
        }
      }
      blobs.set(row.hash, { role: msg.role, reminders });
    } else if (row.type === 'api-request-shape' && row.shapeHash && row.shape) {
      shapes.set(row.shapeHash, row.shape);
    } else if (row.type === 'api-request' && Array.isArray(row.tail)) {
      const side = row.querySource && !/^repl_main_thread(?:$|:)/.test(row.querySource) && row.querySource !== 'sdk';
      if (side) return;
      const keep = Number.isSafeInteger(row.keep) && row.keep >= 0 ? row.keep : 0;
      const prior = previous.slice(keep);
      previous.length = Math.min(keep, previous.length);
      for (const hash of row.tail) previous.push(hash);
      const shape = shapes.get(row.shapeHash);
      if (shape?.system && (!trace.systemPrompt || trace.systemSource === 'snapshot')) {
        const system = blocks(shape.system).map(b => b?.text || '').join('\n\n');
        if (system) { trace.systemPrompt = redactDelivery(system); trace.systemSource = 'native'; }
      }
      if (!trace.toolDefs.length && Array.isArray(shape?.tools)) trace.toolDefs = shape.tools;
      trace.clientVersion ||= row.version || '';
      // History may be resent on a retry. Inspect only the new input suffix.
      const reminders = new Set();
      const start = requestInputStart(row.tail, hash => blobs.get(hash)?.role);
      for (let i = start; i < row.tail.length; i++) {
        const hash = row.tail[i], blob = blobs.get(hash);
        if (hash === prior[i]) continue;
        blob.reminders.forEach(text => reminders.add(text));
      }
      for (let i = trace.turns.length - 1; reminders.size && i >= 0; i--) {
        const tr = trace.turns[i];
        if (tr.role === 'assistant' || tr.role === 'request') break;
        for (const ctx of tr.contexts || []) if (isReplayReminder(ctx)) reminders.delete(ctx.text);
      }
      trace.turns.push({ role: 'request', ts, ...toolModel(row.params?.model, 'request'),
        contexts: [...reminders].map(text => ({ kind: 'sr', text, source: 'native' })) });
    }
  };
}

function claudeReplay(fp, store, sessionId) {
  const turns = [], tools = new Map(), byResponse = new Map(), relays = new Set();
  let currentUser;
  const trace = { turns, engine: 'claude', captured: false, totalRounds: 0, toolDefs: [], systemPrompt: '' };
  const nativeRequest = nativeClaudeRequests(trace);
  if (!readRows(fp, row => {
    const ts = row.timestamp || '', msg = row.message;
    if (row.type?.startsWith('api-request')) { nativeRequest(row, ts); return; }
    const relay = claudeRelayMessage(row);
    if (row.type === 'system' && row.subtype === 'turn_duration') {
      const durationMs = row.durationMs ?? row.duration_ms;
      if (Number.isFinite(durationMs)) turns.push({ role: 'meta', ts, durationMs, messageCount: row.messageCount });
      return;
    }
    if (relay?.relayMessageId && relays.has(relay.relayMessageId)) return;
    if (relay) relays.add(relay.relayMessageId);
    if (!relay && (row.type === 'system' || row.type === 'attachment')) {
      const note = row.attachment;
      if (note?.type === 'prompt_snapshot' && !trace.systemPrompt && Array.isArray(note.systemPrompt)) {
        trace.systemPrompt = redactDelivery(note.systemPrompt.filter(v => typeof v === 'string').join('\n\n'));
        trace.systemSource = 'snapshot';
      }
      const input = replayInput(note?.content ?? note?.text ?? row.content);
      if (note?.type === 'skill_listing' && input.text) input.contexts.push({ kind: 'skills', text: input.text, source: 'transcript' });
      if (note?.type === 'silent_turn_reminder' && input.text) input.contexts.push({ kind: 'context', text: input.text, source: 'transcript' });
      if (note?.type === 'system_reminder' && input.text) input.contexts.push({ kind: 'sr', text: input.text, source: 'transcript' });
      if (input.contexts.length) turns.push({ role: 'context', ts, contexts: input.contexts });
      return;
    }
    if (row.type === 'user' || relay) {
      for (const b of blocks(msg?.content)) {
        if (b?.type !== 'tool_result') continue;
        const tool = tools.get(b.tool_use_id);
        if (!tool) continue;
        const output = replayInput(b.content);
        tool.result = [output.text, output.images ? '[image]'.repeat(output.images) : ''].filter(Boolean).join('\n');
        tool.state = b.is_error ? 'error' : 'done';
        turns.push({ role: 'result', ts, toolId: tool.id, contexts: output.contexts });
      }
      const input = row.isMeta && !relay ? replayInstructions('claude', 'context', msg?.content) : replayInput(relay ? relay.text : msg?.content);
      if (relay?.source === 'feishu') input.contexts.unshift({ kind: 'feishu', text: '', source: 'transcript' });
      const before = turns.length;
      appendInput(turns, ts, input, row.isCompactSummary || (row.isMeta && !relay));
      if (turns.length > before && turns.at(-1).role === 'user') currentUser = turns.at(-1);
      return;
    }
    if (row.type !== 'assistant' || !msg) return;
    const response = msg.id && byResponse.get(msg.id);
    const turn = { role: 'assistant', ts, text: '', thinking: '', tools: [], ...toolModel(!row.isApiErrorMessage && msg.model), msgId: msg.id || '' };
    for (const b of blocks(msg.content)) {
      if (b?.type === 'text') turn.text += redactDelivery(b.text) || '';
      if (b?.type === 'thinking') turn.thinking += redactDelivery(b.thinking) || '';
      if (b?.type !== 'tool_use') continue;
      const existing = tools.get(b.id);
      const input = redactDelivery(JSON.stringify(b.input || {}, null, 2));
      if (existing) { existing.input = input; continue; }
      const tool = { id: b.id, name: b.name, input, result: '', state: 'pending', ...toolModel(turn.model), ...store.toolModel(sessionId, b.id) };
      if (b.id) tools.set(b.id, tool);
      turn.tools.push(tool);
    }
    if (response) {
      // A later block with the same response ID may follow tool results.
      // Update cumulative snapshots in place; append distinct blocks at their own position.
      for (const key of ['text', 'thinking']) {
        if (!turn[key]) continue;
        const prev = response[key];
        if (prev && turn[key].startsWith(prev[key])) {
          prev[key] = turn[key]; turn[key] = '';
        } else {
          response[key] = turn;
        }
      }
      if (turn.text || turn.thinking || turn.tools.length) turns.push(turn);
      return;
    }
    if (!turn.text && !turn.thinking && !turn.tools.length) return;
    const cap = msg.id && store.getByMessageId(msg.id);
    const meta = cap && store.metadata(cap.id);
    const owner = meta?.observation?.sessionId || meta?.sessionId;
    if (cap && (!owner || owner === sessionId)) {
      trace.captured = true;
      trace.totalRounds++;
      if (!trace.systemPrompt && cap.system) { trace.systemPrompt = redactDelivery(cap.system); trace.systemSource = 'capture'; }
      trace.clientVersion ||= cap.clientVersion || '';
      trace.userAgent ||= cap.userAgent || '';
      if (!trace.toolDefs.length) trace.toolDefs = cap.tools || [];
      if (cap.thinking && !turn.thinking) { turn.thinking = redactDelivery(cap.thinking); turn.thinkingLive = true; }
      turn.round = roundInfo(meta || cap);
      if (currentUser) currentUser.rounds.push(turn.round);
      const known = new Set();
      for (let i = turns.length - 1; i >= 0 && turns[i].role !== 'assistant'; i--) {
        for (const ctx of turns[i].contexts || []) if (isReplayReminder(ctx)) known.add(ctx.text);
      }
      turn.contexts = capturedReminders(cap).filter(ctx => !known.has(ctx.text) && known.add(ctx.text));
    }
    if (msg.id) byResponse.set(msg.id, { text: turn.text && turn, thinking: turn.thinking && turn });
    turns.push(turn);
  })) return null;
  return trace;
}

function codexReplay(fp, store, id) {
  const trace = { engine: 'codex', turns: [], project: '', systemPrompt: '', systemSource: 'transcript', toolDefs: [], captures: [] };
  const turns = trace.turns, tools = new Map(), owners = new Map();
  let model = '';
  if (!readRows(fp, row => {
    const rec = codexRecord(row);
    if (!rec) return;
    const { kind, p } = rec, ts = rec.ts || '';
    if (kind === 'session_meta') {
      trace.project ||= p.cwd || '';
      const system = p.base_instructions?.text ?? p.base_instructions ?? p.instructions;
      if (typeof system === 'string') trace.systemPrompt ||= redactDelivery(system);
    }
    if (kind === 'turn_context') { model = p.model || ''; trace.project ||= p.cwd || ''; }
    if (kind === 'event_msg' && p.type === 'task_started') model = '';
    if (kind === 'event_msg' && p.type === 'task_complete' && Number.isFinite(p.duration_ms)) turns.push({ role: 'meta', ts, durationMs: p.duration_ms });
    if (kind !== 'response_item') return;
    if (p.type === 'message' && ['user', 'developer', 'system'].includes(p.role)) {
      const instruction = p.role !== 'user' || !codexUserText(blocks(p.content));
      const input = instruction ? replayInstructions('codex', p.role === 'user' ? 'context' : p.role, p.content) : replayInput(p.content);
      appendInput(turns, ts, input, instruction || !codexUserText([{ type: 'text', text: input.text }]), p.role !== 'user' ? p.role : undefined);
    } else if (p.type === 'message' && p.role === 'assistant') {
      const text = redactDelivery(codexAssistantText(p.content));
      if (text) turns.push({ role: 'assistant', ts, text, ...toolModel(model, 'settings') });
    } else if (p.type === 'reasoning') {
      const summary = redactDelivery(reasoningText(p));
      if (summary) turns.push({ role: 'assistant', ts, thinking: summary, ...toolModel(model, 'settings') });
    } else if (['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call'].includes(p.type)) {
      const callId = p.call_id || p.id;
      if (callId && tools.has(callId)) return;
      const name = p.name && p.namespace && p.namespace !== 'functions' ? p.namespace + '.' + p.name : p.name || (p.type === 'web_search_call' ? 'web_search' : p.type);
      const args = p.arguments ?? p.input ?? p.action ?? {};
      const tool = { id: callId, name, input: redactDelivery(typeof args === 'string' ? args : JSON.stringify(args, null, 2)), state: p.type === 'web_search_call' ? 'done' : 'pending',
        ...toolModel(model, 'settings'), ...store.toolModel(id, callId) };
      if (callId) tools.set(callId, tool);
      const turn = { role: 'assistant', ts, tools: [tool] };
      if (callId) owners.set(callId, turn);
      turns.push(turn);
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const tool = tools.get(p.call_id);
      if (tool) {
        const result = toolOutput(p.output);
        tool.result = redactDelivery(typeof result === 'string' ? result : JSON.stringify(result ?? ''));
        tool.state = 'done'; turns.push({ role: 'result', ts, toolId: tool.id });
      }
    }
  }, SKIP_MESSAGES)) return null;
  const caps = store.list().filter(r => r.engine === 'codex' && (r.sessionId === id || r.observation?.sessionId === id) && /\/responses(?:\?|$)/.test(r.path)).reverse();
  trace.captures = caps.map(roundInfo);
  trace.captured = !!caps.length;
  trace.totalRounds = caps.length;
  if (!caps.length) return trace;
  const inputReminders = new WeakMap();
  let seen = new Set();
  for (const turn of turns) {
    if (turn.role === 'user') seen = new Set();
    for (const c of turn.contexts || []) if (isReplayReminder(c)) seen.add(c.text);
    if (turn.tools) inputReminders.set(turn, new Set(seen));
  }
  for (const [index, meta] of caps.entries()) {
    if (index > 0 && !meta.hasSystemReminder && (trace.systemSource === 'capture' || !meta.hasSystemPrompt)) continue;
    const cap = store.get(meta.id);
    if (!cap) continue;
    if (cap.system && trace.systemSource !== 'capture') {
      trace.systemPrompt = redactDelivery(cap.system); trace.systemSource = 'capture';
    }
    if (!trace.toolDefs.length) trace.toolDefs = cap.tools || [];
    trace.clientVersion ||= cap.clientVersion || '';
    if (!meta.hasSystemReminder) continue;
    // Only an exact call ID can tie a Responses request to its transcript step.
    const turn = (meta.toolCallIds || []).map(key => owners.get(key)).find(Boolean);
    const known = turn ? inputReminders.get(turn) : new Set();
    const contexts = capturedReminders(cap).filter(ctx => !known.has(ctx.text) && known.add(ctx.text));
    if (turn) {
      (turn.contexts ||= []).push(...contexts.map(ctx => ({ ...ctx, captureId: meta.id })));
    } else if (contexts.length) {
      trace.captures[index].contexts = contexts;
    }
  }
  return trace;
}
module.exports = { replayInput, capturedReminders, claudeReplay, codexReplay };
