const budget = require('./image-budget');
const rejection = require('./rejection');
const { WIRE_LIMIT, READ_LIMIT, fitToolHistory, rejectLargeRequest } = require('./payload');
const { requestUpstream } = require('../../core/upstreams');
const crypto = require('crypto');
const { resolveEffort, applyEffort } = require('../../core/reasoning-effort');
const { reasoningEffort, TRACE_HEADER } = require('../../core/proxy-observation');
const { streamProgress } = require('./stream-progress');
const { retryableStatus } = require('../../core/route-policy');

// Pass-through capture for Codex. Codex keeps its own credentials (ChatGPT
// subscription OAuth or OPENAI_API_KEY); the panel only relays the bytes and
// records request/response bodies. Header values are never persisted.
// Exception: Codex on a remote node has no login of its own. It sends the panel's
// relay token instead, which is swapped here for this machine's Codex credentials,
// so only this machine ever refreshes the (rotating) ChatGPT login.
const ROUTES = [
  { prefix: '/backend-api/codex/', origin: 'https://chatgpt.com', strip: '', mode: 'chatgpt' },
  { prefix: '/codex-openai/v1/', origin: 'https://api.openai.com', strip: '/codex-openai', mode: 'api-key' },
];
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length', 'accept-encoding']);

function hasUserInput(input) {
  const hasText = value => typeof value === 'string' && /\S/.test(value);
  if (hasText(input)) return true;
  return Array.isArray(input) && input.some(item => {
    if (item?.role !== 'user') return false;
    if (hasText(item.content)) return true;
    return Array.isArray(item.content) && item.content.some(part =>
      (part?.type === 'input_text' && hasText(part.text)) ||
      (part?.type === 'input_image' && typeof part.image_url === 'string' && part.image_url.startsWith('data:image/')));
  });
}

function routeFor(url) { return ROUTES.find(r => String(url || '').startsWith(r.prefix)) || null; }
function isCodexPath(url) { return !!routeFor(url); }

// Config overrides that point a Codex run at this proxy without touching ~/.codex/config.toml.
function codexProviderConfig(proxyPort, { apiKey = false } = {}) {
  const base = apiKey ? `http://127.0.0.1:${proxyPort}/codex-openai/v1` : `http://127.0.0.1:${proxyPort}/backend-api/codex`;
  // requires_openai_auth makes Codex attach its stored login (ChatGPT token or API key).
  return [`model_providers.panel={name="my-agents",base_url="${base}",wire_api="responses",requires_openai_auth=true}`, 'model_provider="panel"'];
}

// Same, for Codex on a remote node: `base` is the node's relay URL plus the route prefix,
// the relay token comes from MY_AGENTS_CODEX_TOKEN and never Codex's own (absent) login.
const RELAY_TOKEN_ENV = 'MY_AGENTS_CODEX_TOKEN';
function codexRelayConfig(base, { accountId = '', provider = 'panel', defaultModel = '', inheritEffort = false } = {}) {
  // Codex reserves the built-in provider name. Its supported base URL setting
  // and exec's CODEX_API_KEY keep the original thread resumable.
  if (provider === 'openai') {
    if (inheritEffort) base += '/_effort/auto';
    const scopedBase = defaultModel ? base + '/_default/' + encodeURIComponent(defaultModel) : base;
    const endpoint = accountId ? scopedBase + '/_account/' + encodeURIComponent(accountId) : scopedBase;
    return ['openai_base_url=' + JSON.stringify(endpoint), 'model_provider="openai"'];
  }
  const headers = [];
  if (inheritEffort) headers.push('"x-my-agents-effort"="auto"');
  if (accountId) headers.push('"x-my-agents-codex-account"=' + JSON.stringify(accountId));
  if (defaultModel) headers.push('"x-my-agents-default-model"=' + JSON.stringify(defaultModel));
  return [`model_providers.${/^[A-Za-z0-9_-]+$/.test(provider) ? provider : JSON.stringify(provider)}={name="my-agents",base_url="${base}",wire_api="responses",env_key="${RELAY_TOKEN_ENV}",requires_openai_auth=false${headers.length ? ',http_headers={' + headers.join(',') + '}' : ''}}`, `model_provider=${JSON.stringify(provider)}`];
}

// The built-in provider first negotiates WebSocket. HTTP 426 selects its SSE transport
// immediately, before the proxy forwards or records a model request.
function codexHttpUpgrade(req, socket) {
  const status = isCodexPath(req.url) ? '426 Upgrade Required' : '404 Not Found';
  socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}

// Headers that replace the relay token, from this machine's ~/.codex/auth.json.
function codexCredentials(auth, mode) {
  if (mode === 'api-key') return auth?.OPENAI_API_KEY ? { authorization: `Bearer ${auth.OPENAI_API_KEY}` } : null;
  const tokens = auth?.tokens;
  if (!tokens?.access_token) return null;
  // A login file can outlive its access token. Do not advertise known-expired
  // JWTs as usable pool entries; opaque tokens are validated by the provider.
  try { const claims = JSON.parse(Buffer.from(tokens.access_token.split('.')[1], 'base64url').toString()); if (typeof claims.exp === 'number' && claims.exp * 1000 <= Date.now()) return null; } catch {}
  return { authorization: `Bearer ${tokens.access_token}`, ...(tokens.account_id ? { 'chatgpt-account-id': tokens.account_id } : {}) };
}
const sameSecret = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function textOf(content) {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : []).map(b => typeof b === 'string' ? b : b?.text || (b?.type === 'input_image' ? '[image]' : '')).filter(Boolean).join('\n');
}
function summarizeItem(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.type === 'message' || (!item.type && item.role)) return { role: item.role, parts: [{ kind: 'text', text: textOf(item.content) }] };
  if (item.type === 'function_call' || item.type === 'custom_tool_call') return { role: 'assistant', parts: [{ kind: 'tool_use', name: item.namespace && item.namespace !== 'functions' ? `${item.namespace}.${item.name}` : item.name, input: item.type === 'custom_tool_call' ? String(item.input || '') : String(item.arguments || '') }] };
  if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') return { role: 'user', parts: [{ kind: 'tool_result', text: textOf(item.output) }] };
  if (item.type === 'additional_tools') return null;
  if (item.type === 'reasoning') return { role: 'assistant', parts: [{ kind: 'text', text: '[reasoning]' }] };
  return { role: item.role || 'system', parts: [{ kind: 'text', text: `[${item.type}]` }] };
}
function flattenTools(list) {
  const out = [];
  for (const tool of Array.isArray(list) ? list : []) {
    if (tool?.type === 'namespace' && Array.isArray(tool.tools)) out.push(...flattenTools(tool.tools).map(t => tool.name && tool.name !== 'functions' ? { ...t, name: `${tool.name}.${t.name}` } : t));
    else if (tool) out.push({ name: tool.name || tool.type, description: tool.description || '', input_schema: tool.parameters || tool.format || {} });
  }
  return out;
}
// Normalize OpenAI usage to the Anthropic-shaped fields the Inspector aggregates.
function normalizeUsage(usage) {
  if (!usage) return null;
  const cached = usage.input_tokens_details?.cached_tokens || 0;
  return { input_tokens: Math.max(0, (usage.input_tokens || 0) - cached), output_tokens: usage.output_tokens || 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, reasoning_tokens: usage.output_tokens_details?.reasoning_tokens || 0 };
}
function extractResponses(reqText, resText, isStream) {
  // ChatGPT 订阅后端的流式响应不一定带 text/event-stream，按正文判断
  if (!isStream && /^\s*(event|data):/.test(resText.slice(0, 200))) isStream = true;
  const rec = { engine: 'codex', model: '', system: '', tools: [], messagesCount: 0, lastUser: '', messages: [], outText: '', thinking: '', usage: null, respMsgId: '' };
  try {
    const b = JSON.parse(reqText);
    const input = Array.isArray(b.input) ? b.input : [];
    rec.model = b.model || '';
    rec.system = [b.instructions || '', ...input.filter(i => i?.role === 'developer' || i?.role === 'system').map(i => textOf(i.content))].filter(Boolean).join('\n\n');
    rec.tools = flattenTools([...(b.tools || []), ...input.filter(i => i?.type === 'additional_tools').flatMap(i => i.tools || [])]);
    rec.messages = input.filter(i => !(i?.role === 'developer' || i?.role === 'system')).map(summarizeItem).filter(Boolean);
    rec.messagesCount = rec.messages.length;
    const lastUser = input.filter(i => i?.type === 'message' && i.role === 'user').pop();
    if (lastUser) rec.lastUser = textOf(lastUser.content);
  } catch {}
  try {
    let response = null;
    const calls = new Set();
    function rememberCall(item) {
      if (!item || !(item.type || '').endsWith('_call')) return;
      if (item.call_id) calls.add(item.call_id);
      if (item.id) calls.add(item.id);
    }
    if (isStream) {
      for (const line of resText.split('\n')) {
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.type === 'response.output_text.delta') rec.outText += ev.delta || '';
        if (ev.type === 'response.reasoning_summary_text.delta') rec.thinking += ev.delta || '';
        if (ev.type === 'response.output_item.done' && ev.item && ev.item.type !== 'message' && ev.item.type !== 'reasoning') {
          rememberCall(ev.item);
          const name = ev.item.name || ev.item.type;
          rec.outText += `${rec.outText ? '\n' : ''}[${name}]`;
        }
        if ((ev.type === 'response.completed' || ev.type === 'response.failed' || ev.type === 'response.incomplete') && ev.response) { response = ev.response; rec.finished = ev.type; }
        if (ev.type === 'response.created' && ev.response) { response = response || ev.response; rec.responseModel = ev.response.model || ''; }
      }
    } else response = JSON.parse(resText);
    if (Array.isArray(response?.output)) response.output.forEach(rememberCall);
    rec.toolCallIds = [...calls];
    if (response) {
      rec.responseModel = response.model || rec.responseModel || '';
      rec.usage = normalizeUsage(response.usage);
      rec.respMsgId = response.id || '';
      rec.model = rec.model || response.model || '';
      if (!rec.outText && Array.isArray(response.output)) rec.outText = response.output.filter(o => o.type === 'message').map(o => textOf(o.content)).join('\n');
    }
  } catch {}
  return rec;
}

// `relay`: { token, credentials(mode) → headers | null } for remote-node Codex (see above).
function createCodexProxy({ now = Date.now, bindProgress, bindCompaction, liveEffort = () => undefined, record = () => {}, reserveCapture = () => ({}), request, relay = null, observation = null } = {}) {
  const { createBoundedMap } = require('../../core/bounded-map');
  const live = createBoundedMap({ maxEntries: 500, ttlMs: 60 * 60 * 1000 });
  // The five-minute window starts on direct connection failure. Peer
  // successes do not renew it. Store IDs only, never a relay URL or token.
  const fallbackRoutes = createBoundedMap({ maxEntries: 256, ttlMs: 5 * 60 * 1000, now });
  async function handle(req, res) {
    const route = routeFor(req.url);
    if (!route || req.headers.origin) {
      res.writeHead(route ? 403 : 404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: route ? '模型代理不接受浏览器跨域请求' : 'not found' }));
    }
    const relayedEgress = req.headers['x-my-agents-egress-hop'] === '1';
    let forcedAccount = String(req.headers['x-my-agents-codex-account'] || '');
    let defaultModel = req.headers['x-my-agents-default-model'];
    const authenticated = relay?.token && sameSecret(req.headers.authorization || '', 'Bearer ' + relay.token);
    const autoPath = route.prefix + '_effort/auto/';
    const inheritEffort = req.url.startsWith(autoPath) || req.headers['x-my-agents-effort'] === 'auto';
    if (req.url.startsWith(autoPath)) {
      if (!authenticated) { res.writeHead(403); return res.end(); }
      req.url = route.prefix + req.url.slice(autoPath.length);
    }
    const defaultPath = req.url.slice(route.prefix.length).match(/^_default\/([^/?]+)\//);
    if (defaultPath) {
      if (!authenticated) { res.writeHead(403); return res.end(); }
      try { defaultModel = decodeURIComponent(defaultPath[1]); } catch { res.writeHead(400); return res.end(); }
      req.url = route.prefix + req.url.slice(route.prefix.length + defaultPath[0].length);
    }
    const accountPath = req.url.slice(route.prefix.length).match(/^_account\/([^/?]+)\//);
    if (accountPath) {
      if (!authenticated) {
        res.writeHead(403); return res.end();
      }
      try { forcedAccount = decodeURIComponent(accountPath[1]); }
      catch { res.writeHead(400); return res.end(); }
      req.url = route.prefix + req.url.slice(route.prefix.length + accountPath[0].length);
    }
    let swap = null, delegatedURL = null, selectedAccount = null;
    const failedAccounts = new Set();
    const onResolveError = error => {
      for (const name of error?.failedAccounts || []) failedAccounts.add(name);
      return null;
    };
    const pooled = authenticated && !req.headers['x-my-agents-local-account'];
    const sessionId = String(req.headers['session-id'] || req.headers['thread-id'] || '').slice(0, 100);
    const turn = req.method === 'POST' && /\/responses(\?|$)/.test(req.url);
    const managed = turn && pooled && !relayedEgress;
    // Bind before account selection can yield to a later turn. Only a linked
    // summary request can report to the Claude session doing the compaction.
    const trace = authenticated ? observation?.resolve(req.headers[TRACE_HEADER]) : null;
    let report;
    const mainTurn = managed && /^[\w.-]{1,100}$/.test(sessionId) && !req.headers['x-openai-subagent'] &&
      (!req.headers['thread-id'] || req.headers['thread-id'] === sessionId) &&
      (!req.headers['session-id'] || req.headers['session-id'] === sessionId);
    // The pool knows if a CLI startup account was superseded by follow-global.
    // An effective pin still wins over every hint and sets selectedAccount.explicit.
    const historyEligible = mainTurn && !trace && !req.headers[TRACE_HEADER];
    if (mainTurn) {
      try {
        if (trace?.purpose === 'compaction') report = bindCompaction?.(trace.sessionId);
        else if (!req.headers[TRACE_HEADER]) report = bindProgress?.(sessionId);
      } catch {}
    }
    const refusedAccounts = new Set();
    const selectAccount = async historyAccount => {
      if (pooled && relay.resolve) {
        const selected = await relay.resolve(route.mode, String(req.headers['session-id'] || req.headers['thread-id'] || ''), [], forcedAccount, {historyAccount}).catch(onResolveError);
        selectedAccount = selected;
        if (selected?.url) { delegatedURL = selected.url; swap = { authorization: `Bearer ${selected.token}`, 'x-my-agents-local-account': '1' }; }
      }
      if (!delegatedURL) swap = selectedAccount?.headers || (!pooled || !relay.resolve ? relay.credentials(route.mode) : null);
      if (!swap) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: failedAccounts.size ? 'Codex 登录刷新失败。本轮尝试的账号：' + [...failedAccounts].join('、') + '。请到「AI 账号 → Codex」重新授权。' : '共享账号池未登录或没有可用凭证，请在任一节点登录一次并同步', type: 'invalid_request_error' } }));
      }
    };
    // Only a managed main turn needs the parsed input before choosing an account.
    const deferSelection = historyEligible && relay.lastCodexAccount && relay.resolve;
    if (authenticated && !deferSelection) {
      await selectAccount();
      if (!swap || res.destroyed) return;
    }
    const info = reserveCapture();
    if (trace) info.observation = { ...trace, hop: 1 };
    Object.assign(info, { sessionId, method: req.method, routing: { mode: 'passthrough', reason: route.mode === 'chatgpt' ? 'codex_subscription' : 'codex_api_key', attempt: 1, requestedModel: '', actualModel: '' } });
    const chunks = [];
    let size = 0, upstream, cancelAttempt;
    const compact = pooled && !relayedEgress && req.method === 'POST' && /\/responses\/compact(?:\?|$)/.test(req.url);
    const canReduce = (managed || compact) && !req.headers['content-encoding'];
    const limit = canReduce ? READ_LIMIT : WIRE_LIMIT;
    const cancelled = () => res.destroyed || res.writableEnded;
    const collect = c => {
      if (size > limit) return;
      size += c.length;
      if (canReduce && size > budget.START && typeof req.iterator === 'function') {
        req.pause();
        req.off('data',collect);
        req.off('end',complete);
        chunks.push(c);
        budget.readLarge(req,info.routing,cancelled,chunks).then(payload => {
          if (!cancelled()) return dispatch(Buffer.from(JSON.stringify(payload)),payload);
        }).catch(() => {
          req.resume();
          if (!cancelled()) rejectLargeRequest(res);
        });
      } else if (size <= limit) chunks.push(c);
      else {
        chunks.length = 0;
        if (managed) rejectLargeRequest(res);
        else res.writeHead(413).end();
      }
    };
    const complete = () => {
      if (cancelled() || size > limit) return;
      const body = Buffer.concat(chunks,size);
      chunks.length = 0;
      let payload;
      try { payload = JSON.parse(body.toString()); } catch {}
      dispatch(body,payload).catch(() => { if (!cancelled()) rejectLargeRequest(res); });
    };
    const dispatch = async (body,payload) => {
      const started = Date.now();
      const encryptedHistory = historyEligible && Array.isArray(payload?.input) && payload.input.some(item =>
        item?.type === 'reasoning' && typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0);
      // The same structured gateway refusal occurs on text-only first turns.
      const gatewayEligible = encryptedHistory || (historyEligible && hasUserInput(payload?.input));
      if (deferSelection) {
        const previous = encryptedHistory ? relay.lastCodexAccount(sessionId) : undefined;
        await selectAccount(previous);
        if (cancelled() || !swap) return;
      }
      if (!mainTurn || req.headers[TRACE_HEADER]) info.routing.auxiliary = true;
      const override = managed && sessionId ? liveEffort('codex', sessionId) : undefined;
      const startup = managed && (inheritEffort || trace?.inheritEffort) ? 'auto' : undefined;
      info.routing.effort = reasoningEffort(payload);
      if (typeof payload?.model === 'string') info.routing.requestedModel = info.routing.actualModel = payload.model;
      let resizedRetry = false;
      const reduce = async target => {
        await budget.reduceFurther(payload,info.routing,cancelled);
        const reduced = Buffer.from(JSON.stringify(payload));
        const omitted = fitToolHistory(payload,reduced.length,target);
        if (omitted) info.routing.omittedToolImages = (info.routing.omittedToolImages || 0) + omitted;
        return omitted ? Buffer.from(JSON.stringify(payload)) : reduced;
      };
      if (canReduce && payload && body.length > budget.TARGET) body = await reduce(budget.TARGET);
      if (cancelled()) return;
      if (body.length > WIRE_LIMIT) return rejectLargeRequest(res);
      if (turn && sessionId) { const e = live.get(sessionId) || { inflight: 0 }; e.inflight++; e.lastAt = Date.now(); live.set(sessionId, e); res.on('close', () => { e.inflight = Math.max(0, e.inflight - 1); e.lastAt = Date.now(); }); }
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase()) && k.toLowerCase() !== TRACE_HEADER) headers[k] = v;
      delete headers['x-my-agents-effort'];
      delete headers['x-my-agents-default-model'];
      delete headers['x-my-agents-local-account'];
      delete headers['x-my-agents-codex-account'];
      delete headers['x-my-agents-egress-hop'];
      if (swap) Object.assign(headers, swap);
      headers['accept-encoding'] = 'identity';
      if (body.length) headers['content-length'] = body.length;
      const excluded = [], egressTried = []; let attemptCount = 0;
      const routeKey = () => pooled && !relayedEgress && relay.egress && selectedAccount?.accountId && !selectedAccount.url && !selectedAccount.harness
        ? JSON.stringify([route.mode, selectedAccount.accountId, selectedAccount.upstream || route.origin]) : null;
      let key = routeKey(), fallback = fallbackRoutes.get(key), egressId = '';
      const useEgress = async () => {
        if (!key || res.destroyed) return false;
        const cooled = fallback ? [...fallback.failed].filter(id => !egressTried.includes(id)) : [];
        let next = await relay.egress([...egressTried, ...cooled], fallback?.preferred);
        // A failed peer is a last resort, not a permanent ban. Never use a
        // peer twice in one request, even if it reconnects during failover.
        if (!next && cooled.length && !res.destroyed) next = await relay.egress(egressTried);
        if (!next || res.destroyed || egressTried.includes(next.id)) return false;
        egressId = next.id;
        egressTried.push(egressId); delegatedURL = next.url;
        headers.authorization = `Bearer ${next.token}`;
        delete headers['x-my-agents-local-account'];
        headers['x-my-agents-codex-account'] = selectedAccount.accountId; headers['x-my-agents-egress-hop'] = '1';
        return true;
      };
      const switchAccount = async (status, retryAfter) => {
        if (!pooled || !selectedAccount || !relay.resolve || res.headersSent || res.destroyed) return false;
        // A model or history incompatibility is not a health failure for other turns.
        if (status === 'model' || status === 'history') {
          if (selectedAccount.mode !== 'failover' || selectedAccount.explicit) return false;
          if (status === 'history') {
            if (!gatewayEligible || !selectedAccount.accountId) return false;
            refusedAccounts.add(selectedAccount.accountId);
          }
        } else relay.rejected?.(selectedAccount, status, retryAfter);
        if (selectedAccount.label || selectedAccount.accountId) failedAccounts.add(selectedAccount.label || selectedAccount.accountId.slice(-8));
        if (!excluded.includes(selectedAccount.id)) excluded.push(selectedAccount.id);
        const next = await relay.resolve(route.mode, sessionId, excluded, forcedAccount, {refusedAccounts}).catch(onResolveError);
        if (!next || excluded.includes(next.id) || res.destroyed || res.headersSent) return false;
        if (refusedAccounts.size && (next.explicit || next.mode !== 'failover' || !next.accountId || refusedAccounts.has(next.accountId))) return false;
        selectedAccount = next; delegatedURL = next.url || null;
        egressId = '';
        key = routeKey();
        fallback = fallbackRoutes.get(key);
        delete headers['chatgpt-account-id'];
        delete headers['x-my-agents-local-account'];
        delete headers['x-my-agents-codex-account'];
        delete headers['x-my-agents-egress-hop'];
        Object.assign(headers, next.url ? { authorization: `Bearer ${next.token}`, 'x-my-agents-local-account': '1' } : next.headers || relay.credentials?.(route.mode));
        return true;
      };
      const send = async () => {
      const upstreamURL = selectedAccount?.upstream;
      const tail = new URL(req.url, 'http://localhost');
      if (selectedAccount?.authMode === 'api-key') { delete headers['chatgpt-account-id']; tail.searchParams.delete('client_version'); }
      const directURL = upstreamURL ? upstreamURL.replace(/\/$/,'') + '/' + tail.pathname.slice(route.prefix.length) + tail.search : route.origin + req.url.slice(route.strip.length);
      const target = new URL(delegatedURL ? delegatedURL + req.url : directURL);
      const attemptInfo = attemptCount++ ? { ...reserveCapture(), sessionId, method: req.method, requestOrder: info.id, routing: { ...info.routing, attempt: attemptCount } } : info;
      let outgoing = body;
      const requested = info.routing.requestedModel;
      const automatic = pooled && turn && (defaultModel === '*' || (requested && defaultModel === requested));
      let preference = automatic && selectedAccount?.preferredModel;
      if (automatic && !preference) {
        try { preference = await relay.fallbackModel?.(selectedAccount?.accountId); } catch { /* no catalog */ }
      }
      if (res.destroyed) return;
      if (managed && automatic && !requested.trim() && !preference) {
        if (await switchAccount('model')) return send();
        if (!res.destroyed) return rejection.reject(res,'no_available_model');
        return;
      }
      attemptInfo.routing.actualModel = preference || requested;
      // Each retry starts with the original CLI payload, never the previous account's settings.
      const effort = managed ? resolveEffort(override, startup, selectedAccount?.preferredEffort, relay.fallbackEffort?.()) : undefined;
      if (payload && (effort !== undefined || (preference && preference !== requested))) {
        const attempt = { ...payload };
        if (preference) attempt.model = preference;
        applyEffort(attempt, 'reasoning', effort);
        outgoing = Buffer.from(JSON.stringify(attempt));
        attemptInfo.routing.effort = reasoningEffort(attempt);
      } else attemptInfo.routing.effort = reasoningEffort(payload);
      if (managed && outgoing.length > WIRE_LIMIT) return rejectLargeRequest(res);
      if (outgoing.length) headers['content-length'] = outgoing.length;
      observation?.begin({ ...attemptInfo, purpose: trace?.purpose || (turn ? 'model_request' : 'other'), upstreamId: selectedAccount?.accountId || '', upstreamName: selectedAccount?.label || '', model: attemptInfo.routing.actualModel });
      attemptInfo.routing.egress = egressId || (delegatedURL ? 'remote' : 'local');
      let saved = false, abortResponse;
      const interrupted = () => {
        if (res.destroyed) return;
        if (res.headersSent) return res.destroy();
        // A truncated rejection is not a confirmed failure. Don't invite a CLI replay either.
        res.writeHead(turn ? 422 : 502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: turn ? '模型连接中断，投递结果未知，未自动重发' : '上游响应中断' } }));
      };
      const save = (code, responseBody, stream, encoding, incomplete) => {
        if (saved) return; saved = true;
        try { record(req.url, code, Date.now() - started, outgoing, responseBody, stream, req.headers, encoding || '', selectedAccount?.accountId || (route.mode === 'chatgpt' ? 'codex-chatgpt' : 'codex-api'), selectedAccount?.label || (route.mode === 'chatgpt' ? 'Codex 订阅' : 'Codex API Key'), { ...attemptInfo, incomplete: !!incomplete }); } catch {}
      };
      const attemptRequest = requestUpstream(request, { connectTimeout: 12000, timeout: 10 * 60 * 1000, protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, path: target.pathname + target.search, method: req.method, headers }, response => {
        if (saved || res.destroyed) return response.destroy();
        const code = response.statusCode;
        const egressFailure = !!egressId && code === 502;
        const oversized = (managed || compact) && code === 413;
        const checkModel = managed && !trace && selectedAccount?.mode === 'failover' &&
          !selectedAccount.explicit && (code === 400 || code === 404) &&
          (!response.headers['content-encoding'] || response.headers['content-encoding'] === 'identity');
        const buffered = checkModel || oversized || egressFailure || (pooled && !!selectedAccount && retryableStatus(code) && !!relay.resolve);
        const stream = String(response.headers['content-type'] || '').includes('event-stream');
        // Some subscription endpoints omit the SSE content type. Only valid
        // Responses data frames can advance the turn, never HTTP headers.
        let observe = report && (stream || payload?.stream === true) && code >= 200 && code < 300 &&
          (!response.headers['content-encoding'] || response.headers['content-encoding'] === 'identity') && streamProgress(report);
        // Complete egress failures use a synthetic capture; only keep a prefix for interruptions.
        const maxCaptureBytes = egressFailure ? 256 * 1024 : Math.max(256 * 1024, Number(process.env.MY_AGENTS_MAX_CAPTURE_BYTES) || 32 * 1024 * 1024);
        const captured = [];
        let capturedBytes = 0, captureTruncated = false;
        // A request error, aborted, error and close may all describe the same loss.
        // Only concatenate once, and release the chunks before awaiting a new route.
        const finishCapture = incomplete => {
          if (!incomplete && egressFailure) save(502, Buffer.from(JSON.stringify({ error: '出网节点连接失败' })), false, '', true);
          else save(code, Buffer.concat(captured, capturedBytes), stream, response.headers['content-encoding'], incomplete || captureTruncated);
          captured.length = 0;
        };
        abortResponse = () => {
          if (saved) return;
          finishCapture(true);
          interrupted();
        };
        response.on('aborted', abortResponse);
        response.on('error', abortResponse);
        response.on('close', abortResponse);
        response.on('data', chunk => {
          if (observe && !saved && !res.destroyed) {
            try { observe(chunk); } catch { observe = null; } // Progress cannot break byte forwarding.
          }
          const remaining = maxCaptureBytes - capturedBytes;
          if (chunk.length > remaining) captureTruncated = true;
          if (remaining > 0) {
            const part = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
            captured.push(part); capturedBytes += part.length;
          }
        });
        response.on('end', async () => {
          if (saved) return;
          if (response.complete === false) return abortResponse();
          if (!buffered && !res.destroyed) res.end();
          if (egressFailure) fallback?.failed.add(egressId);
          if (code >= 200 && code < 300 && egressId && fallback) {
            fallback.failed.delete(egressId);
            fallback.preferred = egressId;
          }
          const rejectionBody = checkModel && !captureTruncated ? Buffer.concat(captured, capturedBytes) : null;
          finishCapture(false);
          if (!buffered || res.destroyed) return;
          if (oversized) {
            // Only a complete rejection before any downstream output proves
            // the request was refused. Never retry the same bytes or route-hop.
            if (!resizedRetry && canReduce && payload && !res.headersSent) {
              resizedRetry = true;
              const previousSavings = info.routing.savedBytes || 0;
              const previousOmissions = info.routing.omittedToolImages || 0;
              const smaller = await reduce(Math.floor(body.length / 2)).catch(() => null);
              if (cancelled()) return;
              const changed = info.routing.savedBytes > previousSavings || info.routing.omittedToolImages > previousOmissions;
              if (changed && smaller && smaller.length < body.length) {
                body = smaller;
                return send();
              }
            }
            return rejectLargeRequest(res, true);
          }
          if (checkModel) {
            const reason = rejectionBody && rejection.classify(rejectionBody, {fromHarness:selectedAccount.harness});
            if (reason === 'model_unavailable' && await switchAccount('model')) return send();
            const historyRefusal = (encryptedHistory && reason === 'invalid_encrypted_content') ||
              (gatewayEligible && reason === 'gateway_invalid_request');
            if (code === 400 && historyRefusal && await switchAccount('history')) return send();
            if (res.destroyed) return;
            if (reason === 'gateway_invalid_request') return rejection.reject(res, 'provider_rejected', code);
            if (reason) return rejection.reject(res, reason, code);
            if (!rejectionBody) return rejection.reject(res, 'provider_rejected');
            res.writeHead(code, {'content-type':response.headers['content-type'] || 'application/json'});
            return res.end(rejectionBody);
          }
          if (egressFailure && await useEgress()) return send();
          if (await switchAccount(code, response.headers['retry-after'])) return send();
          if (res.destroyed) return;
          res.writeHead(code, { 'content-type': 'application/json' });
          if (egressFailure) return res.end(JSON.stringify({ error: '可用账号与出网节点均连接失败，请检查网络或稍后重试' }));
          res.end(JSON.stringify({ error: { message: 'Codex 账号请求失败（HTTP ' + code + '）。' + (failedAccounts.size ? '本轮尝试的账号：' + [...failedAccounts].join('、') + '。' : '') + '请在「AI 账号 → Codex」核对授权或额度。' } }));
        });
        if (buffered) return;
        if (code >= 200 && code < 300) {
          if (!delegatedURL && fallback && fallbackRoutes.get(key) === fallback) fallbackRoutes.delete(key);
          relay?.accepted?.(relayedEgress && selectedAccount ? { ...selectedAccount, explicit: false } : selectedAccount, sessionId);
        }
        const out = {};
        for (const [k, v] of Object.entries(response.headers)) if (!HOP.has(k.toLowerCase()) || k.toLowerCase() === 'content-length') out[k] = v;
        res.writeHead(code, out);
        response.pipe(res, { end: false });
      });
      upstream = attemptRequest;
      // Destroying an IPC attempt before headers doesn't generate a synthetic
      // socket error. Record that cancellation here, not as a provider failure.
      cancelAttempt = () => {
        if (abortResponse) abortResponse();
        else save(499, Buffer.from('{"error":"client disconnected before response"}'), false, '', true);
      };
      attemptRequest.on('error', async e => {
        if (saved) return;
        if (abortResponse) return abortResponse();
        if (e.delivery === 'not_sent') {
          const message = JSON.stringify({ error: '模型代理暂不可用，请稍后重试' });
          save(503, Buffer.from(message), false, '', true);
          if (res.destroyed) return;
          res.writeHead(503, { 'Content-Type': 'application/json' });
          return res.end(message);
        }
        const uncertain = e.delivery === 'unknown' || attemptRequest.connected && turn;
        save(uncertain && turn && !res.headersSent ? 422 : 502, Buffer.from(JSON.stringify({ error: e.message })), false, '', true);
        if (res.destroyed) return;
        if (uncertain) return interrupted();
        if (!res.headersSent && !delegatedURL && key) {
          fallback = fallbackRoutes.get(key) || { failed: new Set(), preferred: '' };
          fallbackRoutes.set(key, fallback);
        } else if (egressId) fallback?.failed.add(egressId);
        // Exhaust egress for this account, then follow the pool's routing policy.
        // No retries once response bytes have reached the caller.
        if (!res.headersSent && (await useEgress() || await switchAccount(502))) return send();
        if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: '上游连接失败或超时' })); } else res.destroy();
      });
      attemptRequest.end(outgoing);
      };
      if (fallback) useEgress().then(() => { if (!res.destroyed) send(); }); else send();
    };
    req.on('end',complete);
    req.on('data',collect);
    res.on('close', () => {
      if (!res.writableFinished) {
        cancelAttempt?.();
        upstream?.destroy();
      }
    });
  }
  const sessions = () => [...live.entries()].map(([id, e]) => ({ id, running: e.inflight > 0, lastAt: e.lastAt, engine: 'codex' }));
  return { handle, sessions };
}
module.exports = { createCodexProxy, codexHttpUpgrade, codexProviderConfig, codexRelayConfig, codexCredentials, RELAY_TOKEN_ENV, extractResponses, isCodexPath, normalizeUsage };
