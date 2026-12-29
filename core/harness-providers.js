'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');
const { createHarnessConfig, modelId } = require('./harness-config');
const { requestUpstream } = require('./upstreams');

const token = () => crypto.randomBytes(32).toString('hex');
const engines = ['claude','codex'];
const isHarness = id => typeof id === 'string' && /^harness-[a-f0-9]{24}$/.test(id);
const suffix = { claude:'messages', codex:'responses' };
const prefix = (scope,engine,id) => '/harness/' + scope + '/' + engine + '/' + id + '/v1';
const pick = (headers, names) => Object.fromEntries(names.filter(k => headers[k]).map(k => [k,headers[k]]));
function fail(res, code) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  const message = code === 422 ? '模型请求投递结果未知，请核对会话，未自动重发' :
    [401,403].includes(code) ? '请在来源电脑检查代理登录' : '配置的代理不可用（HTTP ' + code + '）';
  res.writeHead(code, {'content-type':'application/json'});
  res.end(JSON.stringify({error:{message}}));
}

function createHarnessProviders(options) {
  const { dir, port, identity, sources, transport, now = Date.now } = options;
  const { providers, credential } = createHarnessConfig(options);
  const file = path.join(dir,'panel-harness-providers.json');
  let grants = {};
  try { grants = JSON.parse(fs.readFileSync(file,'utf8')) || {}; } catch {}
  const localToken = token(), proofs = new Map(), pending = new Set();
  const keyOf = (engine,id) => engine + '/' + id;
  // Historical grants contain just the binding. Only a provider without a
  // configured model needs the verified fallback persisted alongside it.
  function localModel(engine,p) {
    const grant = grants[keyOf(engine,p.id)];
    return p.model || (grant?.binding === p.binding && modelId(grant.model) ? grant.model : '');
  }
  function authorized(engine,p) {
    if (!p) return false;
    const grant = grants[keyOf(engine,p.id)];
    return (grant?.binding || grant) === p.binding && !!localModel(engine,p);
  }
  // Rotate the per-provider relay grant independently of the real login.
  // Allow one overlap for peers in the middle of an account exchange.
  function proof(engine,p) {
    const key = keyOf(engine,p.id), current = proofs.get(key);
    if (current && current.until - now() > 30000) return current.value;
    const next = {value:token(),until:now()+60000,previous:current?.value,previousUntil:current?.until};
    proofs.set(key,next);
    return next.value;
  }
  function accepts(engine,p,auth) {
    if (!authorized(engine,p)) return false;
    const grant = proofs.get(keyOf(engine,p.id));
    return !!grant && (grant.until > now() && auth === 'Bearer ' + grant.value ||
      grant.previousUntil > now() && auth === 'Bearer ' + grant.previous);
  }
  // This list is ephemeral, only sent in encrypted account exchange. Never
  // advertise a peer's entries or export the Harness key to the vault.
  function catalog() {
    const result = [];
    for (const p of providers().values()) for (const engine of engines) {
      if (authorized(engine,p) && credential(p)) result.push({engine,id:p.id,name:p.name,configSource:p.source,model:localModel(engine,p),token:proof(engine,p)});
    }
    return result;
  }
  function candidates(engine,id,p) {
    const result = [];
    if (authorized(engine,p) && credential(p)) result.push({source:identity().id, label:identity().label, local:p});
    for (const [source,s] of [...sources].sort(([a],[b])=>a.localeCompare(b))) {
      if (s.peer.closed || s.relay.health?.().cooling || !Array.isArray(s.catalog?.harness)) continue;
      const entry = s.catalog.harness.find(row => row?.engine === engine && row.id === id);
      if (!entry || !/^[a-f0-9]{64}$/.test(entry.token) || !modelId(entry.model) || typeof entry.name !== 'string') continue;
      result.push({source, label:s.label, entry, base:s.url + prefix('source',engine,id)});
    }
    return result;
  }
  function accounts(engine) {
    const configured = providers(), ids = new Set(configured.keys());
    for (const s of sources.values()) if (Array.isArray(s.catalog?.harness)) {
      for (const item of s.catalog.harness) if (item?.engine === engine && isHarness(item.id)) ids.add(item.id);
    }
    const rows = [];
    for (const id of ids) {
      const p = configured.get(id), targets = candidates(engine,id,p), first = targets[0];
      if (!p && !first) continue;
      const info = first?.local || first?.entry || p;
      const source = p?.source || info.configSource;
      const configSource = ['claude','codex','deepseek'].includes(source) ? source : 'deepseek';
      rows.push({id, name:info.name.slice(0,100), harness:true, configSource, shared:true, enabled:!!first,
        localProvider:!!p, localEndpoint:p && new URL(p.base).origin, localEnabled:authorized(engine,p), providerModel:first?.entry?.model || localModel(engine,p),
        sourceNode:first?.source || identity().id, sourceLabels:targets.map(t=>t.label || t.source),
        mode:engine === 'codex' ? 'api-key' : 'proxy'});
    }
    return rows;
  }
  const route = (engine,id) => ({ url:'http://127.0.0.1:' + port + prefix('route',engine,id), token:localToken });

  function request(target, endpoint, body, headers, signal) {
    const p = target.local;
    const key = p ? credential(p) : target.entry.token;
    if (!key) throw Error('请先在来源电脑配置代理凭证');
    const url = new URL((p?.base || target.base) + '/' + endpoint);
    const safe = pick(headers,['content-type','accept','anthropic-version','anthropic-beta','openai-beta']);
    const header = p?.header || (p?.api === 'anthropic-messages' && !endpoint.startsWith('responses') ? 'x-api-key' : 'authorization');
    if (header === 'authorization') safe.authorization = 'Bearer ' + key;
    else if (header !== 'none') safe[header] = key;
    safe['accept-encoding'] = 'identity';
    if (body) safe['content-length'] = body.length;
    return new Promise((resolve,reject) => {
      const req = requestUpstream(transport,{ protocol:url.protocol, hostname:url.hostname.replace(/^\[|\]$/g,''), port:url.port || undefined,
        path:url.pathname, headers:safe, method:body ? 'POST':'GET', connectTimeout:3000, timeout:120000 }, response => {
        response.on('error',()=>{}); // including aborts between headers and pipe
        resolve(response);
      });
      const abort = () => { req.destroy(); reject(Error('配置的代理请求已取消或超时')); };
      signal.addEventListener('abort',abort,{once:true});
      req.on('error',error => reject(Object.assign(Error('配置的代理连接失败'),{
        notSent:error.delivery === 'not_sent' || (!error.delivery && !req.connected && error.code === 'ECONNREFUSED')
      })));
      req.end(body || Buffer.alloc(0));
    });
  }

  // Only explicit activation sends a minimal test. A provider declaring Chat
  // Completions is not necessarily usable with Messages or Responses.
  async function verify(engine,p) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),20000);
    async function probe(endpoint,input) {
      const current = providers().get(p.id);
      if (current?.binding !== p.binding || current.model !== p.model) throw Error('代理配置已变化，请重新验证');
      const headers = {'content-type':'application/json'};
      if (engine === 'claude') headers['anthropic-version'] = '2023-06-01';
      const body = input && Buffer.from(JSON.stringify(input));
      const response = await request({local:current},endpoint,body,headers,controller.signal);
      if (response.statusCode !== 200) { response.destroy(); throw Error('代理协议验证失败（HTTP ' + response.statusCode + '），请检查登录和模型'); }
      const chunks = []; let bytes = 0;
      for await (const chunk of response) {
        if ((bytes += chunk.length) > 1024*1024) throw Error('协议响应过大');
        chunks.push(chunk);
      }
      try { return JSON.parse(Buffer.concat(chunks)); } catch { throw Error('代理未返回有效的 JSON 响应'); }
    }
    try {
      let model = p.model;
      if (!model) {
        const list = await probe('models');
        if (Array.isArray(list?.data)) model = list.data.find(m=>modelId(m?.id))?.id;
        if (!model) throw Error('代理未返回可用的模型，请先在原工具中设置模型');
      }
      const input = engine === 'claude' ? {model,max_tokens:1,messages:[{role:'user',content:'OK'}]} :
        {model,input:'OK',max_output_tokens:16,store:false};
      const value = await probe(suffix[engine],input);
      if (value?.error || !(engine === 'claude' ? value?.type === 'message' : value?.object === 'response')) throw Error('该代理未返回 ' + suffix[engine] + ' 协议响应');
      return model;
    } finally { clearTimeout(timer); controller.abort(); }
  }
  async function configure(engine,id,patch) {
    const p = providers().get(id);
    if (!engines.includes(engine) || !p) throw Error('请在配置代理的来源电脑上操作');
    if (typeof patch?.enabled !== 'boolean' || Object.keys(patch).length !== 1) throw Error('配置的代理仅支持启用或停用');
    const key = keyOf(engine,id);
    if (pending.has(key)) throw Error('代理正在验证，请稍后重试');
    if (patch.enabled ? authorized(engine,p) : !grants[key]) return;
    pending.add(key);
    try {
      let model;
      if (patch.enabled) {
        model = await verify(engine,p);
        const current = providers().get(id);
        if (current?.binding !== p.binding || current.model !== p.model) throw Error('代理配置已变化，请重新验证');
      }
      const next = {...grants};
      if (patch.enabled) next[key] = p.model ? p.binding : {binding:p.binding,model};
      else delete next[key];
      atomicWriteJson(file,next);
      grants = next;
      proofs.delete(key);
    } finally { pending.delete(key); }
  }

  async function handle(req,res) {
    const match = /^\/harness\/(route|source)\/(claude|codex)\/(harness-[a-f0-9]{24})\/v1\/(models|messages(?:\/count_tokens)?|responses(?:\/compact)?)\/?$/.exec(req.url.split('?')[0]);
    if (!match) return fail(res,404);
    const [,scope,engine,id,endpoint] = match;
    const read = endpoint === 'models';
    if (req.method !== (read ? 'GET':'POST') || !read && endpoint.split('/')[0] !== suffix[engine]) return fail(res,405);
    const controller = new AbortController();
    res.once('close',()=>controller.abort());
    try {
      const p = providers().get(id);
      const auth = req.headers.authorization;
      if (scope === 'route' ? auth !== 'Bearer ' + localToken : !accepts(engine,p,auth)) return fail(res,401);
      let body;
      if (!read) {
        const chunks = []; let bytes = 0;
        for await (const chunk of req) {
          if ((bytes += chunk.length) > 32*1024*1024) return fail(res,413);
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }
      // Resolve again after upload. The owner can revoke permission while
      // the request is in flight. A source can never invoke another source.
      let status = 503;
      const targets = scope === 'route' ? candidates(engine,id,providers().get(id)) : [{local:p}];
      for (const target of targets) {
        if (res.destroyed) return;
        if (target.local) {
          const current = providers().get(id);
          if (current?.binding !== target.local.binding || !authorized(engine,current) ||
              scope === 'source' && !accepts(engine,current,auth) || !credential(current)) continue;
          target.local = current;
        }
        let response;
        try { response = await request(target,endpoint,body,req.headers,controller.signal); }
        catch (error) {
          if (read || error.notSent) continue;
          return fail(res,422);
        }
        status = response.statusCode;
        if (status < 200 || status >= 300) {
          // A truncated rejection is not proof the turn was rejected. Read
          // to EOF before handing off, and never return an upstream error body.
          const inspect = engine === 'codex' && endpoint === 'responses' && [400,404].includes(status);
          const parts = [];
          let bytes = 0;
          for await (const part of response) {
            if ((bytes += part.length) > 1024*1024) return fail(res,422);
            if (inspect) parts.push(part);
          }
          if (response.complete === false) return fail(res,422);
          if (inspect) {
            const rejection = require('../engines/codex/rejection');
            // A remote source already reduced the upstream error to a safe category.
            const code = rejection.classify(Buffer.concat(parts,bytes), {fromHarness:!target.local});
            if (code || status === 400) return rejection.reject(res,code || 'provider_rejected',status);
          }
          // The source maps ambiguous upstream failures to 422. A relay
          // 502/503 means it could not deliver the request to that source.
          if ([401,403,429].includes(status) || (!target.local && [502,503].includes(status)) || read && status >= 500) continue;
          return fail(res, status >= 500 || status === 408 ? 422 : status < 400 ? 400 : status);
        }
        if (res.destroyed) return response.destroy();
        res.writeHead(status,pick(response.headers,['content-type','content-encoding','cache-control','request-id','x-request-id']));
        response.on('error',()=>res.destroy());
        response.pipe(res);
        return;
      }
      fail(res,status);
    } catch { fail(res,422); }
  }
  return { catalog, accounts, route, configure, handle };
}

module.exports = { createHarnessProviders, isHarness };
