const { isEffort, sessionEffort } = require('./reasoning-effort');
const { cooldownSeconds } = require('./route-policy');
const { createRelayClient } = require('../node/relay');
const { createAccountVault } = require('./account-vault');
const claudeCredentials = require('./claude-credentials');
const { accountEmail, fingerprint, accountId, issued, expiresSoon, renewCodex, codexCredentials } = require('./codex-credentials');
const { createHarnessProviders, isHarness } = require('./harness-providers');
const codexUsage = require('./codex-usage');

function createAccountPool({ accounts, codex, claude = { read: () => null }, renewClaude = claudeCredentials.renewClaude, identity, peers, dir, secret, fallbackSecret, coordination = null, subscriptionBridge = null, harness: harnessOptions, relayClient = createRelayClient, renew = renewCodex, usage = codexUsage.fetchUsage, now = Date.now }) {
  const vault = createAccountVault({ dir, secret, fallbackSecret, nodeId: identity().id, now });
  const transport = require('./account-transport').createAccountTransport(secret);
  const sources = new Map(), refreshing = new Map();
  let updating = null;
  const harness = harnessOptions && createHarnessProviders({ ...harnessOptions, dir, identity, sources });
  const catalog = () => ({ claude: accounts.sharedCatalog(), codex: codex.catalog() });
  const capability = () => harness ? {...catalog(), harness:harness.catalog()} : catalog();
  async function configureHarness(engine, id, input) {
    if (!harness) throw Error('代理发现未启用');
    await harness.configure(engine, id, input);
    install();
  }
  function localProxies() {
    // Only the origin can attest that a loopback account is its built-in bridge.
    // Never infer this from a display name, port or URL alone.
    return accounts.exportAccounts().map(account => {
      if (!subscriptionBridge?.token || account.token !== subscriptionBridge.token || account.authType !== 'bearer') return account;
      const url = new URL(account.url);
      if (url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname) ||
          url.port !== String(subscriptionBridge.port) || url.pathname.replace(/\/$/, '') !== '/codex-subscription' || url.search || url.hash) return account;
      return { ...account, panelSubscription: true };
    });
  }
  function observe() {
    vault.observe({ label: identity().label, claude: localProxies(), codex: codex.read() });
    for(const auth of claude.readAll?.() || [claude.read()])if(auth)vault.importClaude(auth);
    for(const auth of codex.readAll?.() || [])if(auth)vault.importCodex(auth);
  }
  const origins = () => Object.entries(vault.origins()).map(([id, row]) => ({ id, ...row.payload }));
  const loopback = url => { try { const host = new URL(url).hostname; return ['localhost', '[::1]', '[::]', '0.0.0.0'].includes(host) || host.endsWith('.localhost') || /^127\./.test(host) || host.startsWith('[::ffff:127.'); } catch { return true; } };
  function install() {
    accounts.requirePool?.(Object.keys(vault.claudeAccounts()).length>0);
    for (const source of origins()) vault.importCodex(source.codex, { origin: source.id });
    const seen = new Set(accounts.exportAccounts().filter(a => a.enabled).map(a => fingerprint(JSON.stringify([a.url, a.authType, a.token, a.delegateAccount || '']))));
    const shared = origins().sort((a, b) => a.id.localeCompare(b.id)).filter(source => source.id !== identity().id).flatMap(source => (source.claude || []).map(account => {
      const localBridge = account.panelSubscription === true && subscriptionBridge?.token && account.authType === 'bearer'
        && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+\/codex-subscription\/?$/i.test(account.url);
      const bridge = !localBridge && loopback(account.url), live = sources.get(source.id);
      return {
        ...account, id: `cluster:${source.id}:${account.id}`, name: `${account.name} · ${source.label || source.id}`,
        routeName: account.name, ...(bridge && {via:[source.label || source.id]}),
        sourceNode: source.id, shared: true, replicated: !bridge, requiresBridge: bridge,
        ...(localBridge ? { url: `http://127.0.0.1:${subscriptionBridge.port}/codex-subscription`,
          token: subscriptionBridge.token, authType: 'bearer', env: {}, delegateAccount: undefined } : {}),
        ...(bridge ? { enabled: account.enabled && !!live, url: live?.url || account.url, authType: 'bearer', token: live?.catalog?.claude?.token || '', delegateAccount: account.id, env: {}, unavailableReason: live ? '' : '账号依赖来源机器上的本地桥接服务；请连接该服务或在目标机器部署桥接' } : {}),
      };
    }));
    // Only active routes enter the proxy. Discovery alone must not change a
    // terminal that currently runs without any managed account.
    for (const row of harness?.accounts('claude') || []) if (row.enabled) {
      shared.push({ ...row, ...harness.route('claude',row.id), authType:'bearer',
        env:{ANTHROPIC_MODEL:row.providerModel}, modelMap:{} });
    }
    accounts.setShared([...claudeEntries().map(entry => ({ id:entry.key, name:entry.label, url:'https://api.anthropic.com', token:entry.auth.claudeAiOauth.accessToken, authType:'oauth', modelMap:{}, env:{}, enabled:claudeCredentials.available(entry.auth,now()), managed:true, shared:true, mode:'subscription', sourceNode:entry.source, replicated:true })), ...shared.filter(account => { if (account.panelSubscription) return true; const key = fingerprint(JSON.stringify([account.url, account.authType, account.token, account.delegateAccount || ''])); if (seen.has(key)) return false; if (account.enabled) seen.add(key); return true; })]);
    const claudeRouting = vault.preference('claude-routing');
    const localPrefix = 'cluster:' + identity().id + ':';
    const localClaudeId = id => typeof id === 'string' && id.startsWith(localPrefix) ? id.slice(localPrefix.length) : id;
    if (claudeRouting) accounts.applyPoolRouting?.({ ...claudeRouting, selected: localClaudeId(claudeRouting.selected || ''), order: Array.isArray(claudeRouting.order) ? claudeRouting.order.map(localClaudeId) : [] });
    for (const localClaude of claude.readAll?.() || [claude.read()]) {
      if (!localClaude?.claudeAiOauth?.refreshToken) continue;
      const id = claudeCredentials.claudeAccountId(localClaude);
      const fresh = vault.rotation(id)?.auth;
      if (fresh && fresh !== localClaude && vault.matchesPrevious(id, localClaude)) claude.updated?.(localClaude, fresh);
    }
    for (const localAuth of codex.readAll?.() || [codex.read()]) {
      if (!localAuth?.tokens?.access_token || !localAuth.tokens.refresh_token) continue;
      const id = accountId(localAuth, 'chatgpt');
      const fresh = vault.rotation(id)?.auth;
      if (fresh && fresh !== localAuth && vault.matchesPrevious(id, localAuth)) codex.updated?.(localAuth, fresh);
    }
  }
  function exchange(snapshot) {
    observe(); if (snapshot) vault.merge(snapshot); install();
    return { snapshot: vault.export(), capability: capability() };
  }
  function exchangeWire(message) {
    const input = transport.receive(message, 'exchange.request');
    const reply = result => transport.packet(result, message, 'exchange.reply');
    if (typeof input?.ifUnchanged === 'string') {
      observe();
      if (input.ifUnchanged !== vault.generation()) return reply({ needFull: true });
      return reply({ unchanged: true, capability: capability(), generation: vault.generation() });
    }
    return reply({ ...exchange(input), generation: vault.generation() });
  }
  async function refreshWire({ publicKey, credentialVersion, ...request }) {
    const result = await refreshAtLeader(request);
    return transport.packet(result, { publicKey, credentialVersion }, 'refresh.reply');
  }
  async function syncPeer({ id, label, peer }) {
    try {
      const key = await peer.call('accounts.key', {}, { timeout: 3000 });
      const send = async payload => {
        const packet = await peer.call('accounts.exchange', transport.packet(payload, key, 'exchange.request'), { timeout: 5000 });
        return transport.receive(packet, 'exchange.reply', key);
      };
      // Both sides must confirm an unchanged generation over the encrypted
      // channel. Never acknowledge a newer local write that raced this request.
      const previous = sources.get(id);
      const local = vault.generation();
      const conditional = previous?.peer === peer && previous.local === local && previous.remote;
      let result = conditional ? await send({ ifUnchanged: previous.remote }) : null;
      if (!result || result.needFull) {
        result = await send(vault.export());
        vault.merge(result.snapshot);
      } else if (!result.unchanged || result.generation !== previous.remote) throw new Error('共享账号同步版本无效');
      const relay = previous?.peer === peer ? previous.relay : relayClient(peer);
      sources.set(id, { local, remote: result.generation, catalog: result.capability, label: label || id, peer, relay, url: await relay.url() });
      return true;
    } catch { if (sources.get(id)?.peer === peer) sources.delete(id); return false; }
  }
  async function refresh() {
    if (updating) return updating;
    updating = (async () => {
      observe();
      const connected = peers();
      for (const id of sources.keys()) if (!connected.some(peer => peer.id === id)) sources.delete(id);
      await Promise.all(connected.map(syncPeer)); install();
    })().finally(() => { updating = null; });
    return updating;
  }
  function claudeEntries() {
    return Object.values(vault.claudeAccounts()).filter(row => !row.deleted && row.enabled).map(row => ({ key:row.id, source:row.origin, label:row.name, auth:vault.credential(row.id,row.auth) }));
  }
  const sortByOrder = (list, order) => {
    if (!Array.isArray(order) || !order.length) return list;
    const rank = new Map(order.map((id, i) => [id, i]));
    return [...list].sort((a, b) => (rank.has(a.id) ? rank.get(a.id) : 1e9) - (rank.has(b.id) ? rank.get(b.id) : 1e9));
  };
  function setClaudeRouting(input) {
    const current = claudeStatus(), prev = vault.preference('claude-routing') || {};
    const mode = input.mode !== undefined ? input.mode : current.mode;
    const selected = input.selected !== undefined ? (input.selected || '') : (current.selected || '');
    if (!['manual','failover','round-robin'].includes(mode)) throw new Error('Claude 路由模式无效');
    const list = current.accounts, account = list.find(row => row.id === selected);
    if (selected && (!account || !account.enabled) || mode === 'manual' && !selected) throw new Error('请选择启用的 Claude 账号');
    const toGlobal = id => { const row = list.find(item => item.id === id); return row ? globalAccountId('claude',row) : id; };
    let order = Array.isArray(prev.order) ? prev.order : [];
    if (input.order !== undefined) {
      if (!Array.isArray(input.order)) throw new Error('账号优先级顺序必须是数组');
      order = [...new Set(input.order.filter(id => typeof id === 'string' && id))].slice(0, 200).map(toGlobal);
    }
    vault.preference('claude-routing', { mode, selected: selected ? toGlobal(selected) : '', order });
    install();
  }
  function claudeStatus() {
    const status = accounts.status();
    const local = new Set(localProxies().filter(a=>!a.panelSubscription && loopback(a.url)).map(a=>a.id));
    const list = [...status.accounts.filter(row => !row.managed && !row.harness).map(row=>({
      ...row, routeName:row.routeName || row.name, ...(local.has(row.id) && {via:[identity().label || identity().id]})
    })), ...Object.values(vault.claudeAccounts()).filter(row => !row.deleted).map(row => {
      const auth = vault.credential(row.id, row.auth);
      return { id:row.id, name:row.name, origin:row.origin, enabled:row.enabled, mode:'subscription', managed:true, available:claudeCredentials.available(auth,now()), renewable:!!auth.claudeAiOauth.refreshToken, expiresAt:auth.claudeAiOauth.expiresAt ? new Date(auth.claudeAiOauth.expiresAt).toISOString() : '' };
    })];
    // A native config can change between proxy refreshes. Use its current
    // membership and authorization, retaining health only on active routes.
    const active = new Map(status.accounts.filter(row=>row.harness).map(row=>[row.id,row]));
    for (const row of harness?.accounts('claude') || []) {
      list.push(row.enabled ? {...active.get(row.id),...row} : row);
    }
    return { ...status, mode:status.mode==='manual'&&!status.selected&&status.accounts.length ? 'failover' : status.mode, accounts: sortByOrder(list.map(row => ({...row, ...accountPreferences('claude',row)})), status.order) };
  }
  function importClaude(auth, name) { vault.importClaude(auth || claude.read(), { name, explicit:true }); install(); return claudeStatus(); }
  function configureClaude(id, input) { vault.configureClaude(id,{name:input.name,enabled:input.enabled,deleted:input.deleted}); install(); return claudeStatus(); }
  async function prepareClaude() {
    observe(); install();
    await Promise.all(claudeEntries().filter(entry => claudeCredentials.expiresSoon(entry.auth,now()) && entry.auth.claudeAiOauth.refreshToken).map(entry => renewEntry(entry,false).catch(() => {})));
    install();
  }
  function codexEntries(mode, mixed = false) {
    const order = routing().order || [];
    const rank = new Map(order.map((id, i) => [id, i]));
    const entries = Object.values(vault.codexAccounts()).filter(row => !row.deleted && row.enabled && (mixed || row.mode === mode)).map(row => ({ key: row.id, source: row.origin, label: accountEmail(row.auth) || row.name, mode:row.mode, auth: vault.credential(row.id, row.auth) }));
    if (mixed && harness) for (const row of harness.accounts('codex')) {
      if (!row.enabled) continue;
      const { token, url } = harness.route('codex',row.id);
      entries.push({key:row.id, label:row.name, source:row.sourceNode, mode:'api-key', harness:true,
        providerModel:row.providerModel, auth:{OPENAI_API_KEY:token,base_url:url}});
    }
    return entries.sort((a, b) => (rank.has(a.key) ? rank.get(a.key) : 1e9) - (rank.has(b.key) ? rank.get(b.key) : 1e9) || a.key.localeCompare(b.key));
  }
  const routing = () => ({ mode: 'round-robin', selected: '', order: [], ...(vault.preference('codex-routing') || {}) });
  const codexEnabled = id => isHarness(id) ? harness?.accounts('codex').some(row=>row.enabled && row.id===id) :
    Object.values(vault.codexAccounts()).some(row=>row.id===id && !row.deleted && row.enabled);
  function setRouting(input) {
    const current = routing();
    const mode = input.mode !== undefined ? input.mode : current.mode;
    const selected = input.selected !== undefined ? (input.selected || '') : (current.selected || '');
    if (!['manual', 'failover', 'round-robin'].includes(mode)) throw new Error('Codex 路由模式无效');
    if (selected && !codexEnabled(selected)) throw new Error('选中账号不存在或已停用');
    if (mode === 'manual' && !selected) throw new Error('请选择要固定使用的 Codex 账号');
    let order = Array.isArray(current.order) ? current.order : [];
    if (input.order !== undefined) {
      if (!Array.isArray(input.order)) throw new Error('账号优先级顺序必须是数组');
      order = [...new Set(input.order.filter(id => typeof id === 'string' && id))].slice(0, 200);
    }
    vault.preference('codex-routing', { mode, selected, order });
  }
  function pinCodex(sessionId, id) {
    if (typeof sessionId !== 'string' || !/^[\w.-]{1,100}$/.test(sessionId)) throw new Error('会话 ID 无效');
    if (id && !codexEnabled(id)) throw new Error('Codex 账号不存在或已停用');
    vault.preference('codex-pin:' + sessionId, id ? { accountId: id, manual: true } : { accountId: '', manual: true, followGlobal: true });
  }
  const routeFor = (entry, mode) => ({
    id: entry.key + ':' + fingerprint(entry.auth.tokens?.access_token || entry.auth.OPENAI_API_KEY).slice(0, 16), accountId: entry.key,
    ...(entry.harness ? { harness:true } : {}), ...accountPreferences('codex',{id:entry.key,providerModel:entry.providerModel}),
    sourceNode: entry.source, label: entry.label, mode: routing().mode, authMode:entry.mode,
    upstream:entry.mode === 'api-key' ? entry.auth.base_url || 'https://api.openai.com/v1' : 'https://chatgpt.com/backend-api/codex',
    headers: codexCredentials(entry.auth, entry.mode || mode),
  });
  function codexRoute(mode, sessionId = '', excluded = [], forced = '', { subscriptionOnly = false, historyAccount, refusedAccounts } = {}) {
    const config = routing(), pin = sessionId && vault.preference('codex-pin:' + sessionId);
    const explicit = pin?.followGlobal ? '' : pin?.manual ? pin.accountId : forced;
    let candidates = codexEntries(mode, !subscriptionOnly).map(entry => routeFor(entry, mode)).filter(route => route.headers && !excluded.includes(route.id) && (explicit || config.mode === 'manual' || (vault.preference('codex-health:' + route.accountId)?.cooldownUntil || 0) <= now()));
    if (refusedAccounts?.size) {
      // A history refusal applies to the logical account, even after token rotation.
      if (explicit || subscriptionOnly || config.mode !== 'failover') return null;
      candidates = candidates.filter(row => !refusedAccounts.has(row.accountId));
    }
    if (explicit) candidates = candidates.filter(route => route.accountId === explicit).map(route => ({ ...route, explicit: true }));
    else if (!subscriptionOnly && config.mode !== 'round-robin') {
      // A configured provider on either side requires an explicit selection or backup order.
      const selectedProvider = isHarness(config.selected);
      candidates = candidates.filter(row => row.accountId === config.selected ||
        (!selectedProvider && !row.harness) || (config.mode === 'failover' && config.order.includes(row.accountId)));
    } else candidates = candidates.filter(row => !row.harness);
    if (!candidates.length) return null;
    if (explicit) return candidates[0];
    const selected = candidates.find(route => route.accountId === config.selected);
    if (config.mode === 'manual') return selected || null;
    if (historyAccount && !subscriptionOnly && config.mode === 'failover') {
      const previous = candidates.find(route => route.accountId === historyAccount);
      if (previous) return previous;
    }
    const sticky = pin && candidates.find(route => route.accountId === pin.accountId);
    if (sticky) return sticky;
    if (config.mode === 'failover') return selected || candidates[0];
    let hash = 0; for (const char of sessionId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return candidates[hash % candidates.length];
  }
  function accepted(route, sessionId) {
    const id = route?.accountId; if (!id) return;
    if (sessionId && /^[\w.-]{1,100}$/.test(sessionId)) { const old = vault.preference('codex-pin:' + sessionId); if (!old?.manual && old?.accountId !== id) vault.preference('codex-pin:' + sessionId, { accountId: id, manual: !!route.explicit }); }
    const health = vault.preference('codex-health:' + id); if (health?.cooldownUntil) vault.preference('codex-health:' + id, { cooldownUntil: 0, lastStatus: 200 });
  }
  function rejected(route, status, retryAfter) {
    const id = route?.accountId; if (!id) return;
    const seconds = cooldownSeconds(status, retryAfter, now());
    vault.preference('codex-health:' + id, { lastStatus: status, cooldownUntil: now() + seconds * 1000 });
  }
  // Provider-reported quota per subscription. Exhausted accounts cool down until their reset,
  // revoked ones until re-authorized, so failover skips them before a request is wasted.
  async function checkCodexUsage(id, { renewed = false } = {}) {
    const row = vault.codexAccounts()[id];
    if (!row || row.deleted || row.mode !== 'chatgpt') return null;
    const auth = vault.credential(row.id, row.auth), headers = codexCredentials(auth, 'chatgpt');
    if (!headers) return null;
    const result = codexUsage.summarizeUsage(await usage(headers), now());
    // A rejected access token may still have a valid refresh grant: renew once before calling it revoked.
    if (result.revoked && !renewed && auth.tokens?.refresh_token) {
      const entry = codexEntries('chatgpt').find(item => item.key === id);
      if (entry) { try { await renewEntry(entry, true); return checkCodexUsage(id, { renewed: true }); } catch (error) { result.renewError = String(error.message || '').slice(0, 200); } }
    }
    if (result.error) return result;
    vault.preference('codex-usage:' + id, result);
    const health = vault.preference('codex-health:' + id) || {};
    if (result.revoked) vault.preference('codex-health:' + id, { lastStatus: result.status, cooldownUntil: now() + cooldownSeconds(result.status) * 1000, source: 'usage' });
    else if (result.limitReached) vault.preference('codex-health:' + id, { lastStatus: 429, cooldownUntil: result.resetAt > now() ? result.resetAt : now() + 3600 * 1000, source: 'usage' });
    else if (health.source === 'usage' || [401, 403].includes(health.lastStatus)) vault.preference('codex-health:' + id, { cooldownUntil: 0, lastStatus: 200 });
    return result;
  }
  async function refreshCodexUsage({ maxAge = 5 * 60 * 1000 } = {}) {
    const stale = Object.values(vault.codexAccounts()).filter(row => !row.deleted && row.enabled && row.mode === 'chatgpt' && now() - (vault.preference('codex-usage:' + row.id)?.checkedAt || 0) >= maxAge);
    await Promise.all(stale.map(row => checkCodexUsage(row.id).catch(() => null)));
  }
  // Local Claude proxies acquire an owner-qualified ID on peers. Subscriptions and
  // Codex accounts already have a stable pool ID. Each preference merges independently.
  function globalAccountId(engine, row) {
    return engine === 'claude' && !row.managed && !row.shared ? 'cluster:' + identity().id + ':' + row.id : row.id;
  }
  function accountModel(engine, row) {
    if (!row) return '';
    const stored = vault.preference('account-model:' + engine + ':' + globalAccountId(engine, row));
    if (stored || !isHarness(row.id)) return stored || '';
    return row.providerModel || harness?.accounts(engine).find(p => p.id === row.id)?.providerModel || '';
  }
  function storedEffort(key) {
    const value = vault.preference(key);
    return isEffort(value) ? value : '';
  }
  function accountEffort(engine, row) {
    return row ? storedEffort('account-effort:' + engine + ':' + globalAccountId(engine, row)) : '';
  }
  function accountPreferences(engine, row) {
    return { preferredModel: accountModel(engine, row), preferredEffort: accountEffort(engine, row) };
  }
  // Omitted fields stay untouched, including when another node just updated one.
  function savePreferences(engine, scope, suffix, model, effort) {
    if (model === undefined && effort === undefined) throw new Error('请指定模型或推理强度');
    if (model !== undefined) validateModel(model);
    if (effort !== undefined) sessionEffort(engine, effort);
    if (model !== undefined) vault.preference(scope + '-model:' + suffix, model);
    if (effort !== undefined) vault.preference(scope + '-effort:' + suffix, effort);
  }
  function setAccountModel(engine, id, model, effort) {
    const rows = engine === 'claude' ? claudeStatus().accounts : engine === 'codex' ? codexStatus().accounts : [];
    const row = rows.find(item => item.id === id);
    if (!row) throw new Error('账号不存在');
    savePreferences(engine, 'account', engine + ':' + globalAccountId(engine, row), model, effort);
    return { engine, accountId: id, ...accountPreferences(engine, row) };
  }
  function validateModel(model) {
    if (typeof model !== 'string' || model && !/^[\w.\/:\[\]-]{1,100}$/.test(model)) throw new Error('模型名称无效');
  }
  const DEFAULT_MODEL_ENGINES = ['claude', 'codex'];
  const defaultModels = () => Object.fromEntries(DEFAULT_MODEL_ENGINES.map(engine => [engine, vault.preference('default-model:' + engine) || '']));
  const defaultEffort = engine => storedEffort('default-effort:' + engine);
  const defaults = () => ({ ...defaultModels(), efforts: Object.fromEntries(DEFAULT_MODEL_ENGINES.map(engine => [engine, defaultEffort(engine)])) });
  function setDefaultModel(engine, model, effort) {
    if (!DEFAULT_MODEL_ENGINES.includes(engine)) throw new Error('引擎无效');
    savePreferences(engine, 'default', engine, model, effort);
    return defaults();
  }
  function codexStatus() {
    const pins = Object.entries(vault.preferences()).filter(([key]) => key.startsWith('codex-pin:'));
    const routes = Object.fromEntries(pins.map(([key, row]) => [key.slice(10), row.value?.accountId || '']));
    const manualRoutes = Object.fromEntries(pins.filter(([, row]) => row.value?.manual && row.value.accountId).map(([key, row]) => [key.slice(10), row.value.accountId]));
    const current = routing();
    const list = Object.values(vault.codexAccounts()).filter(row => !row.deleted).map(row => {
      const auth = vault.credential(row.id, row.auth), health = vault.preference('codex-health:' + row.id) || {};
      let expiresAt = ''; try { const exp = JSON.parse(Buffer.from(auth.tokens.access_token.split('.')[1], 'base64url')).exp; if (exp) expiresAt = new Date(exp * 1000).toISOString(); } catch {}
      return { id: row.id, name: row.name, ...accountPreferences('codex',row), email:row.mode==='chatgpt'?accountEmail(auth):'', origin: row.origin, enabled: row.enabled, mode: row.mode, usage: vault.preference('codex-usage:' + row.id) || null, url:auth.base_url || (row.mode === 'api-key' ? 'https://api.openai.com/v1' : ''), available: !!codexCredentials(auth, row.mode), renewable: !!auth.tokens?.refresh_token, expiresAt, lastRefresh: auth.last_refresh || '', ...health };
    });
    for (const row of harness?.accounts('codex') || []) {
      list.push({...row, ...accountPreferences('codex',row), ...vault.preference('codex-health:' + row.id)});
    }
    return { ...current, routes, manualRoutes, accounts: sortByOrder(list, current.order) };
  }
  function importCodex(auth, name) {
    if (!auth || typeof auth !== 'object' || Array.isArray(auth) || Buffer.byteLength(JSON.stringify(auth)) > 100000 || (!auth.tokens?.access_token && !auth.OPENAI_API_KEY)) throw new Error('请选择有效的 Codex auth.json 登录文件');
    if (name !== undefined && (typeof name !== 'string' || name.length > 100)) throw new Error('账号名称最多 100 个字');
    if (auth.base_url) {
      let target; try { target = new URL(auth.base_url); } catch { throw new Error('代理地址无效'); }
      if (!['http:','https:'].includes(target.protocol) || target.username || target.password || target.search || target.hash) throw new Error('代理地址应为无凭证、无查询参数的 HTTP(S) 地址');
      auth = { ...auth, base_url:target.href.replace(/\/$/,'') };
    }
    if (auth.OPENAI_API_KEY && (typeof auth.OPENAI_API_KEY !== 'string' || /[\r\n]/.test(auth.OPENAI_API_KEY))) throw new Error('代理 Token 无效');
    vault.importCodex(auth, { name, explicit: true }); install(); return codexStatus();
  }
  function configureCodex(id, input) {
    const patch = {name:input.name,enabled:input.enabled,deleted:input.deleted};
    if (input.url !== undefined || input.token !== undefined) {
      const row=vault.codexAccounts()[id]; if (!row || row.mode!=='api-key') throw new Error('只有代理 / API 账号可以修改地址与 Token');
      const token=input.token || row.auth.OPENAI_API_KEY;
      let url;try{url=new URL(input.url || row.auth.base_url || 'https://api.openai.com/v1');}catch{throw new Error('代理地址无效');}
      if (!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||typeof token!=='string'||!token||/[\r\n]/.test(token))throw new Error('代理地址或 Token 无效');
      patch.proxyAuth={...row.auth,OPENAI_API_KEY:token,base_url:url.href.replace(/\/$/,'')};
    }
    vault.configureCodex(id, patch); if ((input.deleted || input.enabled === false) && routing().selected === id) setRouting({ mode: 'round-robin', selected: '' }); return codexStatus();
  }
  async function replicateQuorum() {
    const votes = 1 + (await Promise.all(peers().map(syncPeer))).filter(Boolean).length;
    if (coordination && votes < coordination.required()) throw new Error('共享账号更新尚未同步到多数节点，暂不继续刷新登录');
  }
  // The elected coordinator owns rotation, but may need another full node's egress.
  async function renewWire(source, message) {
    const request = transport.receive(message, 'renew.request');
    if (!coordination?.authorizeRenew?.(source, request.term)) throw new Error('只有当前主节点可以委托账号刷新');
    const lease = vault.lease(request.id);
    if (!lease || lease.holder !== source || lease.until <= now()) throw new Error('账号刷新委托租约无效');
    const pending = refreshing.get(request.id) || (async () => {
      const entry = codexEntries('chatgpt').find(item => item.key === request.id);
      if (!entry) throw new Error('共享账号不存在');
      if (fingerprint(entry.auth.tokens.access_token).slice(0, 16) !== request.expected) return { snapshot: vault.export() };
      const fresh = await renew(entry.auth);
      // Save on the egress node before replying: a lost reply must not lose a rotated grant.
      vault.rotate(entry.key, fresh, entry.auth); await codex.updated?.(entry.auth, fresh); install();
      return { snapshot: vault.export() };
    })().finally(() => refreshing.delete(request.id));
    refreshing.set(request.id, pending);
    return transport.packet(await pending, message, 'renew.reply');
  }
  async function renewWithEgress(entry) {
    let failure;
    try { return await renew(entry.auth); } catch (error) { failure = error; }
    if (!coordination || failure.status === 400 || failure.status === 401) throw failure;
    const connected = peers().slice().sort((a, b) => Number(b.id === entry.source) - Number(a.id === entry.source));
    for (const { id, peer } of connected) {
      if (!coordination.canRefresh()) throw new Error('账号刷新主节点已切换，请稍后重试');
      try {
        const key = await peer.call('accounts.key', {}, { timeout: 3000 });
        const input = { id: entry.key, expected: fingerprint(entry.auth.tokens.access_token).slice(0, 16), term: coordination.term() };
        const result = await peer.call('accounts.renew', transport.packet(input, key, 'renew.request'), { timeout: 20000 });
        vault.merge(transport.receive(result, 'renew.reply', key).snapshot);
        const fresh = vault.credential(entry.key, entry.auth);
        if (fresh.tokens.access_token === entry.auth.tokens.access_token) throw new Error('出网节点未返回更新后的登录');
        return fresh;
      } catch (error) { failure = error; }
    }
    throw failure;
  }
  async function refreshAtLeader({ id, expected = '', force = false }) {
    if (coordination && !coordination.canRefresh()) throw new Error('当前节点没有账号刷新租约');
    if (refreshing.has(id)) return refreshing.get(id);
    const pending = (async () => {
      observe();
      const isClaude = id.startsWith('claude-sub:');
      const entry = (isClaude ? claudeEntries() : codexEntries('chatgpt')).find(item => item.key === id);
      if (!entry) throw new Error('共享账号不存在');
      const currentHash = fingerprint(isClaude ? entry.auth.claudeAiOauth.accessToken : entry.auth.tokens.access_token).slice(0, 16);
      if (expected && expected !== currentHash || !force && !(isClaude ? claudeCredentials.expiresSoon(entry.auth, now()) : expiresSoon(entry.auth, now()))) return { snapshot: vault.export() };
      const lease = vault.lease(id);
      if (lease?.until > now() && lease.holder !== identity().id) throw new Error('其他节点正在刷新此共享登录，请稍后重试');
      vault.claim(id, now() + 60000);
      await replicateQuorum();
      if (coordination && !coordination.canRefresh()) throw new Error('账号刷新主节点已切换，请稍后重试');
      try {
        const auth = await (isClaude ? renewClaude(entry.auth) : renewWithEgress(entry));
        // Persist the rotated refresh token even if leadership changed during
        // the HTTP exchange. Dropping it would lose the grant entirely.
        vault.rotate(id, auth, entry.auth);
        if (isClaude) await claude.updated?.(entry.auth, auth); else await codex.updated?.(entry.auth, auth);
        await replicateQuorum();
        return { snapshot: vault.export() };
      } finally { vault.claim(id, 0); await Promise.all(peers().map(syncPeer)); install(); }
    })().finally(() => refreshing.delete(id));
    refreshing.set(id, pending); return pending;
  }
  async function renewEntry(entry, force) {
    const request = { id: entry.key, expected: fingerprint(entry.auth.claudeAiOauth?.accessToken || entry.auth.tokens?.access_token).slice(0, 16), force };
    let response;
    if (!coordination || coordination.canRefresh()) response = await refreshAtLeader(request);
    else {
      const packet = await coordination.refresh({ ...request, ...transport.identity() });
      response = transport.receive(packet, 'refresh.reply');
    }
    vault.merge(response.snapshot); vault.preference('codex-health:' + entry.key, { cooldownUntil: 0, lastStatus: 200 }); install();
  }
  async function resolveCodex(mode, sessionId = '', excluded = [], forced = '', options = {}) {
    // Background sync owns peer I/O. A healthy local credential must not wait
    // for every peer to acknowledge a snapshot on each model request.
    if (coordination && codexRoute(mode, sessionId, excluded, forced, options)) { observe(); install(); }
    else await refresh();
    // An auth rejection may mean revocation before JWT expiry. Refresh once
    // for that token generation; retries never loop indefinitely.
    if (mode === 'chatgpt' && excluded.length) {
      const rejected = codexEntries(mode).find(entry => [401, 403].includes(vault.preference('codex-health:' + entry.key)?.lastStatus) && excluded.includes(routeFor(entry, mode).id) && excluded.filter(id => id.startsWith(entry.key + ':')).length < 2);
      if (rejected?.auth.tokens.refresh_token) { try { await renewEntry(rejected, true); } catch {} }
    }
    const select = () => codexRoute(mode, sessionId, excluded, forced, options);
    const selected = select();
    if (selected && selected.authMode !== 'chatgpt') return selected;
    const entries = codexEntries('chatgpt');
    if (selected) {
      const entry = entries.find(item => item.key === selected.accountId);
      if (entry?.auth.tokens.refresh_token && expiresSoon(entry.auth, now())) {
        try { await renewEntry(entry, false); return select(); } catch { /* The access token is still valid. */ }
      }
      return selected;
    }
    const pin = sessionId && vault.preference('codex-pin:' + sessionId), config = routing();
    const explicit = pin?.followGlobal ? '' : pin?.manual ? pin.accountId : forced;
    const required = explicit || (config.mode === 'manual' && config.selected);
    const failed = [];
    for (const entry of entries) {
      if (!entry.auth.tokens.refresh_token || (required && required !== entry.key) || excluded.some(id => id.startsWith(entry.key + ':'))) continue;
      if (!required && (vault.preference('codex-health:' + entry.key)?.cooldownUntil || 0) > now()) continue;
      try { await renewEntry(entry, false); }
      catch (error) {
        const status = Number(error.status);
        if ([400, 401, 403].includes(status)) rejected({ accountId: entry.key }, status === 400 ? 401 : status);
        failed.push(entry.label || entry.key.slice(-8));
        continue;
      }
      const usable = select();
      if (usable) return usable;
    }
    if (failed.length) throw Object.assign(new Error('共享登录刷新失败'), { failedAccounts: failed });
    return null;
  }
  // A previous success is only a preference. Re-check membership, relay
  // health and the current token for every request, including retries.
  function egress(excluded, preferred) {
    const candidates = [...sources].filter(([id, source]) => !excluded.includes(id) &&
      !source.peer.closed && !source.relay.health?.().cooling && source.catalog?.codex?.token);
    const candidate = candidates.find(([id]) => id === preferred) ||
      candidates.sort(([a], [b]) => a.localeCompare(b))[0];
    return candidate ? { id: candidate[0], url: candidate[1].url, token: candidate[1].catalog.codex.token } : null;
  }
  function status() {
    const online = new Set([identity().id, ...peers().map(peer => peer.id)]);
    return origins().map(source => ({ id: source.id, label: source.label || source.id, local: source.id === identity().id, online: online.has(source.id), replicated: true,
      relay: sources.get(source.id)?.relay.health?.(),
      claudeAccounts: (source.claude || []).filter(a => a.enabled).length + Object.values(vault.claudeAccounts()).filter(a=>!a.deleted&&a.enabled&&a.origin===source.id).length,
      bridgeAccounts: (source.claude || []).filter(a => a.enabled && loopback(a.url)).length,
      codexModes: ['chatgpt', 'api-key'].filter(mode => codexEntries(mode).some(entry => entry.source === source.id && codexCredentials(entry.auth, mode))),
    }));
  }
  for (const source of origins()) vault.importCodex(source.codex, { origin: source.id });
  observe(); install();
  accounts.setPreparation?.(prepareClaude);
  accounts.setRoutingObserver?.(input => { if (input.selected || input.mode!=='manual') setClaudeRouting(input); });
  return { harness, configureHarness, setClaudeRouting, observeNative: (source, input) => { for(const auth of (Array.isArray(input.claude)?input.claude:[input.claude]))if(auth)vault.importClaude(auth,{origin:source}); for(const auth of (Array.isArray(input.codex)?input.codex:[input.codex]))if(auth)vault.importCodex(auth,{origin:source}); install(); }, claudeStatus, importClaude, configureClaude, prepareClaude, catalog, egress, codexStatus, resetCodex: () => { for (const entry of Object.values(vault.codexAccounts())) vault.preference('codex-health:' + entry.id, { cooldownUntil: 0, lastStatus: 0 }); return codexStatus(); }, setRouting, pinCodex, defaultModels, defaultEffort, defaults, setDefaultModel, accountModel, accountEffort, accountPreferences, setAccountModel, checkCodexUsage, refreshCodexUsage, importCodex, configureCodex, accepted, rejected, exchange, exchangeWire, refreshWire, renewWire, exchangeKey: transport.identity, refresh, refreshAtLeader, resolveCodex, codexRoute, status, vault };
}
module.exports = { createAccountPool };
