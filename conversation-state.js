(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.ConversationState = value;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  // Base64 adds a third to the upload. Leave room for the prompt and RPC
  // envelope within the current 30 MiB HTTP / 32 MiB transport limits.
  const imageLimits = Object.freeze({ count:20, single:5 * 1024 * 1024, total:20 * 1024 * 1024 });
  function imageBytes(data) {
    return Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
  }
  function attachmentBytes(images) {
    return images.reduce((sum,image) => sum + imageBytes(image.data),0);
  }
  // LAN HTTP and some embedded browsers expose getRandomValues but not randomUUID.
  function createChatId(crypto = globalThis.crypto) {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  }
  function visiblePromptText(input) {
    let text = String(input || '').trim();
    // Older panels may have saved only the first 80 characters of a delivery envelope.
    while (text.startsWith('[')) {
      const route = /^\[(my-agents|Claude Panel) 飞书发送上下文，本轮有效\]/.exec(text);
      const topic = /^\[my-agents 飞书(?:当前话题|当前群聊最近|话题)消息(?:，|])/.test(text);
      if (!route && !topic) break;
      const close = route ? '[/' + route[1] + ' 飞书发送上下文]' : '[/my-agents 飞书话题消息]';
      const end = text.indexOf(close);
      if (end < 0) return '';
      text = text.slice(end + close.length).trimStart();
      text = text.replace(/^\[my-agents\] 这条消息原本排在上一轮之后[^\r\n]*(?:\r?\n|$)/, '').trimStart();
    }
    return text;
  }
  // Native CLIs include attachment descriptors in user text. Historical titles
  // may end inside a descriptor because older clients clipped the raw prompt.
  function titleText(text) {
    return visiblePromptText(text).replace(/<\/?image\b[^>]*(?:>|$)/gi, ' ')
      .replace(/\[Image\s+#\d+\]/gi, ' ').replace(/\s+/g, ' ').trim();
  }
  const followUpTitle = /^(?:继续|接着|接着做|继续执行|还是不好理解|continue|go on)[。.!！]?$/i;
  // Keep absolute transcript positions, including intervening assistant turns.
  function inputIndex(messages, offset = 0) {
    const rows = [];
    messages.forEach((message, i) => {
      if (message.role !== 'user') return;
      const text = titleText(message.text);
      if (!text && !message.images?.length && !/\[Image #\d+\]/i.test(message.text || '')) return;
      rows.push({ index:offset + i, text, timestamp:message.timestamp });
    });
    return rows;
  }
  function preferredTitle(...candidates) {
    let fallback = '';
    for (const candidate of candidates) {
      let text = visiblePromptText(candidate);
      if (text.startsWith('<system-reminder>')) text = text.replace(/^(?:<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)\s*)+/, '');
      if (/^(?:# AGENTS\.md instructions for |<environment_context>|Another language model started to solve this problem and produced a summary|This session is being continued from a previous conversation that ran out of context)/.test(text)) continue;
      if (text.startsWith('你是 my-agents 的自愈修复代理。')) {
        const error = text.match(/(?:^|\n)- 报错：[ \t]*([^\r\n]+)/);
        if (!error) continue;
        text = '自愈 · ' + error[1];
      }
      // Dispatched tasks often put the execution location and authorization ahead of the action.
      text = text.replace(/^[^\s，。！？：:]{1,20}已明确授权[：:]\s*(?=\S)/, '');
      const task = /^(?:请对|在)\s*(?:(?:这台)?(?:开发机|服务器|电脑|机器)\s*[\w.-]*|[\w.-]+)\s*(?:[（(][^()（）\n]{1,120}[）)]\s*)?(?:上[，,]?\s*)?(?:做一次|按下面【白名单】执行一次)(【只读】)?([^，,。！？：:（(\n]+)/.exec(text);
      if (task) text = (task[1] ? '只读 · ' : '') + task[2];
      if (text.includes('](')) {
        let link = '';
        const caption = text.replace(/\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/gi, (_, label, url) => {
          link ||= url;
          return /^https?:\/\//i.test(label) ? '' : label;
        }).trim();
        text = caption || link;
      }
      const title = titleText(text);
      if (!title) continue;
      if (!followUpTitle.test(title)) return title;
      fallback ||= title;
    }
    return fallback;
  }
  function taskTitle(...candidates) {
    for (const candidate of candidates) {
      const title = preferredTitle(candidate);
      if (!title || followUpTitle.test(title) || /^(?:hi|hello|hey|你好|您好|在吗|ok|好的?|图片对话|未命名对话|新对话)[。.!！?？]*$/i.test(title)) continue;
      const chars = Array.from(title.slice(0, 100));
      if (chars.length <= 48) return title;
      const prefix = chars.slice(0, 47).join('');
      const sentence = prefix.match(/^(.{8,}?)[。！？；]/u);
      return sentence ? sentence[1] : prefix.trimEnd() + '…';
    }
    return '';
  }
  function firstTask(messages) {
    for (const message of messages || []) {
      if (message.role !== 'user') continue;
      const title = taskTitle(message.text);
      if (title) return title;
    }
    return '';
  }
  // On older panels renames had no timestamp. Prefer the current stage on a tie.
  function manualTitleOf(...records) {
    let chosen;
    for (const row of records) {
      if (row?.titleSource !== 'manual' || !(row.name || row.title)) continue;
      if (!chosen || (row.titleUpdatedAt || 0) > (chosen.titleUpdatedAt || 0)) chosen = row;
    }
    if (chosen) return { title:chosen.name || chosen.title, titleSource:'manual', titleUpdatedAt:chosen.titleUpdatedAt || 0 };
  }
  // Fold only explicit handoffs. Independent native conversations can share a directory, branch and title.
  function sessionGroups(rows) {
    const byId = new Map(rows.map(row => [row.key, row])), roots = new Map(), groups = new Map();
    const parents = new Set(rows.map(row => row.previousSessionId).filter(Boolean));
    for (const row of rows) {
      let key = row.key;
      const trail = new Set();
      while (!roots.has(key) && !trail.has(key)) {
        trail.add(key);
        const parent = byId.get(key)?.previousSessionId;
        if (!parent) break;
        key = parent;
      }
      const root = roots.get(key) || key;
      for (const member of trail) roots.set(member, root);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(row);
    }
    return [...groups].map(([root, stages]) => {
      if (stages.length === 1) return stages[0];
      stages.sort((a, b) => (b.last || 0) - (a.last || 0));
      const leaves = stages.filter(row => !parents.has(row.key));
      const head = leaves.find(row => row.running) || leaves[0] || stages[0];
      const named = manualTitleOf(head, ...stages);
      const origin = stages.find(row => row.key === root);
      const title = taskTitle(origin?.name) || taskTitle(...stages.map(row => row.name).reverse()) || head.name;
      return { ...head, name: named?.title || title, ...(named && { titleSource:named.titleSource, titleUpdatedAt:named.titleUpdatedAt }), running: stages.some(row => row.running), stages, pinKey: root, pinnedAt: Math.max(...stages.map(row => row.pinnedAt || 0)), favoriteAt: Math.max(...stages.map(row => row.favoriteAt || 0)) };
    });
  }
  // The raw transcript and offsets are used to verify forks and locate search hits.
  // Filter only assistant prose, leaving Markdown examples intact.
  const citationOpen = '<oai-mem-citation>', citationClose = '</oai-mem-citation>';
  function codexDisplayText(text, {live = false, mask = false} = {}) {
    if (live) {
      const at = text.lastIndexOf('<');
      if (at >= 0 && text.length-at < citationOpen.length && citationOpen.startsWith(text.slice(at))) text = text.slice(0,at);
    }
    if (!text.includes(citationOpen)) return text;
    const tokens = /^ {0,3}(`{3,}|~{3,})|`+|<oai-mem-citation>/gm;
    let fence = '', inline = '', start = 0, result = '', match;
    while ((match = tokens.exec(text))) {
      const [token, delimiter] = match;
      if (delimiter) {
        if (!fence) fence = delimiter;
        else if (delimiter.startsWith(fence)) fence = '';
        inline = '';
      } else if (!fence && token[0] === '`') {
        if (!inline || inline === token) inline = inline ? '' : token;
      } else if (!fence && !inline) {
        const close = text.indexOf(citationClose,tokens.lastIndex);
        const end = close < 0 ? text.length : close + citationClose.length;
        result += text.slice(start,match.index);
        if (mask) result += ' '.repeat(end-match.index);
        start = tokens.lastIndex = end;
      }
    }
    if (!start) return text;
    const tail = text.slice(start);
    return !mask && !tail.trim() ? result.trimEnd() : result + tail;
  }
  function codexNotice(message) {
    const value = String(message || '').trim().replace(/\x60/g, '');
    if (/^\[features\]\.[\w-]+\s+is deprecated\b/i.test(value)) return 'deprecated_config';
    if (/^Model metadata for .+ not found\.\s+Defaulting to fallback metadata\b/i.test(value)) return 'model_metadata_fallback';
    if (/^Configured service tier .+ is not advertised as supported for model .+ and will be omitted from requests\./i.test(value)) return 'service_tier_omitted';
    return '';
  }
  function connectionRetry(message) {
    return /^\s*(?:reconnecting|retrying connection)(?:[.\s…:]+\d+\s*\/\s*\d+|\b.*\bin \d+\s*(?:ms|s)\b)/i.test(message || '');
  }
  const revokedLogin = /(?:^|\n)Your access token could not be refreshed because your refresh token was revoked\b/i;
  function codexLoginHint(error, source) {
    if (!revokedLogin.test(error || '')) return error;
    if (!source) return error.startsWith('Codex 登录已失效') ? error : 'Codex 登录已失效。请在执行机器运行 codex login，或在面板重新授权本轮账号。\n\n' + error;
    return source.routed
      ? 'Codex 账号池认证失败。请到「AI 账号 → Codex」查看本轮账号的状态。'
      : 'Codex 登录已失效。' + [source.machineLabel, '原终端登录', source.email].filter(Boolean).join(' · ') + '。' +
        (source.poolEnabled ? '重新发送即可按面板账号策略续接此对话。' : '请在原执行机器运行 codex login 后重试。');
  }
  function lastCodexLoginFailure(events, messages) {
    // Only explain the most recent attempt. A later native turn supersedes it.
    const last = events.findLast(item => ['input', 'turn', 'error', 'done', 'stopped'].includes(item.event));
    if (!last || !revokedLogin.test(last.data?.error || '') || !['error', 'done'].includes(last.event)) return null;
    const at = Date.parse(last.data.timestamp);
    if (!Number.isFinite(at) || messages.some(message => Date.parse(message.timestamp) > at)) return null;
    return last.data;
  }
  function messageText(text, images) {
    if (!images?.length) return text;
    // Only strip the CLI-generated attachment prefix when its image is also rendered.
    return String(text || '').replace(/^(?:\s*<image name="?(\[Image #(\d+)\])"? path="[^"\n]+">\s*<\/image>(?:[ \t]*\1)?[ \t]*(?:\r?\n)?)+/i, prefix => {
      const ids = [...prefix.matchAll(/<image name="?\[Image #(\d+)\]/gi)];
      return ids.every(match => +match[1] > 0 && +match[1] <= images.length) ? '' : prefix;
    });
  }
  // A retry remains current until this turn makes progress or ends.
  const progressEvents = new Set(['turn','text','reasoning','tool','tool_input','tool_result','permission','permission_resolved','subtask_started','subtask_finished','done','error','stopped','end']);
  function modelProgress(event, data) {
    return event === 'status' && data.kind === 'model_progress' && Number.isSafeInteger(data.characters) && data.characters >= 0;
  }
  const progressPhases = new Map([
    ['compacting', '正在压缩对话'],
    ['compacted', '压缩完成，等待回复'],
    ['requesting', '等待模型响应'],
  ]);
  function modelPhase(data) {
    return progressPhases.get(data.phase) || (data.characters ? '正在生成' : '模型已响应');
  }
  function upstreamWait(previous, event, data) {
    if (event === 'warning' && data.kind === 'upstream_retry') {
      const code = Number(data.httpStatus || /(?:HTTP\s+|[（(])([45]\d\d)\b/i.exec(data.warning || '')?.[1]);
      return Number.isInteger(code) && code >= 400 && code < 600 ? { httpStatus: code } : {};
    }
    if (previous && (progressEvents.has(event) || modelProgress(event, data))) return null;
    return previous;
  }
  const warningPhases = { upstream_retry: '等待模型响应', storage_error: '存储异常', native_handoff: '等待原会话接续', native_attachment: '已连接原终端', native_background: '等待后台任务', native_summary: '等待原会话汇总', native_approval: '等待原窗口确认', native_delivery_pending: '投递待确认', node_reconnecting: '等待节点重连', recovery_unknown: '结果待核对', recovery: '结果待核对', waiting_children: '等待后台任务' };
  // A done frame may carry a corrected final answer, or just a status.
  // Keep partial text at the caller's own size limit. Never promote an
  // unconfirmed answer or its artifacts to a successful result.
  function turnOutcome(data = {}) {
    const state = data.delivery === 'unknown' ? 'unknown'
      : data.isError || data.error ? 'failed'
      : data.terminalInterrupted ? 'cancelled'
      : data.terminalTakeover ? 'unknown'
      : data.interrupted ? 'cancelled' : 'completed';
    const confirmed = state === 'completed' && !data.continued;
    return {
      state,
      finalText: confirmed && typeof data.finalText === 'string' && data.finalText.trim() ? data.finalText : undefined,
      artifacts: confirmed && Array.isArray(data.replyArtifacts) ? data.replyArtifacts : [],
    };
  }
  function create() { return { text: '', tools: new Map(), reasoning: new Map(), permissions: new Map(), subtasks: new Map(), phase: '正在处理', done: false, nativeAttached: false }; }
  function apply(view, event, data = {}) {
    if (!view.subtasks) view.subtasks = new Map();
    if (view.done && event !== 'input' && event !== 'subtask_finished') return view;
    if (view.retryWarning && (event === 'input' || progressEvents.has(event) || modelProgress(event, data))) {
      view.retryWarning = false;
      view.warning = '';
      view.phase = event === 'tool' || event === 'tool_input' ? '正在执行工具' : '正在处理';
    }
    if (event === 'input') { view.done = false; view.phase = '正在处理'; view.subtasks.clear(); }
    if (event === 'turn') { view.phase = '正在思考'; if (view.nativeAttached) view.warning = ''; }
    if (event === 'subtask_started') {
      const id = data.taskId || data.id;
      const blocks = data.blocksParentCompletion !== undefined ? !!data.blocksParentCompletion : data.kind !== 'daemon';
      if (id && blocks) { view.subtasks.set(id, { id, name: data.name || data.kind || 'subtask', kind: data.kind || 'background' }); view.phase = '等待后台任务'; }
    }
    if (event === 'subtask_finished') {
      const id = data.taskId || data.id;
      if (id) view.subtasks.delete(id);
      if (!view.subtasks.size && view.pendingDone) {
        const pending = view.pendingDone;
        delete view.pendingDone;
        view.phase = pending.phase;
        view.done = true;
      }
    }
    if (event === 'warning' && !codexNotice(data.warning)) {
      const reconnecting = data.kind === 'connection_retry' || connectionRetry(data.warning);
      view.retryWarning = reconnecting || data.kind === 'upstream_retry';
      view.nativeAttached ||= data.kind === 'native_attachment';
      if (data.kind === 'native_attachment' && data.nativeSession) view.nativeSession = data.nativeSession;
      view.phase = warningPhases[data.kind] || (reconnecting ? '连接重试中' : view.phase);
      view.warning = String(data.warning || warningPhases[data.kind] || (reconnecting ? view.phase : '')).slice(0, 500);
    }
    if (modelProgress(event, data) && !view.permissions.size) view.phase = modelPhase(data);
    if (event === 'permission') { view.permissions.set(data.id, data); view.phase = '等待你的授权'; }
    if (event === 'permission_resolved') { view.permissions.delete(data.id); view.phase = data.behavior === 'allow' ? '正在处理' : '授权已结束'; }
    if (event === 'text') { view.text += data.text || ''; view.phase = '正在输出'; }
    if (event === 'reasoning') { view.reasoning.set(data.id, data.text); view.phase = '正在思考'; }
    if (event === 'tool') view.tools.set(data.id, { name: data.name, state: '执行中', input: JSON.stringify(data.input || {}, null, 2) });
    if (event === 'tool_result') { const tool = view.tools.get(data.id); if (tool) { tool.state = data.isError ? '失败' : '已完成'; tool.output = typeof data.output === 'string' ? data.output : JSON.stringify(data.output); } }
    if (event === 'error') { view.text += '\n⚠ ' + data.error; view.phase = data.delivery === 'unknown' ? '结果待核对' : '失败'; view.subtasks.clear(); delete view.pendingDone; view.done = true; }
    if (event === 'done') {
      const outcome = turnOutcome(data);
      view.text = outcome.finalText ?? view.text;
      if (outcome.state === 'failed' && !view.text) view.text = data.error || '引擎报告执行失败，请检查模型与账号配置';
      const nextPhase = outcome.state === 'failed' ? '失败' : data.terminalInterrupted ? '已在原终端中断' :
        data.terminalTakeover ? '已由原终端接手' : outcome.state === 'unknown' ? '结果待核对' : data.stopped ? '已停止' : data.interrupted ? '已按补充消息继续' : '已完成';
      if (outcome.state === 'completed' && view.subtasks.size > 0) {
        view.pendingDone = { phase: nextPhase };
        view.phase = '等待后台任务';
      } else {
        view.phase = nextPhase;
        view.subtasks.clear();
        delete view.pendingDone;
        view.done = true;
      }
    }
    if (event === 'stopped') { view.phase = '已停止'; view.subtasks.clear(); delete view.pendingDone; view.done = true; }
    if (event === 'end') { view.phase = data.state === 'unknown' || view.phase === '结果待核对' ? '结果待核对' : '连接已结束'; view.subtasks.clear(); delete view.pendingDone; view.done = true; }
    return view;
  }
  const translations = {
    '正在压缩对话': ['Compacting conversation','会話を圧縮中'], '压缩完成，等待回复': ['Compacted, awaiting reply','圧縮完了、応答待ち'],
    '模型已响应': ['Model responded','モデルが応答しました'], '正在生成': ['Generating','生成中'], '已停止': ['Stopped','停止しました'],
    '等待模型响应': ['Waiting for model response','モデルの応答待ち'], '已由原终端接手': ['Continued in the original terminal','元のターミナルで続行'], '已在原终端中断': ['Interrupted in the original terminal','元のターミナルで中断'], '等待后台任务': ['Waiting for background tasks','バックグラウンドタスク待ち'], '等待原会话汇总': ['Waiting for terminal summary','元のセッションの要約待ち'], '等待原窗口确认': ['Waiting for terminal approval','元のターミナルの承認待ち'], '投递待确认': ['Delivery awaiting confirmation','送信確認待ち'], '等待节点重连': ['Waiting for node reconnection','ノードの再接続待ち'], '结果待核对': ['Outcome needs review','結果の確認が必要'], '已连接原终端': ['Original terminal connected','元のターミナルに接続済み'], '等待原会话接续': ['Waiting to continue the original session','元のセッションの再開待ち'], '连接重试中': ['Retrying connection','接続を再試行中'] };

  function webUrl(raw) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || /[\s\\<>"'`]/.test(raw)) return null;
    try {
      const url = new URL(raw);
      return !url.username && !url.password ? url : null;
    } catch { return null; }
  }
  function urlName(url) {
    const tail = url.pathname.split('/').filter(Boolean).at(-1);
    if (!tail) return url.host;
    try { return decodeURIComponent(tail); } catch { return tail; }
  }
  function isArtifact(entry) {
    const url = webUrl(entry?.url);
    if (!url || entry.sources?.length !== 1 || entry.sources[0] !== 'assistant') return false;
    const path = url.pathname;
    if (/^(?:example\.(?:com|org|net)|(?:img\.)?shields\.io)$/i.test(url.hostname) ||
        /\/(?:favicon[^/]*|badge\.svg|(?:apple-touch-icon|icon-\d+)[^/]*\.png)$/i.test(path)) return false;
    if (/\/(?:healthz?|readyz?|metrics|favicon\.ico)(?:\/|$)/i.test(path) || /\.(?:css|m?js|map|woff2?|ttf)$/i.test(path)) return false;
    const file = /\.(?:pdf|html?|md|csv|xlsx?|docx?|pptx?|zip|tar\.gz|png|jpe?g|webp|svg|gif|mp4|webm)$/i.test(path);
    const download = /\/(?:downloads?|attachments?)\/[^/]+/i.test(path);
    const apiHost = /(?:^api\.|^registry\.npmjs\.org$)/i.test(url.hostname);
    const apiPath = /^\/(?:api(?:\/|$)|v\d+\/(?:messages|models|responses|chat\/completions)\b)/i.test(path);
    const docsHost = /^(?:docs?|developers?)\./i.test(url.hostname);
    if ((apiHost || (apiPath && !docsHost)) && !file && !download) return false;
    return true;
  }
  function mergeLink(map, entry) {
    if (!isArtifact(entry)) return;
    const old = map.get(entry.url);
    if (!old) { map.set(entry.url, { ...entry, sources: [...entry.sources] }); return; }
    if (entry.name && (!old.name || entry.rank > old.rank || (entry.rank === old.rank && entry.lastSeen >= old.lastSeen))) {
      old.name = entry.name; old.rank = entry.rank;
    }
    if (entry.firstSeen && (!old.firstSeen || old.firstSeen > entry.firstSeen)) old.firstSeen = entry.firstSeen;
    old.lastSeen = Math.max(old.lastSeen, entry.lastSeen);
    for (const source of entry.sources) if (!old.sources.includes(source)) old.sources.push(source);
  }
  // Use the same Markdown targets for rendering and authorizing media on the executor.
  const markdownLinks = /`([^`\n]+)`|(!?)\[([^\]\n]*)\]\([ \t]*(<[^>\n]+>|(?:(?:file:\/\/|sandbox:)?\/|\.\/)(?!\/)(?:[^()\n"]|\([^()\n]*\))*[^()\s"]|[^)\s]+)(?:[ \t]+"[^"\n]*")?[ \t]*\)|(https?:\/\/[^\s<>"'`，。；！？、（）【】]+)/gi;
  const mediaTypes = {
    zip:'application/zip', html:'text/html; charset=utf-8', htm:'text/html; charset=utf-8',
    md:'text/plain; charset=utf-8', txt:'text/plain; charset=utf-8',
    json:'text/plain; charset=utf-8', jsonl:'text/plain; charset=utf-8', sql:'text/plain; charset=utf-8',
    jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp',
    mp4:'video/mp4', m4v:'video/mp4', mov:'video/quicktime', webm:'video/webm',
    mp3:'audio/mpeg', m4a:'audio/mp4', wav:'audio/wav', ogg:'audio/ogg',
  };
  function mediaType(file) {
    const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1].toLowerCase();
    return Object.hasOwn(mediaTypes, ext) ? mediaTypes[ext] : '';
  }
  function absoluteMedia(file) {
    return file.startsWith('/') && /^(image|audio|video)\//.test(mediaType(file));
  }
  function mediaPath(target) {
    const file = replyFilePath(target);
    return absoluteMedia(file) ? file : '';
  }
  // The executor resolves documents and relative paths against the original turn's directory.
  function replyFilePath(target) {
    if (typeof target !== 'string') return '';
    // Strip Markdown padding before decoding so encoded filename whitespace is preserved.
    target = target.trim().replace(/^(?:file:\/\/|sandbox:)(?=\/)/i, '');
    let file;
    try { file = decodeURIComponent(target); } catch { return ''; }
    if (!mediaType(file) || file.length > 4096 || /[\x00-\x1f\x7f\\]|\/\//.test(file)) return '';
    if (!absoluteMedia(file) && /[:?#]/.test(file)) return '';
    if (file.startsWith('/') !== target.startsWith('/') || /^\/(?:assets|docs|api|themes|vendor)\//.test(file)) return '';
    if (file.replace(/^\.?\//,'').split('/').some(part => !part || part.startsWith('.'))) return '';
    return file;
  }
  function scanReply(value, at, map) {
    if (typeof value !== 'string' || !/https?:\/\//i.test(value)) return;
    const urls = /https?:\/\/[^\s<>\x00-\x1f"'\x60\\，。；！？、（）【】]+/gi;
    let match;
    while ((match = urls.exec(value))) {
      let raw = match[0], depth = 0;
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] === '(') depth++;
        if (raw[i] === ')' && --depth < 0) { raw = raw.slice(0, i); urls.lastIndex = match.index + i; break; }
      }
      raw = raw.replace(/[.,;:!?}]+$/, '');
      if (raw.endsWith(']') && !raw.includes('[')) raw = raw.slice(0, -1);
      const url = webUrl(raw);
      if (!url) continue;
      const label = value.slice(Math.max(0, match.index - 250), match.index).match(/\[([^\[\]\n]{1,230})\]\(<?$/)?.[1];
      const caption = value.slice(Math.max(0, match.index - 100), match.index).match(/(?:^|\n)\s*(?:[-*] )?([^\s:{}"'<>][^\n:{}"'<>]{0,60}?)\s*[：:]\s*$/)?.[1];
      const descriptive = label && !/^https?:\/\//i.test(label) ? label : caption;
      const name = (descriptive || urlName(url)).replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, 230);
      const time = typeof at === 'number' ? at : Date.parse(at) || 0;
      mergeLink(map, { url: url.href, name, rank: descriptive === label && label ? 3 : caption ? 1 : 0, firstSeen: time, lastSeen: time, sources: ['assistant'] });
    }
  }
  const scope = 'main-replies-v1';
  function replyLinks(text, at) {
    const items = new Map();
    scanReply(text, at, items);
    return [...items.values()];
  }
  function deliveryMetadata(text) {
    const items = replyLinks(text, Date.now());
    return items.length ? { replyArtifacts: items } : {};
  }
  function isReplyArchive(value, id) {
    return value?.scope === scope && value.sessionId === id && Array.isArray(value.items);
  }
  // Leaves are conversation IDs. The empty leaf holds the original page and its URL.
  function splitLeaves(tree) {
    return typeof tree === 'string' ? [tree] : [...splitLeaves(tree.first), ...splitLeaves(tree.second)];
  }

  // Panels may see either generation of the catalog during a rolling update.
  function sessionFolderCatalog({ revision = -1, folders = [], marks = {}, locations = {}, defaultFolderId } = {}) {
    const name = '收藏';
    const existing = folders.find(f => f.id === defaultFolderId && f.name === name) || folders.find(f => f.name === name);
    let id = existing?.id || 'favorites';
    if (!existing) while (folders.some(f => f.id === id)) id += '-default';
    const first = { ...existing, id, name, translations:{en:'Favorites',ja:'お気に入り'} };
    const assigned = { ...locations };
    for (const key of Object.keys(marks)) if (!Object.hasOwn(assigned,key)) assigned[key] = id;
    return { revision, defaultFolderId:id, folders:[first,...folders.filter(f => f.id !== id)], locations:assigned, marks };
  }

  function replaceSplitLeaf(tree, id, replacement) {
    if (typeof tree === 'string') return tree === id ? replacement : tree;
    tree.first = replaceSplitLeaf(tree.first, id, replacement);
    tree.second = replaceSplitLeaf(tree.second, id, replacement);
    if (tree.first === null) return tree.second;
    if (tree.second === null) return tree.first;
    return tree;
  }

  function readSplitLayout(raw) {
    try {
      const tree = JSON.parse(raw), seen = new Set();
      function valid(node, depth) {
        if (typeof node === 'string') {
          if (node.length > 512 || seen.has(node)) return false;
          seen.add(node);
          return seen.size <= 4;
        }
        return depth < 3 && node && ['x', 'y'].includes(node.axis) &&
          Number.isFinite(node.ratio) && node.ratio > 0 && node.ratio < 1 &&
          valid(node.first, depth + 1) && valid(node.second, depth + 1);
      }
      if (valid(tree, 0) && seen.has('')) return tree;
    } catch {}
    return '';
  }

  function isReplayReminder(ctx) {
    return ctx.kind === 'sr' || ctx.kind === 'skills' || ctx.kind === 'skill';
  }

  // Native prompts use both XML-style tags and names such as <permissions instructions>.
  // Attribute values belong to the original text, not the block's display name.
  function replayBlockName(text) {
    if (typeof text !== 'string') return '';
    const tag = /^\s*<([a-z][\w:.-]*)(?:[ \t]+([^<>\r\n]*?))?[ \t]*\/?>/i.exec(text);
    if (tag) {
      const extra = tag[2]?.trim();
      const name = extra && /^[\w.:-]+(?:[ \t]+[\w.:-]+)*$/.test(extra) ? tag[1] + ' ' + extra : tag[1];
      return '<' + name + '>';
    }
    return /^\s*#{1,6}[ \t]+([^\r\n]+)/.exec(text)?.[1].trim().replace(/\s+#+$/, '') || '';
  }

  // Older nodes return CLI skill injections inside generic transcript contexts.
  // Use the same envelope rules when reading a native record and when displaying those replays.
  function replayContextParts(engine, ctx) {
    const text = ctx.text;
    if (ctx.source !== 'transcript' || !text) return [ctx];
    if (ctx.kind === 'context') {
      const skill = engine === 'claude' ? /^Base directory for this skill:[ \t]+\S/.test(text)
        : engine === 'codex' && /^<skill>\s*<name>[^<]+<\/name>\s*<path>[^<]+<\/path>[\s\S]*<\/skill>$/.test(text.trim());
      return [skill ? { ...ctx, kind: 'skill' } : ctx];
    }
    if (engine !== 'codex' || !['developer', 'system'].includes(ctx.kind) ||
        !text.includes('<skills_instructions>') || !text.includes('</skills_instructions>')) return [ctx];

    const parts = [];
    let fence = '', start = -1, last = 0;
    for (const match of text.matchAll(/[^\r\n]+/g)) {
      const line = match[0], token = line.trim();
      const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (mark?.startsWith(fence) && token === mark) fence = '';
        continue;
      }
      if (mark) { fence = mark; continue; }
      if (start < 0) {
        if (token === '<skills_instructions>') { start = match.index; continue; }
        if (!/^<skills_instructions>.*<\/skills_instructions>$/.test(token)) continue;
        start = match.index;
      } else if (token !== '</skills_instructions>') continue;
      const before = text.slice(last, start);
      if (before.trim()) parts.push({ ...ctx, text: before.replace(/(?:\r\n|[\r\n])$/, '') });
      last = match.index + line.length;
      parts.push({ ...ctx, kind: 'skills', text: text.slice(start, last) });
      start = -1;
    }
    if (!parts.length) return [ctx];
    const rest = text.slice(last).replace(/^(?:\r\n|[\r\n])/, '');
    if (rest.trim()) parts.push({ ...ctx, text: rest });
    return parts;
  }

  function replayRounds(replay) {
    const tools = new Map();
    let number = 0;
    const contextsOf = turn => (turn.contexts || []).flatMap(ctx => replayContextParts(replay.engine, ctx));
    function instructionRole(turn) {
      if (replay.engine !== 'codex' || turn.role !== 'context') return '';
      if (turn.messageRole) return turn.messageRole;
      // Older nodes preserve the message boundary but only label the individual sections.
      return turn.contexts?.find(ctx => ctx.source === 'transcript' && ['developer', 'system'].includes(ctx.kind))?.kind;
    }
    const rounds = new Map();
    let srCount = 0;
    function addRow(key, row) {
      if (!rounds.has(key)) rounds.set(key, { key, rows: [], reminders: [] });
      const round = rounds.get(key);
      round.rows.push(row);
      const contexts = row.contexts.filter(isReplayReminder);
      if (contexts.length) round.reminders.push({ ...row, contexts });
      srCount += contexts.length;
    }
    for (const turn of replay.turns || []) {
      if (turn.role === 'user') number++;
      for (const tool of turn.tools || []) if (tool.id) tools.set(tool.id, tool);
      addRow(number, { turn, contexts: contextsOf(turn), instructionRole: instructionRole(turn) });
    }
    for (const capture of replay.captures || []) if (capture.contexts?.length) addRow(null, { capture, contexts: contextsOf(capture) });
    return { rounds, tools, count: number, srCount };
  }

  // Capture IDs are assigned by each proxy. A transcript may live on another
  // computer, and a subscription bridge may use a second request protocol.
  async function linkReplayCaptures(replay, inventory, read) {
    const owner = replay.machineId, records = new Map(), responses = new Map(), calls = new Map();
    const key = (machine, id) => JSON.stringify([machine, String(id)]);
    const located = new Set();
    const remember = (capture, matched = false) => {
      if (!capture || capture.id == null) return;
      const machine = capture.machineId || owner;
      const k = key(machine, capture.id);
      if (!records.has(k)) records.set(k, { ...capture, machineId: machine });
      if (matched) located.add(k);
    };
    for (const c of replay.captures || []) remember(c);
    for (const turn of replay.turns || []) {
      if (turn.msgId && !responses.has(turn.msgId)) responses.set(turn.msgId, turn);
      for (const tool of turn.tools || []) if (tool.id) calls.set(tool.id, turn);
      remember(turn.round, true);
      for (const c of turn.rounds || []) remember(c, true);
      for (const c of turn.relatedCaptures || []) remember(c, true);
    }
    const incomplete = [];
    const reports = await Promise.all(inventory.machines.map(async machine => {
      if (!machine.online) { incomplete.push(machine.label); return; }
      if (!machine.operations.includes('requests')) return;
      try {
        const report = await read(machine.id, replay.id);
        if (report.indexing || report.indexError || report.linking) incomplete.push(machine.label);
        return { machine, items: report.items || [] };
      } catch { incomplete.push(machine.label); }
    }));
    for (const report of reports) {
      if (!report) continue;
      const { machine, items } = report;
      for (const item of items) {
        // Older peers ignore the session filter. Enforce it also on the reader.
        if (item.sessionId !== replay.id || item.key == null) continue;
        const k = key(machine.id, item.key);
        const existing = records.get(k);
        const capture = { ...existing, id: existing?.id ?? item.key, machineId: machine.id, machineLabel: machine.label,
          model: item.responseModel || existing?.model || item.model, ts: item.ts || existing?.ts,
          durationMs: existing?.durationMs ?? item.durationMs, status: item.status, purpose: item.purpose };
        records.set(k, capture);
        if (located.has(k)) continue;
        const turn = responses.get(item.respMsgId) || (item.toolCallIds || []).map(id => calls.get(id)).find(Boolean);
        if (turn) {
          (turn.relatedCaptures ||= []).push(capture);
          located.add(k);
        }
      }
    }
    replay.captures = [...records.values()].sort((a,b) => String(a.ts || '').localeCompare(String(b.ts || '')));
    replay.captured = !!replay.captures.length || replay.captured;
    replay.captureLookup = { incomplete };
    return replay;
  }

  // Earlier panels expose the native launch receipt as tool output. A chat bubble's
  // timestamp can cover several tools, so only the structured transcript supplies times.
  function monitorReceipt(tool) {
    if (tool?.state !== 'done' || !['Monitor', 'TaskStop'].includes(tool.name)) return null;
    const output = Array.isArray(tool.output) ? tool.output.find(block => block?.type === 'text')?.text : tool.output;
    let result = output;
    if (typeof output === 'string' && output.startsWith('{')) {
      try { result = JSON.parse(output); } catch { return null; }
    }
    if (tool.name === 'TaskStop') {
      const id = result?.task_id;
      return typeof id === 'string' && id === tool.input?.task_id && /^[\w-]{1,128}$/.test(id) ? { id, state:'stopped' } : null;
    }
    const id = tool.task?.id || (typeof result === 'string' ? result.match(/^Monitor started \(task ([\w-]{1,128})[,)]/)?.[1] : result?.taskId);
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return null;
    const expiry = tool.task?.expiresAt;
    return { id, state:expiry ? 'started' : 'recorded', ...(expiry && {expiresAt:expiry}), description: String(tool.input?.description || '').slice(0,300) };
  }

  function chatMonitors(previous, page) {
    const rows = new Map((previous || []).map(row => [row.id, row]));
    for (const m of page.messages || []) {
      if (m.role !== 'assistant') continue;
      for (const tool of m.tools || []) {
        const receipt = monitorReceipt(tool);
        if (!receipt) continue;
        const existing = rows.get(receipt.id);
        if (receipt.state === 'stopped') {
          if (existing) rows.set(receipt.id, { ...existing, state:'stopped' });
        } else if (!existing) rows.set(receipt.id, { ...receipt, observedAt:Date.parse(m.timestamp) || 0, order:rows.size });
      }
    }
    for (const row of page.monitors || []) {
      const existing = rows.get(row.id);
      // A launch-time replay snapshot can arrive after a newer stop receipt.
      if (existing && (existing.updatedAt > row.updatedAt || (existing.state === 'stopped' && row.state === 'started'))) continue;
      rows.set(row.id, row);
    }
    return [...rows.values()].sort((a,b) => (b.createdAt || b.observedAt || 0) - (a.createdAt || a.observedAt || 0) || (b.order || 0) - (a.order || 0));
  }

  // One index per transcript or live job. Keep state on the launching tool so
  // pagination, new user messages and late results never change the owning reply.
  const replyTasks = (() => {
    const clean = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';
    // Only literal action words are safe to show outside the command details.
    // Never use arbitrary arguments, paths, variable values or stdout as a title.
    const actions = new Map([
      ['git', /^(?:diff --check|diff|status|log|show|fetch|pull|push|commit|add|clone|branch|checkout|switch|merge|rebase|rev-parse|worktree)(?= |$)/],
      ['gh', /^(?:run (?:watch|list|view)|pr (?:list|view|checks|create)|run|pr|issue|release)(?= |$)/],
      ['node', /^(?:--test|--check)(?= |$)/],
      ['python', /^-m (?:pytest|unittest|pip|venv|http\.server)(?= |$)/],
      ['npm', /^(?:run (?:test:package|test|build|lint|dev|start|typecheck)|run|test|build|install|ci|publish|start|dev|lint)(?= |$)/],
      ['go', /^(?:build|test|run|vet|mod)(?= |$)/],
      ['cargo', /^(?:build|test|run|check|clippy)(?= |$)/],
      ['docker', /^(?:build|run|compose|logs|ps|pull|push|exec)(?= |$)/],
    ]);
    function commandTitle(source) {
      if (typeof source !== 'string') return '';
      // A setup block may be longer than the saved excerpt. Mask quoted text
      // before looking for separators, including an unfinished final quote.
      const head = source.slice(0,4096).replace(/\\\r?\n/g,' ')
        .replace(/'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]|#[^\n]*/g,part=>part.startsWith('#')?'':'?');
      for (const line of head.split(/\r?\n|&&|[;|]/)) {
        const words = line.trim().split(/\s+/);
        let i = 0;
        while (/^(?:[A-Za-z_]\w*=|(?:env|do|then|exec|command|time|nohup|sudo)$)/.test(words[i])) i++;
        const name = words[i]?.split('/').pop();
        if (!name || /^(?:export|unset|set|cd|for|done|if|fi|while|local|declare)$/.test(name)) continue;
        if (!/^[A-Za-z][\w.+-]{0,31}$/.test(name)) return '';
        i++;
        if (name === 'git' && words[i] === '-C') i += 2;
        const family = /^python3(?:\.\d+)?$/.test(name) ? 'python' : /^(?:pnpm|yarn)$/.test(name) ? 'npm' : name;
        const op = actions.get(family)?.exec(words.slice(i,i+3).join(' '))?.[0];
        return op ? name+' '+op : name;
      }
      return '';
    }
    const text = content => Array.isArray(content) ? content.filter(b => b?.type === 'text').map(b => b.text).join('\n') : content;
    const parse = value => {
      if (typeof value !== 'string') return value;
      if (value.trimStart().startsWith('{')) { try { return JSON.parse(value); } catch {} }
    };
    const terminal = new Set(['completed','failed','cancelled','interrupted','timed_out']);
    function shellSession(output) {
      if (typeof output !== 'string') return;
      const header = output.slice(0,512).split(/^Output:/m,1)[0];
      return header.match(/^Process running with session ID (\d+)\s*$/m)?.[1];
    }
    function outcome(value) {
      const state = typeof value === 'object' && value ? Object.keys(value)[0] : value;
      if (['stopped','cancelled','shutdown','closed'].includes(state)) return 'cancelled';
      if (['errored','error','not_found','notFound'].includes(state)) return 'failed';
      if (terminal.has(state)) return state;
      if (['running','in_progress','inProgress','pending_init','pendingInit'].includes(state)) return 'running';
    }
    function notification(row, onMonitorReport) {
      const queued = row.type === 'attachment' && row.attachment?.type === 'queued_command' && row.attachment.commandMode === 'task-notification';
      if (!queued && !(row.type === 'user' && (row.origin?.kind === 'task-notification' || row.turnOrigin === 'task_notification'))) return;
      const body = text(queued ? row.attachment.prompt : row.message?.content);
      if (typeof body !== 'string' || !body.trimStart().startsWith('<task-notification>')) return;
      const header = body.split(/<(?:summary|event|output|result)>/,1)[0];
      const id = header.match(/<task-id>([\w-]+)<\/task-id>/)?.[1];
      const state = outcome(header.match(/<status>([\w-]+)<\/status>/)?.[1]);
      if (id && state) return { id, state, detail:clean(body.match(/<summary>([\s\S]*?)<\/summary>/)?.[1],600) };
      // A native Monitor poll often has an event and no status. It updates
      // the display only. Text inside the event cannot signal completion.
      if (id && onMonitorReport) {
        const detail = clean(body.match(/<event>([\s\S]*?)<\/event>/)?.[1],600);
        if (detail) onMonitorReport(id,detail);
      }
    }
    function create(changed = () => {}) {
      const ids = new Map(), calls = new Map(), shells = new Map();
      const index = id => typeof id === 'string' && id.startsWith('shell:') ? shells : ids;
      const register = (id, task) => index(id).set(id,task);
      const lookup = id => index(id).get(id);
      // A tool in flight is weaker evidence than a background task status.
      const confirmed = new WeakMap();
      function update(id, status, detail, at, toolId) {
        if (id && toolId && calls.has(toolId)) {
          const task = calls.get(toolId);
          task.id = id;
          register(id,task);
        }
        const task = lookup(id), state = outcome(status);
        if (!task || !state) return;
        if (terminal.has(task.state)) {
          // A completion notice can precede the agent's final report.
          const note = clean(detail || (typeof status === 'object' && status?.[state]),600);
          if (state === task.state && !task.detail && note) { task.detail = note; changed(task); }
          return;
        }
        if (state === 'running') confirmed.set(task, id);
        if (task.state !== state) delete task.detail;
        task.state = state;
        if (at) task.updatedAt = at;
        const note = clean(detail || (typeof status === 'object' && status?.[Object.keys(status)[0]]),600);
        if (note) task.detail = note;
        changed(task);
      }
      function track(tool, at, receipt) {
        const input = tool.input || {}, name = typeof tool.name === 'string' ? tool.name.split('.').pop() : '';
        const spawn = ['spawn_agent','spawnAgent','spawnAgentTool'].includes(name);
        const resumed = name === 'SendMessage' && (receipt?.resumedAgentId || parse(text(tool.output))?.resumedAgentId);
        const agent = spawn || name === 'Task' || name === 'Agent' || resumed;
        const monitor = name === 'Monitor';
        const background = receipt?.backgroundTaskId || input.run_in_background === true;
        if (!agent && !monitor && !background && !tool.task) return;
        const task = tool.task ||= { key:tool.id, kind:agent ? 'agent' : monitor ? 'monitor' : 'background', startedAt:at };
        if (tool.id) calls.set(tool.id,task);
        if (spawn && input.task_name) {
          const path = clean(input.task_name,128);
          if (path) ids.set(path.startsWith('/') ? path : '/root/' + path,task);
        }
        if (!task.activityKey || !task.name) task.name = clean(input.description || input.task_name || input.name || input.subject || input.prompt || input.message || input.content || input.command || input.cmd || input.subagent_type || tool.name);
        if (task.kind === 'background' && !task.commandTitle) {
          const title = commandTitle(input.command || input.cmd);
          if (title) task.commandTitle = title;
        }
        const data = receipt || parse(text(tool.output));
        if (monitor && Number.isSafeInteger(data?.timeoutMs) && data.timeoutMs > 0) {
          const start = typeof at === 'number' ? at : Date.parse(at);
          if (Number.isFinite(start) && start + data.timeoutMs <= 8.64e15) task.expiresAt = start + data.timeoutMs;
        }
        if (data?.resolvedModel) task.model = clean(data.resolvedModel,120);
        if (Number.isSafeInteger(data?.totalToolUseCount)) task.toolCount = data.totalToolUseCount;
        const id = clean(data?.agentId || data?.resumedAgentId || data?.backgroundTaskId || data?.taskId || data?.agent_id || data?.task_name || data?.receiver_thread_ids?.[0] || data?.receiverThreadIds?.[0] || (monitor && monitorReceipt(tool)?.id) || task.id,128);
        if (id) {
          task.id = id; register(id, task);
          if (data?.task_name) ids.set(data.task_name, task);
          if (spawn && input.task_name) ids.set(input.task_name,task);
        }
        if (terminal.has(task.state)) return;
        if (at) task.updatedAt = at;
        if (tool.state === 'error') task.state = 'failed';
        else if (data?.status && terminal.has(outcome(data.status))) task.state = outcome(data.status);
        else if (tool.state === 'running') task.state = 'running';
        else if (tool.state === 'interrupted') task.state = 'unknown';
        else if (spawn || background || monitor || data?.isAsync || resumed) {
          task.state = !id ? 'receipt' : !monitor && confirmed.get(task) === id ? 'running' : 'started';
        }
        else task.state = 'completed';
        changed(task);
      }
      function claude(row) {
        if (row.isSidechain || row.parent_tool_use_id) return;
        const event = notification(row,(id,detail) => {
          const task = lookup(id);
          if (task?.kind !== 'monitor' || terminal.has(task.state)) return;
          task.detail = detail;
          if (row.timestamp) task.updatedAt = row.timestamp;
          changed(task);
        });
        if (event) update(event.id, event.state, event.detail, row.timestamp);
        if (row.type === 'system' && ['task_started','task_notification','task_progress'].includes(row.subtype)) {
          update(row.task_id, row.subtype === 'task_notification' ? row.status : 'running', row.summary || row.description, row.timestamp, row.tool_use_id);
        }
      }
      function codex(content, at) {
        for (const block of Array.isArray(content) ? content : []) {
          if (typeof block?.text !== 'string') continue;
          const match = block.text.match(/^\s*<subagent_notification>\s*([\s\S]+?)\s*<\/subagent_notification>\s*$/);
          const event = match && parse(match[1]);
          if (event) update(event.agent_id || event.agent_path || event.task_name, event.status, event.message, at);
        }
      }
      function result(tool, at, receipt) {
        const name = typeof tool.name === 'string' ? tool.name.split('.').pop() : '';
        // Codex records a yielded shell session in the tool envelope. Never
        // interpret command stdout (which follows Output:) as process status.
        if (['exec_command','write_stdin'].includes(name) && typeof tool.output === 'string') {
          const session = shellSession(tool.output);
          if (name === 'exec_command' && session) {
            track(tool,at,{backgroundTaskId:'shell:'+session});
          } else if (name === 'write_stdin' && Number.isSafeInteger(tool.input?.session_id)) {
            const header = tool.output.slice(0,512).split(/^Output:/m,1)[0];
            const code = header.match(/^Process exited with code (-?\d+)\s*$/m)?.[1];
            if (code) update('shell:'+tool.input.session_id,code === '0' ? 'completed' : 'failed',tool.output.split(/^Output:\s*/m,2)[1],at);
          }
          return;
        }
        if (name === 'TaskStop' && tool.state === 'done') {
          const id = (receipt || parse(text(tool.output)))?.task_id;
          if (id && id === tool.input?.task_id) update(id,'cancelled','',at);
        }
        track(tool,at,receipt);
        if (['spawn_agent','spawnAgent','spawnAgentTool','wait_agent','wait','waitAgent','close_agent','closeAgent','list_agents','listAgents'].includes(name)) {
          const data = parse(text(tool.output));
          const states = data?.agents_states || data?.agentsStates || data?.status;
          if (states && typeof states === 'object') for (const [id, info] of Object.entries(states)) {
            update(id,info?.status || info,info?.message,at);
          }
          if (Array.isArray(data?.agents)) for (const agent of data.agents) {
            if (agent?.agent_name) update(agent.agent_name,agent.agent_status,agent.message,at);
          }
        }
      }
      return { track, result, claude, codex, update, lookup, register, resetShells:()=>shells.clear() };
    }
    function stream(run, repaint) {
      const byId = new Map(), owners = new Map(), activities = new WeakMap();
      // CLI tool events use thread ids, while rollout activity also carries a
      // path. Join only a matching launch in the same reply, in either order.
      function attach(owner, target, value) {
        if (!terminal.has(target.state) || target.state === value.state) {
          const {key,id,...fields} = value;
          if (target.state !== value.state) delete target.detail;
          Object.assign(target,fields);
          target.activityKey = key;
        }
        if (target !== value && owner.answer.subtasks?.includes(value)) {
          owner.answer.subtasks = owner.answer.subtasks.filter(task=>task!==value);
          const entry = activities.get(value);
          if (entry?.owner === owner) entry.task = target;
        }
      }
      const tasks = create(task => {
        const owner = owners.get(task.key);
        if (!owner) return;
        if (task.id && owner.answer.subtasks?.length) {
          const prior = owner.answer.subtasks.find(t=>t.kind === 'agent' && (t.id === task.id || t.threadId === task.id));
          if (prior) attach(owner,task,prior);
        }
        repaint(owner);
      });
      function event(kind, data) {
        if (kind === 'status' && data.kind === 'codex_task') {
          const owner = run.turns.get(data.messageId), value = data.task;
          if (!owner || !value?.key || !outcome(value.state)) return;
          const key = JSON.stringify([data.messageId,value.key]);
          let entry = byId.get(key);
          if (!entry) {
            const launch = value.kind === 'agent' && (tasks.lookup(value.threadId) || tasks.lookup(value.id));
            if (launch && owners.get(launch.key) === owner) {
              attach(owner,launch,value);
              entry = {owner,task:launch};
            } else {
              entry = {owner,task:{...value}};
              (owner.answer.subtasks ||= []).push(entry.task);
            }
            byId.set(key,entry);
            if (value.kind === 'agent') activities.set(entry.task,entry);
          } else attach(owner,entry.task,value);
          repaint(owner);
          return;
        }
        if (kind === 'stopped' || kind === 'error' || kind === 'end') {
          for (const {task,owner} of byId.values()) if (task.state === 'running') {
            task.state = 'unknown'; repaint(owner);
          }
        }
        if (kind === 'status' && data.kind === 'background_task') {
          // A foreground shell may be moved into the background after launch.
          if (data.toolId && !owners.has(data.toolId) && data.state === 'running') {
            const owner = run.turns.get(data.messageId || run.activeId);
            const item = owner?.answer.tools?.find(t=>t.id === data.toolId);
            if (item) {
              owners.set(item.id,owner);
              tasks.track(item,data.timestamp,{backgroundTaskId:data.id});
            }
          }
          tasks.update(data.id, data.state, data.detail, data.timestamp, data.toolId);
          return;
        }
        if (kind !== 'subtask_started' && kind !== 'subtask_finished') return;
        const id = data.taskId || data.id;
        if (!id) return;
        let entry = byId.get(id);
        if (!entry) {
          const owner = run.turns.get(data.messageId || run.activeId);
          if (!owner || kind !== 'subtask_started') return;
          const task = { key:id, id, name:clean(data.name) || id, kind:data.kind === 'background' ? 'background' : 'agent', startedAt:data.timestamp };
          entry = {owner,task}; byId.set(id,entry);
          (owner.answer.subtasks ||= []).push(task);
        }
        if (terminal.has(entry.task.state)) return;
        entry.task.state = kind === 'subtask_started' ? 'running' : data.isError ? 'failed' : 'completed';
        entry.task.updatedAt = data.timestamp;
        entry.task.detail = clean(data.summary || data.error,600);
        repaint(entry.owner);
      }
      function tool(owner, item, data) {
        owners.set(item.id,owner);
        if (item.state === 'running') tasks.track(item,data.timestamp);
        else tasks.result(item,data.timestamp,data.taskReceipt);
        if (!item.task) owners.delete(item.id);
      }
      return { event, tool };
    }
    // Read-only projection for old peers which only include raw tools.
    function fromTool(tool) {
      if (tool.task) return tool.task;
      if (typeof tool.name !== 'string' || (!['Agent','Task','Monitor','spawn_agent','spawnAgent','SendMessage','exec_command'].includes(tool.name.split('.').pop()) && !tool.input?.run_in_background)) return;
      const copy = { ...tool };
      create().result(copy);
      if (copy.task?.state === 'completed' && !copy.task.id) copy.task.state = 'returned';
      return copy.task;
    }
    return { create, notification, stream, fromTool, outcome, shellSession, commandTitle };
  })();

  return { codexDisplayText, turnOutcome, imageLimits, imageBytes, attachmentBytes, replyTasks, inputIndex, monitorReceipt, chatMonitors, isReplayReminder, replayBlockName, replayContextParts, replayRounds, linkReplayCaptures, sessionFolderCatalog, createChatId, splitLeaves, replaceSplitLeaf, readSplitLayout, links: { scope, markdownLinks, mediaPath, replyFilePath, absoluteMedia, mediaType, webUrl, isArtifact, isReplyArchive, mergeLink, scanReply, replyLinks, deliveryMetadata }, sessionGroups, manualTitleOf, titleText, taskTitle, firstTask, preferredTitle, visiblePromptText, messageText, codexNotice, codexLoginHint, lastCodexLoginFailure, connectionRetry, upstreamWait, modelProgress, modelPhase, isModelPhase: phase => progressPhases.has(phase), create, apply, labels: phase => translations[phase] || [phase, phase] };
});
