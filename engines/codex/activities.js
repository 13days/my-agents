const { replyTasks } = require('../../conversation-state');
const { detachString } = require('../../core/incremental-jsonl');

// Only project bounded, plain-text excerpts. A slice of a large stdout string
// must not keep the original JSON row alive for the lifetime of a session.
function excerpt(value, max = 600) {
  if (typeof value !== 'string') return '';
  return detachString(value.slice(0, max).trim()
    .replace(/(\[(?:my-agents|Claude Panel) 飞书发送上下文)[\s\S]*/g,'[ … ]')
    .replace(/(Bearer\s+|(?:token|password|secret|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,'$1…'));
}

function commandFields(source) {
  const name = excerpt(source,240);
  const commandTitle = replyTasks.commandTitle(source);
  return commandTitle ? {name,commandTitle} : {name};
}

// Both live observation and history use the same task index. Process ids are
// local to a writer turn, whereas agent reports may arrive many turns later.
function createActivities(tasks, add) {
  let turn = '';
  function launch(id, kind, at, name) {
    const task = { key: 'codex:' + turn + ':' + id, kind, id, startedAt: at, name };
    tasks.register(id, task);
    add(task);
    return task;
  }
  function command(item, at, start) {
    const id = 'shell:' + item.process_id;
    const task = tasks.lookup(id);
    if (!task || !['completed','failed','cancelled','interrupted'].includes(item.status)) return;
    const code = item.exit_code;
    const state = item.status === 'completed' && Number.isInteger(code) && code !== 0 ? 'failed' : item.status;
    const cmd = item.command;
    if (Array.isArray(cmd) && !task.commandTitle) {
      const fields = commandFields(/^-[a-z]*c$/.test(cmd[1]) ? cmd[2] : cmd.slice(0,12).join(' '));
      if (!task.name) task.name = fields.name;
      if (fields.commandTitle) task.commandTitle = fields.commandTitle;
    }
    if (Number.isInteger(code)) task.exitCode = code;
    if (Number.isSafeInteger(start) && start > 0) task.startedAt = start;
    const duration = item.duration;
    if (Number.isFinite(duration?.secs) && duration.secs >= 0) {
      task.durationMs = Math.round(duration.secs * 1000 + (duration.nanos || 0) / 1e6);
    }
    tasks.update(id,state,excerpt(item.aggregated_output),at);
  }
  function agent(item, at) {
    const path = excerpt(item.agent_path,128), thread = excerpt(item.agent_thread_id,128);
    const id = path || thread;
    if (!id) return;
    const status = item.kind === 'started' ? 'running' : replyTasks.outcome(item.kind);
    if (!status) return;
    let task = tasks.lookup(thread) || tasks.lookup(path);
    if (!task) {
      if (item.kind !== 'started') return;
      task = launch(id,'agent',at,path.split('/').pop());
    }
    if (turn && !task.activityKey) task.activityKey = 'codex:' + turn + ':' + id;
    if (thread) { tasks.register(thread,task); task.threadId = thread; }
    if (path) tasks.register(path,task);
    if (item.model) task.model = excerpt(item.model,120);
    tasks.update(id,status,excerpt(item.message),at);
  }
  return (kind, p, at) => {
    if (kind === 'event_msg' && p.type === 'task_started') {
      if (turn && turn === p.turn_id) return;
      turn = p.turn_id || '';
      tasks.resetShells();
      return;
    }
    if (p.turn_id && turn && p.turn_id !== turn) return;
    if (kind === 'world_state') {
      const sessions = p.state?.command_sessions?.sessions;
      if (!sessions) return;
      for (const [key, session] of Object.entries(sessions)) {
        if (!/^\d+$/.test(key) || String(session?.session_id) !== key || session.status !== 'Running') continue;
        const id = 'shell:' + key;
        const task = tasks.lookup(id) || launch(id,'background',at,'');
        task.startedAt ??= at;
        if (turn) task.activityKey = 'codex:' + turn + ':' + id;
        if (task.state !== 'running') tasks.update(id,'running','',at);
      }
    } else if (kind === 'event_msg' && p.type === 'item_completed') {
      if (p.item?.type === 'CommandExecution') command(p.item,at,p.started_at_ms);
      if (p.item?.type === 'SubAgentActivity') agent(p.item,at);
    } else if (kind === 'response_item' && p.type === 'agent_message' && tasks.lookup(p.author)?.kind === 'agent') {
      for (const block of Array.isArray(p.content) ? p.content : []) {
        if (block?.type !== 'input_text' || typeof block.text !== 'string') continue;
        const header = block.text.slice(0,512).match(/^Message Type: (FINAL_ANSWER|MESSAGE)\r?\n(?:Task name: [^\n]*\n)?Sender: ([^\r\n]+)\r?\nPayload:\s*/);
        if (!header || header[2] !== p.author) continue;
        tasks.update(p.author,header[1] === 'FINAL_ANSWER' ? 'completed' : 'running',excerpt(block.text.slice(header[0].length)),at);
      }
    }
  };
}

// The spawn tool can return successfully while its worker is still running.
// Emit agent changes on item updates even if the tool itself hasn't changed.
function collabProgress(emit) {
  const seen = new Map();
  return (item, toolId) => {
    const spawn = ['spawn_agent','spawnAgent'].includes(item.tool);
    for (const [id, info] of Object.entries(item.agents_states || item.agentsStates || {})) {
      const state = replyTasks.outcome(info?.status || info);
      const detail = excerpt(info?.message);
      if (!state || seen.get(id) === state + ':' + detail) continue;
      seen.set(id,state + ':' + detail);
      emit({kind:'background_task',id,state,detail,...(spawn && {toolId})});
    }
  };
}

module.exports = { createActivities, collabProgress, excerpt, commandFields };
