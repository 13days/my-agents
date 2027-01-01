const { observeTurn } = require('./rollout');
const { collabProgress } = require('./activities');
const { toolModel, codexCallId } = require('../../core/tool-model');
const { deliveryMetadata } = require('../../conversation-state').links;
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { codexNotice, codexLoginHint, connectionRetry } = require('../../conversation-state');
const { createTurnQueue, inputClosed } = require('../../core/turn-queue');

// Codex has no long-lived stdin protocol in `exec` mode, so each panel turn
// runs `codex exec --json` (first turn) or `codex exec resume <thread>` (later
// turns). Steering stops the running process and resumes with the new input.
function codexArgs({ threadId, cwd, model, config = [], images = [], fork = false }) {
  const args = ['exec'];
  if (threadId) args.push(fork ? 'fork' : 'resume');
  for (const file of images) args.push('-i', file);
  args.push('--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox');
  if (model) args.push('-m', model);
  for (const item of ['model_reasoning_summary="auto"', ...config]) args.push('-c', item);
  if (threadId) args.push(threadId); else args.push('-C', cwd);
  args.push('-'); // prompt is read from stdin: no argv length or leading-dash issues
  return args;
}

function toolEvent(item) {
  switch (item.type) {
    case 'command_execution': return { name: 'shell', input: { command: item.command } };
    case 'file_change': return { name: 'apply_patch', input: { changes: item.changes } };
    case 'mcp_tool_call': return { name: `${item.server}.${item.tool}`, input: item.arguments };
    case 'web_search': return { name: 'web_search', input: { query: item.query } };
    case 'todo_list': return { name: 'update_plan', input: { items: item.items } };
    case 'collab_tool_call': return { name: item.tool || 'agent', input: item };
    default: return null;
  }
}
function reasoningText(item) {
  return typeof item.text === 'string' ? item.text : (Array.isArray(item.summary) ? item.summary : []).map(part => part?.text || '').filter(Boolean).join('\n\n');
}
// A marker starts one assistant item. Deltas within that item carry no marker.
function codexPhase(item) {
  return item.phase === 'commentary' || item.phase === 'final_answer' ? item.phase : 'message';
}
function toolResult(item) {
  if (item.type === 'collab_tool_call') return { output:{receiver_thread_ids:item.receiver_thread_ids,agents_states:item.agents_states}, isError:item.status === 'failed' };
  if (item.type === 'command_execution') return { output: item.aggregated_output || '', isError: item.status === 'failed' || (item.exit_code !== null && item.exit_code !== undefined && item.exit_code !== 0) };
  if (item.type === 'file_change') return { output: (item.changes || []).map(c => `${c.kind} ${c.path}`).join('\n'), isError: item.status === 'failed' };
  if (item.type === 'mcp_tool_call') return { output: item.error?.message || item.result?.content || item.result || '', isError: !!item.error || item.status === 'failed' };
  if (item.type === 'todo_list') return { output: (item.items || []).map(i => `${i.completed ? '[x]' : '[ ]'} ${i.text}`).join('\n'), isError: false };
  return { output: '', isError: item.status === 'failed' };
}

function createCodexRunner({ cli, cwd, threadId = '', model = '', config = [], env = process.env, emit, onIdle, onThread, transcriptPath, spawnImpl = spawn, tmpDir = path.join(os.tmpdir(), 'my-agents-codex') }) {
  // Wait for CLI confirmation; an occupied thread must never silently fork.
  const resumeId = threadId;
  threadId = '';
  let child = null, stopped = false, stderr = '';
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {});

  const writeImages = images => (images || []).map((image, i) => {
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const ext = image.mimeType.split('/')[1].replace('jpeg', 'jpg');
    const file = path.join(tmpDir, `${Date.now()}-${process.pid}-${i}-${Math.random().toString(36).slice(2)}.${ext}`);
    fs.writeFileSync(file, Buffer.from(image.data, 'base64'), { mode: 0o600 });
    return file;
  });

  const run = entry => {
    stderr = '';
    emit('turn', { id: entry.id });
    const files = writeImages(entry.payload.images);
    const args = codexArgs({ threadId: threadId || resumeId, cwd, model, config, images: files });
    const status = data => emit('status',{...data,messageId:entry.id});
    const observe = observeTurn(threadId || resumeId,transcriptPath,status);
    const progress = collabProgress(status);
    let proc, timer;
    try { proc = spawnImpl(cli, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { for (const file of files) fs.rm(file, { force: true }, () => {}); finish({ error: `无法启动 Codex：${e.message}` }); return; }
    child = proc;
    let buffer = '', completed = false, failed = '', started = false, sawOutput = false;
    const tools = new Set(), summaries = new Map();
    const prefix = `${entry.id.slice(0, 8)}-`;
    const warn = message => {
      const code = codexNotice(message);
      if (code) emit('diagnostic', { code, message });
      else emit('warning', { warning: message, ...(connectionRetry(message) ? { kind: 'connection_retry' } : {}) });
    };
    const line = text => {
      let msg; try { msg = JSON.parse(text); } catch { return; }
      if (/^(thread\.started|turn\.|item\.)/.test(msg.type)) started = true;
      if (msg.type === 'thread.started' && msg.thread_id) {
        if (observe && !timer) {
          const read = () => observe(msg.thread_id);
          timer = setInterval(read, 750);
          timer.unref?.();
        }
        if (!threadId) { threadId = msg.thread_id; onThread?.(threadId); resolveReady(threadId); }
      } else if (msg.type === 'item.started' || msg.type === 'item.updated' || msg.type === 'item.completed') {
        const item = msg.item || {};
        if (item.type === 'agent_message' && msg.type === 'item.completed' && item.text) {
          emit('text', { text: (entry.wroteText ? '\n\n' : '') + item.text, codexPhase:codexPhase(item) });
          entry.wroteText = true;
          entry.replyText = !item.phase || item.phase === 'final_answer' ? item.text : '';
        } else if (item.type === 'reasoning') {
          const text = reasoningText(item), id = prefix + item.id;
          if (text && summaries.get(id) !== text) { summaries.set(id, text); emit('reasoning', { id, text }); }
        } else if (item.type === 'error') {
          warn(item.message || 'Codex 警告');
        }
        else if (item.type !== 'reasoning') {
          const tool = toolEvent(item);
          if (!tool) return;
          entry.replyText = '';
          const id = prefix + item.id;
          if (!tools.has(id)) { tools.add(id); emit('tool', { id, ...codexCallId(item.call_id, item.id), ...toolModel(model, 'settings'), ...tool }); }
          if (item.type === 'collab_tool_call') progress(item,id);
          if (msg.type === 'item.completed') emit('tool_result', { id, ...codexCallId(item.call_id, item.id), ...toolResult(item) });
        }
      } else if (msg.type === 'turn.completed') {
        completed = true; failed = ''; entry.usage = msg.usage || null;
      } else if (msg.type === 'turn.failed') {
        failed = msg.error?.message || 'Codex 本轮失败';
      } else if (msg.type === 'error' && msg.message) {
        // Retain the last real failure for CLIs which exit without turn.failed.
        if (!codexNotice(msg.message) && !completed && !connectionRetry(msg.message)) failed = msg.message;
        warn(typeof msg.message === 'string' && msg.message.includes('request_too_large') ? explainCodexError(msg.message) : msg.message);
      }
    };
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      sawOutput = true;
      buffer += chunk;
      let cut; while ((cut = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, cut)); buffer = buffer.slice(cut + 1); }
    });
    proc.stderr.on('data', chunk => { if (stderr.length < 8000) stderr += chunk.toString('utf8'); });
    proc.stdin.on('error', () => {});
    proc.stdin.end(entry.payload.prompt);
    let closed = false;
    const done = (code, signal, spawnError) => {
      if (closed) return; closed = true;
      if (buffer.trim()) line(buffer.trim());
      if (timer) { clearInterval(timer); observe(threadId); entry.codexUsage = observe.usage(); }
      for (const file of files) fs.rm(file, { force: true }, () => {});
      child = null;
      // A generic timeout (or even a partial stdout frame) is not proof of non-delivery.
      if (!threadId && !sawOutput && !stopped && !entry.interrupted && !signal && code === 1 &&
          stderr.trim() === 'Error: timed out waiting for cloud config bundle after 20s') {
        const error = Object.assign(Error('Codex 启动时加载云端配置超时，请检查网络后重试。'),
          {status:409, code:'CODEX_CONFIG_TIMEOUT', delivery:'not_sent'});
        rejectReady(error);
        return finish({error:error.message});
      }
      // Only an explicit rejection for this exact thread, before any turn activity,
      // proves that it is safe to submit to the original daemon instead.
      if (!threadId && resumeId && !started && !stopped && !entry.interrupted && !signal && code > 0 &&
          (stderr + '\n' + failed).includes('thread-store conflict: thread ' + resumeId + ' already has an active writer')) {
        const error = Object.assign(new Error(writerHint), { status:409, code:'CODEX_WRITER_BUSY', delivery:'not_sent' });
        rejectReady(error);
        return finish({ error:error.message });
      }
      if (!threadId) rejectReady(new Error(explainCodexError(failed || spawnError || stderr.trim().slice(-2000)) || `Codex 未能创建会话（${signal || `状态码 ${code}`}）`));
      if (entry.interrupted || stopped) return finish({ interrupted: true });
      if (failed) return finish({ error: failed });
      if (!completed) return finish({ error: spawnError || stderr.trim().slice(-2000) || `Codex 提前结束，未完成回复（${signal || `状态码 ${code}`}）` });
      finish({});
    };
    proc.on('error', e => done(null, null, `无法启动 Codex（${cli}）：${e.message}。可用环境变量 CODEX_CLI 指定路径。`));
    proc.on('close', (code, signal) => done(code, signal));
  };

  const finish = ({ error = '', interrupted = false }) => {
    const entry = queue.current;
    error = explainCodexError(error);
    if (error) emit('error', { error });
    emit('done', { ...(!error && !interrupted && deliveryMetadata(entry?.replyText)), sessionId: threadId, ...(entry?.codexUsage && {codexUsage:entry.codexUsage}), cost: null, turns: 1, usage: entry?.usage || null, isError: !!error, error, interrupted, ...(interrupted && stopped && { stopped: true }) });
    queue.finish();
  };
  const queue = createTurnQueue({
    start: run,
    // Codex exec has no interrupt protocol: stop the process and resume with the new input.
    interrupt: () => child.kill('SIGINT'),
    canInterrupt: () => !!child && !!(threadId || resumeId),
    onIdle: () => onIdle?.(),
  });

  return {
    ready,
    get threadId() { return threadId || resumeId; },
    get currentId() { return queue.currentId; },
    get pendingCount() { return queue.pendingCount; },
    get interrupted() { return queue.interrupted; },
    get running() { return !!child; },
    steerQueued(messageId,activeMessageId) {
      if (!queue.steerQueued(messageId,activeMessageId)) return false;
      emit('status',{kind:'queued_steer',messageId,activeMessageId});
      return true;
    },
    submit(id, input, steer = false, onAccept) {
      if (stopped) throw inputClosed();
      queue.submit(id, { prompt: input.prompt, images: input.images }, steer, onAccept);
    },
    stop() { stopped = true; queue.stop(); },
    kill(signal = 'SIGTERM') { child?.kill(signal); },
    get stderr() { return stderr; },
  };
}
const writerHint = '原 Codex 会话正被占用，消息未发送。请在原终端继续，或等任务结束并退出该会话后重试。未复制会话。';
const ERROR_HINTS = [
  [/modelProviderMismatch|your current provider is/, '这个会话创建时用的模型提供方与当前不同，无法续接。请新开一个对话。'],
  [/\b401\b|Unauthorized|not logged in/i,'Codex 登录可能已失效，请在终端运行 codex login 后重试。'],
];
function explainCodexError(error) {
  if (!error) return error;
  const { hints, failureCode } = require('./rejection');
  const code = failureCode(error);
  if (code) return hints[code];
  // Codex returns the complete HTTP 400 envelope in turn.failed.
  if (typeof error === 'string' && error.includes('request_too_large')) {
    try {
      const detail = JSON.parse(error)?.error;
      if (detail?.code === 'request_too_large' && typeof detail.message === 'string') return detail.message;
    } catch {}
  }
  if (/already has an active writer/i.test(error)) return '原 Codex 会话正被占用，请在原终端核对进度后继续。';
  const login = codexLoginHint(error);
  if (login !== error) return login;
  const hint = ERROR_HINTS.find(([re]) => re.test(error))?.[1];
  return hint ? `${hint}\n\n${error}` : error;
}

module.exports = { createCodexRunner, codexArgs, explainCodexError, reasoningText, codexPhase };
