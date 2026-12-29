// Peek top-level envelope type (and payload.type when present) strictly before
// large payload bodies so multi-MB ignored records (e.g. `compacted`) are
// skipped at the byte level without UTF-8 decoding or JSON.parse.
function codexSkipFor(allowedTop, allowedPayload) {
  return head => {
    const text = head.toString('utf8');
    const payloadAt = text.indexOf('"payload"');
    if (payloadAt < 0) return false;
    const top = text.slice(0, payloadAt).match(/"type"\s*:\s*"([^"]+)"/)?.[1];
    if (!top) return false;
    if (!allowedTop.has(top)) return true;
    const byPayload = allowedPayload?.[top];
    if (!byPayload) return false;
    const sub = text.slice(payloadAt).match(/"payload"\s*:\s*\{\s*"type"\s*:\s*"([^"]+)"/)?.[1];
    return !!sub && !byPayload.has(sub);
  };
}

const fs = require('fs');
const { updateJsonLines } = require('../../core/incremental-jsonl');
const { replyTasks } = require('../../conversation-state');
const { createActivities, commandFields } = require('./activities');
const { createTurnUsage } = require('./turn-usage');
const { messageTimestamp } = require('../../message-timing');
const skip = codexSkipFor(new Set(['event_msg','world_state','response_item','turn_context','token_usage_record']), {
  event_msg: new Set(['task_started','item_completed','task_complete','turn_aborted','thread_settings_applied','token_count']),
  response_item: new Set(['agent_message','function_call','function_call_output']),
});

// The exec JSON stream doesn't carry the session ids of yielded commands.
// Snapshot the old EOF before submitting and wait for writer confirmation.
// Observation is read-only and optional. Never rebuild from byte zero after a
// truncate/rename, search other threads or keep a turn alive for a late row.
function observeTurn(threadId, transcriptPath, emit) {
  if (!transcriptPath) return;
  let file, cursor, active, ended = false;
  if (threadId) {
    try {
      file = transcriptPath(threadId);
      const { ino, dev, size, mtimeMs } = fs.statSync(file);
      cursor = { ino, dev, offset:size, mtime:mtimeMs, pending:Buffer.alloc(0) };
    } catch { return; }
  }
  const tasks = replyTasks.create(task => emit({kind:'codex_task',task:{...task}}));
  const activity = createActivities(tasks,()=>{});
  const commands = new Map();
  // Use the CLI's own call and receipt, never stdout or shell tool ordering.
  // The name is optional and the receipt alone doesn't prove live execution.
  function rememberCommand(p) {
    if (!p.call_id) return;
    if (p.type === 'function_call' && p.name === 'exec_command') {
      if (commands.size >= 128) commands.delete(commands.keys().next().value);
      try { commands.set(p.call_id,commandFields(JSON.parse(p.arguments)?.cmd)); } catch {}
    } else if (p.type === 'function_call_output' && commands.has(p.call_id)) {
      const fields = commands.get(p.call_id);
      commands.delete(p.call_id);
      const session = replyTasks.shellSession(p.output);
      if (!session) return;
      const id = 'shell:' + session;
      const task = tasks.lookup(id);
      if (!task) tasks.register(id,{id,kind:'background',...fields,key:'codex:' + active + ':' + id});
      else if (task.state === 'running' && !task.name && fields.name) {
        // Some writers publish the running snapshot first. Enrich only that
        // exact shell, without starting a new timer or reviving a finished job.
        Object.assign(task,fields);
        tasks.update(id,'running');
      }
    }
  }
  const meter = createTurnUsage({resumed:!!threadId});
  const observe = (id, expectedTurn) => {
    if (ended || !id || (threadId && id !== threadId)) return;
    try {
      file ||= transcriptPath(id);
      if (!file) return;
      cursor = updateJsonLines(file,cursor,()=>{
        if (cursor) throw new Error('Rollout replaced');
        return {};
      },(_,row)=>{
        const p = row.payload;
        if (ended || !p || (p.thread_id && p.thread_id !== id)) return;
        if (row.type === 'event_msg' && p.type === 'task_started') {
          if (active && active !== p.turn_id) { ended = true; return; }
          if (expectedTurn && p.turn_id !== expectedTurn) return;
          active = p.turn_id;
          meter.read(row.type,p);
        }
        // Settings can precede task_started on resume. Never import usage from
        // a previous turn or synthesize a new activity row for accounting.
        if (row.type === 'event_msg' && p.type === 'thread_settings_applied') meter.read(row.type,p);
        if (!active || (p.turn_id && p.turn_id !== active)) return;
        if (row.type === 'turn_context' || row.type === 'token_usage_record' || p.type === 'token_count') {
          meter.read(row.type,p,messageTimestamp(row.timestamp || p.timestamp));
        }
        if (row.type === 'response_item') rememberCommand(p);
        if (row.type === 'event_msg' && ['task_complete','turn_aborted'].includes(p.type)) ended = true;
        else activity(row.type,p,row.timestamp);
      },{ skip, maxReadBytes:4 << 20, maxLineBytes:2 << 20, completeLinesOnly:true });
      if (!cursor) ended = true;
    } catch { ended = true; }
  };
  observe.usage = meter.snapshot;
  return observe;
}

module.exports = { codexSkipFor, observeTurn };
