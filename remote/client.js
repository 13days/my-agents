const fs = require('node:fs');
const crypto = require('node:crypto');
const { atomicWriteJson } = require('../core/safe-fs');
const { origin, backups, proof } = require('./routes');
const { pairingRoutes } = require('./catalog');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const beforeSend = new Set(['ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ENOTFOUND','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT']);
const transient = new Set([...beforeSend,'ECONNRESET','ETIMEDOUT','EPIPE','UND_ERR_SOCKET','UND_ERR_HEADERS_TIMEOUT']);
const connectionFailure = error => transient.has(error.networkCode) || error.networkCode === 'TimeoutError';
const gatewayFailure = error => [502,503,504].includes(error.status);

async function request(base, token, endpoint, method='GET', data, timeoutMs) {
  const url = new URL('/api/'+endpoint,base);
  if (url.origin !== base || !url.pathname.startsWith('/api/') || url.hash) throw Error('无效的面板接口');
  const timeout = Math.max(2000,Number(process.env.MY_AGENTS_REMOTE_TIMEOUT_MS) || 30000);
  let response;
  try {
    response = await fetch(url,{method,redirect:'error',signal:AbortSignal.timeout(Math.min(timeoutMs || timeout,timeout)),
      headers:{...(token && {authorization:'Bearer '+token}),...(data!==undefined && {'content-type':'application/json'})},
      body:data===undefined ? undefined : JSON.stringify(data)});
  } catch (cause) {
    const networkCode = cause.cause?.code || cause.name;
    throw Object.assign(Error('面板连接失败：'+(networkCode === 'TimeoutError' ? '请求超时' : networkCode),{cause}),{networkCode});
  }
  if (!response.ok) {
    const body = await response.json().catch(()=>({}));
    throw Object.assign(Error('HTTP '+response.status+' '+(body.error || response.statusText)),{status:response.status});
  }
  return response;
}

function routeCacheFile(file, base, token) {
  // Grant-specific cache writes can never change a concurrently re-paired profile or revive a logged-out token.
  return file+'.'+hash(JSON.stringify([base,token])).slice(0,32)+'.endpoints.json';
}

function createClient({file,primary,token,initial,transport=request}) {
  const paired = /^ma_agent_[a-zA-Z0-9_-]+$/.test(token);
  const cache = paired && routeCacheFile(file,primary,token);
  let routes, active = primary, info;
  const valid = value => value && typeof value.clusterId === 'string' && typeof value.grantId === 'string'
    && Array.isArray(value.members) && value.members.every(m => m && typeof m.id === 'string' && Array.isArray(m.origins) && m.origins.every(url => typeof url === 'string'));
  if (!initial && cache) {
    try { const saved=JSON.parse(fs.readFileSync(cache,'utf8')); if(valid(saved))routes=saved; } catch { /* Empty cache or older CLI profile. */ }
  }
  function accept(next, immediate=false) {
    if (!cache || !valid(next)) return;
    if (routes && (routes.grantId !== next.grantId || routes.clusterId !== next.clusterId)) throw Error('面板与已配对的集群身份不符');
    // Keep the pairing node's identity if DHCP removes its old IP from future lists.
    const preferredId = routes?.preferredId || next.members.find(member => member.origins.includes(primary))?.id;
    const snapshot = { clusterId:next.clusterId, grantId:next.grantId, members:next.members, ...(preferredId && {preferredId}) };
    const changed = JSON.stringify(routes)!==JSON.stringify(snapshot);
    if (!changed && !immediate) return;
    routes=snapshot;
    const persist=()=>{ if (routes===snapshot) atomicWriteJson(cache,snapshot); };
    if(immediate) persist();
    else setImmediate(()=>{try{persist();}catch(error){process.stderr.write('备用入口缓存更新失败：'+error.message+'\n');}});
  }
  if(initial) accept(initial,true);

  async function verify(candidate) {
    const challenge = {grantId:routes.grantId,clusterId:routes.clusterId,id:candidate.id,base:candidate.base,nonce:crypto.randomBytes(24).toString('hex')};
    const key = hash(token);
    const response = await transport(candidate.base,'',pairingRoutes.proof,'POST',{...challenge,challenge:proof(key,challenge,'client')},4000);
    const result = await response.json();
    if (result.proof !== proof(key,challenge,'panel')) throw Error('备用面板身份验证失败');
  }

  async function select(excluded=new Set()) {
    const candidates = [{base:primary,id:routes?.preferredId},...backups(primary,routes)];
    let lastError;
    for (const candidate of candidates) {
      if(excluded.has(candidate.base))continue;
      if(candidate.id) {
        try { await verify(candidate); } catch(error) {
          if(candidate.base===primary && [401,403].includes(error.status))throw error;
          lastError=error;continue;
        }
      }
      try {
        const response = await transport(candidate.base,token,'capabilities','GET',undefined,candidates.length>1?4000:undefined);
        let manifest;
        try { manifest = await response.json(); }
        catch (error) {
          error.networkCode = error.cause?.code || (error.name === 'AbortError' ? 'TimeoutError' : error.name);
          throw error;
        }
        if(manifest.version!==1 || !Array.isArray(manifest.operations))throw Error('面板不支持远程 CLI 协议 v1，请先更新面板');
        if(candidate.id && (manifest.endpoints?.selfId!==candidate.id || manifest.endpoints?.grantId!==routes.grantId || manifest.endpoints?.clusterId!==routes.clusterId))throw Error('备用面板与已配对的集群身份不符');
        accept(manifest.endpoints);
        active=candidate.base; info=manifest;
        return manifest;
      } catch(error) {
        if(!connectionFailure(error) && !gatewayFailure(error))throw error;
        lastError=error;
      }
    }
    throw lastError || Error('没有可达的已配对面板入口');
  }

  async function call(endpoint,method='GET',data,operation) {
    const tried = new Set();
    for (;;) {
      tried.add(active);
      try { return await transport(active,token,endpoint,method,data); }
      catch(error) {
        const read = method==='GET';
        if(!connectionFailure(error))throw error;
        if(!read && !beforeSend.has(error.networkCode))throw Error('请求可能已被面板接收，请核对结果后再重试。'+error.message,{cause:error});
        if(![primary,...backups(primary,routes).map(x=>x.base)].some(base=>!tried.has(base)))throw error;
        await select(tried);
        if(operation && !info.operations.some(op=>op.name===operation))throw Error('备用面板不支持或未授权此操作：'+operation);
      }
    }
  }
  return { select, call, get active(){return active;}, get origins(){return [primary,...backups(primary,routes).map(x=>x.base)];} };
}

module.exports = { createClient, request, routeCacheFile, origin };
