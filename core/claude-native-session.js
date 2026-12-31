const { claudeTextBoundary } = require('../engines/claude/result');
const { createClaudeTurnUsage } = require('../engines/claude/turn-usage');
const { queuedPromptText } = require('./claude-relay-message');
const { toolModel } = require('./tool-model');
const { imageContent } = require('./chat-input');
const { replyTasks, links: { deliveryMetadata } } = require('../conversation-state');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { StringDecoder } = require('string_decoder');
const { nativeTurnBusy } = require('./native-turn-state');

// Claude's native inbox feeds its already-open interactive process. Never
// confuse this with spawning `claude -p --resume` against the same transcript.
function createClaudeNativeSessions({ home, transcriptPath, pollMs = 400, sendTimeoutMs = 5000, deliveryTimeoutMs = 30000, now = Date.now }) {
  const registry = path.join(home, 'sessions');
  const privateFile = (file, metadata = false) => {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & (metadata ? 0o022 : 0o077))) throw new Error('原终端消息入口权限不安全，未发送');
    return stat;
  };
  function find(id, preferred = null) {
    let names; try { names = fs.readdirSync(registry); } catch { return null; }
    const matches = [];
    for (const name of names.filter(name => /^\d+\.json$/.test(name))) {
      try {
        const file = path.join(registry, name); privateFile(file, true);
        const row = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (name !== String(row.pid) + '.json' || row.sessionId !== id || row.kind !== 'interactive' || !Number.isSafeInteger(row.pid) || row.pid < 2) continue;
        try { process.kill(row.pid, 0); } catch { continue; }
        const stat = privateFile(row.messagingSocketPath);
        if (!stat.isSocket()) throw new Error('原终端消息入口不是套接字');
        if (row.peerProtocol !== 1) throw new Error('原终端消息协议不受支持，请升级该窗口使用的 Claude Code');
        matches.push(row);
      } catch (error) { if (/原终端/.test(error.message)) throw error; }
    }
    // Once attached, follow the exact process rather than re-electing a window
    // whenever another terminal resumes the same transcript.
    if (preferred) return matches.find(row => row.pid === preferred.pid && row.procStart === preferred.procStart && row.pidDomain === preferred.pidDomain && row.messagingSocketPath === preferred.messagingSocketPath) || null;
    if (matches.length > 1) {
      // A suspended shell window still publishes the same session ID. It is
      // not the conversational inbox when exactly one other window is ready.
      const conversational = matches.filter(row => ['idle', 'working', 'busy'].includes(row.status));
      if (conversational.length === 1 && matches.every(row => row === conversational[0] || row.status === 'shell')) return conversational[0];
      throw new Error('这条会话同时在多个 Claude Code 对话窗口打开（进程 ' + matches.map(row => row.pid).join('、') + '）。请关闭不需要接续的窗口，再从飞书发送；本次尚未投递，也未复制或关闭原会话');
    }
    return matches[0] || null;
  }
  function tokenFor(row) {
    for (const name of fs.readdirSync(registry).filter(name => name.startsWith(row.pid + '.') && name.endsWith('.key'))) {
      const file = path.join(registry, name); privateFile(file);
      const key = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (key.procStart === row.procStart && key.pidDomain === row.pidDomain && typeof key.peerToken === 'string') return key.peerToken;
    }
    return '';
  }
  function deliver(row, text) {
    // Re-resolve immediately before writing to reject stale or reused PIDs.
    const current = find(row.sessionId, row);
    if (!current || current.pid !== row.pid || current.procStart !== row.procStart) throw new Error('原终端已经退出或切换，请重新选择会话');
    const token = tokenFor(row);
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(row.messagingSocketPath);
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('原终端消息投递超时，状态未知；未自动重发')); }, sendTimeoutMs); timer.unref?.();
      socket.once('error', error => { clearTimeout(timer); reject(error); });
      socket.once('connect', () => {
        const frames = [...(token ? [{ type: 'auth', token }] : []), { type: 'user', message: { role: 'user', content: text } }];
        // Give the native macOS inbox time to consume the final frame before EOF.
        socket.write(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n', () => {
          setTimeout(() => { socket.end(); clearTimeout(timer); resolve(); }, 150);
        });
      });
    });
  }
  // The terminal inbox carries text only, so images travel as private local files the
  // original window reads with its own tools. Old files are pruned after a week.
  const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  function saveImages(sessionId, turnId, images = []) {
    if (!Array.isArray(images) || !images.length) return [];
    imageContent(images); // Validate the entire batch before writing the first file.
    const root = path.join(home, 'my-agents-images'), dir = path.join(root, sessionId.replace(/[^\w.-]/g, '_'));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const target of [root, dir]) { const stat = fs.lstatSync(target); if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== process.getuid?.()) throw new Error('图片暂存目录不安全，未发送'); fs.chmodSync(target, 0o700); }
    try { for (const name of fs.readdirSync(dir)) { const file = path.join(dir, name); if (now() - fs.statSync(file).mtimeMs > 7 * 24 * 3600 * 1000) fs.rmSync(file, { force: true }); } } catch {}
    return images.map((image, i) => {
      const ext = IMAGE_TYPES[image?.mimeType];
      const data = Buffer.from(image.data, 'base64');
      const file = path.join(dir, `${String(turnId).replace(/[^\w.-]/g, '_')}-${i + 1}.${ext}`);
      fs.writeFileSync(file, data, { mode: 0o600, flag: 'w' });
      return file;
    });
  }
  function topicKeyOf(context) {
    const prefix = '[my-agents 飞书发送上下文，本轮有效]\n';
    if (!context || !context.startsWith(prefix)) return 'web';
    for (const line of context.slice(prefix.length).split('\n')) {
      if (!line.startsWith('{')) continue;
      try {
        const meta = JSON.parse(line);
        if (meta && typeof meta.chatId === 'string') return `feishu:${meta.appId || ''}:${meta.chatId}:${meta.threadId || ''}`;
      } catch {}
    }
    return 'feishu:unknown';
  }
  function open({ record, sessionId, emit, onIdle, onClosed, fallback = null }) {
    const file = transcriptPath(sessionId);
    if (!file) throw new Error('原终端的会话记录暂不可读，未另建会话');
    const outbox = [], deferred = [], inFlight = [], seen = new Set(), decoder = new StringDecoder('utf8');
    let offset = fs.statSync(file).size, fragments = '', active = null, timer, closed = false, polling = false, needsPoll = false;
    let fallbackSession = null, fallingBack = false;
    const allQueued = () => [...inFlight, ...outbox, ...deferred];
    const close = () => {
      if (fallbackSession) return fallbackSession.close();
      if (closed) return;
      closed = true; clearTimeout(timer);
      outbox.length = 0; deferred.length = 0; inFlight.length = 0; active = null;
      onClosed();
    };
    const isTerminalGone = error => /原终端会话已退出或切换|原终端已经退出或切换|ENOENT|ECONNREFUSED/.test(String(error?.message || error?.code || ''));
    const fail = async error => {
      // If the native terminal exited before any unsent outbox/deferred messages were written to the socket,
      // and no turn is active or in-flight, seamlessly fall back to a background `claude --resume` process
      // so queued messages are guaranteed to be delivered without risk of duplication.
      const unsent = [...outbox, ...deferred];
      if (fallback && !fallingBack && !fallbackSession && !closed && !active && !inFlight.length && unsent.length && isTerminalGone(error)) {
        fallingBack = true;
        clearTimeout(timer);
        outbox.length = 0; deferred.length = 0;
        try {
          const next = await fallback();
          if (closed) { next.close(); return; }
          fallbackSession = next;
          emit('warning', { messageId: unsent[0].id, kind: 'native_handoff', warning: '原终端会话已退出，已自动在后台接续同一会话并发送消息。' });
          for (const item of unsent) {
            fallbackSession.submit(item.id, item.rawInput, false);
          }
          return;
        } catch (fallbackError) {
          error = new Error(`${error.message}（自动后台接续失败：${fallbackError.message}）`);
        } finally {
          fallingBack = false;
        }
      }
      const inFlightItems = [...(active?.members || []), ...inFlight];
      for (const item of inFlightItems) emit('error', { messageId: item.id, error: error.message });
      for (const item of unsent) emit('error', { messageId: item.id, error: error.message, notDelivered: true });
      close();
    };
    const textOf = message => typeof message?.content === 'string' ? message.content : (message?.content || []).filter(block => block.type === 'text').map(block => block.text || '').join('\n');
    const backgroundState = () => emit('warning', { messageId: active.ownerId, kind: active.background.size ? 'native_background' : 'native_summary', warning: active.background.size ? `原会话仍有 ${active.background.size} 个后台任务执行中；当前内容是阶段回复，完成通知和最终汇总会继续同步。` : '后台任务已结束，正在等待原会话汇总结果。' });
    const createBatch = (item, row) => ({
      ownerId: item.id,
      members: [{ id: item.id, marker: item.marker, topicKey: item.topicKey, sentAt: item.sentAt }],
      promptIds: new Set(row.promptId ? [row.promptId] : []),
      maxTurnIndex: Number.isFinite(row.turnPosition?.turnIndex) ? row.turnPosition.turnIndex : -1,
      latestSentAt: item.sentAt,
      ambiguousAttribution: false,
      usage: createClaudeTurnUsage(),
      startsText: claudeTextBoundary(),
      text: new Map(),
      tools: new Set(),
      background: new Map(),
      results: new Set(),
      endCandidate: false,
      turnEnded: false,
      delivery: null,
      answerEndedAt: null,
      needsSeparator: false,
    });
    const finishTurn = (result = {}) => {
      const batch = active;
      if (!batch) return;
      active = null;
      const claudeUsage = !batch.ambiguousAttribution && batch.usage.snapshot();
      for (const member of batch.members) {
        const isOwner = member.id === batch.ownerId;
        emit('done', {
          ...(isOwner && claudeUsage && { claudeUsage }),
          ...(isOwner && !batch.ambiguousAttribution && batch.endCandidate && !result.interrupted && batch.delivery),
          ...(!isOwner ? { continued: true, mergedInto: batch.ownerId } : {}),
          messageId: member.id,
          ...result,
        });
      }
      if (!inFlight.length && !outbox.length && !deferred.length) onIdle();
    };
    const consume = row => {
      if ((!active && !inFlight.length) || row.isSidechain) return;
      const message = row.message || {};
      // The native CLI records a held message before adding it as a user turn.
      // Approval can take minutes: an observation deadline is not a delivery failure.
      if (row.type === 'system' && row.subtype === 'informational'
          && typeof row.content === 'string' && row.content.startsWith('Held peer message')) {
        for (const item of inFlight) {
          if (!item.held && row.content.includes(item.marker)) {
            item.held = true;
            emit('warning', { messageId: item.id, kind: 'native_approval', warning: '消息已到达原终端，正在等待原窗口的接收授权。请在原窗口确认；IM 会继续跟踪，批准后的回答仍会同步到这里。无需重新提交。' });
          }
        }
      }
      const queuedPrompt = queuedPromptText(row);
      if ((row.type === 'user' || queuedPrompt) && inFlight.length) {
        const content = queuedPrompt || textOf(message);
        const matched = [];
        for (let i = 0; i < inFlight.length; ) {
          if (content.includes(inFlight[i].marker)) matched.push(inFlight.splice(i, 1)[0]);
          else i++;
        }
        if (matched.length) {
          // Only split into a new turn if the previous foreground turn already ended;
          // otherwise keep all confirmed inputs in the same batch so IM/web listeners stay open.
          if (active && active.turnEnded) finishTurn();
          for (const item of matched) {
            emit('turn', { id: item.id, messageId: item.id });
            if (!active) {
              active = createBatch(item, row);
            } else {
              active.members.push({ id: item.id, marker: item.marker, topicKey: item.topicKey, sentAt: item.sentAt });
              if (row.promptId) active.promptIds.add(row.promptId);
              if (Number.isFinite(row.turnPosition?.turnIndex)) active.maxTurnIndex = Math.max(active.maxTurnIndex, row.turnPosition.turnIndex);
              active.latestSentAt = Math.max(active.latestSentAt, item.sentAt);
              active.endCandidate = false;
              active.turnEnded = false;
              active.answerEndedAt = null;
              if (active.members[0].topicKey !== item.topicKey && !active.ambiguousAttribution) {
                active.ambiguousAttribution = true;
                for (const member of active.members) {
                  emit('warning', { messageId: member.id, kind: 'native_ambiguous', warning: '原终端合并了来自不同会话入口的补充消息，为避免串话已停止跨话题转发全文，请在原窗口查看完整回复。' });
                }
              }
            }
          }
          return;
        }
      }
      if (!active) return;
      // Esc writes a synthetic user record tagged with the interrupted prompt's ID.
      // The marker ends the foreground reply even if tools launched background work.
      if (row.type === 'user' && row.promptId && active.promptIds.has(row.promptId) && !row.origin && !row.turnOrigin
          && Array.isArray(message.content) && message.content.length === 1
          && message.content[0]?.type === 'text' && /^\[Request interrupted by user(?: for tool use)?\]$/.test(message.content[0].text)) {
        finishTurn({ interrupted: true, terminalInterrupted: true });
        return;
      }
      if (row.type === 'user' && row.origin?.kind === 'human' && row.turnOrigin === 'human'
          && active.promptIds.size && row.promptId && !active.promptIds.has(row.promptId)
          && (active.maxTurnIndex < 0 || row.turnPosition?.turnIndex > active.maxTurnIndex)) {
        // The human started a separate turn. Its output belongs to the terminal transcript.
        finishTurn(active.turnEnded && active.endCandidate ? {} : { terminalTakeover: true });
        return;
      }
      if (row.type === 'user' || row.type === 'api-request') active.answerEndedAt = null;
      // A task notification belongs to this request only when the CLI identifies
      // its system origin and its task ID was launched by a tool we observed.
      const notice = !row.parent_tool_use_id && replyTasks.notification(row);
      if (notice && active.background.has(notice.id)) {
        const toolId = active.background.get(notice.id);
        emit('status', { messageId:active.ownerId, kind:'background_task', toolId, ...notice });
        if (notice.state !== 'running') {
          active.background.delete(notice.id);
          active.endCandidate = false; active.turnEnded = false; active.needsSeparator = active.text.size > 0;
          emit('tool_result', { messageId: active.ownerId, id: toolId, output: notice.state === 'completed' ? '后台任务已完成，等待原会话汇总' : '后台任务已结束：' + notice.state, isError: notice.state === 'failed' || notice.state === 'timed_out' });
          backgroundState();
        }
      }
      if (row.type === 'system' && row.subtype === 'turn_duration') active.turnEnded = true;
      if (row.type === 'assistant') {
        if (!row.parent_tool_use_id && !row.isApiErrorMessage) active.usage.add(message, row.timestamp, row.requestId);
        active.endCandidate = false; active.turnEnded = false;
        for (const [index, block] of (message.content || []).entries()) {
          if (block.type === 'text') {
            const key = `${row.uuid || message.id}:${row.apiBlockIndex ?? ''}:${index}`, previous = active.text.get(key) || '';
            const text = block.text || ''; active.text.set(key, text);
            if (!active.ambiguousAttribution && text.startsWith(previous) && text.length > previous.length) {
              const boundary = active.startsText(message.id || row.requestId, row.apiBlockIndex);
              emit('text', { messageId: active.ownerId, ...(boundary && {claudeMessageStart:true}), text: (active.needsSeparator ? '\n\n' : '') + text.slice(previous.length) });
              active.needsSeparator = false;
            }
          }
          if (block.type === 'tool_use' && !active.tools.has(block.id)) {
            active.tools.add(block.id); emit('tool', { messageId: active.ownerId, id: block.id, name: block.name, input: block.input, ...toolModel(!row.isApiErrorMessage && message.model) });
          }
        }
        if (['end_turn', 'stop_sequence'].includes(message.stop_reason)) {
          active.endCandidate = true;
          active.delivery = !row.parent_tool_use_id && deliveryMetadata(textOf(message));
          active.answerEndedAt = Date.parse(row.timestamp);
          if (active.background.size) backgroundState();
        }
      } else if (row.type === 'user' && Array.isArray(message.content)) {
        for (const block of message.content) if (block.type === 'tool_result' && active.tools.has(block.tool_use_id) && !active.results.has(block.tool_use_id)) {
          active.results.add(block.tool_use_id);
          const result = row.toolUseResult || row.tool_use_result, taskId = result?.isAsync === true && result?.status === 'async_launched' ? result.agentId || result.taskId : result?.backgroundTaskId;
          if (!block.is_error && typeof taskId === 'string' && /^[\w-]{1,128}$/.test(taskId)) {
            active.background.set(taskId, block.tool_use_id);
            emit('status', { messageId:active.ownerId, kind:'background_task', toolId:block.tool_use_id, id:taskId, state:'running' });
            backgroundState();
          } else {
            // TaskStop or similar tool results may stop an owned background task without a task-notification.
            const contentText = typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? block.content.map(b => b?.text || '').join('') : '';
            const stoppedId = result?.task_id || contentText.match(/Successfully stopped task:\s*([\w-]{1,128})/)?.[1];
            if (!block.is_error && stoppedId && active.background.has(stoppedId)) {
              emit('status', { messageId:active.ownerId, kind:'background_task', toolId:active.background.get(stoppedId), id:stoppedId, state:'cancelled' });
              active.background.delete(stoppedId);
            }
            emit('tool_result', { messageId: active.ownerId, id: block.tool_use_id, output: block.content, isError: block.is_error });
          }
        }
      }
    };
    async function poll() {
      if (closed || polling) return; polling = true; needsPoll = false;
      try {
        const current = find(sessionId, record);
        if (!current || current.pid !== record.pid || current.procStart !== record.procStart) throw new Error('原终端会话已退出或切换；IM 已断开同步，历史仍保留');
        const size = fs.statSync(file).size;
        if (size < offset) throw new Error('原会话记录已重建，请重新连接');
        if (size > offset) {
          const length = Math.min(size - offset, 256 * 1024), buffer = Buffer.alloc(length), fd = fs.openSync(file, 'r');
          let read; try { read = fs.readSync(fd, buffer, 0, length, offset); } finally { fs.closeSync(fd); }
          offset += read; fragments += decoder.write(buffer.subarray(0, read));
          let end;
          while ((end = fragments.indexOf('\n')) >= 0) { const line = fragments.slice(0, end); fragments = fragments.slice(end + 1); try { consume(JSON.parse(line)); } catch {} }
          if (fragments.length > 8 * 1024 * 1024) throw new Error('原会话单条记录过大，IM 已停止同步；请在原窗口查看');
        }
        // end_turn ends a model response. A native turn can still run stop hooks
        // or async agents, so wait for its terminal record and drain the transcript.
        // "shell" = prompt waiting while the window's own background shells run: still ready for input.
        const waiting = current.status === 'idle' || current.status === 'shell' && !nativeTurnBusy(file);
        if (active && active.endCandidate && waiting && offset >= size && !fragments) {
          // If the user explicitly sent or queued a follow-up while the terminal is already waiting
          // and the previous foreground turn ended, settle active so background shells never deadlock.
          const supersededByFollowUp = active.background.size > 0 && (outbox.length > 0 || inFlight.length > 0 || deferred.length > 0) && active.turnEnded;
          if (!active.background.size || supersededByFollowUp) {
            // Some CLI versions omit turn_duration. The same terminal publishes a timestamped
            // transition to idle after its final reply. An idle entry from before delivery is stale.
            const idleAt = current.statusUpdatedAt;
            const terminalIdle = current.status === 'idle' && Number.isFinite(idleAt)
              && Number.isFinite(active.answerEndedAt) && active.answerEndedAt >= active.latestSentAt
              && idleAt >= active.answerEndedAt && now() - idleAt >= 2 * pollMs
              && active.results.size === active.tools.size;
            if (active.turnEnded || terminalIdle) finishTurn();
          }
        }
        // Check delivery confirmation deadlines independently for each in-flight message.
        // While active is mid-turn running tools, pause the confirmation timer to avoid false alarms.
        const nowMs = now();
        for (const item of inFlight) {
          if (active && !waiting) { item.deadlineBase = nowMs; continue; }
          if (!item.held && !item.deliveryPending && offset >= size && nowMs - (item.deadlineBase || item.sentAt) > deliveryTimeoutMs) {
            item.deliveryPending = true;
            emit('warning', { messageId: item.id, kind: 'native_delivery_pending', warning: '原终端尚未确认接收，投递状态待确认。IM 会继续跟踪，请检查原窗口是否需要授权；不要重复提交。/stop 只断开同步，不会撤回已发送的消息。' });
          }
        }
        // Deliver immediate (non-queue) inputs without waiting for the previous turn to finish.
        while (!closed && !fallbackSession && outbox.length) {
          const item = outbox.shift();
          item.sentAt = now();
          item.deadlineBase = item.sentAt;
          try {
            await deliver(record, item.body);
            inFlight.push(item);
          } catch (error) {
            if (isTerminalGone(error) || /权限不安全|不是套接字|协议不受支持/.test(error.message)) {
              outbox.unshift(item);
              throw error;
            }
            emit('error', { messageId: item.id, error: error.message });
          }
        }
        // Explicit `mode: 'queue'` inputs still wait until the terminal is idle and no turn is active.
        if (!closed && !fallbackSession && !active && !inFlight.length && !outbox.length && deferred.length && waiting && offset >= size) {
          const item = deferred.shift();
          item.sentAt = now();
          item.deadlineBase = item.sentAt;
          try {
            await deliver(record, item.body);
            inFlight.push(item);
          } catch (error) {
            if (isTerminalGone(error) || /权限不安全|不是套接字|协议不受支持/.test(error.message)) {
              deferred.unshift(item);
              throw error;
            }
            emit('error', { messageId: item.id, error: error.message });
          }
        }
      } catch (error) { await fail(error); }
      finally {
        polling = false;
        if (!closed && !fallbackSession && !fallingBack) { timer = setTimeout(poll, needsPoll ? 0 : pollMs); timer.unref?.(); }
      }
    }
    return {
      ready: Promise.resolve(sessionId),
      get routed() { return !!fallbackSession?.routed; },
      get nativeAttached() { return !fallbackSession; },
      submit(id, input, steer, accept) {
        if (fallbackSession) return fallbackSession.submit(id, input, steer, accept);
        if (closed) throw new Error('原终端同步已断开，请重新选择会话');
        if (seen.has(id)) return;
        if (outbox.length + deferred.length + inFlight.length >= 20) throw new Error('等待中的消息太多，请稍后发送');
        const prefix = '[my-agents 飞书发送上下文，本轮有效]\n';
        let context = input.context || '';
        const topicKey = topicKeyOf(context);
        if (context.startsWith(prefix)) {
          const lines = context.slice(prefix.length).split('\n');
          if (lines[0]?.startsWith('当前会话由 my-agents 直接启动')) lines.shift();
          context = prefix + `本轮消息投递到原来已打开的 Claude Code 终端进程，不是 my-agents 新启动的 CLI。原进程版本：${record.version || '未提供'}；模型、登录与工具权限沿用该原窗口。\n` + lines.join('\n');
        }
        const files = saveImages(sessionId, id, input.images);
        const attached = files.length ? `\n\n附带 ${files.length} 张图片，已保存为本机文件，请用 Read 工具查看：\n${files.map((file, i) => `${i + 1}. ${file}`).join('\n')}` : '';
        const source = context.startsWith(prefix) ? '飞书' : 'my-agents';
        const marker = `my-agents-im:${id}`, body = `[来自${source} · ${marker}]\n${context}\n\n${input.prompt || ''}${attached}`;
        if (Buffer.byteLength(body) > 512 * 1024) throw new Error('发送给原终端的消息过长');
        seen.add(id);
        const entry = { id, marker, body, rawInput: input, topicKey, sentAt: 0, deadlineBase: 0, held: false, deliveryPending: false };
        if (input.mode === 'queue') deferred.push(entry);
        else outbox.push(entry);
        accept?.();
        emit('warning', { messageId: id, kind: 'native_attachment', nativeSession: { id: sessionId, name: record.name || '', pid: record.pid }, warning: '已连接原 Claude Code 窗口，消息将在同一会话中处理。' });
        if (polling) needsPoll = true;
        else { clearTimeout(timer); timer = setTimeout(poll, 0); timer.unref?.(); }
      },
      stop() { return fallbackSession ? fallbackSession.stop() : close(); },
      close,
      respondPermission(id, behavior) {
        if (fallbackSession) return fallbackSession.respondPermission(id, behavior);
        throw new Error('工具授权由原终端处理，请在原窗口确认');
      },
      get currentId() { return fallbackSession ? fallbackSession.currentId : (active?.ownerId || inFlight[0]?.id || outbox[0]?.id || deferred[0]?.id || ''); },
      get pendingCount() { if (fallbackSession) return fallbackSession.pendingCount; const n = allQueued().length; return active ? n : Math.max(0, n - 1); },
      get schedules() { return fallbackSession?.schedules || []; },
      get backgroundTaskIds() {
        if (fallbackSession) return fallbackSession.backgroundTaskIds || [];
        return active && !closed ? [...active.background.keys()] : [];
      },
      get backgroundOnly() {
        if (fallbackSession) return fallbackSession.backgroundOnly === true;
        return !closed && !!active?.turnEnded && active.endCandidate && active.background.size > 0 && !allQueued().length;
      },
      get busy() { return fallbackSession ? fallbackSession.busy : (!!active || !!inFlight.length || !!outbox.length || !!deferred.length || fallingBack); },
    };
  }
  return { find, open };
}
module.exports = { createClaudeNativeSessions };
