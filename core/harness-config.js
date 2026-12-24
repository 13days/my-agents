'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const yaml = require('yaml');
// Unmodified dist/index.cjs from smol-toml 1.9.1 (BSD-3-Clause). Git
// installations can fast-forward offline without an npm install step.
const toml = require('../vendor/smol-toml.cjs');

const digest = parts => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const modelId = value => typeof value === 'string' && /^[\w.\/:\[\]-]{1,100}$/.test(value);
const envRef = ref => typeof ref === 'string' && /^[a-zA-Z_][\w]{0,127}$/.test(ref) && ref !== '__proto__';
const providerEnv = ref => envRef(ref) && !/^(?:MY_AGENTS_|CCP_)/.test(ref);
const own = (obj,key) => obj && Object.hasOwn(obj,key) ? obj[key] : undefined;
const label = (value,fallback) => typeof value === 'string' && value.trim().slice(0,100) || fallback;

// Only inspect user-level data. Never load plugins, run commands or evaluate
// tags. Cache parse failures too, and drop stale entries on replacement.
function configFile(file, parse, privateFile = false) {
  let version, parsed;
  return () => {
    if (!file) return;
    try {
      const s = fs.lstatSync(file);
      if (!s.isFile() || s.size > 1024 * 1024 || (s.mode & (privateFile ? 0o077 : 0o022)) ||
          process.getuid && s.uid !== process.getuid()) throw Error();
      const next = [s.dev, s.ino, s.size, s.ctimeMs, s.mtimeMs].join(':');
      if (version !== next) {
        const text = fs.readFileSync(file,'utf8');
        try { parsed = parse(text); } catch { parsed = undefined; }
        version = next;
      }
      return parsed;
    } catch { version = parsed = undefined; }
  };
}
function parseYaml(text) {
  const doc = yaml.parseDocument(text, {logLevel:'silent',schema:'core'});
  if (!doc.errors.length) return doc.toJS({maxAliasCount:0});
}

function endpoint(value, excluded, source) {
  if (typeof value !== 'string' || value.length > 2048 ||
      !/^https?:\/\/(?:[\w.-]+|\[::1\])(?::\d+)?(?:\/[\w.-]+)*\/?$/i.test(value) ||
      /\/\.{1,2}(?:\/|$)/.test(value)) return;
  let url;
  try { url = new URL(value); } catch { return; }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (local) {
    if (excluded.has(Number(url.port || (url.protocol === 'https:' ? 443 : 80)))) return;
  } else if (source === 'deepseek' || url.protocol !== 'https:' ||
      ['api.openai.com','api.anthropic.com','chatgpt.com'].includes(url.hostname.replace(/\.$/,''))) return;
  if (/^\/(?:harness\/(?:route|source)|codex-subscription|codex-openai)(?:\/|$)/.test(url.pathname)) return;
  let base = url.href.replace(/\/$/,'');
  // Claude's setting is a server root. Codex and DSH declare the API prefix.
  if (source === 'claude' && !base.endsWith('/v1')) base += '/v1';
  return {base,host:url.host,local};
}

function deepseekProviders(entries, env, credentials, add) {
  if (!Array.isArray(entries)) return;
  const defaults = entries.find(item => item?.id === 'agent-default-model')?.config;
  for (const plugin of entries) {
    if (plugin?.id !== 'llm-pi-ai' || plugin.disabled) continue;
    for (const [key,item] of Object.entries(plugin.config?.providers || {})) {
      if (!key || key === 'my-agents' || item?.disabled || item?.enabled === false ||
          !['anthropic-messages','openai-responses','openai-completions'].includes(item?.api)) continue;
      const {apiKeyEnv:ref,baseURL,api} = item;
      const models = Array.isArray(item.models) ? item.models.map(m => m?.id).filter(modelId) : [];
      if (!models.length || !envRef(ref)) continue;
      const model = key === defaults?.provider && models.includes(defaults.model) ? defaults.model : models[0];
      add({source:'deepseek',key,api,ref,baseURL,model,name:label(item.displayName,key),
        read:()=>own(env,ref) || own(credentials()?.refs,ref)});
    }
  }
}

function claudeProvider(settings, env, add) {
  // A process override must bring its own credentials. Never attach an
  // unrelated shell key to a URL read from a different location.
  const shell = !!env.ANTHROPIC_BASE_URL;
  const values = shell ? env : settings?.env;
  if (!values?.ANTHROPIC_BASE_URL) return;
  const field = values.ANTHROPIC_AUTH_TOKEN ? 'ANTHROPIC_AUTH_TOKEN' : 'ANTHROPIC_API_KEY';
  if (!values[field]) return;
  let model = values.ANTHROPIC_MODEL || settings?.model;
  const families = ['sonnet','opus','haiku'];
  const familyModel = family => values['ANTHROPIC_DEFAULT_' + family.toUpperCase() + '_MODEL'];
  if (families.includes(model)) model = familyModel(model) || model;
  if (!model) model = families.map(familyModel).find(modelId);
  add({source:'claude',baseURL:values.ANTHROPIC_BASE_URL,model,
    header:field === 'ANTHROPIC_API_KEY' ? 'x-api-key' : 'authorization',
    ref:(shell?'env:':'settings:')+field, read:()=>values[field]});
}

// Only a single known authentication scheme can be reproduced safely. Do not
// invoke auth helpers, import auth.json or forward arbitrary configured headers.
function codexAuth(item,env) {
  const auth = [];
  if (item.env_key !== undefined) {
    if (!providerEnv(item.env_key)) return;
    auth.push({ref:'env:'+item.env_key,read:()=>own(env,item.env_key)});
  }
  if (item.experimental_bearer_token !== undefined) {
    auth.push({ref:'experimental_bearer_token',read:()=>item.experimental_bearer_token});
  }
  for (const kind of ['http_headers','env_http_headers']) {
    for (const [name,value] of Object.entries(item[kind] || {})) {
      const header = name.toLowerCase(), indirect = kind === 'env_http_headers';
      if (!['authorization','x-api-key','api-key'].includes(header) || typeof value !== 'string' || indirect && !providerEnv(value)) return;
      auth.push({header,ref:kind+':'+header+(indirect?':'+value:''),read:()=>{
        const raw = indirect ? own(env,value) : value;
        if (typeof raw !== 'string') return;
        return header === 'authorization' ? /^Bearer ([!-~]+)$/i.exec(raw)?.[1] : raw;
      }});
    }
  }
  if (auth.length === 1) return auth[0];
  if (!auth.length && item.requires_openai_auth === false) return {ref:'anonymous',header:'none'};
}

function codexProviders(config,env,add) {
  if (!config) return;
  const selected = typeof config.profile === 'string' && own(config.profiles,config.profile);
  // The built-in provider has no env_key. Only use an explicit endpoint
  // and key pair for that same URL, never the default key or a native login.
  const override = selected?.openai_base_url || config.openai_base_url;
  if (typeof override === 'string' && env.OPENAI_API_KEY && typeof env.OPENAI_BASE_URL === 'string' &&
      override.replace(/\/$/,'') === env.OPENAI_BASE_URL.replace(/\/$/,'')) {
    add({source:'codex',key:'openai',baseURL:override,model:selected?.model || config.model,
      ref:'openai_base_url:OPENAI_API_KEY',read:()=>env.OPENAI_API_KEY});
  }
  for (const [key,item] of Object.entries(config.model_providers || {})) {
    if (!key || !item?.base_url || item.disabled || item.enabled === false || item.requires_openai_auth ||
        item.auth != null || item.query_params != null || item.wire_api != null && item.wire_api !== 'responses' ||
        key === 'openai' || [key,item.name].some(v=>typeof v === 'string' && /^(?:my[-_]agents|claude-panel)$/i.test(v.trim()))) continue;
    const auth = codexAuth(item,env);
    if (!auth) continue;
    const active = (selected?.model_provider || config.model_provider) === key;
    const profile = active ? selected : Object.values(config.profiles || {}).find(p=>p?.model_provider === key);
    add({source:'codex',key,baseURL:item.base_url,name:label(item.name,key),model:profile?.model || config.model,...auth});
  }
}

function createHarnessConfig({home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), env = process.env,
  claudeDir = env.CLAUDE_CONFIG_DIR || env.CLAUDE_DIR, codexHome = env.CODEX_HOME, port, panelPort, identity}) {
  const patch = configFile(path.join(home,'cordis.patch.yml'),parseYaml);
  const credentials = configFile(path.join(home,'.credentials.yaml'),parseYaml,true);
  const settings = configFile(claudeDir && path.join(claudeDir,'settings.json'),JSON.parse);
  const codex = configFile(codexHome && path.join(codexHome,'config.toml'),text=>toml.parse(text,{maxDepth:64}));
  const excluded = new Set([Number(port),Number(panelPort)]);
  let previous, rows = new Map();
  function add({source,key,api,baseURL,name,model,ref,header,read}) {
    const target = endpoint(baseURL,excluded,source);
    if (!target || header === 'none' && !target.local) return;
    const {base,host,local} = target;
    // Preserve existing DSH IDs and grants. Codex has an explicit provider
    // identifier. An unnamed loopback in settings.json is unique to its host.
    const group = source === 'deepseek' ? ['llm-pi-ai',key,api] :
      source === 'codex' ? [source,key,local ? new URL(base).pathname : base] :
        [source,base,local ? identity?.().id : null];
    const id = 'harness-' + digest(group).slice(0,24);
    rows.set(id,{id,source,name:(name || host).slice(0,100),model:modelId(model)?model:'',api,header,base,
      binding:digest([id,base,ref]),read});
  }
  function providers() {
    const current = [patch(),settings(),codex(),env.ANTHROPIC_BASE_URL,!!env.ANTHROPIC_AUTH_TOKEN,
      !!env.ANTHROPIC_API_KEY,env.ANTHROPIC_MODEL,env.ANTHROPIC_DEFAULT_OPUS_MODEL,
      env.ANTHROPIC_DEFAULT_SONNET_MODEL,env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
      env.OPENAI_BASE_URL,!!env.OPENAI_API_KEY];
    if (previous && current.every((item,i)=>previous[i]===item)) return rows;
    previous = current;
    rows = new Map();
    deepseekProviders(current[0],env,credentials,add);
    claudeProvider(current[1],env,add);
    codexProviders(current[2],env,add);
    return rows;
  }
  function credential(p) {
    if (p.header === 'none') return true;
    const value = p.read();
    return typeof value === 'string' && /^[!-~]{1,8192}$/.test(value) && (p.source === 'deepseek' || !value.startsWith('$')) ? value : '';
  }
  return {providers,credential};
}
module.exports = {createHarnessConfig,modelId};
