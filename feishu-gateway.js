const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const cards = require('./feishu-cards');
const conversationState = require('./conversation-state');
const { recoverable, createTaskReplay } = require('./feishu-task-recovery');
const { createSimpleReply } = require('./feishu-simple-reply');
const { sendMarkdown } = require('./feishu-markdown');
const { createFeishuInbox } = require('./feishu-inbox');
const { commandText } = require('./feishu-commands');
const { engineCatalog } = require('./channels/engine-catalog');

const { feishuHelp } = require('./feishu-help');
const clip = (text, size) => Array.from(String(text || '')).slice(0, size).join('');
const threadOf = msg => msg.threadId || msg.raw?.message?.thread_id || msg.raw?.event?.message?.thread_id || '';
const contextKey = msg => JSON.stringify([msg.chatType === 'p2p' ? msg.senderId : '*', msg.chatId, msg.chatType === 'p2p' ? 'main' : threadOf(msg) || 'main']);
const contextLabel = msg => msg.chatType === 'p2p' ? '当前私聊' : threadOf(msg) ? '当前话题' : '当前群聊';
const messageUUID = id => { const hex = crypto.createHash('sha256').update(id).digest('hex'); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`; };
function containsInvitation(value) {
  if (typeof value !== 'string') return false;
  // Rich-text link wrappers can escape the prefix even inside otherwise invalid URLs.
  const plain = value.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return plain.includes('ma-collab-v1.');
}
function atomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, file); }
  finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
function load(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error('飞书本地配置损坏，请检查 ' + path.basename(file)); } }

function errorMessage(value, seen = new Set()) {
  if (typeof value === 'string') return (value.includes('[object Object]') || /^(?:error|warn)$/i.test(value.trim())) ? '' : value;
  if (!value || typeof value !== 'object' || seen.has(value)) return '';
  seen.add(value);
  if (Array.isArray(value)) return value.map(item => errorMessage(item, seen)).filter(Boolean).join(' · ');
  for (const detail of [value.response?.data?.msg, value.msg, value.message, value.error, value.err, value.reason]) { const text = errorMessage(detail, seen); if (text) return text; }
  return typeof value.code === 'string' || typeof value.code === 'number' ? '飞书请求失败（' + value.code + '）' : '';
}

async function updateTaskCard(transport, messageId, card, terminal) {
  const messages = transport.rawClient?.im?.v1?.message;
  if (!messages?.patch) return transport.updateCard(messageId, card);
  const path = { message_id: messageId };
  // LarkChannel.updateCard discards the business status returned by message.patch.
  const result = await messages.patch({ path, data: { content: JSON.stringify(card) } });
  if (result?.code !== 0 && result?.code !== '0') {
    throw new Error(`飞书卡片更新失败（${result?.code ?? '未知'}）：${result?.msg || '未确认更新'}`);
  }
  const expected = card.config?.summary?.content;
  if (!terminal || !expected || !messages.get) return;
  // An edit can be accepted while the message still serves the old progress card.
  let summary;
  try {
    const read = await messages.get({ path, params: { card_msg_content_type: 'user_card_content' } });
    if (read?.code === 0 || read?.code === '0') {
      summary = JSON.parse(read.data?.items?.[0]?.body?.content || '{}').config?.summary?.content;
    }
  } catch {
    // Apps with edit-only scopes can still deliver; the explicit patch acknowledgment stands.
    return;
  }
  if (typeof summary === 'string' && summary.split(' · ')[0] !== expected.split(' · ')[0]) {
    throw new Error('飞书仍显示旧的任务状态，正在重新同步卡片');
  }
}

function createFeishuGateway({ dir, panel, runtime, imProcess, channelFactory = imProcess?.channelFactory, replyURL = '', leadership = null, now = Date.now, files = {}, inboxDir = dir }) {
  // Additional bots keep their own config, state and inbox; the primary bot keeps the original names.
  const configFile = path.join(dir, files.config || 'panel-feishu.json'), stateFile = path.join(dir, files.state || 'panel-feishu-state.json');
  fs.mkdirSync(inboxDir, { recursive: true, mode: 0o700 });
  const inbox = createFeishuInbox(inboxDir);
  const defaults = { allowAllUsers: false, allowAllGroups: false, pairedInGroups: true, enabled: false, appId: '', appSecret: '', domain: 'feishu', allowedUserIds: [], disabledUserIds: [], allowedChatIds: [], defaultProject: '', defaultMachine: '', defaultEngine: 'claude', worktree: true, model: '', keepAwake: false, nativeAutoAccept: false };
  const emptyState = () => ({ pending: {}, lastEventAt: 0, replyFormats: {}, bindings: {}, engineBindings: {}, cards: {}, sessionRefs: {}, taskCards: {}, sessionModels: {}, listings: {}, receipts: [], projects: [], nodeProjects: {} });
  let config = defaults, state = emptyState(), phase = 'disabled', lastError = '', channel = null, connecting = null, pairing = null;
  function reloadFiles() {
    try { config = { ...defaults, ...load(configFile, {}) }; state = { ...emptyState(), ...load(stateFile, {}) }; state.taskCards ||= {}; state.sessionRefs ||= {}; state.sessionModels ||= {}; state.drafts ||= {}; state.replyFormats ||= {}; state.pending ||= {}; }
    catch (e) { lastError = e.message; phase = 'error'; }
  }
  reloadFiles();
  const applyRuntime = () => { runtime.keepAwake(config.keepAwake); runtime.nativeAutoAccept?.(config.nativeAutoAccept); };
  // Engines come from the panel registry; unknown defaults fall back at use time.
  const catalog = () => engineCatalog(panel.engines?.());
  const defaultEngine = () => catalog().fallback(config.defaultEngine, 'claude');
  // `config.model` predates per-engine models and always meant the Claude model.
  const modelFor = engine => config.models?.[engine] ?? (engine === 'claude' ? config.model : '');
  const waiting = new Map(), locks = new Map(), inFlight = new Set(), monitors = new Set(), pairAttempts = new Map();
  let channelEpoch = 0, closing;
  // Local-only provenance follows message copies (form/merge/continue), but
  // never goes into the replicated JSON or a card under the user's control.
  const sourceEpoch = Symbol('channelEpoch');
  const observing = new WeakMap(); // checkpoint -> connection epoch, never replicated
  const leaseInterrupted = new WeakSet();
  function releaseObserver(saved, epoch) {
    if (observing.get(saved) !== epoch) return;
    observing.delete(saved);
    if (epoch === channelEpoch && leadership && !leadership.canStart()) leaseInterrupted.add(saved);
  }
  const currentInput = msg => msg[sourceEpoch] === channelEpoch && (!leadership || leadership.canStart());
  const replyTargets = new Map();
  const contacts = require('./feishu-contacts').createContactDirectory({ inbox, getChannel: () => channel, getAppId: () => config.appId, now });
  const topicMarks = new Map();
  const followUps = new Map(); // sessionId -> cleanup fn for autonomous post-done follow-up replies
  let followUpDeliveries = 0;
  function attachFollowUp(sessionId, messageId, { transport, msg, footer, onDoneText = '' }) {
    followUps.get(sessionId)?.();
    let anchored = false, closed = false, lastSent = onDoneText, unsub = null;
    const stop = () => {
      if (closed) return;
      closed = true;
      if (followUps.get(sessionId) === stop) followUps.delete(sessionId);
      unsub?.();
    };
    try {
      unsub = panel.watch(sessionId, (event, data = {}) => {
        if (closed) return;
        if (channel !== transport || !currentInput(msg) || !allowed(msg) || event === 'end') return stop();
        // Both local listen and remote page watches replay from the beginning.
        // Only the successful original Feishu turn can authorize a follow-up.
        if (!anchored) {
          if (event === 'done' && data.messageId === messageId && !data.autonomous) {
            if (conversationState.turnOutcome(data).state !== 'completed') return stop();
            anchored = true;
          }
          return;
        }
        if (['input', 'turn', 'stopped', 'error'].includes(event)) return stop();
        if (event !== 'done') return;
        if (!data.autonomous || data.messageId) return stop();
        const outcome = conversationState.turnOutcome(data);
        if (outcome.state !== 'completed') return stop();
        const body = outcome.finalText?.trim();
        if (!body || body === lastSent) return;
        lastSent = body;
        const note = typeof footer === 'function' ? footer() : footer;
        followUpDeliveries++;
        sendMarkdown(transport, { ...msg, threadId: threadOf(msg) }, body + (note ? '\n\n' + note : ''), { attribution: true }).catch(rememberError).finally(() => { followUpDeliveries--; });
      });
    } catch { return; }
    if (closed) unsub?.(); else followUps.set(sessionId, stop);
  }
  const threadContext = require('./core/feishu-thread-context').createThreadContext({
    client: () => channel?.rawClient, appId: () => config.appId, botName: () => channel?.botIdentity?.name || '',
    nameOf: id => inbox.userName?.(config.appId, id) || '',
  });
  const trimObject = (obj, max) => {
    if (!obj || typeof obj !== 'object') return;
    const keys = Object.keys(obj);
    for (const key of keys.slice(0, Math.max(0, keys.length - max))) delete obj[key];
  };
  const writable = () => !leadership?.changed || leadership.canStart();
  const persist = () => {
    if (!writable()) return;
    trimObject(state.drafts, 100);
    state.receipts = state.receipts.slice(-2000);
    trimObject(state.cards, 1000);
    trimObject(state.bindings, 500);
    trimObject(state.engineBindings, 500);
    trimObject(state.sessionRefs, 1000);
    trimObject(state.sessionModels, 1000);
    trimObject(state.listings, 100);
    if (state.taskCards && typeof state.taskCards === 'object') {
      const cutoff = now() - 24 * 60 * 60 * 1000;
      for (const [k, v] of Object.entries(state.taskCards)) if (v?.updatedAt && v.updatedAt < cutoff) delete state.taskCards[k];
      trimObject(state.taskCards, 200);
    }
    atomic(stateFile, state); leadership?.changed?.();
  };
  const errorText = e => clip((errorMessage(e) || '飞书请求失败，请查看本机服务日志').split(config.appSecret || '\0').join('[secret]'), 600);
  const report = (e, extra = {}) => { try { panel.reportIncident?.({ source: 'feishu', message: errorText(e), stack: e?.stack, ...extra }); } catch {} };
  const rememberError = e => { lastError = errorText(e); report(e); };
  const groupAllowed = msg => config.allowAllGroups || config.allowedChatIds.includes(msg.chatId) ||
    (config.pairedInGroups && config.allowedUserIds.includes(msg.senderId));
  const allowed = msg => !config.disabledUserIds.includes(msg.senderId) && (msg.chatType === 'p2p'
    ? config.allowAllUsers || config.allowedUserIds.includes(msg.senderId)
    : msg.chatType === 'group' && groupAllowed(msg));
  // A positive result must be fresh: another person may just have joined.
  const groupChecks = new Map();
  async function onlyHuman(chatId) {
    const key = config.appId + ':' + chatId, cached = groupChecks.get(key);
    if (cached && cached.expires > now()) return cached.result;
    const result = Promise.resolve().then(() => channel?.getChatInfo?.(chatId)).then(info =>
      info?.memberCount === 1 || info?.memberCount === '1', () => false);
    if (groupChecks.size >= 1000) groupChecks.delete(groupChecks.keys().next().value);
    const entry = { result, expires: now() + 30000 };
    groupChecks.set(key, entry);
    const single = await result;
    if (single && groupChecks.get(key) === entry) groupChecks.delete(key);
    return single;
  }
  const detailed = msg => msg.chatType === 'p2p' || config.allowedChatIds.includes(msg.chatId);
  const managementNotice = msg => send(msg, { text: '此群使用普通文字回复，处理时显示思考表情。请在「远程接入 → 飞书 / Lark」逐项授权此群后使用会话管理功能。/new 在默认项目新建会话；/stop 停止当前任务。' });
  // Detailed chats choose task cards (default) or plain Markdown messages, per chat.
  const replyFormat = msg => ['markdown', 'wide'].includes(state.replyFormats?.[msg.chatId]) ? state.replyFormats[msg.chatId] : 'card';
  const REPLY_FORMATS = { card: 'card', '卡片': 'card', wide: 'wide', fill: 'wide', '宽屏': 'wide', markdown: 'markdown', md: 'markdown', text: 'markdown', '文本': 'markdown' };
  const REPLY_LABELS = { card: '任务卡片', wide: '宽屏任务卡片', markdown: '普通 Markdown 消息' };
  async function setReplyFormat(msg, input) {
    const format = REPLY_FORMATS[String(input || '').trim().toLowerCase()];
    if (!detailed(msg)) return send(msg, { text: '此群使用简洁模式，已是普通文字回复。' });
    const options = '/reply wide 宽屏任务卡片（撑满窗口，保留思考过程、工具进度和执行详情）\n/reply card 标准宽度任务卡片\n/reply markdown 普通 Markdown 消息（无实时进度，结束后发送完整结果）';
    if (!format) return send(msg, { text: `当前回复形式：${REPLY_LABELS[replyFormat(msg)]}\n${options}` });
    if (format === 'card') delete state.replyFormats[msg.chatId]; else state.replyFormats[msg.chatId] = format;
    persist();
    return send(msg, { text: { markdown: '已改为普通 Markdown 消息回复：处理中在原消息上显示思考表情，结束后发送完整结果。/reply wide 可改为宽屏卡片（保留思考过程）。', wide: '已改为宽屏任务卡片：卡片撑满聊天窗口，保留思考过程、工具进度和执行详情。/reply card 恢复标准宽度。', card: '已改回标准宽度任务卡片。/reply wide 可改为宽屏卡片。' }[format] });
  }
  const scope = msg => {
    const key = contextKey(msg);
    // Migrate only this exact conversation, never inherit the group's main
    // binding into a topic or treat an ordinary reply as a new conversation.
    const legacy = JSON.stringify([msg.senderId, msg.chatId, threadOf(msg) || 'main']);
    if (!state.bindings[key] && state.bindings[legacy]) { state.bindings[key] = { ...state.bindings[legacy] }; persist(); }
    // A topic the bot opened under a main-chat message continues that message's session.
    const origin = threadOf(msg) && msg.rootId && state.topicOrigins?.[msg.rootId];
    if (!state.bindings[key] && origin && state.bindings[origin]) { state.bindings[key] = { ...state.bindings[origin] }; persist(); }
    return key;
  };
  const defaultMachine = () => config.defaultMachine || panel.defaultExecutionMachine?.() || panel.machineId?.();
  const defaultNode = () => {
    const machine = defaultMachine();
    return machine && machine !== panel.machineId?.() ? machine : 'local';
  };
  function projectOn(machine) {
    const origin = config.defaultProjectMachine || config.defaultMachine || panel.machineId?.();
    if (origin === machine) return config.defaultProject;
    return config.defaultProject && panel.workspaces?.().config.projects.find(project => project.paths[origin] === config.defaultProject)?.paths[machine] || '';
  }
  function defaultBinding(msg) {
    const key = scope(msg);
    const machine = defaultMachine();
    const project = projectOn(machine) || panel.workspaces?.().config.defaults[machine] || Object.values(state.bindings).filter(item => (item.machineId || panel.machineId?.()) === machine).map(item => item.worktree?.repository || item.cwd).filter(Boolean).at(-1) || panel.defaultDirectory?.(machine) || '';
    if (!state.bindings[key] && project) { bind(key, freshBinding({ cwd: project, machineId: machine, engine: defaultEngine() })); }
    return state.bindings[key];
  }
  async function send(msg, content) {
    if (msg[sourceEpoch] != null && !currentInput(msg)) throw new Error('飞书接收租约或连接代次已变化');
    if (typeof content.text === 'string' || typeof content.markdown === 'string') return sendMarkdown(channel, { ...msg, threadId: threadOf(msg) }, content.markdown ?? content.text);
    return channel.send(msg.chatId, widen(msg, content), { replyTo: msg.messageId, replyInThread: true });
  }
  // Group replies always open a topic under the user's message. Remember which main-chat
  // conversation the topic came from so follow-ups inside it continue the same session.
  function rememberTopicOrigin(msg) {
    if (msg.chatType === 'p2p' || threadOf(msg) || !msg.messageId) return;
    const key = contextKey(msg);
    if (!state.bindings[key]) return;
    state.topicOrigins ||= {};
    if (state.topicOrigins[msg.messageId] === key) return;
    state.topicOrigins[msg.messageId] = key;
    const ids = Object.keys(state.topicOrigins);
    for (const id of ids.slice(0, Math.max(0, ids.length - 500))) delete state.topicOrigins[id];
    persist();
  }
  // Wide-card chats stretch every card to the window (Card JSON 2.0 width_mode "fill").
  function widen(msg, content) {
    if (!content?.card?.config || replyFormat(msg) !== 'wide') return content;
    return { ...content, card: { ...content.card, config: { ...content.card.config, width_mode: 'fill' } } };
  }
  function cliEnvHint(engine) {
    const meta = catalog().get(engine);
    return meta?.cliEnv ? `${meta.short || meta.label} 的工具环境提供 ${meta.cliEnv}；必要时运行 "$${meta.cliEnv}" --version 验证。` : '';
  }
  const signatureFor = (msg, turn, route = turn.route) => cards.replySignature(route, inbox.userName(config.appId, msg.senderId) || msg.senderName, {
    engineLabel: catalog().label(turn.engine), requestedModel: turn.requestedModel, reportedModel: turn.reportedModel, finished: turn.until != null,
  });
  async function observedRoute(turn) {
    if (turn.since == null || !panel.routeObservation) return null;
    try {
      const request = (await panel.routeObservation(turn))?.request;
      const at = Date.parse(request?.startedAt);
      if (request?.sessionId === turn.sessionId && (request.model || request.responseModel) && at >= turn.since && at <= (turn.until ?? Infinity)) return request;
    } catch {}
    return null;
  }
  function deliveryContext(msg, turn) {
    if (!replyURL) return '';
    for (const [token, target] of replyTargets) if (target.expires <= now()) replyTargets.delete(token);
    const token = crypto.randomBytes(24).toString('hex');
    replyTargets.set(token, { turn, appId: config.appId, msg: { [sourceEpoch]: msg[sourceEpoch], senderName: msg.senderName, messageId: msg.messageId, senderId: msg.senderId, chatId: msg.chatId, chatType: msg.chatType, threadId: threadOf(msg), rootId: msg.rootId }, expires: now() + 2 * 60 * 60 * 1000 });
    const { engine, node } = turn;
    const cli = panel.engineInfo?.(engine, node);
    const where = node === 'local' ? '本机' : `远程节点「${nodeLabel(node)}」上的`;
    const runtime = cli ? `当前会话由 my-agents 直接启动${where} ${catalog().label(engine)} CLI，实际运行版本为 ${cli.version || '未检测'}，可执行文件为 ${JSON.stringify(cli.path)}。核实当前引擎版本时请以该进程信息为准，不要把 PATH 中其他安装的版本或推测的 SDK 版本当作当前版本。${cliEnvHint(engine)}` : '';
    return `[my-agents 飞书发送上下文，本轮有效]\n${runtime}\n${JSON.stringify({ appId: config.appId, chatId: msg.chatId, chatType: msg.chatType, threadId: threadOf(msg), messageId: msg.messageId, senderId: msg.senderId, detailed: detailed(msg) })}\n这条用户消息来自${contextLabel(msg)}。用户说“发卡片／发给我／回复”且未指定其他接收方时，默认发送到当前 chatId 和当前话题，不是发送人的私聊。每轮以本轮位置为准，不沿用历史接收方或其他机器人。普通文字答复由网关自动发回，并按 Markdown 富文本渲染。\n处理多步骤长任务（如代码合入、构建、CI、创建/更新 MR、PPE 发布）时，每完成一个关键阶段请用 1–2 句简短中文直接输出阶段结果（包含版本号、MR 链接、检查/发布状态），网关会自动分条同步到飞书；最终答复只给完整结论。\n用户明确要求发送飞书卡片或额外消息时，优先调用当前机器人的本地发送入口：POST ${replyURL}，Content-Type: application/json，JSON 为 {"token":"${token}","card":<飞书 JSON 2.0 卡片对象>} 或 {"token":"${token}","text":"消息正文"}。可先把 JSON 写到临时文件，再用 curl --fail-with-body -sS -H 'Content-Type: application/json' --data-binary @文件路径 '${replyURL}'。text 字段支持 Markdown，网关负责渲染，不要为避免显示标记而删除粗体或代码块。此入口固定使用当前机器人和原消息的位置，并在话题内回复；不能另传接收人。仅在用户要求发送时调用，以返回成功为发送依据；不要在答复中输出 token。简洁显示的群中不主动披露本机目录、分支、会话或详细工具数据。\n[/my-agents 飞书发送上下文]`;
  }
  async function sendReply(input) {
    const target = typeof input?.token === 'string' && replyTargets.get(input.token);
    if (!target || target.expires <= now() || target.appId !== config.appId) throw new Error('发送上下文已过期，请从原对话重新发起请求');
    if (!channel || !config.enabled || !currentInput(target.msg) || !allowed(target.msg)) throw new Error('原对话当前未获准发送');
    if (['chatId', 'receive_id', 'threadId', 'appId'].some(key => key in input)) throw new Error('发送目标由原消息固定，不能覆盖');
    if (!!input.card === (typeof input.text === 'string')) throw new Error('请提供 card 或 text 中的一项');
    if (input.card && (typeof input.card !== 'object' || Array.isArray(input.card) || input.card.schema !== '2.0')) throw new Error('请提供飞书 JSON 2.0 卡片对象');
    if (Buffer.byteLength(JSON.stringify(input.card || input.text)) > 28000) throw new Error('单条内容过大，请拆分发送');
    const card = input.card && cards.withReplySignature(input.card, signatureFor(target.msg, target.turn, await observedRoute(target.turn) || target.turn.route));
    if (card && (target.appId !== config.appId || !allowed(target.msg) || !channel || !config.enabled || target.expires <= now())) throw new Error('原对话当前未获准发送');
    const result = await send(target.msg, card ? { card } : { text: input.text });
    target.turn.delivered = (target.turn.delivered || 0) + 1;
    return { ok: true, messageId: result?.messageId, chatId: target.msg.chatId, threadId: threadOf(target.msg) };
  }
  async function sendLong(msg, text) {
    return send(msg, { markdown: text || '没有可显示的内容' });
  }
  function rememberSession(binding) {
    state.sessionRefs[binding.id] = { ...state.sessionRefs[binding.id], id:binding.id, cwd:binding.cwd, machineId:binding.machineId, node:binding.node, engine:binding.engine, workspaceId:binding.workspaceId, worktree:binding.worktree, started:!!binding.started || !!state.sessionRefs[binding.id]?.started };
  }
  function rememberCard(result, msg, binding, extra = {}) {
    if (binding) rememberSession(binding);
    if (result?.messageId) { state.cards[result.messageId] = { ...(binding ? { sessionId: binding.id, cwd: binding.cwd, machineId: binding.machineId, engine: binding.engine, node: binding.node, workspaceId: binding.workspaceId, worktree: binding.worktree } : {}), owner: msg.senderId, chatId: msg.chatId, chatType: msg.chatType, key: contextKey(msg), threadId: threadOf(msg), ...extra }; persist(); }
  }
  function referenceId(id) {
    const seen=new Set();
    while (state.sessionRefs[id]?.alias) { if(seen.has(id))throw new Error('会话引用存在循环，请检查历史绑定');seen.add(id);id=state.sessionRefs[id].alias; }
    return id;
  }
  async function recoverSessionCard(msg, key, missing) {
    const candidates=[state.bindings[key],...Object.values(state.engineBindings[key] || {}),...Object.values(state.cards).filter(card=>card.key===key&&card.sessionId).reverse().map(card=>({...card,id:card.sessionId}))];
    const rows=[],seen=new Set([missing]);
    for(const ref of candidates) {
      if(!ref?.id)continue;const id=referenceId(ref.id);if(seen.has(id))continue;seen.add(id);
      const existing=session(id);if(!existing)continue;
      rows.push({...existing,...(state.sessionRefs[id] || {}),project:existing.project || ref.cwd});if(rows.length===5)break;
    }
    const result=await send(msg,{card:cards.sessionRecovery({engines:catalog(),owner:msg.senderId,key,rows,missing})});rememberCard(result,msg);return result;
  }
  async function repairCard(input) {
    if(!/^[\w-]{8,100}$/.test(input.messageId || '') || !/^[a-zA-Z0-9-]{8,100}$/.test(input.originalSessionId || ''))throw new Error('旧卡片引用无效');
    const msg={messageId:input.messageId,senderId:input.senderId,chatId:input.chatId,chatType:input.chatType,threadId:input.threadId || '',content:''};
    if(!['group','p2p'].includes(msg.chatType)||!allowed(msg))throw new Error('此位置没有授权');
    const item=panel.resolveSession ? await panel.resolveSession(input.targetSessionId) : session(input.targetSessionId);
    if(!item)throw new Error('目标历史会话不可用');
    const binding=bindingFor({...item,started:true});
    if(panel.sessionExists && !await panel.sessionExists(binding))throw new Error('原执行机器尚未确认目标历史，请恢复连接后重试');
    const backup=path.join(dir,'backups','card-reference-'+now()+'-'+crypto.randomUUID());fs.mkdirSync(backup,{recursive:true,mode:0o700});fs.copyFileSync(stateFile,path.join(backup,'panel-feishu-state.json'));fs.chmodSync(path.join(backup,'panel-feishu-state.json'),0o600);
    rememberCard({messageId:msg.messageId},msg,binding,{originalSessionId:input.originalSessionId,repairedAt:now()});
    state.sessionRefs[input.originalSessionId]={id:input.originalSessionId,alias:binding.id};persist();
    return {ok:true,messageId:msg.messageId,sessionId:binding.id,machineId:binding.machineId,backup};
  }
  function session(id) { return panel.sessions().find(item => item.id === id); }
  function engineOf(binding) { return catalog().fallback(binding.engine || session(binding.id)?.engine || panel.engine?.(binding.id), 'claude'); }
  function bindingFor(item) { return { started: !!item.started, workspaceId: item.workspaceId, id: item.id, cwd: item.project, worktree: item.worktree, engine: engineOf(item), machineId: item.machineId || (item.node && item.node !== 'local' ? item.node : panel.machineId?.()), ...(item.node && item.node !== 'local' ? { node: item.node } : {}) }; }
  // Where a binding runs: 'local' (this Mac) or a remote node id (see node/). A session stays on its node.
  function nodeOf(binding) { if (binding.machineId) return binding.machineId === panel.machineId?.() ? 'local' : binding.machineId; return session(binding.id)?.node || binding.node || 'local'; }
  const remoteNodes = () => (panel.nodes?.() || []).filter(node => node.id !== 'local');
  const nodeLabel = id => id === 'local' ? panel.machines?.().find(item => item.id === panel.machineId?.())?.label || '本机' : remoteNodes().find(node => node.id === id)?.label || id;
  const findNode = query => { const q = String(query || '').trim().toLowerCase(); if (['local', '本机', panel.machineId?.()].includes(q)) return 'local'; return remoteNodes().find(node => node.id.toLowerCase() === q || String(node.label).toLowerCase() === q)?.id || ''; };
  // Remote directories cannot be checked here; the node validates them when the session starts.
  const usable = binding => nodeOf(binding) === 'local' ? projects().includes(binding.cwd) : true;
  // Per-location memory of the last session for each engine on each node.
  const cacheKey = (engine, node) => { const id = !node || node === 'local' ? panel.machineId?.() || 'local' : node; return id !== 'local' ? `${engine}@${id}` : engine; };
  function rememberEngine(key, binding) {
    if (!binding) return;
    const engine = engineOf(binding); (state.engineBindings[key] ||= {})[cacheKey(engine, nodeOf(binding))] = { ...binding, engine };
  }
  function freshBinding(options) {
    return { ...options, id: options.id || crypto.randomUUID(), pendingSourceTag: options.sourceSessionId ? undefined : 'attach' };
  }
  function bind(key, binding) {
    rememberEngine(key, state.bindings[key]);
    binding.machineId ||= binding.node && binding.node !== 'local' ? binding.node : panel.machineId?.();
    binding.engine = engineOf(binding); state.bindings[key] = binding; rememberEngine(key, binding); persist(); return binding;
  }
  async function useEngine(msg, engine, prompt = '') {
    const key = scope(msg), current = state.bindings[key];
    if (!current || engineOf(current) !== engine) {
      rememberEngine(key, current);
      const node = current ? nodeOf(current) : defaultNode();
      const cached = state.engineBindings[key]?.[cacheKey(engine, node)];
      const saved = cached && (session(cached.id) || await panel.sessionExists?.(cached)) ? cached : null;
      const cwd = saved?.cwd || current?.cwd || projectOn(defaultMachine()) || panel.defaultDirectory?.(defaultMachine());
      const at = { node };
      if (!cwd || !usable({ ...at, cwd })) return projectsCard(msg, 0, engine, node);
      bind(key, saved && usable(saved) ? { ...saved } : freshBinding({ cwd, engine, ...(panel.workspaces && current ? { sourceSessionId: current.id } : {}), ...(node !== 'local' ? at : {}) }));
    }
    return prompt ? run(msg, prompt, 'steer') : currentCard(msg, state.bindings[key]);
  }
  // Moves this location to another machine, keeping the engine. Resumes that node's last session unless a directory is given.
  async function useNode(msg, node, dir = '') {
    const key = scope(msg), current = state.bindings[key], engine = current ? engineOf(current) : defaultEngine();
    if (node !== 'local' && !remoteNodes().find(item => item.id === node)?.connected) throw new Error(`节点「${nodeLabel(node)}」未连接，请在「电脑与 AI 账号 → 连接电脑」查看连接状态`);
    const target = dir.replace(/^(["'])(.*)\1$/s, '$2');
    if (!target && current && nodeOf(current) === node) return currentCard(msg, current);
    rememberEngine(key, current);
    const cached = state.engineBindings[key]?.[cacheKey(engine, node)];
    if (!target && cached && (session(cached.id) || await panel.sessionExists?.(cached)) && usable(cached)) { bind(key, { ...cached }); return currentCard(msg, state.bindings[key]); }
    let cwd = target;
    if (node === 'local') {
      if (cwd && !path.isAbsolute(cwd) && cwd !== '~' && !cwd.startsWith('~/')) throw new Error('请使用绝对路径或 ~/ 开头的路径');
      if (cwd) cwd = path.resolve(cwd.startsWith('~') ? os.homedir() + cwd.slice(1) : cwd);
      cwd ||= panel.defaultDirectory?.(panel.machineId?.()) || projectOn(panel.machineId?.());
      if (!cwd) return projectsCard(msg, 0, engine, node);
      let directory = false; try { directory = fs.statSync(cwd).isDirectory(); } catch {}
      if (!directory) throw new Error('项目目录不存在或不是文件夹');
      if (!state.projects.includes(cwd)) state.projects.push(cwd);
    } else {
      if (cwd && !cwd.startsWith('/') && cwd !== '~' && !cwd.startsWith('~/')) throw new Error('请使用远程电脑上的绝对路径或 ~/ 开头的路径');
      if (!cwd) return projectsCard(msg, 0, engine, node);
    }
    bind(key, freshBinding({ cwd, engine, ...(panel.workspaces && current ? { sourceSessionId: current.id } : {}), ...(node !== 'local' ? { node } : {}) }));
    return currentCard(msg, state.bindings[key]);
  }
  async function nodesCard(msg) {
    const binding = state.bindings[contextKey(msg)], node = binding ? nodeOf(binding) : 'local';
    const list = [{ id: 'local', label: nodeLabel('local'), connected: true }, ...remoteNodes()];
    if (!detailed(msg)) return send(msg, { text: `${contextLabel(msg)} · 运行位置：${nodeLabel(node)}\n可选：${list.map(item => `${item.label}（${item.id}）${item.connected ? '' : ' · 离线'}`).join('、')}\n/node 节点名 [路径] 切换，例如 /node ${list[1]?.id || 'devbox'} ~/repos/项目` });
    const result = await send(msg, { card: cards.nodePicker({ sessionId: binding?.id, owner: msg.senderId, key: contextKey(msg), location: contextLabel(msg), node: node === 'local' ? panel.machineId?.() || 'local' : node, nodes: list.map(item => ({ ...item, id: item.id === 'local' ? panel.machineId?.() || 'local' : item.id })), engines: catalog(), engine: binding ? engineOf(binding) : defaultEngine() }) });
    rememberCard(result, msg, binding);
  }
  // Directories used on a remote node, newest first: its sessions plus ones picked from Feishu.
  function nodeProjects(node) {
    if (node === 'local') return projects();
    const home = remoteNodes().find(item => item.id === node)?.home;
    return [...new Set([...(panel.nodeProjects?.(node) || []), ...panel.sessions().filter(item => item.node === node || item.machineId === node).map(item => item.project), ...(state.nodeProjects[node] || []), home].filter(Boolean))];
  }
  const pageOf = (page, total, size = cards.PAGE_SIZE) => Math.max(0, Math.min(Math.max(0, Math.ceil(total / size) - 1), Math.trunc(Number(page) || 0)));
  async function sessionsCard(msg, query = '', requestedPage = 0) {
    if (!detailed(msg)) return managementNotice(msg);
    query = clip(String(query || ''), 80);
    const directory = panel.sessionCatalog ? await panel.sessionCatalog({ refresh: true, query }) : { sessions: require('./core/session-directory').searchSessions(panel.sessions(), query), unavailable: [] };
    const key = contextKey(msg), all = directory.sessions;
    const page = pageOf(requestedPage, all.length, cards.SESSION_PAGE_SIZE), rows = all.slice(page * cards.SESSION_PAGE_SIZE, (page + 1) * cards.SESSION_PAGE_SIZE);
    state.listings[key] = all.map(item => item.id); persist();
    let previews = [];
    try { previews = panel.sessionPreviews ? await panel.sessionPreviews(rows) : []; } catch (error) { rememberError(error); }
    const byId = new Map(previews.map(preview => [preview.id, preview]));
    const result = await send(msg, { card: cards.sessionList({ engines: catalog(), owner: msg.senderId, key, location: contextLabel(msg), rows: rows.map(item => ({ ...item, ...byId.get(item.id), running: item.running || panel.running(item.id) })), unavailable: directory.unavailable, total: all.length, page, query, selected: state.bindings[key]?.id }) });
    rememberCard(result, msg);
    if (result?.messageId) { state.cards[result.messageId].listing = { page, query }; persist(); }
  }
  function projects() {
    return [...new Set([projectOn(panel.machineId?.()), ...panel.projects(), ...state.projects].filter(Boolean))].filter(folder => { try { return fs.statSync(folder).isDirectory(); } catch { return false; } });
  }
  async function projectsCard(msg, requestedPage = 0, engine = defaultEngine(), node = null) {
    if (!detailed(msg)) return managementNotice(msg);
    const current = state.bindings[contextKey(msg)];
    node = node && (node === 'local' || remoteNodes().some(item => item.id === node)) ? node : current ? nodeOf(current) : defaultNode();
    const all = nodeProjects(node), page = pageOf(requestedPage, all.length);
    const result = await send(msg, { card: cards.projectList({ forms: !!panel.workspaces, owner: msg.senderId, key: contextKey(msg), location: contextLabel(msg), rows: all.slice(page * cards.PAGE_SIZE, (page + 1) * cards.PAGE_SIZE), total: all.length, page, defaultProject: projectOn(node === 'local' ? panel.machineId?.() : node), engine: catalog().fallback(engine, defaultEngine()), engines: catalog(), node: node === 'local' ? panel.machineId?.() || 'local' : node, nodeLabel: nodeLabel(node) }) });
    rememberCard(result, msg);
  }
  async function currentCard(msg, binding, switched = false, resolvedItem = null) {
    const node = nodeOf(binding), where = node === 'local' ? '' : ` · ${nodeLabel(node)}`;
    if (!detailed(msg)) return send(msg, { text: `${contextLabel(msg)} · ${catalog().label(engineOf(binding))}${where} · 模型：${modelLabel(binding)} 已就绪。直接发送消息继续。\n${catalog().switchHint(engineOf(binding))} 切换；各自保留上下文。/node 切换运行位置。/model 查看或切换模型。` });
    const result = await send(msg, { card: cards.currentSession({ replyFormat: replyFormat(msg), forms: !!panel.workspaces, engines: catalog(), owner: msg.senderId, key: contextKey(msg), location: contextLabel(msg), nodeLabel: nodeLabel(node), model: modelLabel(binding), binding, switched, isCurrent: referenceId(state.bindings[contextKey(msg)]?.id) === referenceId(binding.id), exists: !!session(binding.id) || !!binding.started, item: session(binding.id) || resolvedItem, running: panel.running(binding.id), requests: await panel.pendingPermissions?.(binding.id) || [] }) });
    rememberCard(result, msg, binding, { [sourceEpoch]: msg[sourceEpoch] });
  }
  async function historyReply(msg, binding) {
    try {
      const history = await panel.history(binding.id, binding.machineId), assistant = catalog().label(engineOf(binding));
      if (!Array.isArray(history)) throw new Error('历史记录格式无效');
      const recent = history.filter(item => item && (item.text?.trim() || item.tools?.length || item.images?.length)).slice(-10);
      if (!recent.length) return await send(msg, { text: '这段会话暂无已保存的对话。任务仍在运行时，请等本轮结束后再查看。' });
      let hiddenEmail = false, shortened = false;
      const sections = recent.map(item => {
        // Send a privacy-preserving preview; original local transcripts stay intact.
        const text = String(item.text || '').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, () => { hiddenEmail = true; return '[邮箱已隐藏]'; });
        const preview = clip(text, 600); if (preview !== text) shortened = true;
        const imageNote = item.images?.length ? `\n[图片 ${item.images.length} 张]` : '';
        const tools = item.tools?.length ? '\n' + item.tools.map(tool => `🔧 ${tool.name} · ${tool.state}`).join('\n') : '';
        return `**${item.role === 'user' ? '你' : assistant}**\n${preview}${imageNote}${tools}`;
      });
      if (hiddenEmail) sections.push('历史预览已隐藏邮箱，原文仍保留在本机面板。');
      if (shortened) sections.push('长消息仅展示前 600 字；完整内容请在本机面板查看。');
      return await sendLong(msg, sections.join('\n\n'));
    } catch (error) {
      rememberError(error);
      const audited = /audit|contain sensitive data|EMAIL_ADDRESS/i.test(errorMessage(error));
      const text = audited ? '最近对话未能发送：飞书审核拦截了这段内容。请在本机面板查看完整记录，原始对话没有被修改。' : '读取或发送最近对话失败，请稍后重试，或在本机面板查看。';
      return await send(msg, { text }).catch(rememberError);
    }
  }

  async function engineCard(msg) {
    const binding = state.bindings[contextKey(msg)], engine = binding ? engineOf(binding) : defaultEngine();
    if (!detailed(msg)) return send(msg, { text: `${contextLabel(msg)} · ${binding ? '当前' : '默认'}引擎：${catalog().label(engine)}\n${catalog().switchHint(engine)} 切换，可直接带问题。各引擎分别接续上下文；${catalog().ids().map(id => '/new ' + id).join(' 或 ')} 强制新建。其他话题不受影响。` });
    const cwd = binding?.cwd || projectOn(defaultMachine());
    const result = await send(msg, { card: cards.enginePicker({ sessionId: binding?.id, forms: !!panel.workspaces, owner: msg.senderId, key: contextKey(msg), location: contextLabel(msg), engine, defaultEngine: defaultEngine(), cwd, engines: catalog() }) });
    rememberCard(result, msg, binding);
  }
  const selectedModel = binding => state.sessionModels[binding.id] ?? modelFor(engineOf(binding)) ?? '';
  const defaultLabel = (engine, id) => { const shared = panel.preferredModel?.(engine,id) || panel.defaultModel?.(engine); return shared ? `默认（${shared}）` : engine === 'codex' ? '默认（账号实时推荐）' : '默认（CLI 配置）'; };
  const modelLabel = binding => {
    const next = selectedModel(binding) || defaultLabel(engineOf(binding), binding.id), active = panel.currentModel?.(binding.id);
    if (!selectedModel(binding) && active) return active;
    return panel.running(binding.id) && active && active !== selectedModel(binding) ? `${active}（下一轮：${next}）` : next;
  };
  async function modelsCard(msg, notice = '', refresh = false) {
    const binding = state.bindings[scope(msg)] || defaultBinding(msg);
    if (!binding) return send(msg, { text: '请先用 /new 选择项目，再用 /model 查看和切换模型。' });
    const engine = engineOf(binding);
    let data = { models: [] };
    try { data = await panel.models?.({ engine, sessionId: binding.id, node: nodeOf(binding), refresh }) || data; } catch {}
    if (!detailed(msg)) return send(msg, { text: `${notice ? notice + '\n' : ''}${contextLabel(msg)} · ${catalog().label(engine)}\n模型：${modelLabel(binding)}\n/model 模型ID 切换；/model default 恢复默认。${data.models.length ? '\n可用模型：\n' + data.models.map(item => item.id).join('\n') : ''}` });
    const result = await send(msg, { card: cards.modelPicker({ preferredModel: data.preferredModel, defaultModel: panel.defaultModel?.(engine) || '', owner: msg.senderId, key: contextKey(msg), location: contextLabel(msg), engines: catalog(), engine, sessionId: binding.id, model: selectedModel(binding), models: data.models, accountName: data.accountName, forcedModel: data.forcedModel, notice }) });
    rememberCard(result, msg, binding);
  }
  // The cluster-wide default for new sessions of this engine (shared by every machine and the panel).
  async function setDefaultModel(msg, input, expected = {}) {
    if (!detailed(msg)) return managementNotice(msg);
    if (!panel.setDefaultModel) throw new Error('当前服务尚未支持全局默认模型，请重启面板');
    const binding = state.bindings[scope(msg)] || defaultBinding(msg);
    const engine = expected.engine || (binding ? engineOf(binding) : defaultEngine());
    const raw = String(input || '').trim(), reset = !raw || raw === 'default' || raw === '__default__';
    const model = reset ? '' : raw === 'current' && binding ? selectedModel(binding) : raw;
    if (!reset && !model) throw new Error('当前会话没有选定模型，请先选择一个模型，或发送 /model global 模型ID');
    if (model && (!/^[\w.\/:\[\]-]{1,100}$/.test(model) || panel.validModel && !panel.validModel(engine, model))) throw new Error('该引擎的模型 ID 无效');
    await panel.setDefaultModel(engine, model);
    const notice = model ? `已将 ${catalog().label(engine)} 全局默认模型设为 ${model}：面板和飞书中的新对话，在账号和会话都未指定模型时使用它。` : `已清除 ${catalog().label(engine)} 全局默认模型，恢复为${engine === 'codex' ? '账号实时推荐' : '网关 / CLI 配置'}。`;
    return binding ? modelsCard(msg, notice) : send(msg, { text: notice });
  }
  // Stop waiting on the bound session and answer the waiting question in a new session on the
  // same machine, project and engine. The old session and its history stay untouched.
  async function forkNow(msg, key) {
    const binding = state.bindings[key], entry = binding && waiting.get(binding.id);
    if (!entry) return send(msg, { text: '这条消息已经开始处理或已结束，无需另起会话。' });
    waiting.delete(binding.id);
    try { await panel.stop(binding.id); } catch {}
    const { id: _old, started: _s, sourceSessionId: _src, worktree: _wt, ...rest } = binding;
    bind(key, freshBinding(rest));
    await send(msg, { text: '已另起新会话处理这条消息（同一项目和执行机器）。原会话保留，可用 /sessions 切回。' });
    return processMessage({ ...entry.msg, messageId: entry.msg.messageId, turnId: crypto.randomUUID() });
  }
  async function setModel(msg, input, expected = {}) {
    const binding = state.bindings[scope(msg)] || defaultBinding(msg);
    if (!binding) throw new Error('请先用 /new 选择项目');
    const engine = engineOf(binding);
    if (expected.id && expected.id !== binding.id || expected.engine && expected.engine !== engine) throw new Error('会话已切换，请发送 /model 重新选择');
    if (typeof input !== 'string') throw new Error('请选择模型，或发送 /model 模型ID');
    const model = input.trim(), reset = model === 'default' || model === '__default__';
    if (!reset && (!/^[\w.\/:\[\]-]{1,100}$/.test(model) || panel.validModel && !panel.validModel(engine, model, nodeOf(binding)))) throw new Error('该引擎的模型 ID 无效');
    if(!reset&&panel.models){
      const data=await panel.models({engine,sessionId:binding.id,node:nodeOf(binding),refresh:true});
      if(data?.available===false||!Array.isArray(data?.models))throw new Error('无法验证模型列表，模型设置未保存');
      if(!data.models.some(x=>x.id===(data.forcedModel||model)))throw new Error('该账号不支持此模型，模型设置未保存');
    }
    if (reset) delete state.sessionModels[binding.id]; else state.sessionModels[binding.id] = model;
    persist();
    return modelsCard(msg, `已${reset ? '恢复默认模型' : '选择模型：' + model}。下一轮生效，当前任务不受影响；完成后发送消息继续。`);
  }
  // 路由切换完全在网关内完成，不经过模型：账号挂了也能救回来
  async function routesCard(msg, notice = '') {
    const binding = state.bindings[contextKey(msg)];
    const status = panel.routes(binding?.engine), pinned = binding ? status.pins?.[binding.id] || '' : '';
    const result = await send(msg, { card: cards.routes({ sessionId: binding?.id, owner: msg.senderId, key: contextKey(msg), status, codex: panel.codex?.(), pinned, notice, now: now() }) });
    rememberCard(result, msg, binding);
  }
  function findAccount(accounts, query) {
    const enabled = accounts.filter(a => a.enabled);
    if (/^\d+$/.test(query)) return accounts[Number(query) - 1];
    const q = query.toLowerCase();
    const matches = enabled.filter(a => a.name.toLowerCase() === q);
    return matches.length === 1 ? matches[0] : enabled.filter(a => a.name.toLowerCase().includes(q)).length === 1 ? enabled.find(a => a.name.toLowerCase().includes(q)) : null;
  }
  async function applyRoute(msg, input) {
    const binding = state.bindings[contextKey(msg)], status = panel.routes(binding?.engine);
    if (input.reset) { panel.resetRoutes(binding?.engine); return '已清除所有账号的冷却状态。'; }
    if (typeof input.codexCapture === 'boolean') { panel.setCodexCapture(input.codexCapture); return input.codexCapture ? 'Codex 已改为经本地代理抓包，下一轮生效。' : 'Codex 已改为直连 OpenAI，下一轮生效。'; }
    if (input.pin !== undefined) {
      if (!binding) throw new Error('当前位置还没有绑定会话');
      if (!catalog().can(engineOf(binding), 'accounts')) throw new Error(`${catalog().label(engineOf(binding))} 会话暂不支持账号路由`);
      const account = input.pin ? findAccount(status.accounts, input.pin) : null;
      if (input.pin && !account?.enabled) throw new Error('没有找到可用账号：' + input.pin);
      panel.pinRoute(binding.id, account?.id || '', binding.engine);
      return account ? `当前会话已固定到「${account.name}」，下一条请求生效。` : '当前会话已改为跟随全局路由。';
    }
    if (input.mode) { const result = panel.route({ mode: input.mode }, binding?.engine); return `已切换为${cards.MODE_NAMES[input.mode]}。${result.restartRequired ? '（客户端环境变量有变化，外部终端的 Claude 需要重开）' : ''}`; }
    if (input.selected !== undefined) {
      const account = status.accounts.find(a => a.id === input.selected) || findAccount(status.accounts, String(input.selected));
      if (!account) throw new Error('没有找到该账号，发送 /route 查看序号');
      if (!account.enabled) throw new Error(`「${account.name}」已停用，请在面板账号池启用`);
      const result = panel.route({ mode: 'manual', selected: account.id }, binding?.engine);
      if (binding?.engine === 'codex') panel.pinRoute(binding.id, account.id, binding.engine);
      return `已切到「${account.name}」（手动），下一条请求生效。${result.restartRequired ? '（客户端环境变量有变化，外部终端的 Claude 需要重开）' : ''}`;
    }
    return '';
  }
  function parseRoute(arg) {
    const [head = '', ...rest] = arg.split(/\s+/).filter(Boolean), tail = rest.join(' '), lower = head.toLowerCase();
    if (!head) return {};
    if (['auto', 'failover', '自动'].includes(lower)) return { mode: 'failover' };
    if (['rr', 'round-robin', 'roundrobin', '轮询'].includes(lower)) return { mode: 'round-robin' };
    if (['reset', 'clear', '清除'].includes(lower)) return { reset: true };
    if (lower === 'pin') return { pin: ['off', 'none', '取消', ''].includes(tail.toLowerCase()) ? '' : tail };
    if (lower === 'codex') {
      if (/^(direct|off|直连)$/i.test(tail)) return { codexCapture: false };
      if (/^(proxy|capture|on|抓包)$/i.test(tail)) return { codexCapture: true };
      throw new Error('用法：/route codex direct 或 /route codex proxy');
    }
    return { selected: arg.trim() };
  }
  async function pair(msg, code) {
    const attempts = pairAttempts.get(msg.senderId) || { count: 0, at: now() };
    if (now() - attempts.at > 60000) { attempts.count = 0; attempts.at = now(); }
    attempts.count++; pairAttempts.set(msg.senderId, attempts);
    const valid = msg.chatType === 'p2p' && attempts.count <= 5 && pairing && pairing.expires > now() && typeof code === 'string' && code.length === pairing.code.length && crypto.timingSafeEqual(Buffer.from(code), Buffer.from(pairing.code));
    if (!valid) { await send(msg, { text: '配对未成功。请在「远程接入 → 飞书 / Lark」生成配对码，再私聊发送 /pair 配对码。' }); return; }
    if (!writable()) return;
    config.allowedUserIds = [...new Set([...config.allowedUserIds, msg.senderId])]; pairing = null; atomic(configFile, config); leadership?.changed?.();
    await send(msg, { text: '配对完成。发送 /sessions 查看会话，/new 选择项目，/help 查看命令。' });
  }
  // 有的引擎（如 Codex）由 CLI 生成会话 ID：提交后改绑到 Panel 返回的真实 ID
  async function submit(binding, input, msg, checkpoint) {
    const sourceApp = config.appId;
    if (panel.resolveSession && !binding.sourceSessionId && (binding.started || !binding.machineId)) {
      const resolved = await panel.resolveSession(binding.id, binding);
      if (resolved) Object.assign(binding, bindingFor({ ...resolved, started: true }));
    }
    if (!currentInput(msg) || !allowed(msg)) throw new Error('飞书接收租约或授权已变化');
    const engine = engineOf(binding);
    if (binding.engine !== engine) { binding.engine = engine; persist(); }
    if (panel.machineId?.() && panel.machineId() !== 'local' && !binding.machineId) throw new Error('此旧会话尚未记录执行机器，请发送 /node 选择机器和项目，再继续。系统不会把旧目录默认用于当前主节点');
    const previousId = binding.id;
    for (const [id, entry] of Object.entries(state.pending)) if ((entry.msg?.turnId || messageUUID(id)) === input.messageId) {
      delete state.pending[id];
      if (!state.receipts.includes(id)) state.receipts.push(id);
    }
    rememberSession(binding);
    const node = nodeOf(binding), sessionId = binding.sourceSessionId || binding.id;
    // Retire pending input and record the exact destination in one checkpoint,
    // before a possibly ambiguous write. Never persist the delivery envelope.
    if (checkpoint) checkpoint({ sessionId, machineId: binding.machineId, awaitingReceipt: true });
    else persist();
    const result = await panel.submit({ sessionId, switchMachine: !!binding.sourceSessionId, cwd: binding.cwd, workspaceId: binding.workspaceId, worktree: (binding.worktreeEnabled ?? config.worktree) && !session(binding.id), model: selectedModel(binding), machineId: binding.machineId, engine, ...(node !== 'local' ? { node } : {}), ...input });
    if (!currentInput(msg) || !allowed(msg)) return;
    if (result?.messageId && result.messageId !== input.messageId) throw Object.assign(Error('飞书消息回执不匹配'), { delivery: 'unknown' });
    if (result?.sessionId && result.sessionId !== binding.id) {
      binding.id = result.sessionId;
      state.sessionRefs[previousId] = {...state.sessionRefs[previousId],alias:binding.id};
      if (Object.hasOwn(state.sessionModels, previousId)) { state.sessionModels[binding.id] = state.sessionModels[previousId]; delete state.sessionModels[previousId]; }
      for (const card of Object.values(state.cards)) if (card.sessionId === previousId) { card.originalSessionId ||= previousId; card.sessionId = binding.id; }
    }
    if (result?.machineId) { binding.machineId = result.machineId; binding.node = result.machineId === panel.machineId?.() ? 'local' : result.machineId; }
    if (result?.handoff) binding.handoff = result.handoff;
    if (result?.workspaceId) binding.workspaceId = result.workspaceId;
    binding.started = true; delete binding.sourceSessionId;
    if (result?.cwd) {
      binding.cwd = result.cwd;
      const actualNode = nodeOf(binding);
      const list = actualNode === 'local' ? state.projects : (state.nodeProjects[actualNode] ||= []);
      if (!list.includes(result.cwd)) list.push(result.cwd);
    }
    if (result?.worktree) binding.worktree = result.worktree;
    // The native session and execution machine may differ from the draft. Do
    // not wait for tagging, the first event or the first heartbeat to pin them.
    checkpoint?.({ sessionId: binding.id, machineId: binding.machineId, jobId: result?.jobId || result?.meta?.jobId, awaitingReceipt: false });
    if (binding.pendingSourceTag && panel.tagFeishuSession) {
      try {
        const { chatId, chatType } = msg;
        const chatName = msg.chatName || inbox.chatName(sourceApp, chatId);
        const needsName = chatType === 'group' && (!chatName?.trim() || chatName === chatId);
        const origin = { sessionId: binding.id, appId: sourceApp, chatId, chatType };
        if (binding.pendingSourceTag === 'attach' || !needsName) {
          await panel.tagFeishuSession({ ...origin, chatName, resolveNameOnly: binding.pendingSourceTag === 'name' });
        }
        if (needsName) binding.pendingSourceTag = 'name'; else delete binding.pendingSourceTag;
        if (needsName && config.appId === sourceApp) {
          // A directory lookup can finish after the turn. Only enrich an untouched fallback tag.
          contacts.lookup('groups', chatId).then(ok => {
            if (ok) return panel.tagFeishuSession({ ...origin, chatName: inbox.chatName(sourceApp, chatId), resolveNameOnly: true });
          }).catch(rememberError);
        }
      } catch (error) { rememberError(error); }
    }
    if (!currentInput(msg) || !allowed(msg)) return;
    rememberSession(binding);
    for (const [key, saved] of Object.entries(state.engineBindings)) if (saved[engine]?.id === previousId || state.bindings[key] === binding) rememberEngine(key, binding);
    persist();
  }
  function formSpaces() {
    return panel.workspaces?.() || { selfId: panel.machineId?.() || 'local', machines: [{ id: panel.machineId?.() || 'local', label: nodeLabel('local'), online: true }], config: { projects: [], defaults: {} } };
  }
  async function showNewForm(msg, draft, error = '') {
    const spaces = formSpaces(); let models = [];
    try { models = (await Promise.race([Promise.resolve(panel.models?.({ engine: draft.engine, node: draft.machineId === panel.machineId?.() ? 'local' : draft.machineId, refresh: false })), new Promise(resolve => { const timer = setTimeout(() => resolve({ models: [] }), 1500); timer.unref?.(); })]))?.models || []; } catch {}
    if (draft.model && !models.some(item => item.id === draft.model)) models.push({ id: draft.model, name: draft.model });
    const card = require('./feishu-new-session').newSessionForm({ draft, machines: spaces.machines, projects: spaces.config.projects, engines: catalog().list, models, error, owner: msg.senderId, key: scope(msg) });
    const sent = await send(msg, { card }); rememberCard(sent, msg); return sent;
  }
  async function newForm(msg, prompt = '', engine = defaultEngine(), prefill = {}) {
    if (prompt.length > 1000) throw new Error('表单首条问题最多 1000 字，请缩短后重试');
    const spaces = formSpaces(), current = state.bindings[scope(msg)];
    const machineId = prefill.machineId || (prefill.node && prefill.node !== 'local' ? prefill.node : prefill.node === 'local' ? spaces.selfId : '') || current?.machineId || defaultMachine() || spaces.selfId;
    const cwd = prefill.cwd || (current?.machineId === machineId ? current?.worktree?.repository || current?.cwd : '') || projectOn(machineId) || spaces.config.defaults[machineId] || '';
    const project = spaces.config.projects.find(item => item.paths[machineId] === cwd);
    const draft = { id: crypto.randomUUID(), sessionId: crypto.randomUUID(), owner: msg.senderId, key: scope(msg), revision: 0, status: 'editing', machineId, workspaceId: project?.id || (cwd ? '__directory__' : '__default__'), cwd, engine, model: '', modelId: '', worktree: config.worktree, prompt };
    state.drafts[draft.id] = draft; persist(); return showNewForm(msg, draft);
  }
  async function submitNewForm(msg, key, value) {
    const draft = state.drafts[value.draftId];
    if (!draft || draft.owner !== msg.senderId || draft.key !== key) throw new Error('此表单已失效，请发送 /new 重新填写');
    if (draft.status === 'submitted') return currentCard(msg, draft.binding);
    if (draft.status === 'submitting') return send(msg, { text: '正在提交，请勿重复点击。' });
    if (value.revision !== draft.revision) return showNewForm(msg, draft, '这是旧版本表单，请在这张新表单中提交');
    const fields = value.fields || {}, text = name => typeof fields[name] === 'string' ? fields[name].trim() : '';
    for (const name of ['machineId','workspaceId','engine','cwd','prompt','modelId']) if (typeof fields[name] === 'string') draft[name] = text(name);
    if (typeof fields.model === 'string') draft.model = fields.model === '__default__' ? '' : fields.model;
    if (typeof fields.worktree === 'string') draft.worktree = fields.worktree !== 'original';
    draft.previousBinding = state.bindings[key] ? { ...state.bindings[key] } : null;
    draft.status = 'submitting'; persist();
    try {
      const spaces = formSpaces(), machine = spaces.machines.find(item => item.id === draft.machineId);
      if (!machine || machine.online === false) throw new Error('所选执行机器未连接，请选择在线机器');
      if (!catalog().has(draft.engine)) throw new Error('所选引擎不可用');
      if (!draft.prompt || draft.prompt.length > 1000) throw new Error('请填写不超过 1000 字的第一条问题');
      const model = draft.modelId || draft.model;
      if (model && !/^[\w.\/:\[\]-]{1,100}$/.test(model)) throw new Error('模型 ID 无效，请修改后重新提交');
      const workspace = spaces.config.projects.find(item => item.id === draft.workspaceId);
      let cwd;
      if (draft.workspaceId === '__directory__') cwd = draft.cwd;
      else if (draft.workspaceId === '__default__') cwd = spaces.config.defaults[draft.machineId] || machine.home;
      else { if (!workspace || !workspace.paths[draft.machineId]) throw new Error('所选项目尚未配置这台机器的目录，请换项目或先配置映射'); cwd = workspace.paths[draft.machineId]; }
      if (!cwd) throw new Error('请填写或选择执行目录');
      if (panel.resolveDirectory) cwd = await panel.resolveDirectory(draft.machineId, cwd);
      if (panel.validateExecution) await panel.validateExecution({ machineId: draft.machineId, engine: draft.engine, cwd });
      const proposed = freshBinding({ draftId: draft.id, id: draft.sessionId, machineId: draft.machineId, cwd, engine: draft.engine, workspaceId: workspace?.id, worktreeEnabled: draft.worktree });
      if (model) state.sessionModels[proposed.id] = model; else delete state.sessionModels[proposed.id];
      await run({ ...msg, turnId: messageUUID('form_' + draft.id + ':' + draft.revision) }, draft.prompt, 'steer', proposed);
      bind(key, proposed); draft.status = 'submitted'; draft.binding = { ...proposed }; persist();
    } catch (error) {
      draft.status = 'editing'; draft.revision++; persist();
      return showNewForm(msg, draft, errorText(error));
    }
  }
  async function run(msg, prompt, mode, proposed = null) {
    const key = scope(msg);
    let binding = proposed || state.bindings[key];
    if (binding && !session(binding.id) && !usable(binding)) binding = null;
    if (!binding) {
      // Default project, else the last project used on the default machine, else its default folder.
      if (state.bindings[key]) delete state.bindings[key];
      binding = defaultBinding(msg);
      if (!binding) { await projectsCard(msg); return; }
    }
    if (binding.engine !== engineOf(binding)) { binding.engine = engineOf(binding); persist(); }
    rememberTopicOrigin(msg);
    async function downloadImage(messageId, fileKey, strict = true) {
      let buffer;
      if (channel.rawClient?.im?.v1?.messageResource) {
        const resourceFile = await channel.rawClient.im.v1.messageResource.get({ path: { message_id: messageId, file_key: fileKey }, params: { type: 'image' } });
        const chunks = []; let size = 0;
        for await (const chunk of resourceFile.getReadableStream()) { size += chunk.length; if (size > 5 * 1024 * 1024) { if (strict) throw new Error('图片超过 5 MB，请缩小后重试'); return null; } chunks.push(chunk); }
        buffer = Buffer.concat(chunks);
      } else if (channel.downloadResource) {
        buffer = await channel.downloadResource(fileKey, 'image');
      } else {
        return null;
      }
      if (!buffer?.length || buffer.length > 5 * 1024 * 1024) {
        if (strict) throw new Error('图片超过 5 MB，请缩小后重试');
        return null;
      }
      const mimeType = buffer[0] === 0x89 ? 'image/png' : buffer[0] === 0xff ? 'image/jpeg' : buffer.toString('ascii', 0, 4) === 'RIFF' ? 'image/webp' : 'image/gif';
      return { mimeType, data: buffer.toString('base64') };
    }
    const images = [];
    for (const resource of (msg.resources || []).filter(item => item.type === 'image').slice(0, 4)) {
      const img = await downloadImage(msg.messageId, resource.fileKey, true);
      if (img) images.push(img);
    }
    if (!prompt && !images.length) throw new Error('请发送文字或图片');
    const topicKey = binding.id + ':' + (threadOf(msg) || msg.chatId);
    let topic = { text: '', latest: 0, imageRefs: [] };
    try { topic = await threadContext.read(msg, { threadId: threadOf(msg), since: topicMarks.get(topicKey) || 0 }); }
    catch (error) { topic = { text: `[my-agents 飞书话题消息]\n机器人读取当前话题消息失败：${errorText(error)}。如需上文，请让用户转发相关消息。\n[/my-agents 飞书话题消息]`, latest: 0, imageRefs: [] }; }
    if (images.length < 4 && Array.isArray(topic.imageRefs) && topic.imageRefs.length) {
      for (const ref of topic.imageRefs.slice(-(4 - images.length))) {
        try {
          const img = await downloadImage(ref.messageId, ref.fileKey, false);
          if (img) images.push(img);
        } catch {}
      }
    }
    const markTopic = () => { if (topic.latest) { topicMarks.delete(topicKey); topicMarks.set(topicKey, topic.latest); while (topicMarks.size > 500) topicMarks.delete(topicMarks.keys().next().value); } };
    const context = turn => deliveryContext(msg, turn) + (topic.text ? '\n' + topic.text : '') + (msg.mergeContext ? '\n' + msg.mergeContext : '') + (msg.redelivered ? '\n[my-agents] 这条消息原本排在上一轮之后，上一轮因连接中断没有正常结束，现在重新投递。先查看已有对话、工具结果和工作区现状，核对上一轮已经完成的操作，不要重复执行已经成功的修改或外部操作。' : '');
    const id = msg.turnId || messageUUID(msg.messageId), view ={ text: '', tools: new Map(), reasoning: new Map(), permissions: new Map(), phase: mode === 'queue' ? '已排队' : '正在处理', done: false, accepted: false };
    const startedAt = now();
    const turn = { sessionId: binding.id, node: nodeOf(binding), engine: engineOf(binding), requestedModel: selectedModel(binding), since: mode === 'queue' ? null : startedAt };
    const watchTurn = listener => panel.watch(binding.id, (event, data = {}) => {
      if (event === 'turn' && data.id === id) {
        turn.since = Math.max(startedAt, Date.parse(data.timestamp) || startedAt);
        turn.sessionId = binding.id; turn.node = nodeOf(binding);
      }
      if (data.messageId === id) {
        if (data.kind === 'model_session' && data.routeSessionId) turn.sessionId = data.routeSessionId;
        if (event === 'status' && data.kind === 'response_model' && turn.until == null) turn.reportedModel = data.model;
        if (data.kind === 'native_attachment') turn.requestedModel = '';
        if (event === 'done' && data.sessionId) turn.sessionId = data.sessionId;
        if (event === 'done' || event === 'error') turn.until ??= Date.parse(data.timestamp) || now();
      }
      if (event === 'end' || event === 'stopped') turn.until ??= now();
      listener(event, data);
    });
    if (!detailed(msg) || replyFormat(msg) === 'markdown') {
      const simpleFooter = () => `执行机器：${nodeLabel(nodeOf(binding))} · ${catalog().label(engineOf(binding))} · ${catalog().switchHint(engineOf(binding))} 切换引擎 · 模型：${modelLabel(binding)} · /model 切换模型${detailed(msg) ? ' · /reply wide 改用宽屏卡片（可看思考过程）' : ''}`;
      const transport = channel;
      const reply = createSimpleReply({
        channel, msg: { ...msg, threadId: threadOf(msg) }, messageId: id, footer: simpleFooter, onError: rememberError, delivered: () => !!turn.delivered,
        onFinish: ({ failed, text }) => { if (!failed) attachFollowUp(binding.id, id, { transport, msg, footer: simpleFooter, onDoneText: String(text || '').trim() }); },
        onClose: () => { turn.until ??= now(); monitors.delete(reply.close); },
      });
      monitors.add(reply.close);
      try {
        await reply.start();
        if (reply.closed) return;
        followUps.get(binding.id)?.();
        await submit(binding, { prompt, images, messageId: id, mode, gatewayContext: context(turn), ...(proposed ? { allowFailover: false } : {}) }, msg);
        markTopic();
        reply.attach(watchTurn);
      } catch (e) { await reply.close(); throw e; }
      return;
    }
    let panelOrigin = '';
    try {
      const panelAddress = panel.panelUrls?.()?.[0];
      if (panelAddress) {
        const url = new URL(panelAddress);
        if (['https:', 'http:'].includes(url.protocol)) panelOrigin = url.origin;
      }
    } catch {} // An optional panel link must not block the Feishu reply.
    const sessionUrl = () => panelOrigin && binding.id ? panelOrigin + '/sessions/' + encodeURIComponent(binding.id) : '';
    const progress = (readOnly = false) => {
      const node = nodeOf(binding);
      const preferredNode = defaultNode();
      const elapsed = now() - startedAt;
      const canFork = now() - (turn.lastModelAt ?? startedAt) >= 3 * 60000 && !view.text && !view.reasoning.size &&
        !view.tools.size && !view.permissions.size && !view.subtasks?.size;
      const card = cards.task({
        signature: signatureFor(msg, turn), replyFormat: replyFormat(msg), nodeLabel: nodeLabel(node),
        sessionUrl: sessionUrl(),
        defaultNodeLabel: preferredNode !== node ? nodeLabel(preferredNode) : '',
        engines: catalog(), owner: msg.senderId, key, location: contextLabel(msg), detailed: detailed(msg), binding,
        title: prompt || '图片对话', view: { ...view, canFork, modelRoute: turn.route, reportedModel: turn.reportedModel },
        taskMessageId: id, elapsed, readOnly,
      });
      return widen(msg, { card }).card;
    };
    const transport = channel, appId = config.appId;
    const ownsCard = () => currentInput(msg) && channel === transport && config.appId === appId && allowed(msg) && detailed(msg);
    const sent = await send(msg, { card: progress() });
    if (!ownsCard()) return;
    rememberCard(sent, msg, binding, { [sourceEpoch]: channelEpoch, taskMessageId: id });
    const saved = { appId, messageId: id, startedAt, title: clip(prompt || '图片对话', 250), owner: msg.senderId,
      chatId: msg.chatId, chatType: msg.chatType, threadId: threadOf(msg), engine: turn.engine };
    observing.set(saved, channelEpoch);
    const saveTask = card => {
      const origin = state.cards[sent.messageId];
      if (origin) {
        origin.canContinue = view.accepted && view.done && view.phase === '失败';
        if (view.done && view.phase === '已完成' && view.text.trim()) origin.result = cards.resultSnapshot(view.text, signatureFor(msg, turn));
      }
      state.taskCards[sent.messageId] = Object.assign(saved, { done: view.done, card, updatedAt: now() });
      persist();
    };
    try {
      followUps.get(binding.id)?.();
      await submit(binding, { prompt, images, messageId: id, mode, gatewayContext: context(turn), ...(proposed ? { allowFailover: false } : {}) }, msg, target => {
        Object.assign(saved, target, { cwd: binding.cwd, engine: binding.engine });
        saveTask(progress());
      });
      if (!ownsCard()) return releaseObserver(saved, msg[sourceEpoch]);
      markTopic();
    } catch (e) {
      if (!ownsCard()) return releaseObserver(saved, msg[sourceEpoch]);
      report(e, { sessionId: binding.id, detail: '飞书消息提交失败' }); turn.until ??= now();
      if (e.delivery === 'unknown' && saved.awaitingReceipt) {
        observing.delete(saved);
        recoverCard(sent.messageId, saved, ownsCard);
        return;
      }
      view.phase = '失败';
      view.text = e.delivery === 'not_sent' ? '消息未投递。' + errorText(e) : errorText(e);
      view.done = true; saveTask(progress());
      if (await updateTaskCard(transport, sent.messageId, saved.card, true).then(() => true, () => false) && ownsCard()) {
        delete state.taskCards[sent.messageId]; persist(); e.reported = true;
      }
      releaseObserver(saved, msg[sourceEpoch]);
      throw e;
    }
    view.accepted = true;
    let timer, heartbeat, unsub, updating, shuttingDown = false, dirty = false, busy = false, closed = false, updateFailures = 0;
    const finish = () => {
      if (closed) return;
      closed = true;
      releaseObserver(saved, msg[sourceEpoch]);
      if (waiting.get(saved.sessionId)?.taskMessageId === id) waiting.delete(saved.sessionId);
      clearTimeout(timer); clearInterval(heartbeat); unsub?.(); monitors.delete(shutdownMonitor);
    };
    const flush = async () => {
      if (closed || busy) { dirty = true; return; }
      busy = true; dirty = false;
      let terminal = view.done;
      try {
        const observation = await observedRoute(turn);
        if (shuttingDown) return;
        if (!ownsCard()) return finish();
        terminal = view.done;
        dirty = false;
        if (observation) turn.route = observation;
        const card = progress(); saveTask(card);
        updating = updateTaskCard(transport, sent.messageId, card, terminal);
        await updating; updateFailures = 0;
        if (shuttingDown) return;
        if (!ownsCard()) return finish();
        if (terminal) {
          delete state.taskCards[sent.messageId]; persist();
          if (view.phase === '已完成') {
            const cardFooter = () => `执行机器：${nodeLabel(nodeOf(binding))} · ${catalog().label(engineOf(binding))} · 模型：${modelLabel(binding)}`;
            attachFollowUp(saved.sessionId, id, { transport, msg, footer: cardFooter, onDoneText: String(view.text || '').trim() });
          }
        }
      }
      catch (e) {
        if (shuttingDown) return;
        if (!ownsCard()) return finish();
        rememberError(e);
        // A failed in-flight progress edit says nothing about the pending final card.
        updateFailures = view.done && !terminal ? 0 : updateFailures + 1;
        if (updateFailures <= 3) { timer = setTimeout(flush, 1000 * updateFailures); return; }
        if (view.done) {
          const url = sessionUrl();
          const hint = url ? `[在面板查看本轮回复](${url})` : '请在面板的原会话中查看本轮回复。';
          try { await send(msg, { text: `${view.phase} · 飞书卡片更新未确认。\n${hint}` }); }
          catch (fallbackError) { rememberError(fallbackError); }
          finish();
        }
      }
      finally { busy = false; updating = null; }
      if (shuttingDown) return;
      if (dirty) { timer = setTimeout(flush, view.done ? 0 : 1000); return; }
      if (view.done) finish();
    };
    const schedule = immediate => {
      clearTimeout(timer);
      if (view.done) updateFailures = 0;
      if (busy) { dirty = true; return; }
      timer = setTimeout(flush, immediate ? 0 : 1200);
    };
    const shutdownMonitor = async () => {
      if (closed || shuttingDown) return updating?.catch(() => {});
      shuttingDown = true; clearTimeout(timer); clearInterval(heartbeat);
      const canDrain = () => channelEpoch === msg[sourceEpoch] + 1 && !channel && (!leadership || leadership.canStart()) &&
        config.appId === appId && state.taskCards[sent.messageId] === saved && allowed(msg) && detailed(msg);
      try {
        if (canDrain() && !view.done && recoverable(panel, saved)) {
          // Closing an observer does not end the run. Leave a read-only
          // checkpoint even when there has not yet been a single progress edit.
          saveTask(progress(true));
          await updating?.catch(() => {});
          return;
        }
        await updating?.catch(() => {});
        if (!canDrain()) return;
        turn.until ??= now();
        if (!view.done) {
          view.done = true; view.phase = '进度同步已中断';
          for (const tool of view.tools.values()) if (tool.state === '执行中') tool.state = '结果未同步';
        }
        const card = progress(); saveTask(card);
        await updateTaskCard(transport, sent.messageId, card, true);
        if (canDrain()) { delete state.taskCards[sent.messageId]; persist(); }
      } catch (error) { if (canDrain()) rememberError(error); }
      finally { finish(); }
    };
    const reconnect = async () => {
      shuttingDown = true; clearTimeout(timer); clearInterval(heartbeat);
      saveTask(progress(true));
      await updating?.catch(() => {});
      finish();
      if (ownsCard()) recoverCard(sent.messageId, saved, ownsCard);
    };
    waiting.set(saved.sessionId, { msg, taskMessageId: id, cardId: sent.messageId });
    heartbeat = setInterval(() => {
      if (!view.done && !closed) schedule(true);
    }, 15000);
    heartbeat.unref?.();
    monitors.add(shutdownMonitor);
    const onEvent = (event, data = {}) => {
      if (closed || shuttingDown || view.done) return;
      if (!ownsCard()) return finish();
      if (data.messageId && data.messageId !== id) return;
      if (event === 'end' || data.kind === 'execution_disconnected' || (event === 'error' && data.delivery === 'unknown')) {
        reconnect().catch(rememberError); return;
      }
      if (event === 'stopped') { view.phase = '已停止'; view.done = true; schedule(true); return; }
      if (data.messageId !== id) return;
      // Never ran: deliver it again once, in order, after the interrupted turn instead of failing it.
      if (event === 'error' && data.notStarted && !msg.redelivered) {
        view.phase = '重新投递'; view.done = true; view.text = '上一轮因连接中断没有正常结束，这条消息还没开始执行，已自动重新投递，进展见下一张卡片。';
        saveTask(progress()); schedule(true);
        const again = { ...msg, turnId: crypto.randomUUID(), redelivered: true }, epoch = channelEpoch;
        setTimeout(() => withLock(contextKey(again), () => epoch === channelEpoch && processMessage(again)).catch(error => { rememberError(error); send(msg, { text: '重新投递失败：' + errorText(error) }).catch(rememberError); }), 1500).unref?.();
        return;
      }
      const previousPhase = view.phase;
      conversationState.apply(view, event, data);
      if (conversationState.modelProgress(event, data)) {
        turn.lastModelAt = now();
        // Counters are shown in the web view. Only edit the card on phase changes.
        if (view.phase === previousPhase) return;
      }
      if (view.done) {
        saveTask(progress());
      }
      schedule(view.done || ['native_handoff','native_attachment','native_approval','native_delivery_pending'].includes(data.kind));
    };
    try { unsub = watchTurn(onEvent); }
    catch (error) {
      rememberError(error);
      if (!closed && !shuttingDown && !view.done && ownsCard()) await reconnect();
    }
  }
  async function processMessage(msg) {
    if (!currentInput(msg) || config.disabledUserIds.includes(msg.senderId)) return;
    const text = commandText(msg, channel?.botIdentity), match = text.match(/^\/(\w+)(?:\s+([\s\S]*))?$/), name = match?.[1]?.toLowerCase(), command = name === 'session' ? 'sessions' : name, arg = match?.[2]?.trim() || '';
    if (command === 'pair') { await pair(msg, arg); return; }
    if (!allowed(msg)) { if (msg.chatType === 'p2p') await send(msg, { text: '此账号尚未配对。请在「远程接入 → 飞书 / Lark」生成配对码，再发送 /pair 配对码。' }); return; }
    const key = scope(msg), binding = state.bindings[key];
    if (command === 'collab' || /^\/(?:分享(?:会话)?|加入协作)(?:\s|$)/.test(text)) {
      if (msg.chatType !== 'p2p' || msg.senderId !== config.allowedUserIds[0]) return send(msg, { text:'请由机器人主人在私聊中打开「分享」。' });
      const share = ['/分享','/分享会话'].includes(text) && binding?.id;
      const target = share ? binding.machineId || nodeOf(binding) : panel.machineId?.();
      const url = panel.collaborationUrl?.(target);
      const link = url ? `${url}/#collaboration${share ? '/' + encodeURIComponent(binding.id) : ''}` : '请在对应面板打开「分享」。';
      return send(msg, { text:`分享（需登录本人面板）\n${link}\n这是你的管理入口。请在面板生成分享链接，仅私发给受邀人，不要发给机器人或群聊。` });
    }
    const engines = catalog();
    if (command === 'panel') {
      const urls = panel.panelUrls?.() || [];
      if (!urls.length) return send(msg, { text: '暂未获取到面板地址，请检查本机网络或集群连接。' });
      return send(msg, { text: `当前可用面板地址：\n${urls.map(u => '- ' + u).join('\n')}\n\n让外部 Agent 一键接入：\nmy-agents remote login ${urls[0]} --name <名称>` });
    }
    if (command === 'leader' || command === 'cluster') {
      const info = panel.cluster?.status();
      if (!info?.enabled) throw new Error('当前以单机模式运行，尚未建立集群');
      if (arg) await panel.cluster.transfer(arg);
      const latest = panel.cluster.status();
      return send(msg, { text: `集群：${latest.clusterId}\nTimi 主节点：${latest.leader || '选举中'}\n本机：${latest.nodeId}（${latest.role}）\n成员在线：${latest.online}/${latest.members.length}\n多数派：${latest.hasQuorum ? '正常' : '不可用，网关已隔离'}\n任期：${latest.term}\n\n使用 /leader 节点名 主动迁移。` });
    }
    // /new [引擎] [项目]：首个参数可选择引擎（id 或别名）
    const firstWord = arg.split(/\s+/)[0], explicitEngine = command === 'new' ? engines.find(firstWord) : '';
    const newEngine = explicitEngine || defaultEngine();
    const newTarget = explicitEngine ? arg.slice(firstWord.length).trim() : arg;
    if (command === 'new' && panel.workspaces) return newForm(msg, newTarget, newEngine);
    if (!detailed(msg) && (['sessions', 'projects', 'switch', 'history', 'rename', 'route'].includes(command) || command === 'new' && newTarget)) return managementNotice(msg);
    if (command === 'help') {
      const full = detailed(msg), sections = feishuHelp(engines.ids(), { detailed: full });
      if (!full || replyFormat(msg) === 'markdown') {
        const intro = full ? '直接发送问题可继续当前会话。' : '在群里 @机器人 即可提问。此群使用简洁回复，会话管理需在面板授权。';
        const groups = sections.map(section => section.title + '\n' + section.rows.map(([cmd, hint]) => cmd + '  ' + hint).join('\n'));
        return send(msg, { text: [intro, ...groups].join('\n\n') });
      }
      const result = await send(msg, { card: cards.helpCard({ sections, owner: msg.senderId, key: contextKey(msg) }) });
      rememberCard(result, msg);
      return result;
    }
    if (!detailed(msg) && command === 'status') return send(msg, { text: `my-agents 在线 · ${contextLabel(msg)}独立会话\n当前引擎：${catalog().label(binding ? engineOf(binding) : defaultEngine())}\n${engines.switchHint(binding ? engineOf(binding) : defaultEngine())} 切换引擎\n此群使用简洁显示：普通文字回复，处理时显示思考表情。` });
    if (command === 'health') {
      const { buildHealthCard } = require('./core/health-card');
      const clean = /^clean\b/i.test(arg);
      const cleanResult = clean && panel.healthClean ? await panel.healthClean() : null;
      const view = panel.health ? await panel.health() : { overall: 'green', nodes: [] };
      const result = await send(msg, { card: buildHealthCard(view, { cleanResult }) });
      rememberCard(result, msg);
      return result;
    }
    if (command === 'schedule' || command === 'schedules') {
      if (!panel.schedules) throw new Error('当前面板未启用定时任务调度器');
      const [sub, ...restParts] = arg.split(/\s+/).filter(Boolean);
      const targetId = restParts[0] || '';
      if (sub === 'create') {
        const spec = arg.replace(/^create\s*/i, '').trim();
        const [cron, schedName, ...promptParts] = spec.split('|').map(s => s.trim());
        const prompt = promptParts.join(' | ').trim();
        if (!cron || !schedName || !prompt) {
          return send(msg, { text: '用法：/schedule create <5段cron> | <任务名> | <提示词>\n示例：/schedule create 0 9 * * 1-5 | 每日巡检 | 汇总昨日代码提交与待办' });
        }
        const created = panel.schedules.create({
          name: schedName,
          cron,
          prompt,
          enabled: false,
          notifyFeishu: { owner: msg.senderId },
          accessGrants: {
            machineId: binding?.machineId || '',
            workspaceId: binding?.workspaceId || '',
            engine: binding?.engine || '',
          },
        });
        return send(msg, { text: `已创建定时任务：${created.name} (\`${created.id}\`)\nCron：\`${created.cron}\` (${created.tz})\n当前默认停用，发送 \`/schedule enable ${created.id}\` 即可启用。` });
      }
      if (sub === 'enable' && targetId) {
        const updated = panel.schedules.enable(targetId);
        return send(msg, { text: `已启用定时任务：${updated.name} (${updated.id})\nCron：${updated.cron} (${updated.tz})` });
      }
      if (sub === 'disable' && targetId) {
        const updated = panel.schedules.disable(targetId);
        return send(msg, { text: `已禁用定时任务：${updated.name} (${updated.id})` });
      }
      if (sub === 'remove' && targetId) {
        panel.schedules.remove(targetId);
        return send(msg, { text: `已删除定时任务：${targetId}` });
      }
      if (sub === 'run' && targetId) {
        const res = await panel.schedules.trigger(targetId);
        return send(msg, { text: res.triggered ? `已触发定时任务 ${targetId}，任务 ID：${res.outcome?.jobId || '-'}` : `触发失败：${res.error || '未知错误'}` });
      }
      const items = panel.schedules.list();
      if (!items.length) return send(msg, { text: '暂无定时任务。\n创建方式：`/schedule create 0 9 * * 1-5 | 任务名 | 提示词`\n或打开面板「设置 → 定时任务」。' });
      const lines = items.map(s => `${s.enabled ? '🟢' : '⚪'} ${s.name} (\`${s.id}\`)\n  Cron: \`${s.cron}\` (${s.tz}) · 最近: ${s.lastStatus || '未运行'}`);
      return send(msg, { text: `定时任务（${items.length}）：\n\n${lines.join('\n\n')}\n\n命令：/schedule create <cron> | <名称> | <提示词> · enable/disable/run/remove <id>` });
    }
    // /<引擎 id 或别名> [问题] 直接切换；/use 与 /engine 带参数时同样切换
    if (command && engines.find(command) && !['new', 'use', 'engine'].includes(command)) return useEngine(msg, engines.find(command), arg);
    if (command === 'engine' || command === 'use') {
      if (!arg) return engineCard(msg);
      const target = engines.find(arg);
      if (!target) throw new Error(`使用 ${engines.ids().map(id => '/' + id).join(' 或 ')} 切换引擎，/engine 查看当前引擎`);
      return useEngine(msg, target);
    }
    if (command === 'model' && /^(global|全局)(\s|$)/i.test(arg)) return setDefaultModel(msg, arg.replace(/^\S+\s*/, ''));
    if (command === 'model') return arg ? setModel(msg, arg) : modelsCard(msg);
    if (command === 'reply') return setReplyFormat(msg, arg);
    if (command === 'node' || command === 'nodes') {
      if (!arg) return nodesCard(msg);
      const [name, ...rest] = arg.split(/\s+/), node = findNode(name);
      if (!node) throw new Error(`没有找到节点「${name}」。发送 /node 查看可用节点`);
      return useNode(msg, node, rest.join(' ').trim());
    }
    if (command === 'sessions') return sessionsCard(msg, arg);
    if (command === 'route') return routesCard(msg, await applyRoute(msg, parseRoute(arg)));
    if (command === 'projects' || command === 'new' && !newTarget && !config.defaultProject) return projectsCard(msg, 0, newEngine);
    const newNode = binding ? nodeOf(binding) : defaultNode();
    if (command === 'new' && newNode !== 'local') {
      const node = newNode;
      // Without a target, start fresh in the same directory on that node.
      if (!newTarget) { bind(key, freshBinding({ cwd: binding?.cwd || projectOn(node) || panel.defaultDirectory?.(node), engine: newEngine, node })); return currentCard(msg, state.bindings[key]); }
      const target = newTarget.replace(/^(["'])(.*)\1$/s, '$2'), rows = nodeProjects(node);
      const cwd = /^\d+$/.test(target) ? rows[Number(target) - 1] : target.startsWith('/') || target === '~' || target.startsWith('~/') ? target : rows.find(folder => path.posix.basename(folder) === target);
      if (!cwd) throw new Error(`未找到该项目。请用 /projects 列出${nodeLabel(node)}上的项目，或用 /new 绝对路径`);
      bind(key, freshBinding({ cwd, engine: newEngine, node })); return currentCard(msg, state.bindings[key]);
    }
    if (command === 'new') {
      const rows = projects();
      let cwd;
      const target = newTarget.replace(/^(["'])(.*)\1$/s, '$2');
      if (path.isAbsolute(target) || target === '~' || target.startsWith('~/')) {
        cwd = path.resolve(target.startsWith('~') ? os.homedir() + target.slice(1) : target);
        let directory = false;
        try { directory = fs.statSync(cwd).isDirectory(); } catch {}
        if (!directory) throw new Error('项目目录不存在或不是文件夹，请先在本机创建目录，再用 /new 绝对路径');
        if (!state.projects.includes(cwd)) state.projects.push(cwd);
      } else {
        cwd = !newTarget ? binding?.cwd || panel.defaultDirectory?.(panel.machineId?.()) || projectOn(panel.machineId?.()) : /^\d+$/.test(newTarget) ? rows[Number(newTarget) - 1] : rows.find(folder => folder === newTarget || path.basename(folder) === newTarget);
      }
      if (!cwd) throw new Error('未找到该项目。请用 /projects 列出可选项目，或用 /new 绝对路径 指定本机已有目录');
      bind(key, freshBinding({ cwd, engine: newEngine })); return currentCard(msg, state.bindings[key]);
    }
    if (command === 'merge') {
      if (!panel.mergePreview) throw new Error('当前节点尚未支持会话合并，请同步升级');
      if (!binding) return sessionsCard(msg);
      const full = /(?:^|\s)--full(?:\s|$)/.test(arg);
      const cleanArg = arg.replace(/(?:^|\s)--full(?=\s|$)/g, ' ').trim();
      const [queryPart, ...noteParts] = cleanArg.split('::');
      const query = (queryPart || '').trim(), note = noteParts.join('::').trim();
      const rows = (panel.sessionCatalog ? (await panel.sessionCatalog({ refresh: true })).sessions : panel.sessions()).filter(item => item.id !== binding.id);
      const matches = query ? require('./core/session-directory').searchSessions(rows, query) : rows.slice(0, 8);
      if (!matches.length) return send(msg, { text: query ? `没有找到匹配「${query}」的其他会话，可发送 /merge 查看最近会话列表。` : '当前没有其他可合入的会话。' });
      if (query && matches.length === 1) {
        const prepared = await panel.mergePreview({ targetId: binding.id, sourceId: matches[0].id, note, full });
        if (prepared.empty) return send(msg, { text: `源会话「${prepared.source.title}」暂无新增消息（前 ${prepared.stats.alreadyMerged} 条已合入），未重复合入。如需强制全量合入请发送：/merge ${query} --full` });
        const incText = prepared.stats.incremental ? `增量新增 ${prepared.stats.newMessages} 条（前 ${prepared.stats.alreadyMerged} 条已合入）` : `共 ${prepared.stats.totalMessages} 条`;
        const modeText = prepared.stats.mode === 'windowed' ? `三段式压缩（中间 ${prepared.stats.omittedMiddle} 条索引）` : '完整原文';
        await send(msg, { text: `正在将「${prepared.source.title}」（${incText} · ${prepared.stats.mergedChars} 字 · ${modeText}）合入当前会话…` });
        await panel.recordSessionMerge?.({ targetId: binding.id, sourceId: matches[0].id, mergedCount: prepared.stats.totalMessages, sourceTitle: prepared.source.title }).catch(() => {});
        return run({ ...msg, mergeContext: prepared.context, turnId: crypto.randomUUID() }, prepared.prompt, 'queue');
      }
      const list = matches.slice(0, 8);
      const elements = [{ tag: 'div', text: { tag: 'plain_text', content: `选择要合入当前会话（${session(binding.id)?.title || binding.id.slice(0, 8)}）的源会话${note ? '（附带指令：' + note + '）' : ''}：` } }];
      for (const item of list) {
        const title = String(item.title || item.id.slice(0, 8)).slice(0, 48);
        const sub = [item.machineId, item.engine].filter(Boolean).join(' · ');
        elements.push({ tag: 'div', text: { tag: 'plain_text', content: `• ${title}${sub ? '（' + sub + '）' : ''}` } });
        elements.push(cards.buttons([cards.button('合入此会话', { action: 'merge_session', key, owner: msg.senderId, sourceId: item.id, expectedSessionId: binding.id, ...(note ? { note: note.slice(0, 300) } : {}) }, 'primary')]));
      }
      return send(msg, { card: cards.card('合入其他会话', elements, { template: 'blue' }) });
    }
    if (command === 'switch') {
      const rows = panel.sessionCatalog ? (await panel.sessionCatalog({ refresh: true })).sessions : panel.sessions(), ids = state.listings[key] || [];
      const matches = /^\d+$/.test(arg) ? rows.filter(item => item.id === ids[Number(arg) - 1]) : arg ? require('./core/session-directory').searchSessions(rows, arg) : [];
      if (matches.length !== 1) { await sessionsCard(msg, /^\d+$/.test(arg) ? '' : arg); return; }
      bind(key, bindingFor(matches[0])); return currentCard(msg, state.bindings[key]);
    }
    if (command === 'status') return send(msg, { text: `my-agents 在线\n${runtime.status().keepAwake ? (runtime.status().lidSleepDisabled ? 'Mac 保活已开启（含合盖）' : 'Mac 保活已开启（合盖仍会睡眠）') : 'Mac 保活未开启'}\n绑定范围：${contextLabel(msg)}\n当前会话：${binding ? session(binding.id)?.title || binding.id : '尚未选择'}\n运行位置：${nodeLabel(binding ? nodeOf(binding) : defaultNode())}\n当前引擎：${catalog().label(binding ? engineOf(binding) : defaultEngine())}\n默认引擎：${catalog().label(defaultEngine())}\n默认项目：${config.defaultProject || '未配置'}` });
    if (['current', 'history', 'rename', 'stop'].includes(command)) {
      if (command === 'current') { const current = binding || defaultBinding(msg); return current ? currentCard(msg, current) : projectsCard(msg); }
      if (!binding) return sessionsCard(msg);
      if (command === 'stop') { const result = await panel.stop(binding.id); return send(msg, { text: result?.detached ? '已断开 IM 同步，原终端窗口仍保持运行。' : '已发送停止请求。' }); }
      if (command === 'rename') { if (!arg) throw new Error('用法：/rename 新名称'); await panel.rename(binding.id, arg); return currentCard(msg, binding); }
      return historyReply(msg, binding);
    }
    if (command && !['ask', 'queue', 'steer'].includes(command)) throw new Error('未知网关命令。发送 /help 查看；转发 Claude 命令请用 /ask ' + text);
    const prompt = command ? arg : text.replace(/<image\b[^>]*>[\s\S]*?<\/image>|<image\b[^>]*\/>/g, '').trim();
    return run(msg, prompt, command === 'queue' ? 'queue' : 'steer');
  }
  // Every allowed message is written to state.pending (replicated with the cluster) before any work,
  // and removed only once it has been handed to an engine or answered. A restart or leader change
  // replays what is left; messages sent while the bot was disconnected are fetched on reconnect.
  const compact = msg => { const { raw, ...rest } = msg; const thread = msg.threadId || raw?.message?.thread_id || raw?.event?.message?.thread_id || ''; return { ...rest, threadId: thread, raw: { message: { thread_id: thread, root_id: raw?.message?.root_id || raw?.event?.message?.root_id || '' } } }; };
  const settle = id => { if (state.pending[id]) { delete state.pending[id]; persist(); } };
  async function receive(msg, { replay = false, recovered = '' } = {}) {
    const epoch = channelEpoch;
    if (!writable() || !msg?.messageId || !msg.senderId || !msg.chatId || inFlight.has(msg.messageId) || state.receipts.includes(msg.messageId)) return;
    inFlight.add(msg.messageId);
    msg = { ...msg, [sourceEpoch]: epoch };
    const appId = config.appId;
    const userAllowed = msg.chatType !== 'p2p' || config.allowAllUsers || config.allowedUserIds.includes(msg.senderId);
    const senderType = msg.raw?.sender?.sender_type || msg.raw?.event?.sender?.sender_type;
    if ((senderType && senderType !== 'user') || msg.senderId === channel?.botIdentity?.openId) { inFlight.delete(msg.messageId); return; }
    const needsMention = msg.chatType === 'group' && (msg.mentionAll || (!msg.mentionedBot &&
      (msg.mentions?.length > 0 || !allowed(msg) || !await onlyHuman(msg.chatId))));
    // An invitation is never a prompt or an IM pairing code. Strip it before
    // the inbox and replicated pending queue see even the raw SDK content.
    if ([msg.content, msg.raw?.message?.content, msg.raw?.event?.message?.content].some(containsInvitation)) {
      msg = { ...msg, content:'/加入协作', raw:undefined, resources:[] };
    }
    const pairingMessage = msg.chatType === 'p2p' && /^\/pair(?:\s|$)/i.test(commandText(msg, channel?.botIdentity));
    const access = config.disabledUserIds.includes(msg.senderId) ? 'disabled_user' : needsMention ? 'needs_mention' : pairingMessage ? 'pairing' : !userAllowed ? 'blocked_user' : !allowed(msg) ? 'blocked_group' : 'allowed';
    if (!replay) try {
      if (!await inbox.record(appId, msg, access)) { inFlight.delete(msg.messageId); return; }
    } catch (e) { rememberError(e); inFlight.delete(msg.messageId); return; }
    state.lastEventAt = Math.max(state.lastEventAt || 0, now());
    if (appId !== config.appId || epoch !== channelEpoch || !writable()) { inFlight.delete(msg.messageId); return; }
    if (!msg.senderName) contacts.lookup('users', msg.senderId).catch(() => {});
    if (msg.chatType === 'group' && !msg.chatName) contacts.lookup('groups', msg.chatId).catch(() => {});
    if (needsMention) { inFlight.delete(msg.messageId); persist(); return; }
    if (access === 'allowed') { state.pending[msg.messageId] = { appId, at: state.pending[msg.messageId]?.at || now(), msg: compact(msg) }; }
    persist();
    const key = contextKey(msg), previous = locks.get(key) || Promise.resolve();
    const work = previous.catch(() => {}).then(async () => {
      try {
        if (!writable() || epoch !== channelEpoch) return;
        if (recovered && access === 'allowed') await send(msg, { text: recovered === 'restart' ? '服务刚刚重启，继续处理你的这条消息。' : '这条消息是在机器人重新连接期间发出的，现在补上处理。' }).catch(rememberError);
        await processMessage(msg);
        if (!currentInput(msg)) return;
        if (!state.receipts.includes(msg.messageId)) state.receipts.push(msg.messageId);
        settle(msg.messageId);
      }
      catch (e) { if (!currentInput(msg)) return; rememberError(e); settle(msg.messageId); if (!e?.reported) try { await send(msg, { text: '未能完成：' + errorText(e) }); } catch {} }
    });
    locks.set(key, work);
    try { await work; } finally { inFlight.delete(msg.messageId); if (locks.get(key) === work) locks.delete(key); }
  }
  // Messages and card clicks for one location run one at a time.
  async function withLock(key, fn) {
    const previous = locks.get(key) || Promise.resolve();
    const work = previous.catch(() => {}).then(fn);
    locks.set(key, work);
    try { return await work; } finally { if (locks.get(key) === work) locks.delete(key); }
  }
  async function action(evt) {
    const rawValue = evt.action?.value;
    let value = rawValue?.action === 'set_model' ? { ...rawValue, model: evt.action.option } : rawValue;
    if (['new_submit','sessions_search'].includes(value?.action)) value = { ...value, fields: evt.action?.form_value || evt.raw?.action?.form_value || evt.raw?.event?.action?.form_value || {} };
    let keyChatType;
    try { const parts = JSON.parse(value?.key); if (Array.isArray(parts) && parts.length === 3 && parts[1] === evt.chatId && value.owner === evt.operator?.openId) keyChatType = parts[0] === value.owner ? 'p2p' : parts[0] === '*' ? 'group' : undefined; } catch {}
    const msg = { [sourceEpoch]: channelEpoch, messageId: evt.messageId, senderId: evt.operator?.openId, chatId: evt.chatId, chatType: evt.chatType || inbox.chatType(config.appId, evt.chatId) || state.cards[evt.messageId]?.chatType || keyChatType || 'group', content: '' };
    if (!currentInput(msg) || !value || typeof value !== 'object' || !allowed(msg)) return;
    if (value.owner !== msg.senderId) return send(msg, { text: '这张卡片仅限发起人操作，请发送 /sessions 获取自己的会话列表。' });
    if (value.action === 'heartflow_review') {
      try { if(!panel.heartflowReview)throw new Error('当前节点尚未支持助理，请同步升级');await panel.heartflowReview(value,msg.senderId);return send(msg,{text:'助理 check 已记录；执行进度可在助理页面查看。'}); }
      catch(error) { return send(msg,{text:'助理：'+error.message}); }
    }
    if (value.action === 'agent_auth_review') {
      try {
        if (!panel.agentAuthReview) throw new Error('当前节点尚未支持一键配对，请同步升级');
        await panel.agentAuthReview(value, msg.senderId);
        return send(msg, { text: value.decision === 'approve' ? `已批准接入（核对码 ${value.userCode}，权限：${value.role === 'manage' ? '面板管理' : '只读'}），外部 Agent 将自动完成连接。` : `已拒绝接入请求（核对码 ${value.userCode}）。` });
      } catch (error) { return send(msg, { text: '外部 Agent 配对：' + error.message }); }
    }
    if (value.action === 'selfheal_review') {
      try { if (!panel.selfhealReview) throw new Error('当前节点尚未支持自愈，请同步升级'); const fix = await panel.selfhealReview(value, msg.senderId); return send(msg, { text: { approve: '已批准，开始灰度上线：先更新一台，确认正常后再更新其余机器，进展会更新在卡片上。', reject: '已驳回，这个故障 7 天内不再自动修复。', defer: '已暂缓，明天再处理。' }[value.decision] + (fix?.status === 'conflict' ? '\n但修复与最新代码冲突，需要人工合并。' : '') }); }
      catch (error) { return send(msg, { text: '自愈：' + error.message }); }
    }
    if (!detailed(msg) && value.action !== 'new_submit') return;
    if (value.key) {
      let parts;
      try { parts = JSON.parse(value.key); } catch { return send(msg, { text: '卡片上下文无效，请发送 /sessions 刷新列表。' }); }
      if (!Array.isArray(parts) || parts.length !== 3) return send(msg, { text: '卡片上下文无效，请发送 /sessions 刷新列表。' });
      const [owner, chat, thread] = parts;
      if ((owner !== msg.senderId && !(owner === '*' && msg.chatType !== 'p2p')) || chat !== msg.chatId || typeof thread !== 'string') return send(msg, { text: '此卡片不属于当前位置，请发送 /sessions 刷新列表。' });
      const saved = state.cards[evt.messageId];
      if (saved?.key && saved.key !== value.key) return send(msg, { text: '此卡片的会话位置已变化，请发送 /sessions 刷新列表。' });
      if (thread !== 'main') msg.threadId = thread;
    }
    const key = scope(msg);
    return withLock(contextKey(msg), () => currentInput(msg) && allowed(msg) && cardAction(msg, key, value));
  }
  async function cardAction(msg, key, value) {
    try {
      if (value.node === panel.machineId?.()) value = { ...value, node: 'local' };
      const origin = state.cards[msg.messageId];
      // A delayed click can arrive even after the original card has been
      // replaced. Only this connection's live controls can mutate a turn.
      const liveControl = () => origin?.[sourceEpoch] === channelEpoch && origin.owner === msg.senderId && origin.key === key &&
        (!origin.taskMessageId || (origin.taskMessageId === value.taskMessageId && state.taskCards[msg.messageId]?.done === false));
      if (['stop','permission'].includes(value.action) && !liveControl()) return;
      if (value.action === 'fork_now' && waiting.get(value.id)?.cardId !== msg.messageId) return;
      if (value.action === 'share_result') {
        if (!origin?.result || origin.owner !== msg.senderId || origin.chatId !== msg.chatId || origin.key !== key) throw new Error('请在原任务卡片上生成分享卡');
        if (origin.shareMessageId) return;
        const content = { card: cards.shareCard(origin.result, catalog().label(origin.engine)) };
        const api = channel.rawClient?.im?.v1?.message;
        if (api?.reply) {
          const result = await api.reply({ path: { message_id: msg.messageId }, data: { msg_type: 'interactive',
            content: JSON.stringify(widen(msg, content).card), reply_in_thread: msg.chatType === 'p2p' || !!threadOf(msg),
            uuid: messageUUID('share-result:' + msg.messageId) } });
          origin.shareMessageId = result?.data?.message_id;
        } else origin.shareMessageId = (await send(msg, content))?.messageId;
        if (!origin.shareMessageId) throw new Error('分享卡未确认送达，请重试');
        persist(); return;
      }
      if (['models','engine','nodes','route','use_node','use_engine','set_model','set_default_model','stop','permission','continue_task'].includes(value.action) && origin?.sessionId && state.bindings[key]?.id !== origin.sessionId) throw new Error('会话已切换，请发送 /current 获取最新操作卡片');
      if (['models','engine','nodes','route'].includes(value.action) && value.id && referenceId(state.bindings[key]?.id) !== referenceId(value.id)) throw new Error('此卡片不是当前会话，请先切换到该会话再修改设置');
      if (['models','engine','nodes','route','use_node','use_engine','set_model','stop','permission','continue_task'].includes(value.action) && value.expectedSessionId && referenceId(state.bindings[key]?.id) !== referenceId(value.expectedSessionId)) throw new Error('会话已切换，请发送 /current 获取最新操作卡片');
      if (value.action === 'reply_format') return setReplyFormat(msg, value.format);
      if (value.action === 'merge_session') {
        if (!panel.mergePreview) throw new Error('当前节点尚未支持会话合并，请同步升级');
        const target = state.bindings[key];
        if (!target) throw new Error('当前位置尚未绑定会话，请先打开目标会话');
        const prepared = await panel.mergePreview({ targetId: target.id, sourceId: value.sourceId, note: value.note || '', full: !!value.full });
        if (prepared.empty) return send(msg, { text: `源会话「${prepared.source.title}」暂无新增消息（前 ${prepared.stats.alreadyMerged} 条已合入），未重复合入。` });
        const incText = prepared.stats.incremental ? `增量新增 ${prepared.stats.newMessages} 条（前 ${prepared.stats.alreadyMerged} 条已合入）` : `共 ${prepared.stats.totalMessages} 条`;
        const modeText = prepared.stats.mode === 'windowed' ? `三段式压缩（中间 ${prepared.stats.omittedMiddle} 条索引）` : '完整原文';
        await send(msg, { text: `正在将「${prepared.source.title}」（${incText} · ${prepared.stats.mergedChars} 字 · ${modeText}）合入当前会话…` });
        await panel.recordSessionMerge?.({ targetId: target.id, sourceId: value.sourceId, mergedCount: prepared.stats.totalMessages, sourceTitle: prepared.source.title }).catch(() => {});
        return run({ ...msg, mergeContext: prepared.context, turnId: crypto.randomUUID() }, prepared.prompt, 'queue');
      }
      if (value.action === 'fork_now') return forkNow(msg, key);
      if (value.action === 'new_submit') return submitNewForm(msg, key, value);
      if (value.action === 'new_form') return panel.workspaces ? newForm(msg, '', catalog().fallback(value.engine, defaultEngine()), value) : projectsCard(msg, 0, value.engine);
      if (value.action === 'models') return await modelsCard(msg, '', value.refresh === true);
      if (value.action === 'set_model') return await setModel(msg, value.model, value);
      if (value.action === 'set_default_model') return await setDefaultModel(msg, value.model, value);
      if (value.action === 'engine') return engineCard(msg);
      if (value.action === 'use_engine') { if (!catalog().has(value.engine)) throw new Error('引擎无效'); return useEngine(msg, value.engine); }
      if (value.action === 'sessions') return sessionsCard(msg, String(value.query || ''), value.page);
      if (value.action === 'sessions_search') return sessionsCard(msg, String(value.fields?.query || ''), 0);
      if (value.action === 'projects') return projectsCard(msg, value.page, value.engine, typeof value.node === 'string' ? value.node : null);
      if (value.action === 'nodes') return nodesCard(msg);
      if (value.node === panel.machineId?.()) value = { ...value, node: 'local' };
      if (value.action === 'use_node') { const node = typeof value.node === 'string' && (value.node === 'local' || remoteNodes().some(item => item.id === value.node)) ? value.node : ''; if (!node) throw new Error('节点无效'); return useNode(msg, node); }
      if (value.action === 'route') return routesCard(msg, await applyRoute(msg, { ...(typeof value.selected === 'string' ? { selected: value.selected } : {}), ...(['failover', 'round-robin'].includes(value.mode) ? { mode: value.mode } : {}), ...(value.reset === true ? { reset: true } : {}), ...(typeof value.codexCapture === 'boolean' ? { codexCapture: value.codexCapture } : {}) }));
      if (value.action === 'new') {
        const node = typeof value.node === 'string' && value.node !== 'local' ? value.node : 'local';
        if (!nodeProjects(node).includes(value.cwd)) throw new Error('此项目当前不可用');
        bind(key, freshBinding({ cwd: value.cwd, engine: catalog().fallback(value.engine, defaultEngine()), ...(node !== 'local' ? { node } : {}) })); return currentCard(msg, state.bindings[key]);
      }
      const original = state.cards[msg.messageId];
      const repaired = original?.repairedAt && ['view','history','switch','user_messages'].includes(value.action);
      const migrated = original?.originalSessionId && original.originalSessionId === value.id;
      const targetId = referenceId(repaired || migrated ? original.sessionId : value.id);
      const remembered = original?.sessionId === targetId ? { ...original, id: targetId, project: original.cwd } : null;
      const cached = [state.bindings[key], ...Object.values(state.engineBindings[key] || {})].find(item => item?.id === targetId);
      let hint = value.session?.id === targetId ? value.session : remembered || cached || state.sessionRefs[targetId];
      if (!hint?.cwd && !hint?.project && panel.sessionCatalog) {
        const directory = await panel.sessionCatalog({ refresh: true, query: targetId });
        const found = directory.sessions.find(item => item.id === targetId);
        if (found) hint = { ...hint, ...found };
      }
      const resolved = panel.resolveSession ? await panel.resolveSession(targetId, hint || {}) : null;
      const item = resolved ? { ...session(targetId), ...resolved, started: true } : session(targetId) || (hint ? { ...hint, id: targetId, project: hint.project || hint.cwd, title: hint.title || '原会话' } : null);
      if (!item && value.action === 'history' && state.bindings[key]?.id === targetId) return send(msg, { text: '这段会话暂无已保存的对话，发送问题开始后可再查看。' });
      if (!item) return recoverSessionCard(msg,key,targetId);
      if (['stop','permission'].includes(value.action) && value.taskMessageId && panel.activeMessageId && await panel.activeMessageId(item.id) !== value.taskMessageId) throw new Error('这张卡片对应的任务已结束，请发送 /current 查看当前任务');
      if (!currentInput(msg) || !allowed(msg)) return;
      if (['stop','permission'].includes(value.action) && (!liveControl() || !detailed(msg))) return;
      if (value.action === 'continue_task') {
        if (!origin?.canContinue || referenceId(origin.sessionId) !== targetId) throw new Error('此任务已续接或不需要继续，请查看当前会话');
        if (panel.running?.(item.id)) throw new Error('该会话仍有任务运行，请等待结束后继续');
        // Claim under the conversation lock, before starting another turn. A
        // runtime failure belongs to this session; never reopen its /new draft.
        origin.canContinue = false; persist();
        bind(key, bindingFor(item));
        try {
          return await run({ ...msg, turnId: crypto.randomUUID() }, '继续完成上一轮中断的任务。先查看已有对话、工具结果和当前工作状态，核对已经完成的操作；不要重复执行已经成功的修改或外部操作，从尚未完成的步骤继续。如果缺少必要上下文或执行条件，请说明原因。', 'steer');
        } catch (error) { origin.canContinue = true; persist(); throw error; }
      }
      if (value.action === 'permission') { await panel.permission(item.id, value.requestId, value.behavior, value.taskMessageId); return send(msg, { text: value.behavior === 'allow' ? '已允许本次工具调用。' : '已拒绝本次工具调用。' }); }
      if (value.action === 'stop') { const result = await panel.stop(item.id, value.taskMessageId); return send(msg, { text: result?.detached ? '已断开 IM 同步，原终端窗口仍保持运行。' : '已发送停止请求。' }); }
      if (value.action === 'user_messages') {
        const data = panel.sessionUserPage ? await panel.sessionUserPage(item, value.page) : require('./core/session-previews').userMessagePage({ messages: await panel.history(item.id, item.machineId) }, value.page, item);
        const listing = state.cards[msg.messageId]?.listing || { page: value.listPage || 0, query: value.query || '' };
        const result = await send(msg, { card: cards.sessionUserMessages({ engines: catalog(), owner: msg.senderId, key, item, data, listPage: listing.page, query: listing.query }) });
        rememberCard(result, msg);
        if (result?.messageId) { state.cards[result.messageId].listing = listing; persist(); }
        return result;
      }
      if (value.action === 'view') return currentCard(msg, bindingFor(item));
      if (value.action === 'history') return historyReply(msg, bindingFor(item));
      bind(key, bindingFor(item));
      return currentCard(msg, state.bindings[key], value.action === 'switch', item);
    } catch (e) { rememberError(e); await send(msg, { text: errorText(e) }); }
  }
  let catchUpError = '';
  function replayPending() {
    for (const [id, entry] of Object.entries(state.pending)) {
      if (entry.appId !== config.appId || !entry.msg) continue;
      if (now() - entry.at > 6 * 3600 * 1000) { settle(id); send(entry.msg, { text: '这条消息在服务重启时还没来得及处理，且已超过 6 小时，请重新发送。' }).catch(rememberError); continue; }
      receive(entry.msg, { replay: true, recovered: 'restart' }).catch(rememberError);
    }
  }
  // Long-connection events are not redelivered after a disconnect: list what arrived meanwhile
  // in recently active chats and topics. Already-seen messages are skipped by the inbox.
  async function catchUp(ownsConnection) {
    const client = channel?.rawClient, bot = channel?.botIdentity, since = state.lastEventAt;
    if (!client?.im?.v1?.message?.list || !bot?.openId || !since) return;
    // A thread listing can return its entire history despite start_time. A new
    // receiver may have no local inbox entry, so enforce the gap before receive().
    const end = now(), start = Math.max(since - 5000, end - 30 * 60 * 1000);
    if (!Number.isSafeInteger(start) || start > end) return;
    const recent = (await inbox.messages(config.appId, { limit: 100 })).items.filter(item => Date.parse(item.receivedAt) > now() - 7 * 86400000 && ['allowed', 'needs_mention'].includes(item.access));
    const containers = new Map();
    for (const item of recent) {
      containers.set('chat:' + item.chatId, { type: 'chat', id: item.chatId, chatType: item.chatType });
      if (item.threadId) containers.set('thread:' + item.threadId, { type: 'thread', id: item.threadId, chatType: item.chatType });
    }
    const normalize = channel?.normalize || (imProcess ? null : require('@larksuiteoapi/node-sdk').normalize);
    if (!normalize || !ownsConnection()) return;
    for (const container of [...containers.values()].slice(0, 30)) {
      let result;
      try { result = await client.im.v1.message.list({ params: { container_id_type: container.type, container_id: container.id, start_time: String(Math.floor(start / 1000)), end_time: String(Math.floor(end / 1000) + 1), sort_type: 'ByCreateTimeAsc', page_size: 50 } }); }
      catch (error) { catchUpError = errorText(error); continue; }
      for (const item of result?.data?.items || []) {
        if (item.sender?.sender_type !== 'user' || item.deleted || !item.sender?.id) continue;
        const created = Number(item.create_time);
        if (!/^\d+$/.test(String(item.create_time)) || !Number.isSafeInteger(created) || created < start || created > end) continue;
        const raw = { sender: { sender_id: { open_id: item.sender.id }, sender_type: 'user' }, message: { message_id: item.message_id, root_id: item.root_id, parent_id: item.parent_id, thread_id: item.thread_id, chat_id: item.chat_id, chat_type: container.chatType, message_type: item.msg_type, content: item.body?.content || '', create_time: item.create_time, mentions: (item.mentions || []).map(m => ({ key: m.key, id: { open_id: m.id }, name: m.name })) } };
        let msg;
        try { msg = await normalize(raw, { botIdentity: bot, includeRaw: true }); } catch { continue; }
        msg.chatType = container.chatType; if (item.thread_id) msg.threadId = item.thread_id;
        if (!ownsConnection()) return;
        receive(msg, { recovered: 'gap' }).catch(rememberError);
      }
    }
  }
  function recoverCard(cardId, saved, ownsConnection) {
    const origin = state.cards[cardId], transport = channel, epoch = channelEpoch;
    if (!saved?.card || saved.appId !== config.appId || !ownsConnection() || observing.get(saved) === epoch) return;
    const msg = { senderId: saved.owner, chatId: saved.chatId, chatType: saved.chatType, threadId: saved.threadId || origin?.threadId };
    const legacy = !saved.messageId && !saved.done && !saved.owner && !saved.chatId && !origin;
    const key = contextKey(msg);
    const authorized = () => legacy || (msg.senderId && msg.chatId && allowed(msg) && detailed(msg) &&
      (!origin || (origin.owner === msg.senderId && origin.chatId === msg.chatId && origin.chatType === msg.chatType && origin.key === key)));
    let closed = false, timer, updating;
    const current = () => !closed && ownsConnection() && channel === transport && state.taskCards[cardId] === saved &&
      state.cards[cardId] === origin && authorized();
    if (!current()) return;
    if (origin) {
      delete origin[sourceEpoch];
      if (!saved.done) origin.canContinue = false;
    }
    const stopReading = () => {
      closed = true; clearTimeout(timer); monitors.delete(stopReading);
      releaseObserver(saved, epoch);
      // Never wait for an unavailable executor on lease handover. An edit
      // already submitted to Feishu must drain before the new observer starts.
      return updating?.catch(() => {});
    };
    const replay = !saved.done && recoverable(panel, saved) ? createTaskReplay(saved) : null;
    const engine = saved.engine || origin?.engine, engineLabel = catalog().label(engine);
    let failures = 0, editFailures = 0, retrying = false, pendingEdit = saved.done ? saved.card : null;
    function schedule(ms) {
      if (!current()) return stopReading();
      timer = setTimeout(() => poll().catch(failed), ms); timer.unref?.();
    }
    function failed(error) {
      if (current()) rememberError(error);
      stopReading();
    }
    function render() {
      const { target, view } = replay;
      const binding = { id: target.sessionId, machineId: target.machineId, engine, cwd: saved.cwd || origin?.cwd || '' };
      const signature = signatureFor(msg, { engine, reportedModel: view.reportedModel, until: view.done ? now() : null });
      if (origin && view.done && view.phase === '已完成' && view.text.trim()) origin.result = cards.resultSnapshot(view.text, signature);
      return widen(msg, { card: cards.task({ binding, signature, view, readOnly: true, engines: catalog(), owner: msg.senderId, key,
        title: saved.title, location: contextLabel(msg), nodeLabel: nodeLabel(nodeOf(binding)), replyFormat: replyFormat(msg),
        elapsed: now() - (saved.startedAt || saved.updatedAt || now()) }) }).card;
    }
    async function poll() {
      if (!current()) return stopReading();
      let outcome = 'unknown';
      if (!pendingEdit && replay) {
        let page;
        try {
          page = await panel.recoverTurn(replay.request());
          // A receiver may restart while the original start is still preparing.
          if (page == null && saved.awaitingReceipt && ++failures <= 6) outcome = 'retry';
        } catch (error) {
          if (!current()) return stopReading();
          if ((!error?.status || error.status >= 500) && ++failures <= 20) outcome = 'retry';
        }
        if (!current()) return stopReading();
        if (page) outcome = replay.apply(page);
        if (outcome === 'retry') {
          if (retrying) return schedule(Math.min(30000, 1000 * 2 ** (failures - 1)));
          retrying = true;
          pendingEdit = cards.interruptedTask(saved.card, engineLabel, true);
        } else if (outcome !== 'unknown') {
          failures = 0;
          if (saved.awaitingReceipt || !saved.jobId) {
            Object.assign(saved, replay.target, { awaitingReceipt: false });
            if (origin) origin.sessionId = saved.sessionId;
            persist();
          }
          if (outcome === 'more') return schedule(0);
          if (outcome === 'idle' && !retrying) return schedule(2000);
          retrying = false;
          pendingEdit = render();
          Object.assign(saved, { card: pendingEdit, done: replay.view.done, updatedAt: now() });
          persist();
        }
      }
      if (!pendingEdit) {
        pendingEdit = cards.interruptedTask(saved.card, engineLabel);
        Object.assign(saved, { card: pendingEdit, done: true }); persist();
      }
      if (!current()) return stopReading();
      try {
        updating = updateTaskCard(transport, cardId, pendingEdit, saved.done);
        await updating;
      } catch (error) {
        if (!current()) return stopReading();
        rememberError(error);
        if (++editFailures <= 3) return schedule(editFailures * 1000);
        if (saved.done) return stopReading();
      } finally { updating = null; }
      if (!current()) return stopReading();
      if (saved.done) { delete state.taskCards[cardId]; persist(); return stopReading(); }
      editFailures = 0; pendingEdit = null; schedule(retrying ? 1000 : 2000);
    }
    leaseInterrupted.delete(saved);
    observing.set(saved, epoch);
    monitors.add(stopReading);
    const first = poll().catch(failed);
    // Executor lookups are independent of startup and of other cards.
    if (!replay) return first;
  }
  async function recoverTaskCards(ownsConnection) {
    for (const [cardId, saved] of Object.entries(state.taskCards)) {
      if (!ownsConnection()) return;
      await recoverCard(cardId, saved, ownsConnection);
    }
  }
  async function stop() {
    channelEpoch++;
    if (closing) return closing;
    for (const stopFollowUp of followUps.values()) stopFollowUp();
    const old = channel; channel = null;
    phase = 'disabled';
    closing = Promise.allSettled([...monitors].map(finish => finish()).concat(old ? [old.disconnect()] : []));
    try { await closing; } finally { closing = null; }
  }
  async function start() {
    if (connecting) return connecting;
    if (leadership && !leadership.canStart()) throw Object.assign(new Error('当前节点没有飞书接收租约'), { status: 409 });
    if (!config.enabled) { phase = 'disabled'; return; }
    // Lease renewals also call start(). A worker or SDK reconnect must not
    // tear down the business monitors or replay pending inputs on each grant.
    if (channel?.recovering) return;
    if (phase === 'connected' && (!channel?.getConnectionStatus || channel.getConnectionStatus()?.state === 'connected')) {
      // A brief lease gap can detach a monitor without closing the SDK. Do not
      // restart exhausted edit retries or replay pending input on every heartbeat.
      const transport = channel, epoch = channelEpoch;
      const ownsConnection = () => channel === transport && channelEpoch === epoch && (!leadership || leadership.canStart());
      for (const [cardId, saved] of Object.entries(state.taskCards)) {
        if (leaseInterrupted.has(saved)) recoverCard(cardId, saved, ownsConnection)?.catch(rememberError);
      }
      return;
    }
    connecting = (async () => {
      const before = channelEpoch;
      await inbox.ready;
      if (before !== channelEpoch || !writable()) return;
      await stop();
      if (before + 1 !== channelEpoch || !writable()) return;
      phase = 'connecting'; lastError = '';
      if (!channelFactory) throw new Error('尚未接入 IM 网关进程');
      channel = channelFactory(require('./channels/im-feishu').channelOptions(config));
      const candidate = channel, epoch = channelEpoch;
      const ownsConnection = () => channel === candidate && epoch === channelEpoch && (!leadership || leadership.canStart());
      channel.on('message', msg => { if (ownsConnection()) receive(msg).catch(rememberError); }); channel.on('cardAction', evt => { if (ownsConnection()) action(evt).catch(rememberError); });
      channel.on('error', error => { if (ownsConnection()) rememberError(error); });
      channel.on('reconnecting', () => { if (ownsConnection()) phase = 'reconnecting'; });
      channel.on('reconnected', () => {
        if (!ownsConnection()) return;
        phase = 'connected';
        if (/\[ws\]|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|WebSocket/i.test(lastError)) lastError = '';
        recoverTaskCards(ownsConnection).catch(rememberError);
      });
      try { await candidate.connect(); }
      catch (error) {
        if (candidate !== channel || epoch !== channelEpoch) return; // stop cancelled the handshake
        throw error;
      }
      if (!ownsConnection()) { await candidate.disconnect().catch(() => {}); return; }
      phase = 'connected';
      await recoverTaskCards(ownsConnection);
      if (!ownsConnection()) return;
      replayPending(); catchUp(ownsConnection).catch(error => { catchUpError = errorText(error); });
      await inbox.ready;
      contacts.refresh(false).catch(() => {});
    })().catch(async e => { rememberError(e); await stop(); phase = 'error'; throw new Error(lastError || '飞书连接失败'); }).finally(() => { connecting = null; });
    return connecting;
  }
  async function configure(input) {
    const epoch = channelEpoch;
    const next = { ...config };
    for (const key of ['enabled', 'keepAwake', 'nativeAutoAccept', 'cardCallbacksReady', 'worktree', 'allowAllUsers', 'allowAllGroups', 'pairedInGroups']) if (key in input) { if (typeof input[key] !== 'boolean') throw new Error('配置类型无效'); next[key] = input[key]; }
    for (const key of ['appId', 'domain', 'defaultProject', 'defaultMachine', 'defaultEngine', 'model']) if (key in input) { if (typeof input[key] !== 'string') throw new Error('配置类型无效'); next[key] = input[key].trim(); }
    if (input.appSecret) next.appSecret = String(input.appSecret).trim();
    for (const key of ['allowedUserIds', 'disabledUserIds', 'allowedChatIds']) if (key in input) {
      if (!Array.isArray(input[key]) || input[key].some(value => typeof value !== 'string' || !/^[a-zA-Z0-9_-]{3,100}$/.test(value))) throw new Error('飞书用户或群聊 ID 无效'); next[key] = [...new Set(input[key])];
    }
    if (!catalog().has(next.defaultEngine)) throw new Error(`请选择 ${catalog().list.map(engine => engine.label).join(' 或 ')} 作为默认引擎`);
    if (!['feishu', 'lark'].includes(next.domain)) throw new Error('请选择飞书或 Lark');
    if (next.enabled && (!/^[a-zA-Z0-9_-]{8,100}$/.test(next.appId) || !next.appSecret || next.appSecret.length > 1000)) throw new Error('请填写有效的 App ID 和 App Secret');
    if (('defaultProject' in input || 'defaultMachine' in input) && (next.defaultProject !== config.defaultProject || next.defaultMachine !== config.defaultMachine || !config.defaultProjectMachine)) {
      const machine = next.defaultMachine || panel.defaultExecutionMachine?.() || panel.machineId?.() || '';
      next.defaultProjectMachine = next.defaultProject ? machine : '';
      if (next.defaultProject) { if (panel.resolveDirectory) next.defaultProject = await panel.resolveDirectory(machine, next.defaultProject); else { next.defaultProject = fs.realpathSync(next.defaultProject); if (!fs.statSync(next.defaultProject).isDirectory()) throw new Error('默认项目必须是文件夹'); } }
    }
    if (next.model && !/^[\w.\/:\[\]-]{1,100}$/.test(next.model)) throw new Error('模型名称无效');
    if (epoch !== channelEpoch || !writable()) throw new Error('飞书连接已变化，请刷新后重试');
    if (next.appId !== config.appId || next.domain !== config.domain) { next.cardCallbacksReady = input.cardCallbacksReady || false; next.allowAllUsers = input.allowAllUsers || false; next.allowAllGroups = input.allowAllGroups || false; next.pairedInGroups = input.pairedInGroups ?? true; next.allowedChatIds = input.allowedChatIds || []; next.allowedUserIds = input.allowedUserIds || []; next.disabledUserIds = input.disabledUserIds || []; pairing = null; state = { ...emptyState(), drafts: {} }; persist(); }
    const reconnect = next.enabled !== config.enabled || next.appId !== config.appId || next.appSecret !== config.appSecret || next.domain !== config.domain;
    if (reconnect) await stop();
    if (!writable() || channelEpoch !== epoch + Number(reconnect)) throw new Error('飞书连接已变化，请刷新后重试');
    config = next; atomic(configFile, config); leadership?.changed?.(); applyRuntime();
    // Access rules are evaluated locally for every message; changing them must
    // not interrupt an existing connection or its live task cards.
    if (config.enabled && (!leadership || leadership.canStart()) && (reconnect || ['disabled', 'error'].includes(phase))) await start();
    return status();
  }
  async function labelContact({ id, label }) {
    await inbox.ready;
    const known = inbox.contacts(config.appId);
    if (typeof id !== 'string' || ![...known.users, ...known.groups].some(item => item.id === id)) throw new Error('请选择已发现的用户或群');
    inbox.setAlias(config.appId, id, label);
    return status();
  }
  async function refreshContacts() {
    const nameRefresh = await contacts.refresh(true);
    return { ...status(), nameRefresh };
  }
  function status() {
    let sdkAvailable = !!channelFactory; try { require.resolve('@larksuiteoapi/node-sdk'); sdkAvailable = true; } catch {}
    const { appSecret, ...safe } = config;
    const connection = channel?.getConnectionStatus?.();
    const actualPhase = connection?.state === 'failed' ? 'error' : ['idle', 'connecting', 'reconnecting'].includes(connection?.state) && config.enabled ? 'reconnecting' : phase;
    return { execution: { selfId: panel.machineId?.() || 'local', defaultMachine: panel.defaultExecutionMachine?.() || panel.machineId?.() || 'local', machines: panel.machines?.() || [] }, capabilities: { contactNames: true }, config: { ...safe, hasSecret: !!appSecret }, phase: actualPhase, lastError, sdkAvailable, bot: channel?.botIdentity?.name || '', connection, runtime: runtime.status(), bindings: Object.values(state.bindings).length, inbox: inbox.contacts(config.appId) };
  }
  return {
    start, stop, configure, status, receive, action, repairCard, sendReply, labelContact, refreshContacts,
    busy: () => !!(inFlight.size || locks.size || monitors.size || followUpDeliveries),
    bootstrapRuntime: applyRuntime,
    async reload() { await stop(); reloadFiles(); applyRuntime(); return status(); },
    async heartflowNotice({owner,card,messageId}) {
      if(!config.allowedUserIds.includes(owner) || config.disabledUserIds.includes(owner)) throw new Error('助理通知对象必须是已配对的机器人用户');
      if(phase!=='connected'||!channel)throw new Error('飞书机器人尚未连接');
      if(messageId){await channel.updateCard(messageId,card);return {messageId};}
      return channel.send(owner,{card});
    },
    revealSecret: () => config.appSecret,
    hasReplyTarget: token => typeof token === 'string' && replyTargets.has(token),
    messages: options => inbox.messages(config.appId, options),
    // Greets the owner after one-scan setup, so they never hunt for pairing or callback settings.
    async welcome(openId, { callbacks = true } = {}) {
      if (!/^ou_[\w-]{4,100}$/.test(openId || '')) throw new Error('用户 ID 无效');
      if (phase !== 'connected' || !channel) throw new Error('机器人尚未连接');
      const lines = ['**my-agents 已连接** ✅', '你已自动完成配对，可以直接在这里发消息使用。', '',
        '- 直接说需求即可开始，例如「帮我看看这个项目的结构」',
        `- \`/new\` 选择项目和引擎（${catalog().list.map(engine => engine.label).join(' / ')}）`,
        '- `/sessions` 查看并切换会话 · `/model` 切换模型 · `/help` 全部命令',
        '- 拉我进群后 @我，就能在群里或话题里使用'];
      if (!callbacks) lines.push('', '卡片上的按钮暂未开通：点击按钮时如果飞书弹出「尚未配置卡片回调」，选「立即配置」即可；也可以在面板「远程接入 → 飞书 / Lark」里点「启用卡片按钮」。');
      return sendMarkdown(channel, { chatId: openId }, lines.join('\n'));
    },
    // Plain notice to a user from this bot (used by the watchdog); never throws on content.
    async notify(openId, text) {
      if (!/^ou_[\w-]{4,100}$/.test(openId || '')) throw new Error('用户 ID 无效');
      if (phase !== 'connected' || !channel) throw new Error('机器人尚未连接');
      return sendMarkdown(channel, { chatId: openId }, String(text).slice(0, 4000));
    },
    newPairing() { pairing = { code: crypto.randomBytes(9).toString('base64url'), expires: now() + 10 * 60 * 1000 }; return { command: '/pair ' + pairing.code, expiresAt: pairing.expires }; },
    bootstrap() { applyRuntime(); return start(); },
  };
}
module.exports = { createFeishuGateway, contextKey, messageUUID, errorMessage };
