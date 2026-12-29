const ChatTasks = require('../../conversation-state').replyTasks;
const { createTurnUsage, createContextUsage } = require('./turn-usage');
const { createActivities } = require('./activities');
const { publicRate } = require('../../core/model-pricing');
const { toolModel } = require('../../core/tool-model');
const fs = require('fs');
const path = require('path');
const { updateJsonLines, retainHistory } = require('../../core/incremental-jsonl');
const { reasoningText, codexPhase } = require('./runner');
const { messageTimestamp, annotateMessageTimings } = require('../../message-timing');

// Reads Codex CLI rollout files (~/.codex/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl).
// Newer files wrap records as {timestamp, type, payload}; older ones store the
// response items at top level. Both are normalized to the panel's message shape.
const { taskTitle, preferredTitle, visiblePromptText: stripGatewayContext } = require('../../conversation-state');
const ID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

// Codex injects AGENTS.md, environment and skill context as user messages.
function codexUserText(content) {
  const text = (Array.isArray(content) ? content : []).filter(b => b && (b.type === 'input_text' || b.type === 'text')).map(b => b.text || '').join('\n');
  const t = stripGatewayContext(text).trim();
  if (!t || t.startsWith('# AGENTS.md instructions') || /^<(environment_context|user_instructions|INSTRUCTIONS|turn_aborted|user_shell_command|skill|subagent_notification|permissions)/.test(t)) return '';
  return t;
}
function codexImages(content) {
  return (Array.isArray(content) ? content : []).filter(b => b?.type === 'input_image' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(b.image_url || '')).map(b => {
    const [, mimeType, data] = b.image_url.match(/^data:(image\/[a-z]+);base64,(.*)$/);
    return { mimeType, data };
  });
}
function parseArgs(text) { try { return JSON.parse(text); } catch { return text; } }
function toolOutput(output) {
  if (typeof output === 'string') {
    const parsed = parseArgs(output);
    return parsed && typeof parsed === 'object' && typeof parsed.output === 'string' ? parsed.output : output;
  }
  if (Array.isArray(output)) return output.map(b => b?.text || '').join('');
  return output;
}
function codexRecord(row) {
  if (!row || typeof row !== 'object') return null;
  return row.payload && typeof row.payload === 'object' ? { ts: row.timestamp, kind: row.type, p: row.payload }
    : typeof row.type === 'string' ? { ts: row.timestamp, kind: row.type === 'message' || row.type.endsWith('call') || row.type.endsWith('output') || row.type === 'reasoning' ? 'response_item' : row.type, p: row }
    : row.id && 'instructions' in row ? { ts: row.timestamp, kind: 'session_meta', p: row } : null;
}
function codexAssistantText(content) {
  return (Array.isArray(content) ? content : []).filter(b => b?.type === 'output_text' || b?.type === 'text').map(b => b.text || '').join('');
}
const { codexSkipFor } = require('./rollout');
const SKIP_SUMMARY = codexSkipFor(
  new Set(['session_meta', 'turn_context', 'event_msg', 'response_item']),
  { event_msg: new Set(['thread_settings_applied']), response_item: new Set(['message']) },
);
const SKIP_MESSAGES = codexSkipFor(
  new Set(['session_meta', 'turn_context', 'event_msg', 'response_item']),
  { event_msg: new Set(['task_started', 'task_complete', 'thread_settings_applied']) },
);
const SKIP_HISTORY = codexSkipFor(
  new Set(['session_meta', 'turn_context', 'event_msg', 'response_item','world_state','token_usage_record']),
  { event_msg: new Set(['task_started', 'task_complete', 'thread_settings_applied','item_completed','token_count','turn_aborted']) },
);
const SKIP_CONTEXT = codexSkipFor(
  new Set(['turn_context','token_usage_record','event_msg']),
  { event_msg:new Set(['task_started','thread_settings_applied','token_count']) },
);
const SKIP_STATS = codexSkipFor(
  new Set(['session_meta', 'turn_context', 'token_usage_record', 'event_msg']),
  { event_msg: new Set(['task_started', 'token_count', 'thread_settings_applied']) },
);
const SKIP_SEARCH = codexSkipFor(
  new Set(['session_meta', 'turn_context', 'response_item']),
  { response_item: new Set(['message']) },
);

function updateRecords(fp, cached, initialize, consume, options) {
  return updateJsonLines(fp, cached, initialize, (state, row) => {
    const record = codexRecord(row);
    if (record) consume(state, record);
  }, options);
}

function createCodexSessions({ home } = {}) {
  const root = () => path.join(home || process.env.CODEX_HOME || path.join(require('os').homedir(), '.codex'), 'sessions');
  let fileCache = { at: 0, files: new Map() };
  function files() {
    if (Date.now() - fileCache.at < 2000) return fileCache.files;
    const map = new Map();
    const walk = (dir, depth) => {
      let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const fp = path.join(dir, e.name);
        if (e.isDirectory() && depth < 3) walk(fp, depth + 1);
        else if (e.isFile()) { const m = e.name.match(ID_RE); if (m && e.name.startsWith('rollout-')) map.set(m[1], fp); }
      }
    };
    walk(root(), 0);
    const live = new Set(map.values());
    for (const fp of statsCache.keys()) if (!live.has(fp)) statsCache.delete(fp);
    fileCache = { at: Date.now(), files: map };
    return map;
  }
  const pathFor = id => files().get(id) || '';
  // 会话创建时的 model_provider（session_meta 在首行）；续接必须沿用，否则 CLI 拒绝 resume
  function provider(id) {
    const fp = pathFor(id); if (!fp) return '';
    let fd; try { fd = fs.openSync(fp, 'r'); } catch { return ''; }
    try {
      const chunks = [], buf = Buffer.alloc(65536);
      for (let pos = 0, n; pos < 4 << 20 && (n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0; pos += n) {
        const nl = buf.subarray(0, n).indexOf(10);
        chunks.push(Buffer.from(buf.subarray(0, nl < 0 ? n : nl)));
        if (nl >= 0) break;
      }
      const d = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return d.type === 'session_meta' && typeof d.payload?.model_provider === 'string' ? d.payload.model_provider : '';
    } catch { return ''; } finally { fs.closeSync(fd); }
  }
  const summaryCache = new Map();
  function summary(id, fp) {
    const cached = summaryCache.get(fp);
    let stat;
    if (cached) {
      try { stat = fs.statSync(fp); } catch { summaryCache.delete(fp); return null; }
    }
    const unchanged = stat && cached.ino === stat.ino && cached.dev === stat.dev &&
      cached.mtime === stat.mtimeMs && cached.offset === stat.size;
    const state = unchanged ? cached : updateRecords(fp, cached, () => ({ cwd: '', first: 0, firstTitle: '', title: '', promptAt: 0, count: 0, model: '' }), (state, { ts, kind, p }) => {
      const at = Date.parse(ts || p.timestamp) || 0;
      if (at && !state.first) state.first = at;
      if (kind === 'session_meta' && !state.cwd) state.cwd = p.cwd || '';
      if (kind === 'turn_context') { if (p.cwd) state.cwd = state.cwd || p.cwd; if (p.model) state.model = p.model; }
      if (kind === 'event_msg' && p.type === 'thread_settings_applied' && p.thread_settings?.model) state.model = p.thread_settings.model;
      if (kind === 'response_item' && p.type === 'message' && p.role === 'user') {
        const text = codexUserText(p.content);
        const title = preferredTitle(text);
        if (!title && !p.content?.some?.(b => b?.type === 'input_image')) return;
        state.count++;
        const line = title.slice(0, 200) || '图片对话';
        state.firstTitle ||= line;
        state.firstTask ||= taskTitle(line);
        state.title = line; state.promptAt = at || state.promptAt;
      }
    }, { skip: SKIP_SUMMARY });
    if (!state) return null;
    summaryCache.set(fp, state);
    const { title, firstTitle, cwd, count, first, promptAt, model, mtime } = state;
    const value = { id, engine: 'codex', title: title || firstTitle || id.slice(0, 8), firstTitle: state.firstTask || firstTitle, project: cwd, count, first: first || mtime, last: mtime, promptAt, model, path: fp };
    return value;
  }
  function list() {
    const out = [], current = files(), live = new Set(current.values());
    for (const fp of summaryCache.keys()) if (!live.has(fp)) summaryCache.delete(fp);
    for (const [id, fp] of current) { const s = summary(id, fp); if (s && (s.count || s.project)) out.push(s); }
    return out.sort((a, b) => b.last - a.last);
  }
  const messageCache = new Map();
  function initHistory() {
    const out = [], tasks = ChatTasks.create();
    function assistant() {
      const prev = out.at(-1);
      if (prev?.role === 'assistant') return prev;
      const msg = { role: 'assistant', text: '', tools: [] }; out.push(msg); return msg;
    }
    const activity = createActivities(tasks,task => (assistant().subtasks ||= []).push(task));
    return { out, tasks, assistant, activity, usage:createTurnUsage(), tools:new Map(), project:'', explicitDuration:new WeakSet() };
  }
  function messages(id, options) {
    const fp = pathFor(id);
    if (!fp) return null;
    const state = updateRecords(fp, messageCache.get(fp), initHistory, (state, { ts, kind, p }) => {
      const { out, tools, assistant } = state;
      if (kind === 'session_meta' && !state.project) state.project = p.cwd || '';
      if (kind === 'turn_context' && !state.project) state.project = p.cwd || '';
      const model = kind === 'turn_context' ? p.model : kind === 'event_msg' && p.type === 'thread_settings_applied' ? p.thread_settings?.model : null;
      if (kind === 'event_msg' && p.type === 'task_started') state.turnModel = '';
      if (kind === 'turn_context') state.turnModel = p.model;
      if (typeof model === 'string' && model) state.transcriptModel = { model, at: messageTimestamp(ts), source: 'settings' };
      const timestamp = messageTimestamp(ts || p.timestamp);
      state.usage.read(kind,p,timestamp);
      state.activity(kind,p,timestamp);
      if (kind === 'event_msg' && p.type === 'task_started') {
        state.hasPrompt = false;
        state.explicitTurn = true;
      }
      const end = kind === 'event_msg' && ['task_complete','turn_aborted'].includes(p.type);
      if (state.hasPrompt && (end || kind === 'token_usage_record' || (kind === 'event_msg' && p.type === 'token_count'))) {
        const last = out.at(-1), usage = state.usage.snapshot();
        if (last?.role === 'assistant' && usage) last.codexUsage = usage;
      }
      if (end) state.hasPrompt = state.explicitTurn = false;
      if (kind === 'event_msg' && p.type === 'task_complete') {
        const last = out.at(-1);
        if (last?.role === 'assistant') {
          if (timestamp) last.timestamp = timestamp;
          if (typeof p.duration_ms === 'number' && p.duration_ms >= 0) { last.durationMs = p.duration_ms; state.explicitDuration.add(last); }
        }
      }
      if (kind !== 'response_item') return;
      if (p.type === 'message' && p.role === 'user') {
        state.tasks.codex(p.content, timestamp);
        const text = codexUserText(p.content), images = codexImages(p.content);
        if (text || images.length) {
          if (!state.explicitTurn) state.usage.reset();
          state.hasPrompt = true;
          out.push({ role: 'user', text, images, ...(timestamp ? { timestamp } : {}) });
        }
      } else if (p.type === 'message' && p.role === 'assistant') {
        const text = codexAssistantText(p.content);
        if (!text) return;
        // Keep the transcript and fork digest intact. The panel only needs
        // UTF-16 offsets and tool positions, not a second copy of every item.
        const msg = assistant();
        const usage = state.usage.snapshot();
        if (usage) msg.codexUsage = usage;
        if (msg.text) msg.text += '\n\n';
        (msg.codexMessages ||= []).push({ start:msg.text.length, toolsBefore:msg.tools.length, phase:codexPhase(p) });
        msg.text += text;
        if (timestamp) msg.timestamp = timestamp;
        if (!state.explicitDuration.has(msg)) delete msg.durationMs;
      } else if (p.type === 'reasoning') {
        const text = reasoningText(p);
        if (text) { const message = assistant(); (message.reasoning ||= []).push({ id: p.id || `reasoning-${message.reasoning?.length || 0}`, text }); }
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
        const id = p.call_id || p.id;
        if (!id || tools.has(id)) return;
        const name = p.namespace && p.namespace !== 'functions' ? `${p.namespace}.${p.name}` : p.name || p.type;
        const tool = { id, name, ...toolModel(state.turnModel, 'settings'), input: p.type === 'custom_tool_call' ? { input: p.input } : parseArgs(p.arguments ?? p.action), state: 'interrupted' };
        state.tasks.track(tool, timestamp);
        tools.set(id, tool); assistant().tools.push(tool);
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const tool = tools.get(p.call_id);
        if (tool) { tool.output = toolOutput(p.output); tool.state = 'done'; state.tasks.result(tool, timestamp); }
      } else if (p.type === 'web_search_call') {
        const id = p.id || `ws-${tools.size}`;
        const tool = { id, ...toolModel(state.turnModel, 'settings'), name: 'web_search', input: p.action || {}, state: 'done' };
        tools.set(id, tool); assistant().tools.push(tool);
      }
    }, { skip: SKIP_HISTORY });
    if (!state) { messageCache.delete(fp); return null; }
    retainHistory(messageCache,fp,state);
    // A receipt or a prose item is not a turn-end event. Mark only the
    // currently open tail on the returned copy, never on cached history.
    function annotate(rows,end) {
      if (options?.inputsOnly) {
        // Keep one slot per row for stable question indices. Do not clone full
        // replies or base64 payloads just to discard them in the worker.
        return rows.map(row => row.role === 'user'
          ? {role:row.role, text:row.text, timestamp:row.timestamp, images:row.images?.length ? [null] : []}
          : {role:row.role});
      }
      const page=annotateMessageTimings(structuredClone(rows));
      const tail=page.at(-1);
      if (end===state.out.length && state.explicitTurn && state.hasPrompt && tail?.role==='assistant') tail.workPending=true;
      return page;
    }
    // Callers retain launch-time replay snapshots. Later appends must not
    // mutate those snapshots through shared cached message/tool objects.
    // Slice before structuredClone so paged reads never clone the full rollout.
    if (options && (options.before !== undefined || (options.limit !== undefined && options.limit !== 0))) {
      const total = state.out.length;
      const end = options.before === undefined ? total : Math.max(0, Math.min(total, Number(options.before) || 0));
      const limit = options.limit ?? 80;
      const start = Math.max(0, end - limit);
      let rows = state.out.slice(start,end);
      if (typeof options.projectRows === 'function') rows = options.projectRows(rows,start);
      // Timing needs only the preceding user's timestamp, not its attachments.
      const prior = start > 0 && state.out[start-1];
      if (prior) rows.unshift({role:prior.role,timestamp:prior.timestamp});
      const cloned = annotate(rows,end).slice(prior ? 1 : 0);
      return { id, engine: 'codex', project: state.project, ...(state.transcriptModel && { transcriptModel: state.transcriptModel }), messages: cloned, truncated: start > 0, historyBefore: start, messageCount: total };
    }
    return { id, engine: 'codex', project: state.project, ...(state.transcriptModel && { transcriptModel: state.transcriptModel }), messages: annotate(state.out,state.out.length) };
  }

  // On-demand, independent from the message cache. Even the first read of
  // a large thread skips prompts, images, tool outputs and compacted bodies.
  const contextCache = new Map();
  function contextUsage(id) {
    const fp = pathFor(id);
    if (!fp) return null;
    const state = updateRecords(fp,contextCache.get(fp),createContextUsage,
      (state,{ts,kind,p})=>state.read(kind,p,messageTimestamp(ts || p.timestamp)), {skip:SKIP_CONTEXT});
    contextCache.delete(fp);
    if (!state) return null;
    contextCache.set(fp,state);
    if (contextCache.size>4) contextCache.delete(contextCache.keys().next().value);
    return state.snapshot();
  }

  // Keep one bucket per UTC day, model and price band. The threshold is per
  // request, not per turn or per day. No request bodies are kept in the cache.
  const statsCache = new Map();
  const fields = ['input','cached','output','reasoning','turns'];
  function accumulate(map,key,values) {
    const row = map.get(key);
    if (!row) map.set(key,{...values});
    else for (const field of fields) row[field] += values[field];
  }
  function bucket(work,day) {
    if (!work.has(day)) work.set(day,new Map());
    return work.get(day);
  }
  function mergeDays(to,from) {
    for (const [day,rows] of from) for (const [key,row] of rows) accumulate(bucket(to,day),key,row);
    return to;
  }
  function addRequest(state,work,at,model,u,ambiguous=false) {
    const input=u.input_tokens ?? 0, cached=u.cached_input_tokens ?? 0;
    const output=u.output_tokens ?? 0, reasoning=u.reasoning_output_tokens ?? 0;
    if (![input,cached,output,reasoning].every(n=>Number.isSafeInteger(n) && n>=0) || !(input || output)) return;
    const day=at ? new Date(at).toISOString().slice(0,10) : 'unknown';
    const rate=ambiguous || cached>input || u.cache_write_input_tokens ? null : publicRate(model,{input,tier:state.tier,at});
    const key=JSON.stringify([model,rate?.band]);
    accumulate(bucket(work,day),key,{key:model,input,cached,output,reasoning,turns:1,rate});
  }
  function fileStats(fp) {
    const state = updateRecords(fp, statsCache.get(fp), () => ({
      work:new Map(), legacyDays:new Map(), seen:new Set(), model:'unknown', previous:null, rateAt:0, rateLimits:null,
    }), (state, { ts, kind, p }) => {
      if (kind==='session_meta') { state.id=p.id; state.forked=!!p.forked_from_id; return; }
      const settings=kind==='turn_context' ? p : p.type==='thread_settings_applied' ? p.thread_settings : null;
      if (settings) {
        if (settings.model) state.model=settings.model;
        if (Object.hasOwn(settings,'service_tier')) state.tier=settings.service_tier;
        return;
      }
      if (p.type==='task_started') {
        mergeDays(state.work,state.legacyDays);
        state.legacyDays.clear();
        state.seen.clear();
        state.native=false;
        state.turn=p.turn_id;
        return;
      }
      const at=Date.parse(ts) || 0;
      if (kind==='token_usage_record' && p.usage) {
        if (state.id && p.thread_id && p.thread_id!==state.id) return;
        if (state.turn && p.turn_id && p.turn_id!==state.turn) return;
        const key=p.response_id || (p.turn_token_usage && JSON.stringify([p.turn_id,p.turn_token_usage]));
        if (key && state.seen.has(key)) return;
        if (key) state.seen.add(key);
        // Native usage is for this response only. A fork's first thread
        // counter can already include many millions of its parent's tokens.
        state.native=true;
        state.legacyDays.clear();
        addRequest(state,state.work,at,p.model || state.model,p.usage);
        return;
      }
      if (kind!=='event_msg' || p.type!=='token_count') return;
      if (p.rate_limits && at>=state.rateAt) { state.rateLimits=p.rate_limits; state.rateAt=at; }
      const total=p.info?.total_token_usage;
      if (!total) return;
      const previous=state.previous;
      state.previous=total;
      if (state.native) return;
      const delta={};
      for (const key of ['input_tokens','cached_input_tokens','output_tokens','reasoning_output_tokens','cache_write_input_tokens']) {
        delta[key]=(total[key] || 0)-(previous?.[key] || 0);
      }
      if (!delta.input_tokens && !delta.output_tokens) return;
      const last=p.info.last_token_usage;
      const reset=Object.values(delta).some(n=>n<0);
      const inherited=!previous && state.forked;
      if ((reset || inherited) && !last) return;
      const counts=reset || (!previous && last) ? last : delta;
      const gap=last && ['input_tokens','cached_input_tokens','output_tokens'].some(k=>(counts[k] || 0)!==(last[k] || 0));
      // A later native record for the same turn supersedes legacy snapshots.
      addRequest(state,state.turn ? state.legacyDays : state.work,at,state.model,counts,gap);
    }, { skip: SKIP_STATS });
    if (state) statsCache.set(fp,state);
    else statsCache.delete(fp);
    return state;
  }
  function daysFor(state) {
    if (!state.legacyDays.size) return state.work;
    return mergeDays(mergeDays(new Map(),state.work),state.legacyDays);
  }
  function stats() {
    const daily = new Map(), models = new Map();
    let sessions = 0, rateLimits = null, rateAt = 0;
    const paths = new Set(files().values());
    for (const fp of statsCache.keys()) if (!paths.has(fp)) statsCache.delete(fp);
    for (const fp of paths) {
      const value = fileStats(fp);
      if (!value) continue;
      sessions++;
      if (value.rateAt >= rateAt) { rateAt = value.rateAt; rateLimits = value.rateLimits; }
      for (const [day,rows] of daysFor(value)) for (const row of rows.values()) {
        const {rate, ...counts}=row;
        accumulate(daily,day,{...counts,key:day});
        accumulate(models,row.key,counts);
      }
    }
    const totals = [...models.values()].reduce((a, r) => ({ input: a.input + r.input, cached: a.cached + r.cached, output: a.output + r.output, reasoning: a.reasoning + r.reasoning, turns: a.turns + r.turns }), { input: 0, cached: 0, output: 0, reasoning: 0, turns: 0 });
    return { sessions, totals, daily: [...daily.values()].sort((a, b) => a.key.localeCompare(b.key)), models: [...models.values()].sort((a, b) => b.input + b.output - a.input - a.output), rateLimits, rateLimitsAt: rateAt || null };
  }
  function usageDays(id) {
    const fp = pathFor(id);
    const state=fp && fileStats(fp);
    return state ? daysFor(state) : [];
  }
  const invalidate = () => { fileCache = { at: 0, files: new Map() }; };
  return { list, messages, pathFor, provider, stats, files, usageDays, contextUsage, invalidate };
}
module.exports = { createCodexSessions, codexRecord, codexUserText, codexAssistantText, toolOutput, SKIP_MESSAGES, stripGatewayContext, SKIP_SEARCH, codexSkipFor };
