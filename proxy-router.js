'use strict';
const { retryableStatus, cooldownSeconds, modelRejection } = require('./core/route-policy');
const PROVIDER_DISABLED = '上游已停用当前模型的服务，暂无可用的备用线路。请切换代理或模型。';
const fs = require('fs');
const path = require('path');
const { requestUpstream } = require('./core/upstreams');
const crypto = require('crypto');
const { modelDefaults } = require('./model-defaults');
const { isHarness } = require('./core/harness-providers');
const { captureMetadata } = require('./capture-store');
const { resolveEffort, applyEffort } = require('./core/reasoning-effort');
const { reasoningEffort, TRACE_HEADER } = require('./core/proxy-observation');
const HOP = new Set(['host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length']);
const ROUTED_ENV = new Set(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']);
function parseEnvInput(input) {
  let parsed = input;
  if (typeof input === 'string') {
    const raw = input.trim().replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```$/, '').trim();
    try { parsed = JSON.parse(raw); }
    catch { try { parsed = JSON.parse('{' + raw.replace(/,\s*$/, '') + '}'); } catch { throw new Error('env JSON 格式无效，请参考示例'); } }
  }
  const source = parsed?.env ?? parsed;
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('env 必须是 JSON 对象');
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key) || !['string', 'number', 'boolean'].includes(typeof value)) throw new Error('环境变量名称无效，值必须是文本、数字或布尔值');
    env[key] = String(value);
  }
  const token = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY;
  if (!token) throw new Error('请在 env 中填写 ANTHROPIC_AUTH_TOKEN 或 ANTHROPIC_API_KEY');
  const modelMap = {};
  for (const [key, family] of [['ANTHROPIC_DEFAULT_OPUS_MODEL', 'opus'], ['ANTHROPIC_DEFAULT_SONNET_MODEL', 'sonnet'], ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'haiku'], ['ANTHROPIC_MODEL', '*']]) if (env[key]) modelMap[family] = env[key];
  return { env, url: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com', token, authType: env.ANTHROPIC_AUTH_TOKEN ? 'bearer' : 'api-key', modelMap };
}
function cleanHeaders(headers) {
  const skip = new Set([...HOP, ...String(headers.connection || '').toLowerCase().split(',').map(s => s.trim())]);
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !skip.has(k.toLowerCase())));
}
function atomicJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
// Claude Code puts the session id in metadata.user_id ("…_session_<uuid>" or a JSON string with session_id).
function sessionIdOf(parsed) {
  const uid = parsed?.metadata?.user_id;
  const m = typeof uid === 'string' && uid.match(/session(?:_id)?["':\s_]*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return m ? m[1].toLowerCase() : '';
}
const SESSION_ROUTES_MAX = 500, LIVE_TTL = 30 * 60 * 1000;
function createRouter({ request: transport, liveEffort = () => undefined, dir, claudeDir = dir, port, record = () => {}, reserveCapture = () => ({}), observeRoute = () => {}, associateBridge = () => '', preferredModel = () => '', fallbackModel = () => '', preferredEffort = () => '', fallbackEffort = () => '', recoveryWaitMs = 65000 }) {
  const file = path.join(dir, 'panel-proxy.json');
  let config = { mode: 'manual', selected: '', order: [], accounts: [], localToken: crypto.randomBytes(32).toString('hex') };
  if (fs.existsSync(file)) config = { ...config, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  if (!config.sessionRoutes || typeof config.sessionRoutes !== 'object' || Array.isArray(config.sessionRoutes)) config.sessionRoutes = {};
  let shared = [], prepare = null, routeObserver = null, poolRequired = false;
  const sortByOrder = (list, order) => {
    if (!Array.isArray(order) || !order.length) return list;
    const rank = new Map(order.map((id, i) => [id, i]));
    return [...list].sort((a, b) => (rank.has(a.id) ? rank.get(a.id) : 1e9) - (rank.has(b.id) ? rank.get(b.id) : 1e9));
  };
  const accountsOf = () => sortByOrder([...config.accounts, ...shared], config.order);
  const { createBoundedMap } = require('./core/bounded-map');
  const health = new Map();
  const countHealth = createBoundedMap({ maxEntries:512, ttlMs:86400000 });
  const live = createBoundedMap({ maxEntries: 500 });
  const modelCache = createBoundedMap({ maxEntries: 128, ttlMs: 30 * 60 * 1000 });
  const modelHealth = createBoundedMap({ maxEntries: 512, ttlMs: 30 * 60 * 1000 });
  const modelKey = (a,m) => JSON.stringify([a.id,a.url,a.token,m]);
  const mappedModel = (a,m) => {const map=a.modelMap||{},lower=String(m||'').toLowerCase(),key=Object.keys(map).find(k=>k!=='*'&&lower.includes(k.toLowerCase()));return map[m]||map[key]||map['*']||(lower.includes('claude')&&(map.opus||map.sonnet))||m;};
  function modelRank(a,m,actual=mappedModel(a,m)){
    const h=modelHealth.get(modelKey(a,actual));
    if(h&&Date.now()-h.at<300000)return h.ok?0:3;
    const c=modelCache.get(a.id+a.url+a.token);
    if(c?.value?.available&&Date.now()-c.at<300000)return c.value.models.some(x=>x.id===actual)?1:2;
    return 2;
  }
  async function validateModels(input){
    if(!Array.isArray(input.accounts))throw new Error('请选择有效账号列表');
    for(const source of input.accounts){
      if(source.enabled===false||shared.some(a=>a.id===source.id))continue;
      const old=config.accounts.find(a=>a.id===source.id)||{};
      const parsed=source.env===undefined?{}:parseEnvInput(source.env);
      const a={...old,...parsed,...source,token:parsed.token||source.token||old.token};
      const map=source.modelMap||parsed.modelMap||old.modelMap||{};
      if(!Object.values(map).length)continue;
      if(old.url===a.url&&old.token===a.token&&JSON.stringify(old.modelMap)===JSON.stringify(map))continue;
      const catalog=await discoverModels(a);
      if(!catalog.available)throw new Error('无法验证 '+a.name+' 的模型列表，配置未保存，请恢复连接后重试');
      for(const model of Object.values(map))if(!catalog.models.some(x=>x.id===model)||modelRank({...a,modelMap:{}},model)===3)throw new Error('模型 '+model+' 当前不可用于 '+a.name+'，配置未保存');
    }
  }
  async function saveValidated(input){await validateModels(input);return save(input);}

  let cursor = 0, lastUsed = '';
  const localURL = `http://127.0.0.1:${port}`;
  function connectionStatus() {
    try {
      const settings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
      const env = settings.env || {};
      const base = (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
      const connected = base === localURL && env.ANTHROPIC_AUTH_TOKEN === config.localToken;
      return { connected, canImport: base !== localURL && !!(env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY), currentHost: new URL(base).host };
    } catch { return { connected: false, canImport: false, currentHost: '' }; }
  }
  function status() {
    return { mode: config.mode, selected: config.selected, order: Array.isArray(config.order) ? config.order : [], lastUsed, proxyURL: localURL, connection: connectionStatus(),
      accounts: accountsOf().map(({ token, env, delegateAccount, ...a }) => ({ ...a, ...(a.harness ? {url:undefined} : {}), envKeys: Object.keys(env || {}), clientEnvKeys: Object.keys(env || {}).filter(k => !ROUTED_ENV.has(k)), hasToken: !!token, ...(health.get(a.id) || {}) })) };
  }
  function save(input) {
    if (!['manual', 'failover', 'round-robin'].includes(input.mode) || !Array.isArray(input.accounts)) throw new Error('请选择有效路由模式和账号列表');
    const ids = new Set();
    const accounts = input.accounts.filter(source => !isHarness(source.id) && !shared.some(a => a.id === source.id)).map(source => {
      const parsed = source.env === undefined ? null : parseEnvInput(source.env);
      const a = parsed ? { ...parsed, ...source, env: parsed.env } : source;
      const id = a.id || crypto.randomUUID();
      if (typeof id !== 'string' || ids.has(id)) throw new Error('账号 ID 重复或无效');
      ids.add(id);
      if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 100) throw new Error('请填写账号名称（最多 100 字）');
      let url;
      try { url = new URL(a.url); } catch { throw new Error('上游地址无效'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('上游地址仅支持无凭证、无查询参数的 HTTP(S) URL');
      if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === Number(port)) throw new Error('上游不能指向代理自身');
      const old = config.accounts.find(x => x.id === id);
      const token = a.token === undefined || a.token === '' ? old?.token || '' : a.token;
      if (typeof token !== 'string' || /[\r\n]/.test(token)) throw new Error('Token 无效');
      const authType = a.authType || 'bearer';
      if (!['bearer', 'api-key', 'passthrough'].includes(authType)) throw new Error('认证方式无效');
      if (authType !== 'passthrough' && !token) throw new Error('请填写账号 Token');
      const modelMap = a.modelMap || {};
      if (typeof modelMap !== 'object' || Array.isArray(modelMap) || Object.entries(modelMap).some(([k, v]) => !k || typeof v !== 'string' || !v.trim())) throw new Error('模型映射必须是字符串 JSON 对象');
      const env = { ...(a.env === undefined ? old?.env || {} : a.env) };
      if (Object.keys(env).length) {
        env.ANTHROPIC_BASE_URL = url.href.replace(/\/$/, '');
        if (authType === 'bearer') { env.ANTHROPIC_AUTH_TOKEN = token; if (Object.hasOwn(env, 'ANTHROPIC_API_KEY')) env.ANTHROPIC_API_KEY = ''; }
        if (authType === 'api-key') { env.ANTHROPIC_API_KEY = token; if (Object.hasOwn(env, 'ANTHROPIC_AUTH_TOKEN')) env.ANTHROPIC_AUTH_TOKEN = ''; }
        for (const [key, family] of [['ANTHROPIC_DEFAULT_OPUS_MODEL', 'opus'], ['ANTHROPIC_DEFAULT_SONNET_MODEL', 'sonnet'], ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'haiku'], ['ANTHROPIC_MODEL', '*']]) {
          if (modelMap[family]) env[key] = modelMap[family]; else delete env[key];
        }
      }
      return { id, name: a.name.trim(), url: url.href.replace(/\/$/, ''), token, authType, enabled: a.enabled !== false, modelMap, env };
    });
    const selected = input.selected || '';
    if (selected && ![...accounts, ...shared].some(a => a.id === selected && a.enabled)) throw new Error('选中账号不存在或已禁用');
    if (input.mode === 'manual' && accounts.some(a => a.enabled) && !selected) throw new Error('手动模式请选择一个启用账号');
    const order = Array.isArray(input.order) ? [...new Set(input.order.filter(id => typeof id === 'string' && id))].slice(0, 200) : (Array.isArray(config.order) ? config.order : []);
    const next = { ...config, mode: input.mode, selected, order, accounts };
    const settingsChange = connectionStatus().connected ? prepareClientEnv(next) : null;
    atomicJSON(file, next);
    for (const a of accounts) {
      const old = config.accounts.find(x => x.id === a.id);
      if (!old || old.url !== a.url || old.token !== a.token || old.authType !== a.authType) { health.delete(a.id); countHealth.delete(a.id); }
    }
    config = next;
    routeObserver?.({mode:config.mode,selected:config.selected});
    if (settingsChange?.changed) {
      try { atomicJSON(path.join(claudeDir, 'settings.json'), settingsChange.settings); }
      catch (e) { throw new Error('账号已保存，但 Claude 环境变量写入失败：' + e.code); }
    }
    cursor = 0;
    for (const id of health.keys()) if (!accounts.some(a => a.id === id)) health.delete(id);
    return { ...status(), restartRequired: !!settingsChange?.changed };
  }
  function prepareClientEnv(next, original) {
    const settings = original || JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
    const env = { ...(settings.env || {}) };
    const before = JSON.stringify(env);
    const account = next.accounts.find(a => a.id === next.selected && a.enabled) || next.accounts.find(a => a.enabled);
    const desired = Object.fromEntries(Object.entries(account?.env || {}).filter(([k]) => !ROUTED_ENV.has(k)));
    const baseline = { ...(next.envBaseline || {}) };
    for (const key of next.managedEnvKeys || []) {
      if (!Object.hasOwn(desired, key)) {
        if (baseline[key]?.exists) env[key] = baseline[key].value;
        else delete env[key];
      }
    }
    for (const [key, value] of Object.entries(desired)) {
      if (!Object.hasOwn(baseline, key)) baseline[key] = { exists: Object.hasOwn(env, key), value: env[key] };
      env[key] = value;
    }
    next.envBaseline = baseline;
    next.managedEnvKeys = Object.keys(desired);
    return { settings: { ...settings, env }, changed: before !== JSON.stringify(env) };
  }
  function importSettings() {
    const settings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
    const env = settings.env || {};
    const url = env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
    const token = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY;
    if (!url || !token || url.replace(/\/$/, '') === localURL) throw new Error('settings.json 中没有可导入的上游 env');
    const existing = config.accounts.find(a => a.url === url.replace(/\/$/, '') && a.token === token);
    if (existing) return save({ ...config, selected: config.selected || existing.id, accounts: config.accounts.map(({ env: stored, ...a }) => a.id === existing.id ? { ...a, ...parseEnvInput(env), enabled: true } : a) });
    const id = crypto.randomUUID();
    const modelMap = {};
    for (const [key, family] of [['ANTHROPIC_DEFAULT_OPUS_MODEL', 'opus'], ['ANTHROPIC_DEFAULT_SONNET_MODEL', 'sonnet'], ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'haiku'], ['ANTHROPIC_MODEL', '*']]) {
      if (env[key]) modelMap[family] = env[key];
    }
    return save({ ...config, selected: config.selected || id, accounts: [...config.accounts.map(({ env: stored, ...a }) => a), { id, name: new URL(url).hostname + ' · ' + (config.accounts.length + 1), url, token, authType: env.ANTHROPIC_AUTH_TOKEN ? 'bearer' : 'api-key', modelMap, env }] });
  }
  function setup() {
    const settingsFile = path.join(claudeDir, 'settings.json');
    const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
    // Preserve the old upstream before replacing credentials.
    if (connectionStatus().canImport) importSettings();
    if (!accountsOf().some(a => a.enabled && a.authType !== 'passthrough')) throw new Error('未检测到可用的 API 账号，请先添加服务地址和 Token，再一键配置');
    if (connectionStatus().connected) return { ok: true, backup: null, proxyURL: localURL, alreadyConfigured: true };
    const applied = prepareClientEnv(config, settings);
    const env = applied.settings.env;
    atomicJSON(file, config);
    const backup = settingsFile + '.proxy-backup-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
    if (fs.existsSync(settingsFile)) {
      fs.copyFileSync(settingsFile, backup, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(backup, 0o600);
    }
    env.ANTHROPIC_BASE_URL = localURL;
    env.ANTHROPIC_AUTH_TOKEN = config.localToken;
    delete env.ANTHROPIC_API_KEY;
    atomicJSON(settingsFile, { ...settings, env });
    return { ok: true, backup: fs.existsSync(backup) ? backup : null, proxyURL: localURL };
  }
  function handle(req, res) {
    if (req.headers.origin) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '模型代理不接受浏览器跨域请求' }));
      return;
    }
    // Claude Code periodically probes /api/hello; answer locally so gateways without this route never trigger cooldowns.
    if ((req.method === 'HEAD' || req.method === 'GET') && /^\/api\/hello\/?(?:\?|$)/.test(req.url || '')) {
      const helloBody = JSON.stringify({ message: 'hello' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(helloBody) });
      res.end(req.method === 'HEAD' ? undefined : helloBody);
      return;
    }
    const requestInfo = reserveCapture();
    let activeRequest, cancelCapture;
    const cancel = () => { cancelCapture?.(); activeRequest?.destroy(); };
    res.on('close', cancel);
    const chunks = [];
    let size = 0;
    req.on('error', cancel);
    req.on('data', c => {
      size += c.length;
      if (size > 32 * 1024 * 1024) { res.writeHead(413); res.end(); req.destroy(); } else chunks.push(c);
    });
    req.on('end', async () => {
      try { await prepare?.(); } catch { res.writeHead(503, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'账号池暂不可用，请稍后重试'})); }
      if (res.destroyed) return;
      const body = Buffer.concat(chunks), started = Date.now();
      const snapshot = { ...config, mode: config.mode === 'manual' && !config.selected && shared.length ? 'failover' : config.mode, accounts: accountsOf() };
      const isOAuth = /^\/(?:v1|api)\/oauth\//.test(req.url);
      const endpoint = req.url.split('?')[0].replace(/\/$/, '');
      const countTokens = endpoint.endsWith('/messages/count_tokens');
      const accountHealth = countTokens ? countHealth : health;
      if (poolRequired && !snapshot.accounts.length && !isOAuth) { res.writeHead(401,{'content-type':'application/json'});return res.end(JSON.stringify({error:'Claude 账号池中没有启用的账号，请登录或启用账号'})); }
      const enabled = snapshot.accounts.filter(a => a.enabled);
      let sessionId = '', model = '';
      try { const parsed = JSON.parse(body.toString()); sessionId = sessionIdOf(parsed); model = typeof parsed.model === 'string' ? parsed.model : ''; } catch {}
      const trusted = req.headers.authorization === 'Bearer ' + config.localToken || req.headers['x-api-key'] === config.localToken;
      const marker = trusted && req.headers['x-my-agents-default-model'];
      const automatic = !!model && (marker === '*' || marker === model);
      const fallback = automatic && fallbackModel();
      const inheritedFromAccount = automatic && !fallback && enabled.some(account => preferredModel(account) === model);
      const actualModel = account => {
        const preference = automatic && preferredModel(account);
        if (preference) return preference;
        const mapped = mappedModel(account, fallback || model);
        if (!inheritedFromAccount || mapped !== model) return mapped;
        const models = modelCache.get(account.id + account.url + account.token)?.value?.models;
        if (!models?.length || models.some(item => item.id === mapped)) return mapped;
        return account.env?.ANTHROPIC_MODEL && models.some(item => item.id === account.env.ANTHROPIC_MODEL) ? account.env.ANTHROPIC_MODEL : models[0].id;
      };
      const rank = account => modelRank(account,model,actualModel(account));
      const usableModel = account => countTokens || rank(account) < 3;
      const harnessSession = req.headers['x-my-agents-session'];
      if (trusted && typeof harnessSession === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(harnessSession)) {
        sessionId = harnessSession.toLowerCase();
        requestInfo.engine = 'deepseek';
      }
      requestInfo.sessionId = sessionId;
      requestInfo.method = req.method;
      const delegated = req.headers['x-my-agents-account'];
      if (delegated && (!trusted || !config.accounts.some(a => a.id === delegated && a.enabled))) { res.writeHead(403); return res.end(JSON.stringify({ error: '共享账号不可用或转发凭证无效' })); }
      // An owner relay receives the resolved payload. DeepSeek shares the
      // endpoint but doesn't expose Claude's effort setting.
      const managed = trusted && !delegated && !harnessSession && endpoint === '/v1/messages';
      const override = managed && sessionId ? liveEffort('claude', sessionId) : undefined;
      const startup = managed ? req.headers['x-my-agents-effort'] : undefined;
      const pinned = !isOAuth ? (delegated ? config.accounts.find(a => a.id === delegated) : sessionId && enabled.find(a => a.id === snapshot.sessionRoutes?.[sessionId])) : null;
      // A selected account is a preference, not a single point of failure. Owner
      // forwarding stays exact to avoid bouncing a request between pool members.
      const requested = !isOAuth && !delegated && (snapshot.sessionRoutes?.[sessionId] || (snapshot.mode !== 'round-robin' && snapshot.selected));
      const exact = isHarness(requested);
      if (exact && !trusted) {
        res.writeHead(401,{'content-type':'application/json'});
        return res.end(JSON.stringify({error:'Harness 代理需要面板凭证'}));
      }
      if (exact && !enabled.some(a => a.id === requested)) {
        res.writeHead(503,{'content-type':'application/json'});
        return res.end(JSON.stringify({error:'所选 Harness 代理离线，请检查来源电脑或切换账号'}));
      }
      const routable = enabled.filter(a => !(a.authType === 'passthrough' && trusted) &&
        (exact ? a.id === requested : !a.harness));
      const preferred = pinned || routable.find(a => a.id === snapshot.selected);
      let candidates = delegated ? [pinned] : !snapshot.accounts.length || isOAuth ? [{ id: '', name: 'Anthropic', url: isOAuth && req.url.startsWith('/v1/oauth/') ? 'https://platform.claude.com' : 'https://api.anthropic.com', authType: 'passthrough', modelMap: {} }]
        : routable.filter(a => (accountHealth.get(a.id)?.cooldownUntil || 0) <= Date.now());
      if (snapshot.mode === 'round-robin' && candidates.length && !isOAuth && !pinned) {
        const offset = (countTokens ? cursor : cursor++) % candidates.length;
        candidates = candidates.slice(offset).concat(candidates.slice(0, offset));
      } else if (preferred && candidates.includes(preferred)) {
        candidates = [preferred, ...candidates.filter(a => a !== preferred)];
      }
      if(!countTokens&&!delegated&&!isOAuth&&!pinned&&snapshot.mode==='failover')candidates.sort((a,b)=>rank(a)-rank(b));
      candidates=candidates.filter(a=>delegated||isOAuth||usableModel(a));
      let turn;
      if (sessionId && endpoint.endsWith('/messages')) {
        const entry = live.get(sessionId) || { active:new Set() };
        turn = { model, pinned:!!pinned };
        entry.active.add(turn); entry.latest = turn; entry.lastAt = Date.now();
        live.set(sessionId, entry);
        res.once('close', () => {
          // latest may outlive the request. Never retain the attempt and its buffers there.
          turn.switchTo = null;
          entry.active.delete(turn);
          entry.lastAt = Date.now();
        });
      }
      let lastAttemptCaptured = false;
      const fail = (code, message) => {
        if (res.headersSent) return res.destroy();
        res.writeHead(code, { 'Content-Type': 'application/json' });
        const errorBody = Buffer.from(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }));
        if (!lastAttemptCaptured) { lastAttemptCaptured = true; try { record(req.url, code, Date.now() - started, body, errorBody, false, req.headers, '', '', '', { ...requestInfo, routing: { mode: snapshot.mode, reason: 'local_error', attempt: 0, requestedModel: model } }); } catch {} }
        res.end(errorBody);
      };
      // Never send the local proxy credential to an OAuth service.
      if (isOAuth && (req.headers.authorization === 'Bearer ' + snapshot.localToken || req.headers['x-api-key'] === snapshot.localToken)) return fail(400, '本地代理凭证不能用于 OAuth，请使用 API Token 模式');
      let index = 0;
      async function attempt() {
        if (res.destroyed) return;
        lastAttemptCaptured = false;
        const account = candidates[index++];
        if (!account) return fail(503, routable.length ? '所有可用上游仍在冷却，请按 Retry-After 重试；未禁用账号或更改会话引擎' : '没有已启用且可连接的模型路由，请恢复账号或来源节点连接');
        if (account.id && !accountsOf().some(a => a.id === account.id && a.enabled)) return attempt();
        if (inheritedFromAccount && !preferredModel(account) && mappedModel(account, model) === model) {
          await discoverModels(account, sessionId, !!pinned);
          if (res.destroyed) return;
        }
        const preference = !isOAuth && (delegated || snapshot.sessionRoutes?.[sessionId] || (snapshot.mode === 'manual' && snapshot.selected));
        const fallback = index > 1 || !!(preference && preference !== account.id);
        if (turn) Object.assign(turn, { accountId:account.id, accountName:account.name, fallback, lastStatus:0 });
        const target = new URL(account.url);
        const attemptInfo = { ...(index === 1 ? requestInfo : reserveCapture()), requestOrder: requestInfo.id, sessionId, engine: requestInfo.engine, method: req.method,
          routing: { mode: snapshot.mode, reason: fallback ? 'failover' : pinned ? 'session_pin' : !snapshot.accounts.length || isOAuth ? 'passthrough' : snapshot.mode === 'manual' ? 'manual' : snapshot.mode, attempt: index, requestedModel: model, actualModel: model } };
        const saveAttempt = (code, responseBody, stream = false, encoding = '', incomplete = false) => {
          if (lastAttemptCaptured) return; lastAttemptCaptured = true;
          try { record(req.url, code, Date.now() - started, data, responseBody, stream, req.headers, encoding, account.id, account.name, { ...attemptInfo, incomplete }); } catch {}
        };
        cancelCapture = () => saveAttempt(499, Buffer.from('{"error":"client disconnected before response"}'), false, '', true);
        let data = body;
        const effort = managed ? resolveEffort(override, startup, preferredEffort(account), fallbackEffort()) : undefined;
        try {
          const parsed = JSON.parse(body.toString());
          const changed = applyEffort(parsed, 'output_config', effort);
          attemptInfo.routing.effort = reasoningEffort(parsed);
          if (typeof parsed.model === 'string') parsed.model = attemptInfo.routing.actualModel = actualModel(account);
          if (changed || attemptInfo.routing.actualModel !== model) data = Buffer.from(JSON.stringify(parsed));
        } catch {}
        const headers = cleanHeaders(req.headers);
        delete headers[TRACE_HEADER];
        const purpose = captureMetadata({ path: req.url, requestBody: body.toString() }).purpose;
        const trace = { sessionId, requestOrder: attemptInfo.requestOrder ?? requestInfo.id, parentAttempt: index, hop: 0, purpose,
          proxyName: account.name, requestedModel: model,
          inheritEffort: !effort && (startup === 'auto' || override === '') };
        attemptInfo.observation = trace;
        const association = associateBridge(account, trace, managed);
        if (association) headers[TRACE_HEADER] = association;
        observeRoute({ ...attemptInfo, purpose, upstreamId: account.id, upstreamName: account.name, model: attemptInfo.routing.actualModel });
        delete headers['x-my-agents-effort'];
        delete headers['x-my-agents-default-model'];
        delete headers['x-my-agents-session'];
        delete headers['x-my-agents-account'];
        if (account.delegateAccount) {
          headers['x-my-agents-account'] = account.delegateAccount;
          if (automatic) headers['x-my-agents-default-model'] = attemptInfo.routing.actualModel;
        }
        delete headers['accept-encoding'];
        headers['accept-encoding'] = 'identity';
        headers['content-length'] = data.length;
        if (account.authType !== 'passthrough') {
          delete headers.authorization;
          delete headers['x-api-key'];
          if (account.authType === 'api-key') headers['x-api-key'] = account.token;
          else headers.authorization = 'Bearer ' + account.token;
          if (account.authType === 'oauth') headers['anthropic-beta'] = [...new Set([...(headers['anthropic-beta'] || '').split(',').filter(Boolean), 'oauth-2025-04-20'])].join(',');
          if (account.authType !== 'oauth' && headers['anthropic-beta']) {
            headers['anthropic-beta'] = headers['anthropic-beta'].split(',').filter(b => !b.trim().startsWith('oauth-')).join(',');
            if (!headers['anthropic-beta']) delete headers['anthropic-beta'];
          }
        } else if (headers.authorization === 'Bearer ' + snapshot.localToken || headers['x-api-key'] === snapshot.localToken) {
          return fail(401, '透传账号需要客户端的真实凭证，不能使用本地代理 Token');
        }
        const basePath=target.pathname.replace(/\/$/, '');
        const incoming=req.url.startsWith('/') ? req.url : '/' + req.url;
        const requestPath = basePath + (basePath.endsWith('/v1') && incoming.startsWith('/v1/') ? incoming.slice(3) : incoming);
        let moved = false;
        const cool = status => {
          const seconds = cooldownSeconds(status);
          accountHealth.set(account.id, { ...accountHealth.get(account.id), lastStatus: status, cooldownUntil: Date.now() + seconds * 1000 });
        };
        let activeResponse = null;
        const upstream = requestUpstream(transport, { timeout: 120000, protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, path: requestPath, method: req.method, headers }, response => {
          activeResponse = response;
          if (res.destroyed) { response.destroy(); return; }
          const code = response.statusCode;
          if (turn) turn.lastStatus = code;
          const retry = retryableStatus(code);
          if (retry) {
            cool(code);
            const retryAfter = response.headers['retry-after'];
            const delay = /^\d+(\.\d+)?$/.test(retryAfter || '') ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
            if (delay > 0) accountHealth.get(account.id).cooldownUntil = Date.now() + Math.min(delay, 86400000);
          }
          const shouldRetry = retry && index < candidates.length && !isOAuth && !delegated;
          const inspectModelError = [400,404].includes(code) && !isOAuth;
          const maxCaptureBytes = Math.max(256 * 1024, Number(process.env.MY_AGENTS_MAX_CAPTURE_BYTES) || 32 * 1024 * 1024);
          const captured = [];
          let capturedBytes = 0, captureTruncated = false;
          let finished = false;
          const isStream = String(response.headers['content-type'] || '').includes('event-stream');
          // A streaming Messages request whose latest turn is only tool results: the model may legitimately finish with no text.
          let emptyTurnModel = null;
          if (isStream && !countTokens && /\/messages$/.test(endpoint)) {
            try {
              const sent = JSON.parse(data.toString());
              const last = sent.messages?.at(-1);
              if (sent.stream && last?.role === 'user' && Array.isArray(last.content) && last.content.length && last.content.every(block => block?.type === 'tool_result')) emptyTurnModel = String(sent.model || '');
            } catch {}
          }
          const sseFirstTimeoutMs = Math.max(0, Number(process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS ?? 45000));
          const sseIdleTimeoutMs = Math.max(0, Number(process.env.MY_AGENTS_SSE_IDLE_TIMEOUT_MS ?? 90000));
          let sseIdleTimer = null, sawRealSse = false;
          const clearSseIdle = () => { if (sseIdleTimer) { clearTimeout(sseIdleTimer); sseIdleTimer = null; } };
          const armSseIdle = () => {
            const limit = sawRealSse ? sseIdleTimeoutMs : sseFirstTimeoutMs;
            if (!isStream || shouldRetry || inspectModelError || !limit) return;
            clearSseIdle();
            sseIdleTimer = setTimeout(() => {
              if (finished || res.destroyed) return;
              saveResponse(true);
              // Some gateways never close the stream when the model's reply after a tool call
              // is empty: they only send keepalives, and every retry stalls the same way.
              // The model has nothing left to say, so end the turn instead of retrying forever.
              if (!sawRealSse && emptyTurnModel !== null) {
                response.unpipe(res); response.destroy();
                const id = 'msg_myagents_' + Date.now().toString(36);
                const events = [
                  ['message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: emptyTurnModel, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } }],
                  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 0 } }],
                  ['message_stop', { type: 'message_stop' }],
                ];
                res.end(events.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join(''));
                return;
              }
              response.destroy(new Error('upstream sse keepalive stall'));
              res.socket?.destroy();
              res.destroy();
            }, limit);
            sseIdleTimer.unref?.();
          };
          const hasRealSseLine = chunk => {
            const text = chunk.toString('utf8');
            for (const line of text.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (trimmed && !trimmed.startsWith(':')) return true;
            }
            return false;
          };
          const saveResponse = incomplete => { clearSseIdle(); if (finished) return; finished = true; saveAttempt(code, Buffer.concat(captured), isStream, response.headers['content-encoding'], incomplete || captureTruncated); };
          cancelCapture = () => saveResponse(true);
          response.on('data', c => {
            if (isStream && hasRealSseLine(c)) { sawRealSse = true; armSseIdle(); }
            if (inspectModelError || capturedBytes < maxCaptureBytes) {
              captured.push(c);
              capturedBytes += c.length;
            } else {
              captureTruncated = true;
            }
          });
          response.on('end', () => {
            saveResponse(false);
            if(res.destroyed)return;
            if(inspectModelError){
              const payload = Buffer.concat(captured);
              const rejection = modelRejection(code, payload.toString());
              if (rejection) {
                if (!countTokens) modelHealth.set(modelKey(account, attemptInfo.routing.actualModel), { ok: false, at: Date.now(), rejection });
                if (index < candidates.length && !delegated) { moved = true; attempt(); return; }
                // A relay must preserve the rejection so the originating router can select a fallback.
                if (!delegated && rejection === 'provider_disabled') return fail(400, PROVIDER_DISABLED);
              }
              res.writeHead(code,cleanHeaders(response.headers));res.end(payload);return;
            }
            if(shouldRetry){moved=true;attempt();}
          });
          response.on('close', () => saveResponse(!response.complete));
          response.on('error', error => {
            saveResponse(true);
            if (moved || res.destroyed) return;
            // A lost worker while buffering a rejection is not confirmation
            // that the original POST failed. Do not invite a client replay.
            if (error.delivery === 'unknown' && !res.headersSent) return fail(422, '模型连接中断，投递结果未知，未自动重发');
            res.destroy();
          });
          if (shouldRetry || inspectModelError) { response.resume(); return; }
          if(!countTokens&&code>=200&&code<300)modelHealth.set(modelKey(account,attemptInfo.routing.actualModel),{ok:true,at:Date.now()});
          if (!retry) accountHealth.set(account.id, { lastStatus: code, cooldownUntil: 0, lastUsedAt: Date.now() });
          if (!countTokens) lastUsed = account.id;
          res.writeHead(code, cleanHeaders(response.headers));
          armSseIdle();
          response.pipe(res);
        });
        activeRequest = upstream;
        upstream.on('error', error => {
          if (moved || res.destroyed) return;
          if (error.delivery === 'not_sent') return fail(503, '模型代理暂不可用，请稍后重试');
          if (error.delivery === 'unknown' || upstream.connected && req.method === 'POST' && !countTokens) {
            const message = '模型连接中断，投递结果未知，未自动重发';
            saveAttempt(422, Buffer.from(JSON.stringify({ error: message })));
            return fail(422, message);
          }
          saveAttempt(502, Buffer.from(JSON.stringify({ error: '上游连接失败或超时' })));
          cool(502);
          if (!res.headersSent && index < candidates.length && !isOAuth && !delegated) { moved = true; attempt(); }
          else fail(502, '上游连接失败或超时');
        });
        if (turn && !isOAuth && !delegated) {
          turn.switchTo = (nextAccount, { interrupt = false } = {}) => {
            if (!nextAccount || nextAccount.id === account.id || moved || res.destroyed) return false;
            if (!res.headersSent) {
              moved = true;
              turn.switchTo = null;
              candidates.splice(index, 0, nextAccount);
              try { upstream.destroy(); } catch {}
              attempt();
              return true;
            }
            if (!interrupt) return false;
            moved = true;
            turn.switchTo = null;
            // Already streaming (e.g. TRAE queue messages / keepalives): drop the stalled stream
            // so the CLI immediately retries against the newly selected proxy without waiting.
            try { activeResponse?.unpipe(res); activeResponse?.destroy(); } catch {}
            try { upstream.destroy(); } catch {}
            try { res.socket?.destroy(); res.destroy(); } catch {}
            return true;
          };
        }
        upstream.end(data);
      }
      // Respect cooldowns, but keep a request alive for short recovery windows.
      // Disconnect cancels the timer; repeated requests cannot hammer a cooling account.
      if (!candidates.length && routable.length && !isOAuth && !delegated) {
        if (routable.every(a => !usableModel(a) && modelHealth.get(modelKey(a, actualModel(a)))?.rejection === 'provider_disabled')) {
          return fail(400, PROVIDER_DISABLED);
        }
        const readyAt = Math.min(...routable.map(a => accountHealth.get(a.id)?.cooldownUntil || 0));
        const delay = Math.max(0, readyAt - Date.now());
        if (delay <= recoveryWaitMs) {
          let timer;
          await new Promise(resolve => {
            const done = () => { clearTimeout(timer); res.off('close', done); resolve(); };
            timer = setTimeout(done, delay + 5);res.once('close', done);
          });
          if (res.destroyed) return;
          candidates = routable.filter(a => (accountHealth.get(a.id)?.cooldownUntil || 0) <= Date.now()&&usableModel(a));
          if (preferred && candidates.includes(preferred)) candidates = [preferred, ...candidates.filter(a => a !== preferred)];
        }
        if (!candidates.length) res.setHeader('Retry-After', String(Math.max(1, Math.ceil((readyAt-Date.now())/1000))));
      }
      attempt();
    });
  }
  function clientEnv(sessionId = '', accountId) {
    const pinned = accountId ?? config.sessionRoutes[String(sessionId).toLowerCase()];
    const requested = pinned || (config.mode !== 'round-robin' && config.selected);
    if (!isHarness(requested)) {
      if (config.mode==='manual' && accountsOf().find(a=>a.id===config.selected&&a.enabled)?.authType==='passthrough') return null;
      if (!poolRequired && !accountsOf().some(a=>!a.harness && a.authType!=='passthrough')) return null;
    }
    return { ANTHROPIC_BASE_URL: localURL, ANTHROPIC_AUTH_TOKEN: config.localToken, ANTHROPIC_API_KEY: '' };
  }
  // An explicit Harness pin must not silently select an unrelated account
  // for discovery, model defaults or an offline session.
  function targetFor(pinned, fallback = true) {
    const id = pinned || (config.mode !== 'round-robin' || !isHarness(config.selected) ? config.selected : '');
    const list = accountsOf().filter(a => a.enabled);
    return list.find(a => a.id === id) || (fallback && !isHarness(id) ? list.find(a => !a.harness) : null);
  }
  async function modelEnvForSession(sessionId) {
    const pinned = config.sessionRoutes[sessionId];
    const account = targetFor(pinned);
    if (!account || account.authType === 'passthrough' || account.modelMap['*']) return {};
    const explicit = { ...(process.env || {}), ...(account.env || {}) };
    for (const family of ['OPUS', 'SONNET', 'HAIKU']) if (account.modelMap[family.toLowerCase()]) explicit[`ANTHROPIC_DEFAULT_${family}_MODEL`] = account.modelMap[family.toLowerCase()];
    return modelDefaults((await discoverModels(account, sessionId, !!pinned)).models.map(model => model.id), explicit);
  }
  async function discoverModels(account, sessionId = '', pinned = false) {
    const cacheKey = account.id + account.url + account.token;
    let entry = modelCache.get(cacheKey);
    if (!entry || Date.now() - entry.at > 5 * 60 * 1000) {
      const request = (async () => {
        try {
          const url = account.url.replace(/\/$/, '') + (new URL(account.url).pathname.endsWith('/v1') ? '/models' : '/v1/models');
          const headers = { 'anthropic-version': '2023-06-01', ...(account.delegateAccount ? { 'x-my-agents-account': account.delegateAccount } : {}) };
          if (account.authType === 'api-key') headers['x-api-key'] = account.token; else headers.authorization = `Bearer ${account.token}`;
          if (account.authType === 'oauth') headers['anthropic-beta'] = 'oauth-2025-04-20';
          const startedAt = Date.now(), info = { ...reserveCapture(), sessionId, method: 'GET', routing: { mode: config.mode, reason: pinned ? 'session_pin' : 'model_discovery', attempt: 1, requestedModel: '', actualModel: '' } };
          let status, text;
          try {
            if (transport?.catalog) ({ status, text } = await transport.catalog(url, headers));
            else {
              const response = await fetch(url, { headers, signal: AbortSignal.timeout(3000) });
              status = response.status; text = await response.text();
            }
          } catch (error) {
            // A local process restart is not a negative provider discovery result.
            if (error.delivery && modelCache.get(cacheKey) === entry) modelCache.delete(cacheKey);
            try { record(new URL(url).pathname, error.delivery ? 503 : 502, Date.now() - startedAt, Buffer.alloc(0), Buffer.from('{"error":"model discovery failed"}'), false, {}, '', account.id, account.name, info); } catch {}
            return { models: [], available: false };
          }
          try { record(new URL(url).pathname, status, Date.now() - startedAt, Buffer.alloc(0), Buffer.from(text), false, {}, '', account.id, account.name, info); } catch {}
          if (status < 200 || status >= 300) return { models: [], available: false };
          const body = JSON.parse(text);
          if (!Array.isArray(body.data)) return { models: [], available: false };
          return { available: true, models: body.data.filter(model => model && typeof model.id === 'string' && model.id.trim()).map(model => ({ id: model.id, name: typeof (model.display_name || model.name) === 'string' ? (model.display_name || model.name) : model.id })) };
        } catch { return { models: [], available: false }; }
      })();
      entry = { at: Date.now(), request }; modelCache.set(cacheKey, entry);request.then(value=>{entry.value=value;});
    }
    return entry.request;
  }
  async function models({ accountId = '', sessionId = '', refresh = false } = {}) {
    const pinned = config.sessionRoutes[String(sessionId).toLowerCase()];
    const account = accountId ? accountsOf().find(a => a.enabled && a.id === accountId) : targetFor(pinned);
    if (accountId && !account) throw new Error('账号不存在或已禁用');
    if (!account || account.authType === 'passthrough') return { models: [], available: false, accountName: account?.name || '', accountId: account?.id || '', preferredModel: '', preferredEffort: '', forcedModel: '' };
    if (refresh) modelCache.delete(account.id + account.url + account.token);
    return { ...await discoverModels(account, sessionId, !!pinned), accountName: account.name, accountId: account.id, preferredModel: preferredModel(account), preferredEffort: preferredEffort(account), forcedModel: account.modelMap['*'] || '' };
  }

  function configuredTarget(sessionId = '', clientModel = '', accountId) {
    const id = String(sessionId).toLowerCase(), pinned = accountId ?? config.sessionRoutes[id];
    const account = targetFor(pinned, config.mode !== 'manual');
    if (!account) return null;
    const map = account.modelMap || {}, key = clientModel && Object.keys(map).find(k => k !== '*' && clientModel.toLowerCase().includes(k.toLowerCase()));
    return { preferredModel: preferredModel(account), preferredEffort: preferredEffort(account), accountName: account.name, model: map[clientModel] || map[key] || map['*'] || clientModel, mode: config.mode, pinned: !!pinned };
  }

  // Live view of sessions that recently went through the proxy, plus per-session account pins.
  function sessions() {
    const now = Date.now();
    for (const [id, e] of live) if (!e.active.size && now - e.lastAt > LIVE_TTL) live.delete(id);
    const items = [...live].map(([id, e]) => {
      const { switchTo: _s, ...latest } = [...e.active].at(-1) || e.latest || {};
      return { id, ...latest, running:e.active.size > 0, inflight:e.active.size,
        lastAt:e.lastAt, routeAccountId:config.sessionRoutes[id] || '' };
    });
    return { items, routes: { ...config.sessionRoutes }, accounts: accountsOf().map(a => ({ id: a.id, name: a.name, enabled: a.enabled })), mode: config.mode, selected: config.selected };
  }
  function setSessionRoute(sessionId, accountId, { interrupt = false } = {}) {
    if (typeof sessionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) throw new Error('会话 ID 无效');
    const id = sessionId.toLowerCase();
    const routes = { ...config.sessionRoutes };
    if (!accountId) delete routes[id];
    else {
      if (!accountsOf().some(a => a.id === accountId && a.enabled)) throw new Error('账号不存在或已禁用');
      delete routes[id]; routes[id] = accountId;
      const keys = Object.keys(routes);
      for (const k of keys.slice(0, Math.max(0, keys.length - SESSION_ROUTES_MAX))) delete routes[k];
    }
    const next = { ...config, sessionRoutes: routes };
    atomicJSON(file, next);
    config = next;
    // Clear cooldown on the newly chosen target and immediately switch any in-flight turn waiting for headers.
    const targetId = accountId || (config.mode === 'manual' || config.mode !== 'round-robin' && isHarness(config.selected) ? config.selected : accountsOf().find(a => a.enabled && !a.harness)?.id || '');
    if (targetId) { health.delete(targetId); countHealth.delete(targetId); }
    const target = targetId && accountsOf().find(a => a.id === targetId && a.enabled);
    let switchedNow = false;
    if (target) {
      const entry = live.get(id);
      if (entry?.active?.size) for (const activeTurn of entry.active) if (activeTurn.switchTo?.(target, { interrupt })) switchedNow = true;
    }
    return { ...sessions(), switchedNow };
  }
  // Switch mode / selected account without touching stored credentials (used by Feishu /route).
  function route({ mode = config.mode, selected = config.selected } = {}) {
    if (!accountsOf().some(a => a.id === selected && a.enabled)) selected = '';
    return save({ mode, selected, accounts: accountsOf().map(({ token, env, delegateAccount, ...a }) => a) });
  }
  return { requirePool: value => { poolRequired=!!value; }, setRoutingObserver: fn => { routeObserver = fn; }, applyPoolRouting: input => { const order = Array.isArray(input.order) ? [...new Set(input.order.filter(id => typeof id === 'string' && id))].slice(0, 200) : (Array.isArray(config.order) ? config.order : []); if (config.mode === input.mode && config.selected === input.selected && JSON.stringify(config.order || []) === JSON.stringify(order)) return; config={...config,mode:input.mode,selected:input.selected,order};atomicJSON(file,config); }, setPreparation: fn => { prepare = fn; }, exportAccounts: () => JSON.parse(JSON.stringify(config.accounts)), sharedCatalog: () => ({ token: config.localToken, accounts: config.accounts.filter(a => a.enabled && a.authType !== 'passthrough').map(({ id, name, modelMap }) => ({ id, name, modelMap })) }), setShared: accounts => { for (const account of accounts) {const old=shared.find(row=>row.id===account.id);if(old&&old.token!==account.token){health.delete(account.id);countHealth.delete(account.id);}} shared = accounts; }, status, save, saveValidated, route, importSettings, setup, handle, clientEnv, modelEnvForSession, models, configuredTarget, sessions, setSessionRoute, reset: () => { health.clear(); countHealth.clear(); modelHealth.clear(); return status(); } };
}
module.exports = { createRouter, parseEnvInput };
