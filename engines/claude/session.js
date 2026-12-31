const ChatTasks = require('../../conversation-state').replyTasks;
const { toolModel } = require('../../core/tool-model');
const { deliveryMetadata } = require('../../conversation-state').links;
const crypto = require('crypto');
const fs = require('fs');
const { createTurnQueue } = require('../../core/turn-queue');
const { createClaudeTurnUsage } = require('./turn-usage');
const { createPermissionBridge } = require('./permissions');
const { createSessionSchedules } = require('./schedules');
const { cliResultError, noResponseMarker, claudeTextBoundary } = require('./result');
const { imageContent, imageMessage } = require('../../core/chat-input');
const { updateJsonLines } = require('../../core/incremental-jsonl');

const { deliveryDirectory } = require('../../core/session-delivery');

const MAX_STDOUT_LINE = 32 * 1024 * 1024;
const SKIP_NON_USER = head => {
  const text = head.toString('utf8');
  return text.includes('"type":"assistant"') || text.includes('"type":"progress"') || text.includes('"type":"system"');
};

// One long-lived `claude -p --input-format stream-json` process per session.
// Normalizes the CLI stream-json protocol into panel events.
function openClaudeSession({ host, cli, env, cwd, sessionId, resume, model, effort, settingsEnv, emit, onIdle, onClosed, transcript, transcriptPath, timeoutMs = 0, policyHooks = null }) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--dangerously-skip-permissions'];
  args.push('--replay-user-messages');
  const deliveries = deliveryDirectory(sessionId);
  if (deliveries) args.push('--append-system-prompt',
    `交付生成的文件时，将最终副本实际保存到当前工作区的 ./${deliveries}/ 下。确认文件存在后，在最终回复中使用指向该副本的相对 Markdown 链接。临时目录 /mnt/data 中的文件需要先复制到上述目录。`);
  args.push(resume ? '--resume' : '--session-id', sessionId);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  // settings.json env outranks the process env; --settings guarantees routing through the panel proxy.
  if (settingsEnv && Object.keys(settingsEnv).length) args.push('--settings', JSON.stringify({ env: settingsEnv }));
  const child = host.spawn(cli, args, { cwd, env });
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');

  let processing = false, compaction = null;
  let stdout = '', stderr = '', sentText = false, ended = false, timer;
  let streamedText = '', responseText = '', separateReply = false;
  const streamingTools = new Map(), thinking = new Map();
  const toolAliases = new Map(), pendingTools = new Map();
  const backgroundTasks = new Set();
  const schedules = createSessionSchedules(() => { if (!ended && !stopped) onIdle(); });
  let waking = false, scheduled = false;
  // Only agents launched by this foreground turn can delay its result.
  const agentTools = new Map(), activeAgents = new Set(), finishedAgents = new Set();
  const launches = new Map();
  let responseModel = '', reportedTokens = 0;
  let startsText = claudeTextBoundary();
  let waitingForSummary = false, modelMessage = '', interimResult = null;
  const usage = createClaudeTurnUsage();
  function resetTurnState() {
    usage.reset(); startsText = claudeTextBoundary();
    agentTools.clear(); activeAgents.clear(); finishedAgents.clear(); launches.clear();
    waitingForSummary = false; modelMessage = ''; responseModel = ''; interimResult = null;
  }
  function agentFinished(id) {
    if (!id || finishedAgents.has(id)) return;
    backgroundTasks.delete(id);
    const owned = activeAgents.delete(id);
    if (owned || Array.from(launches.values()).some(task => task.id === id)) finishedAgents.add(id);
    if (owned && !activeAgents.size) waitingForSummary = true;
  }
  function registerAgent(toolId, taskId, asyncReceipt = true) {
    if (!toolId || typeof taskId !== 'string' || !taskId) return;
    // Disk can get ahead of the matching stdout tool snapshot (including an aliased tool ID).
    const confirmed = asyncReceipt || launches.get(toolId)?.confirmed;
    launches.set(toolId, { id: taskId, confirmed });
    if (launches.size > 256) launches.delete(launches.keys().next().value);
    if (agentTools.has(toolId) && (confirmed || agentTools.get(toolId)) && !finishedAgents.has(taskId)) activeAgents.add(taskId);
  }
  function observeAgentTool(id, alias, explicitBackground) {
    const first = !agentTools.has(id); agentTools.set(id, explicitBackground || agentTools.get(id) || false);
    const launch = launches.get(alias) || launches.get(id);
    if (!launch || !(launch.confirmed || agentTools.get(id))) return;
    if (!finishedAgents.has(launch.id)) activeAgents.add(launch.id);
    else if (first && !activeAgents.size) waitingForSummary = true;
  }
  function readAgentNotification(row) {
    const notice = ChatTasks.notification(row);
    if (!notice) return;
    send('status', { kind:'background_task', ...notice });
    if (notice.state !== 'running') agentFinished(notice.id);
  }
  const turnIds = [];
  const outputId = () => turnIds.at(-1) || queue.currentId;
  const send = (event, data) => {
    if (ended) return;
    const id = outputId();
    emit(event, { ...(id ? {messageId:id} : waking ? {autonomous:true} : {}), ...data });
  };
  const sendText = (text, index) => {
    if (!text) return;
    const boundary = startsText(modelMessage,index) || separateReply;
    sentText = true; responseText += text;
    send('text', { ...(boundary && {claudeMessageStart:true}), text: (separateReply ? '\n\n' : '') + text }); separateReply = false;
  };
  const write = message => child.stdin.write(JSON.stringify(message) + '\n');
  let interruptId = '', awaitingResumeInput = !!resume, sawNoResponseMarker = false;

  const writeInput = entry => write({ ...entry.payload, uuid: entry.id, parent_tool_use_id: null });
  const queue = createTurnQueue({
    forward: writeInput,
    // A wakeup has no foreground turn ID. Wait for its own result before
    // writing another input, otherwise that result settles the new question.
    canStart: () => !waking,
    isOpen: () => !child.stdin.destroyed && !child.stdin.writableEnded,
    start: entry => {
      clearTimeout(timer);
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) timer = setTimeout(() => {
        send('error', { error: `本轮已达到配置的超时时间（${Math.round(timeoutMs / 1000)} 秒）` });
        child.kill('SIGTERM');
      }, timeoutMs);
      compaction = null;
      turnIds.length = 0; turnIds.push(entry.id);
      resetTurnState(); separateReply = false; streamedText = responseText = ''; sawNoResponseMarker = false; sentText = false; streamingTools.clear(); thinking.clear(); toolAliases.clear(); pendingTools.clear(); interruptId = '';
      send('turn', { id: entry.id });
      if (!entry.forwarded) writeInput(entry);
    },
    interrupt: () => {
      interruptId = crypto.randomUUID();
      write({ type: 'control_request', request_id: interruptId, request: { subtype: 'interrupt' } });
    },
    onIdle: () => { clearTimeout(timer); send('idle', {}); onIdle(); },
  });
  const permissions = createPermissionBridge({ child, autoApprove: true, policyHooks, sessionContext: { sessionId, cwd, engine: 'claude' }, publish: (event, data) => {
    send(event, data);
    if (event === 'permission_resolved' && !queue.currentId) onIdle();
  } });

  const emitToolResult = (block, receipt) => {
    const id = toolAliases.get(block.tool_use_id) || block.tool_use_id;
    if (!block.is_error) {
      if (receipt?.isAsync === true && receipt.status === 'async_launched') registerAgent(id, receipt.agentId || receipt.taskId);
      const resumedId = resumedAgentIdFrom(block, receipt);
      if (resumedId) {
        // SendMessage can wake an already-finished agent; re-arm tracking so the turn
        // does not finish prematurely before the resumed agent reports back.
        finishedAgents.delete(resumedId);
        agentTools.set(id, true);
        registerAgent(id, resumedId, true);
      }
    }
    if (!pendingTools.has(id)) return;
    const tool = pendingTools.get(id);
    if (!block.is_error) schedules.receipt(tool,receipt);
    const owner = tool.messageId;
    pendingTools.delete(id);
    const taskReceipt = receipt && (receipt.agentId || receipt.backgroundTaskId || receipt.resumedAgentId || receipt.taskId || receipt.task_id) ? {
      resolvedModel:receipt.resolvedModel, totalToolUseCount:receipt.totalToolUseCount,
      agentId:receipt.agentId, backgroundTaskId:receipt.backgroundTaskId, taskId:receipt.taskId, task_id:receipt.task_id,
      resumedAgentId:receipt.resumedAgentId, status:receipt.status, isAsync:receipt.isAsync, timeoutMs:receipt.timeoutMs,
    } : undefined;
    send('tool_result', { ...(taskReceipt && { taskReceipt }), ...(owner ? {messageId: owner} : {}), id, output: block.content, isError: !!block.is_error });
  };
  function resumedAgentIdFrom(block, receipt) {
    if (typeof receipt?.resumedAgentId === 'string' && receipt.resumedAgentId) return receipt.resumedAgentId;
    const raw = typeof block.content === 'string' ? block.content
      : Array.isArray(block.content) ? block.content.filter(b => b?.type === 'text').map(b => b.text).join('') : '';
    if (!raw || !raw.includes('resumedAgentId')) return '';
    try { const parsed = JSON.parse(raw); return typeof parsed?.resumedAgentId === 'string' ? parsed.resumedAgentId : ''; }
    catch { return ''; }
  }
  // Some CLI versions omit user tool_result events from stdout. The transcript
  // is authoritative and also contains permission failures. Tail incrementally
  // by byte offset when the transcript path is available to avoid full rescans.
  let tailState = null, tailFile = '', killTimer;
  const initTailAtEnd = fp => {
    try {
      const st = fs.statSync(fp);
      tailState = { ino: st.ino, dev: st.dev, offset: st.size, mtime: st.mtimeMs, pending: Buffer.alloc(0), skipping: false };
      tailFile = fp;
    } catch {}
  };
  if (transcriptPath) { const initial = transcriptPath(); if (initial) initTailAtEnd(initial); }
  const syncToolResults = () => {
    if (!pendingTools.size && !agentTools.size && !backgroundTasks.size && !waking) return;
    if (transcriptPath) {
      const fp = transcriptPath();
      if (fp) {
        if (fp !== tailFile) { tailFile = fp; tailState = null; }
        try {
          const next = updateJsonLines(fp, tailState, () => ({}), (_, row) => {
            if (row.isSidechain || row.parent_tool_use_id || !['user','attachment'].includes(row.type)) return;
            if (waking && !scheduled && row.type === 'user' && row.isMeta && row.turnOrigin === 'scheduled') {
              scheduled = true;
              schedules.fired(row.message?.content);
            }
            readAgentNotification(row);
            if (!Array.isArray(row.message?.content)) return;
            for (const block of row.message.content) if (block?.type === 'tool_result') emitToolResult(block, row.toolUseResult || row.tool_use_result);
          }, { skip: SKIP_NON_USER });
          if (next) tailState = next;
          return;
        } catch {}
      }
    }
    if (!transcript) return;
    try {
      for (const message of transcript() || []) for (const tool of message.tools || []) {
        if (tool.output !== undefined) emitToolResult({ tool_use_id: tool.id, content: tool.output, is_error: tool.state === 'error' });
      }
    } catch {}
  };
  const flushThinking = (index, force) => {
    const item = thinking.get(index);
    if (!item || (!force && item.text.length - item.sent < 200)) return;
    item.sent = item.text.length;
    send('reasoning', { id: item.id, text: item.text });
  };

  function startWakeup() {
    if (waking) return;
    waking = processing = true;
    sentText = separateReply = sawNoResponseMarker = false;
    streamedText = responseText = '';
  }

  const processLine = line => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'control_request' && msg.request?.subtype === 'hook_callback' &&
        ['ma_session_crons','ma_session_wakeup'].includes(msg.request.callback_id)) {
      // Acknowledge both observations without modifying the prompt, the Stop
      // decision or the policy bridge. Do not journal any hook inputs.
      const input = msg.request.input;
      if (input && !msg.parent_tool_use_id && !msg.isSidechain && !input.agent_id && input.session_id === sessionId) {
        if (msg.request.callback_id === 'ma_session_crons' && input.hook_event_name === 'Stop') {
          schedules.replace(input.session_crons);
        } else if (msg.request.callback_id === 'ma_session_wakeup' && input.hook_event_name === 'UserPromptSubmit' &&
            schedules.size && !scheduled && !outputId() && schedules.fired(input.prompt)) {
          // Older CLIs can flush the scheduled meta row only after result.
          startWakeup();
          scheduled = true;
        }
      }
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        write({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{}}});
      }
      return;
    }
    if (!msg.parent_tool_use_id && !msg.isSidechain && schedules.size && !outputId() && !waking &&
        (msg.type === 'assistant' || msg.type === 'stream_event' ||
          msg.type === 'system' && (msg.subtype === 'init' || msg.status === 'requesting'))) {
      startWakeup();
    }
    // Claude can continue working on task notifications after a submitted turn's result.
    if (!msg.parent_tool_use_id && !msg.isSidechain && (msg.type === 'assistant' || msg.type === 'stream_event')) processing = true;
    if (msg.type === 'user' && msg.isReplay && !msg.parent_tool_use_id) {
      if (msg.uuid === queue.currentId) awaitingResumeInput = false;
      if (queue.acknowledgeForwarded(msg.uuid)) {
        turnIds.push(msg.uuid);
        startsText = claudeTextBoundary();
        sentText = sawNoResponseMarker = false; streamedText = responseText = '';
        send('turn', { id: msg.uuid, inserted: true });
      }
      return;
    }
    if (msg.type === 'system' && msg.subtype === 'init' && msg.session_id) send('status', {kind:'model_session',routeSessionId:msg.session_id});
    if (msg.type === 'system' && msg.subtype === 'api_retry') {
      const status = msg.error?.status || msg.status_code || msg.error_status;
      send('warning', { kind: 'upstream_retry', httpStatus: status, warning: `上游请求失败${status ? `（${status}）` : ''}，Claude 正在重试${msg.attempt ? `（第 ${msg.attempt} 次）` : ''}。${Number(status) >= 500 ? '请检查模型服务、网络出口或跨机代理连接。' : '请核对账号状态或请求限制。'}` });
    }
    if (msg.type === 'system' && msg.subtype === 'task_started' && msg.task_id) {
      backgroundTasks.add(msg.task_id);
      if (msg.tool_use_id) registerAgent(toolAliases.get(msg.tool_use_id) || msg.tool_use_id, msg.task_id, false);
    }
    if (msg.type === 'system' && !msg.parent_tool_use_id && msg.task_id && ['task_started','task_notification','task_progress'].includes(msg.subtype)) {
      send('status', { kind:'background_task', id:msg.task_id, toolId:toolAliases.get(msg.tool_use_id) || msg.tool_use_id,
        state:msg.subtype === 'task_notification' ? msg.status : 'running', detail:(msg.summary || msg.description)?.slice?.(0,600) });
    }
    if (msg.type === 'system' && msg.subtype === 'task_notification' && msg.task_id) {
      backgroundTasks.delete(msg.task_id);
      agentFinished(msg.task_id);
      if (!queue.currentId) onIdle();
    }
    if (permissions.handle(msg)) return;
    // Nested model streams have their own block indexes and text. Their report is
    // delivered to the main assistant, which writes the user-facing answer.
    if (msg.parent_tool_use_id || msg.isSidechain) return;
    if (msg.type === 'system' && queue.currentId) {
      // The CLI clears status before emitting the boundary. Only the boundary
      // confirms success, and each compaction owns its own progress callbacks.
      if (msg.subtype === 'status' && msg.status === 'compacting' && !compaction) {
        compaction = Symbol();
        send('status', { kind:'model_progress', phase:'compacting', characters:0 });
      } else if (compaction && msg.subtype === 'compact_boundary') {
        compaction = null;
        send('status', { kind:'model_progress', phase:'compacted', characters:0 });
      } else if (compaction && msg.subtype === 'status' && msg.status === 'requesting') {
        compaction = null;
        send('status', { kind:'model_progress', phase:'requesting', characters:0 });
      }
    }
    if (msg.type === 'control_response') {
      if (msg.response?.request_id === interruptId && msg.response?.subtype === 'error') {
        queue.keep(); interruptId = '';
        send('warning', { warning: '当前 CLI 未接受中断，补充消息将按顺序继续处理' });
      }
    } else if (msg.type === 'stream_event') {
      const ev = msg.event;
      if (ev?.type === 'message_start') {
        compaction = null;
        if (activeAgents.size) syncToolResults();
        waitingForSummary = false; modelMessage = ev.message?.id || ''; responseModel = ev.message?.model || '';
        if (!msg.isSidechain && modelMessage && ev.message.usage) usage.add(ev.message, msg.timestamp || Date.now());
        responseText = ''; streamingTools.clear(); reportedTokens = 0;
      }
      // Anthropic reports a cumulative counter for one response, not a delta.
      const tokens = ev?.usage?.output_tokens;
      if (ev?.type === 'message_delta' && modelMessage && Number.isSafeInteger(tokens) && tokens > reportedTokens) {
        if (!msg.isSidechain) usage.add({ id:modelMessage, model:responseModel, usage:ev.usage }, msg.timestamp || Date.now());
        reportedTokens = tokens;
        send('status', { kind:'output_usage', responseId:modelMessage, outputTokens:tokens });
      }
      if (ev?.type === 'content_block_start') {
        const block = ev.content_block;
        if (block?.type === 'text' && block.text) { streamedText += block.text; sendText(block.text,ev.index); }
        if (block?.type === 'thinking') thinking.set(ev.index, { id: `${(queue.currentId || 'turn').slice(0, 8)}-${msg.event?.index}-${crypto.randomUUID().slice(0, 4)}`, text: block.thinking || '', sent: 0 });
        if (block?.type === 'tool_use') {
          const tool = { id: block.id, name: block.name, finalized: false };
          if (['Agent', 'Task'].includes(tool.name)) observeAgentTool(tool.id, tool.id, block.input?.run_in_background === true);
          streamingTools.set(ev.index, tool); pendingTools.set(block.id, { ...tool, messageId: outputId() });
          send('tool', { id: block.id, name: block.name, input: block.input, ...toolModel(responseModel), partial: true });
        }
      }
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) { streamedText += ev.delta.text; sendText(ev.delta.text,ev.index); }
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'thinking_delta' && thinking.has(ev.index)) { thinking.get(ev.index).text += ev.delta.thinking || ''; flushThinking(ev.index); }
      if (ev?.type === 'content_block_stop' && thinking.has(ev.index)) flushThinking(ev.index, true);
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta' && streamingTools.has(ev.index)) send('tool_input', { id: streamingTools.get(ev.index).id, text: ev.delta.partial_json || '' });
    } else if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
      if (noResponseMarker(msg.message)) { sawNoResponseMarker = true; return; }
      syncToolResults();
      if (!msg.error && !msg.isSidechain) usage.add(msg.message, msg.timestamp || Date.now(), msg.requestId);
      const snapshotModel = toolModel(!msg.error && (msg.message.model || (msg.message.id && msg.message.id === modelMessage && responseModel)));
      if (msg.message.id && modelMessage !== msg.message.id) {
        waitingForSummary = false; modelMessage = msg.message.id; responseModel = '';
      }
      if (!msg.error && typeof msg.message.model === 'string' && msg.message.model && msg.message.model !== '<synthetic>') {
        responseModel = msg.message.model;
        send('status', { kind: 'response_model', model: msg.message.model });
      }
      for (const block of msg.message.content) {
        if (block.type === 'text' && block.text) {
          // Some CLIs emit thinking/tool snapshots between the streamed text and
          // its full block. Consume matching bytes only when its text arrives.
          if (streamedText.startsWith(block.text)) streamedText = streamedText.slice(block.text.length);
          else {
            const missing = block.text.startsWith(streamedText) ? block.text.slice(streamedText.length) : block.text;
            streamedText = ''; sendText(missing,msg.apiBlockIndex);
          }
        } else if (block.type === 'tool_use') {
          const tool = Array.from(streamingTools.values()).find(t => t.id === block.id || (!t.finalized && t.name === block.name));
          const known = toolAliases.has(block.id);
          const id = toolAliases.get(block.id) || tool?.id || block.id;
          if (['Agent', 'Task'].includes(block.name)) observeAgentTool(id, block.id, block.input?.run_in_background === true);
          if (tool) tool.finalized = true;
          toolAliases.set(block.id, id);
          if (!known || pendingTools.has(id)) pendingTools.set(id, { id, name: block.name,
            ...(block.name === 'CronCreate' && {cronInput:block.input}), messageId: pendingTools.get(id)?.messageId || outputId() });
          send('tool', { id, name: block.name, input: block.input, ...snapshotModel });
        }
      }
    } else if (msg.type === 'user') {
      readAgentNotification(msg);
      if (Array.isArray(msg.message?.content)) for (const block of msg.message.content) {
        if (block.type === 'tool_result') emitToolResult(block, msg.tool_use_result || msg.toolUseResult);
      }
    } else if (msg.type === 'result' && !msg.parent_tool_use_id) {
      compaction = null;
      // A resumed CLI can finish an interrupted input before acknowledging the new UUID.
      // Its empty success must not release our turn or start the next queued input.
      if (awaitingResumeInput && queue.currentId && msg.subtype === 'success' && !msg.is_error && msg.num_turns === 0 &&
          (!msg.result || msg.result === 'No response requested.') && !sentText) return;
      awaitingResumeInput = false; processing = false;
      syncToolResults();
      const interrupted = queue.interrupted;
      const error = interrupted ? '' : cliResultError(msg);
      const finalText = !error && !interrupted && typeof msg.result === 'string' && !(sawNoResponseMarker && msg.result === 'No response requested.') ? msg.result : '';
      const agentTurn = interimResult !== null || activeAgents.size > 0 || waitingForSummary;
      if (finalText && (agentTurn || !sentText) && !responseText.endsWith(finalText)) {
        if (responseText && !finalText.startsWith(responseText)) separateReply = true;
        sendText(finalText.startsWith(responseText) ? finalText.slice(responseText.length) : finalText);
      }
      if (waitingForSummary && interimResult !== null && finalText && finalText !== interimResult) waitingForSummary = false;
      if ((activeAgents.size || waitingForSummary) && !interrupted && !error && queue.currentId) {
        interimResult = finalText;
        send('warning', activeAgents.size
          ? { kind: 'native_background', warning: `还有 ${activeAgents.size} 个后台 Agent 正在执行，最终回复会更新到这里。` }
          : { kind: 'native_summary', warning: '后台 Agent 已结束，正在等待主会话的最终回复。' });
        separateReply = sentText; streamedText = responseText = '';
        return;
      }
      // Claude may merge several acknowledged stdin prompts into one inference result.
      // Settle every accepted message; attribute usage only to the final one.
      for (const id of turnIds.slice(0, -1)) send('done', { messageId: id, continued: true, sessionId });
      if (error) send('error', { error });
      const autonomous = !outputId();
      const claudeUsage = usage.snapshot();
      send('done', { ...(claudeUsage && { claudeUsage }),
        ...((agentTurn || autonomous) && finalText ? { finalText } : {}), ...(autonomous ? { autonomous: true, ...(scheduled && {scheduled:true}) } : {}), ...(!error && !interrupted && deliveryMetadata(finalText)), sessionId: msg.session_id || sessionId, cost: msg.total_cost_usd || null, turns: msg.num_turns || 0, usage: msg.usage || null, isError: !!error, error, interrupted, ...(sawNoResponseMarker && !sentText && !error ? { noResponse: true } : {}) });
      clearTimeout(timer);
      waking = scheduled = false;
      schedules.finish();
      turnIds.length = 0; resetTurnState();
      queue.finish();
    }
  };
  child.stdout.on('data', chunk => {
    stdout += chunk;
    if (stdout.length > MAX_STDOUT_LINE) {
      const cut = stdout.lastIndexOf('\n');
      stdout = cut >= 0 ? stdout.slice(cut + 1) : '';
      return;
    }
    let cut; while ((cut = stdout.indexOf('\n')) >= 0) { processLine(stdout.slice(0, cut)); stdout = stdout.slice(cut + 1); }
  });
  child.stderr.on('data', chunk => { if (stderr.length < 8000) stderr += chunk.toString('utf8'); });
  const toolSyncTimer = setInterval(syncToolResults, 2500);
  toolSyncTimer.unref?.();
  let stopped = false;
  const end = () => {
    clearTimeout(timer); clearTimeout(killTimer); clearInterval(toolSyncTimer);
    permissions.clear(); queue.stop(); schedules.close();
    if (!ended) { ended = true; onClosed(); }
  };
  child.on('error', e => {
    send('error', { error: `无法启动 Claude Code（${cli}）：${e.message}。可用环境变量 CLAUDE_CLI 指定路径。` });
    end();
  });
  child.on('close', (code, signal) => {
    if (stdout.trim()) processLine(stdout.trim());
    syncToolResults();
    if (!ended && !stopped && (code !== 0 || queue.currentId)) send('error', { error: stderr.trim().slice(-2000) || `Claude Code 提前结束，未完成回复（${signal || `状态码 ${code}`}）` });
    end();
  });
  const initHooks = {
    Stop: [{ hookCallbackIds: ['ma_session_crons'] }],
    UserPromptSubmit: [{ hookCallbackIds: ['ma_session_wakeup'] }],
  };
  if (policyHooks?.hasActive?.(cwd)) initHooks.PreToolUse = [{ matcher: '.*', hookCallbackIds: ['ma_policy'] }];
  write({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'initialize', hooks: initHooks } });

  return {
    ready: Promise.resolve(sessionId),
    submit(id, input, steer, onAccept) { queue.submit(id, imageMessage(input.prompt, imageContent(input.images), input.context), steer, onAccept, input.mode === 'insert'); },
    stop() {
      stopped = true; queue.stop(); schedules.close(); child.kill('SIGTERM');
      clearTimeout(killTimer);
      killTimer = setTimeout(() => { if (!ended) { try { child.kill('SIGKILL'); } catch {} } }, 5000);
      killTimer.unref?.();
    },
    close() {
      try { child.stdin.end(); } catch {}
      clearTimeout(killTimer);
      killTimer = setTimeout(() => { if (!ended) { try { child.kill('SIGTERM'); } catch {} } }, 5000);
      killTimer.unref?.();
    },
    respondPermission: (id, behavior) => permissions.respond(id, behavior),
    get currentId() { return outputId(); },
    get compaction() { return compaction; },
    get pendingCount() { return queue.pendingCount; },
    // A monitor can keep emitting after the user's turn. Only a real task
    // start is evidence of background work, never a gap between model calls.
    get schedules() { return schedules.rows; },
    get backgroundTaskIds() { return stopped || ended ? [] : [...backgroundTasks,...schedules.ids]; },
    get backgroundOnly() {
      return !stopped && !ended && (backgroundTasks.size > 0 || schedules.size > 0) && !outputId() && !queue.pendingCount && !permissions.size;
    },
    get busy() { return processing || !!queue.currentId || queue.pendingCount > 0 || permissions.size > 0 ||
      backgroundTasks.size > 0 || schedules.size > 0; },
  };
}
module.exports = { openClaudeSession };
