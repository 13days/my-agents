const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteJson } = require('../core/safe-fs');
const { PROTOCOL, operations, allowed, match } = require('./catalog');
const { createAgentAccess, prepareRedemption, fail } = require('./access');
const { turnOutcome, sessionGroups, create: createView, apply: applyView } = require('../conversation-state');
const { mapRunStateToStatus, projectStandardEvent, makeInitEvent } = require('../core/standard-events');

// A task's name may be the launch command, and detail may be raw stdout.
// Return fresh projections so a restricted reader cannot mutate shared history.
const taskStatus = ({key,id,kind,state}) => ({key,id,kind,state});
function historyForGrant(page,grant) {
  if (grant?.canReadToolOutput !== false || !page?.messages) return page;
  return { ...page, messages:page.messages.map(message=>({
    ...message,
    ...(message.tools && {tools:message.tools.map(({id,name,state,model,modelSource,task})=>({
      id,name,state,model,modelSource,output:'[redacted by grant scope]',...(task && {task:taskStatus(task)}),
    }))}),
    ...(message.subtasks && {subtasks:message.subtasks.map(taskStatus)}),
  })) };
}

const views = ['sessions','heartflow','im','proxy','commands','skills','agents','plugins','workflows','stats','connections','toolbox','capabilities','inspector','config','settings','guide'];
const receipt = row => ({
  jobId: row.id, messageId: row.messageId, state: row.state, status: mapRunStateToStatus(row.state), engine: row.engine, machineId: row.jobMeta?.machineId || row.machineId || row.agentRequest?.machineId || row.node,
  sessionId: row.sessionId || null, sessionPath: row.sessionId ? '/sessions/' + encodeURIComponent(row.sessionId) : null,
  ...(row.parentRunId ? { parentRunId: row.parentRunId } : {}),
  ...(row.rootRunId ? { rootRunId: row.rootRunId } : {}),
  ...(row.kind && row.kind !== 'foreground' ? { kind: row.kind } : {}),
  ...(row.delivery && { delivery: row.delivery }),
  updatedAt: row.updatedAt, error: row.error || row.reason || undefined,
});
const jobOps = new Map(operations.filter(op => ['jobs.submit','jobs.show','jobs.input','jobs.stop','jobs.events','jobs.result'].includes(op.name)).map(op => [op.name, op]));
const projectFields = ['messageId','prompt','images','engine','model','sessionId','machineId','workspaceId','worktree','parentRunId','kind','blocksParentCompletion'];
const submitFields = [...projectFields,'cwd','node','context','effort','accountId','switchMachine','allowFailover','draftId'];
const terminal = new Set(['completed','failed','cancelled','unknown']);
// Only documented turn fields travel between panels. In particular never pass a
// request, headers, credentials, a callback URL, or an arbitrary nested object.
function turnInput(input, fields) {
  const values = {};
  for (const key of fields) {
    const value = input[key];
    if (value === undefined) continue;
    if (key === 'images') {
      if (!Array.isArray(value) || value.some(image => typeof image?.mimeType !== 'string' || typeof image?.data !== 'string')) throw fail(400,'图片格式无效');
      values.images = value.map(({mimeType,data}) => ({mimeType,data}));
    } else {
      if (value !== null && typeof value === 'object') throw fail(400,`无效的任务参数：${key}`);
      values[key] = value;
    }
  }
  return values;
}
// The planner returns logical account IDs only; never forward proxy credentials.
function checkRoute(route) {
  const { target, location, plan } = route;
  if (typeof target !== 'string' || !target || location?.machineId !== target || typeof location.cwd !== 'string' || !location.cwd) throw fail(409,'任务执行位置不匹配');
  if (plan != null && (typeof plan.accountId !== 'string' || (plan.selected !== undefined && typeof plan.selected !== 'string') || Object.keys(plan).some(k => !['accountId','selected'].includes(k)))) throw fail(400,'无效的执行机代理方案');
}
const reply = (status, data) => ({ status, data });
const canonical = value => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])) : Array.isArray(value) ? value.map(canonical) : value;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

// Only the executor owns a run. Persist the ingress binding *before* the RPC so a
// lost reply or a restart can never turn a retry into a new placement decision.
function createBindings(dir) {
  const root = path.join(dir, 'agent-job-routes');
  const byMessage = new Map(), byId = new Map();
  function index(item) {
    byMessage.set(item.messageId, item);
    if (item.jobId) byId.set(item.jobId, item);
  }
  if (fs.existsSync(root)) for (const file of fs.readdirSync(root)) {
    if (/^[a-f0-9]{64}\.json$/.test(file)) index(JSON.parse(fs.readFileSync(path.join(root,file),'utf8')));
  }
  function save(item, remove = false) {
    const file = path.join(root, digest(item.messageId) + '.json');
    if (remove) {
      fs.unlinkSync(file);
      byMessage.delete(item.messageId);
    } else {
      atomicWriteJson(file, item, { fsync: true });
      index(item);
    }
  }
  return { byMessage, byId, save };
}

function createAgentPanel({ dir, workspaces, directory, tags, ownerOf, manager, runs, machineId, readBody, sendJSON, connectionInfo, routes = () => null, forwardAccess = null, capabilitiesContext = null, execution = null }) {
  const access = createAgentAccess(dir);
  const bindings = createBindings(dir), pending = new Map();
  // Older snapshots only contain the grant. A local job receipt or authenticated request
  // identifies the panel that actually received it, independently of the job's execution node.
  const pendingConnections = new Set();
  let connectionFlush = null;
  function recordConnections(ids) {
    for (const id of ids) pendingConnections.add(id);
    if (connectionFlush || !pendingConnections.size) return;
    async function flush() {
      const batch = [...pendingConnections];
      try {
        const forwarded = await forwardAccess?.('observe', batch);
        if (!forwarded) access.recordConnections(batch, machineId());
        for (const id of batch) pendingConnections.delete(id);
      } finally {
        connectionFlush = pendingConnections.size ? setTimeout(() => flush().catch(() => {}), 5000).unref() : null;
      }
    }
    connectionFlush = setTimeout(() => flush().catch(() => {}), 0).unref();
  }
  const body = async (req, max) => {
    let value;
    try { value = JSON.parse(await readBody(req, max) || '{}'); } catch { throw fail(400,'需要有效 JSON 对象'); }
    if (!value || Array.isArray(value) || typeof value !== 'object') throw fail(400,'需要 JSON 对象');
    return value;
  };
  function project(id) {
    const item = workspaces.read().projects.find(p => p.id === id);
    if (!item) throw fail(403,'授权项目不存在');
    return item;
  }
  const normDir = value => {
    const s = String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
    return s || (String(value || '').startsWith('/') ? '/' : '');
  };
  function within(p, row) {
    if (!row) return false;
    const machine = row.machineId || row.node;
    const root = normDir(p.paths[machine && machine !== 'local' ? machine : machineId()]);
    const target = normDir(row.worktree?.repository || row.repository || row.project || row.cwd);
    if (!root || !target || target.split('/').includes('..')) return false;
    return target === root || (root === '/' ? target.startsWith('/') : target.startsWith(root + '/'));
  }
  function executionProject(scope, input, owner) {
    if (input.workspaceId) {
      const selected = scope.find(item => item.id === input.workspaceId);
      if (!selected || (owner && !within(selected, owner))) throw fail(403,'请求超出授权项目');
      return selected;
    }
    const candidates = owner ? scope.filter(item => within(item, owner)) : scope;
    if (!candidates.length) throw fail(403, owner ? '会话不在授权项目' : '尚无已配置的授权项目');
    if (candidates.length === 1) return candidates[0];
    const original = candidates.find(item => item.id === owner?.workspaceId);
    if (original) return original;
    throw fail(400,'请选择一个授权项目并传入 workspaceId');
  }
  function authenticate(req) {
    const value = String(req.headers.authorization || '').match(/^Bearer\s+(ma_agent_\S*)$/i);
    return value ? access.authenticate(value[1]) : null;
  }
  function discovery(grant) {
    const topology = grant && routes();
    return topology ? { endpoints: { ...topology, grantId:grant.id } } : {};
  }
  async function endpointProof(req, res) {
    const input = await body(req,4096), topology = routes();
    const self = topology?.members.find(m => m.id === topology.selfId);
    if (!self || input.id !== self.id || input.clusterId !== topology.clusterId || !self.origins.includes(input.base)) throw fail(409,'入口地址与节点不匹配');
    if (typeof input.nonce !== 'string' || !/^[a-f0-9]{48}$/.test(input.nonce)) throw fail(400,'入口验证格式无效');
    const proof = access.proveEndpoint(input);
    res.setHeader('Cache-Control','no-store');
    sendJSON(res,200,{ proof });
  }
  async function handle(req,res,url,parts,grant) {
    const route = parts.slice(1).join('/'), role = grant?.role || 'owner';
    const display = (code, data) => { res.setHeader('Cache-Control','no-store'); sendJSON(res,code,data); return true; };
    if (grant?.pairedAt && !grant.machineIds.includes(machineId())) recordConnections([grant.id]);
    if (route === 'capabilities' && req.method === 'GET') {
      const extra = typeof capabilitiesContext === 'function' ? capabilitiesContext(grant) : {};
      if (role === 'projects') extra.projects = workspaces.read().projects.map(({ id, name }) => ({ id, name }));
      return display(200, { version: 1, protocol: PROTOCOL, role, workspaceId: grant?.workspaceId || null, ...discovery(grant), operations: operations.filter(op => allowed(op, role, grant)), ...extra });
    }
    const op = match(req.method,route);
    if (grant && (!op || !allowed(op,role,grant))) throw fail(403,'当前授权不包含此操作');
    if (!op) return false;
    if (jobOps.has(op.name)) {
      let input;
      if (op.name === 'jobs.submit' || op.name === 'jobs.input') {
        const raw = await body(req,30*1024*1024);
        if (op.name === 'jobs.submit' && Object.keys(raw).some(k => !submitFields.includes(k))) throw fail(403,'请求超出授权范围');
        input = turnInput(raw, op.name === 'jobs.submit' ? submitFields : ['messageId','prompt','images','mode']);
      }
      const query = {};
      const keys = op.name === 'jobs.events' ? ['after','limit','format'] : op.name === 'jobs.result' ? ['messageId'] : [];
      for (const key of keys) if (url.searchParams.has(key)) query[key] = url.searchParams.get(key);
      const { status, data } = await runJob({ op: op.name, grantId: grant ? grant.id : 'owner', jobId: parts[2], input, query }, false);
      return display(status, data);
    }
    const scope = projectScope(grant);
    if (op.name === 'access.list') {
      const fresh = url.searchParams.get('fresh') === '1';
      const grants = (fresh && forwardAccess ? await forwardAccess('list') : null) ?? access.list();
      return display(200, { grants, ...await connectionInfo(url.searchParams.get('machineId') || 'auto') });
    }
    if (op.name === 'access.pair') {
      const input = await body(req,4096);
      if (input.role === 'project') project(input.workspaceId);
      const issued = forwardAccess ? await forwardAccess('pair', input) : null;
      return display(201, issued || access.issue(input));
    }
    if (op.name === 'access.revoke') {
      const revoked = forwardAccess ? await forwardAccess('revoke', parts[2]) : null;
      if (!revoked) access.revoke(parts[2]);
      return display(200,{revoked:true});
    }
    if (op.name === 'panel.views') return display(200,{views:[...views.map(name=>({name,path:'/'+name})), ...['feishu','wecom','agents','devices'].map(channel=>({name:'im.'+channel,path:'/im?channel='+channel}))]});
    if (op.name === 'sessions.find') {
      const {sessions,unavailable} = await directory.list({ cachedPeers: url.searchParams.get('cachedPeers') === '1' });
      const byId = new Map();
      for (const tag of tags.read().tags) for (const key of tag.sessions) {
        if (!byId.has(key)) byId.set(key,[]);
        byId.get(key).push(tag.name);
      }
      const wanted=url.searchParams.getAll('tag'), words=(url.searchParams.get('q')||'').toLowerCase().split(/\s+/).filter(Boolean);
      const engineFilter = (url.searchParams.get('engine') || '').trim().toLowerCase();
      const machineFilter = (url.searchParams.get('machineId') || '').trim();
      const rows=sessions.filter(row=>!scope || scope.some(item=>within(item,row))).map(row=>({...row,key:row.id,name:row.title||row.id}));
      const found=sessionGroups(rows).map(group=>{
        const labels=[...new Set((group.stages||[group]).flatMap(row=>byId.get(row.key)||[]))];
        const last = Number(group.last) || 0;
        return {id:group.key,title:group.name,engine:group.engine,machineId:group.machineId,project:group.project,running:!!group.running,tags:labels,last,updatedAt:last?new Date(last).toISOString():null};
      }).filter(row=>
        (!engineFilter || engineFilter === 'all' || String(row.engine || '').toLowerCase() === engineFilter) &&
        (!machineFilter || row.machineId === machineFilter) &&
        wanted.every(tag=>row.tags.includes(tag)) &&
        words.every(word=>[row.id,row.title,row.engine,row.project,...row.tags].join(' ').toLowerCase().includes(word))
      );
      const offset=Math.max(0,Number(url.searchParams.get('offset'))||0), limit=Math.max(1,Math.min(200,Number(url.searchParams.get('limit'))||40));
      return display(200,{items:found.slice(offset,offset+limit),total:found.length,...(!scope && {unavailable})});
    }
    if (scope && ['sessions.messages','sessions.artifacts'].includes(op.name)) {
      const owner = await ownerOf(decodeURIComponent(parts[2]));
      if (!scope.some(item => within(item,owner))) throw fail(403,'会话不在授权项目');
    }
    return false;
  }
  function projectScope(grant) {
    return grant?.role === 'projects' ? workspaces.read().projects : grant?.role === 'project' ? [project(grant.workspaceId)] : null;
  }
  function jobGrant(op, id) {
    if (!op || !id) throw fail(403,'无效的任务操作或授权');
    if (id === 'owner') return null;
    const grant = access.pairedGrant(id);
    if (!allowed(op, grant.role, grant)) throw fail(403,'当前授权不包含此操作');
    return grant;
  }
  function checkLimits(grant, machine, engine, partial = false) {
    if ((!partial || machine) && grant?.allowedMachines?.length && !grant.allowedMachines.includes(machine === 'local' ? machineId() : machine)) throw fail(403,'执行机器超出授权范围');
    if ((!partial || engine) && grant?.allowedEngines?.length && !grant.allowedEngines.includes(engine)) throw fail(403,'执行引擎超出授权范围');
  }
  function checkJob(grant, item, retry = false) {
    const scope = projectScope(grant);
    if (scope && !scope.some(p => p.id === item.workspaceId)) throw fail(retry ? 403 : 404, retry ? '任务不在授权项目' : '任务不存在或未授权');
    checkLimits(grant, item.machineId, item.engine);
  }
  function metadata(row) {
    const { jobId, messageId, machineId:machine, engine, state } = receipt(row);
    return { jobId, messageId, machineId:machine === 'local' ? machineId?.() || machine : machine, engine, state, workspaceId: row.agentRequest?.workspaceId };
  }
  async function callJob(target, request) {
    if (!execution || !target || target === machineId()) throw fail(503,'无法确认任务执行节点，未重发');
    const grant = jobGrant(jobOps.get(request.op), request.grantId);
    const redactTools = request.op === 'jobs.events' && grant?.canReadToolOutput === false;
    const result = await execution.call(target, 'jobs', { ...request, target, ...(redactTools && {redactTools}) });
    if (![200,202].includes(result?.status) || !result.data) throw fail(502,'执行节点未确认任务，未重发');
    return result;
  }
  function updateBinding(item, data) {
    if (!data.jobId || (item.jobId && item.jobId !== data.jobId) || !data.state) throw fail(502,'执行节点任务回执不匹配');
    if (!item.jobId || item.state !== data.state) bindings.save({ ...item, jobId:data.jobId, state:data.state });
  }
  async function lookup(item) {
    // A retry never sends the prompt again, even if the first reply was lost.
    const { target, principal:grantId, messageId, hash } = item;
    const result = await callJob(target, { op:'jobs.submit', grantId, lookupOnly:true, messageId, hash });
    if (result.data.messageId !== messageId) throw fail(502,'执行节点消息回执不匹配');
    updateBinding(item, result.data);
    return result;
  }
  async function reserveQuota(grant, receiving, messageId) {
    if (!grant?.maxConcurrentJobs) return;
    const active = item => item.principal === grant.id && !terminal.has(item.state);
    if (!receiving) for (const item of bindings.byMessage.values()) {
      if (active(item) && !pending.has(item.messageId)) await lookup(item);
    }
    let count = runs.list().filter(row => row.agentRequest?.principal === grant.id && !terminal.has(row.state)).length;
    for (const item of bindings.byMessage.values()) if (active(item)) count++;
    for (const [id, item] of pending) if (item.reserved && item.principal === grant.id && !bindings.byMessage.has(id) && !runs.byMessage(id)) count++;
    if (count >= grant.maxConcurrentJobs) throw fail(429, `当前授权已达到最大并发任务数 (${grant.maxConcurrentJobs})`);
    // No await between counting and reserving, including for local session resumes.
    pending.get(messageId).reserved = true;
  }
  function executeJob(payload) {
    return runJob(payload, true);
  }
  async function runJob(request, receiving) {
    const { op:name, grantId:principal, input, jobId, query = {} } = request || {};
    const op = jobOps.get(name), grant = jobGrant(op, principal);
    if (receiving && request.target !== machineId()) throw fail(409,'任务执行节点不匹配');
    if (name === 'jobs.submit') {
      const lookupOnly = receiving && request.lookupOnly === true;
      const messageId = lookupOnly ? request.messageId : input?.messageId;
      if (typeof messageId !== 'string' || !/^[-\w]{8,100}$/.test(messageId)) throw fail(400,'请提供稳定的 messageId，重试时使用同一个值');
      const hash = lookupOnly ? request.hash : digest(JSON.stringify(canonical(input)));
      function same(item) {
        if (item?.principal !== principal || !hash || item.hash !== hash) throw fail(409,'messageId 已用于其他请求');
      }
      const existing = runs.byMessage(messageId);
      if (existing) {
        same(existing.agentRequest);
        checkJob(grant, metadata(existing), true);
        return reply(200, receipt(existing));
      }
      if (lookupOnly) throw fail(409,'执行节点尚未确认该任务，未重发');
      const inflight = pending.get(messageId);
      if (inflight) {
        same(inflight);
        if (receiving && !inflight.receiving) throw fail(409,'另一入口正在定位此任务，未重发');
        const result = await inflight.promise;
        return reply(200, result.data);
      }
      const bound = bindings.byMessage.get(messageId);
      if (bound) {
        same(bound);
        checkJob(grant, bound, true);
        if (receiving) throw fail(409,'任务已绑定其他执行节点，未重发');
        return lookup(bound);
      }
      const promise = Promise.resolve().then(() => submit(request, receiving, grant, hash));
      pending.set(messageId, { principal, hash, receiving, promise });
      try { return await promise; } finally { pending.delete(messageId); }
    }
    if (typeof jobId !== 'string' || !jobId) throw fail(400,'需要任务标识');
    if (name === 'jobs.input' && (typeof input?.messageId !== 'string' || !/^[-\w]{8,100}$/.test(input.messageId) || !['insert','queue','steer',undefined].includes(input.mode))) throw fail(400,'需要有效 messageId 和投递模式');
    const row = runs.byId(jobId);
    if (!row && !receiving && execution) {
      const bound = bindings.byId.get(jobId);
      const target = bound?.target || await execution.findJob(jobId);
      if (!target || target === machineId()) throw fail(404,'任务不存在或未授权');
      // A different ingress may only know the node. Check the executor's scoped
      // metadata against this ingress's own grant before any mutation or read.
      const item = bound || (await callJob(target, { op:'jobs.show', grantId:principal, jobId, metadataOnly:true })).data;
      if (item.jobId !== jobId) throw fail(502,'任务回执不匹配');
      checkJob(grant, item);
      const result = await callJob(target, request);
      if (bound && result.data.state) updateBinding(bound, result.data);
      return result;
    }
    if (!row) throw fail(404,'任务不存在或未授权');
    checkJob(grant, metadata(row));
    if (receiving && request.metadataOnly && name === 'jobs.show') return reply(200, metadata(row));
    return localJob(op, row, input, query, grant?.canReadToolOutput === false || request.redactTools);
  }
  async function submit(request, receiving, grant, hash) {
    const { input:original, grantId:principal } = request;
    const input = { ...original }, { messageId } = input;
    const scope = projectScope(grant);
    const fields = scope ? projectFields : submitFields;
    if (Object.keys(input).some(k => !fields.includes(k))) throw fail(403,'请求超出授权范围');
    if (receiving && request.route?.target !== machineId()) throw fail(409,'任务执行节点不匹配');
    const owner = input.sessionId ? await ownerOf(input.sessionId) : null;
    if (input.sessionId && !owner) throw fail(404, '目标会话不存在，未自动新建（如需新建请不要传 sessionId）');
    const p = scope && executionProject(scope, input, owner);
    if (receiving && request.projectId !== p?.id) throw fail(403,'入口与执行节点的授权项目不一致');
    if (owner) {
      if (input.engine && owner.engine && input.engine !== owner.engine) throw fail(409, `会话引擎不匹配：原会话为 ${owner.engine}，请求为 ${input.engine}`);
      if (input.machineId && owner.machineId && input.machineId !== owner.machineId && !(input.machineId === 'local' && owner.machineId === machineId())) throw fail(409, `会话所在机器不匹配：原会话在 ${owner.machineId}，请求在 ${input.machineId}`);
    }
    if (p) {
      input.workspaceId = p.id;
      input.allowFailover = false;
      if (input.parentRunId) {
        const parent = runs.byId(input.parentRunId);
        const workspaceId = parent ? parent.agentRequest?.workspaceId : !receiving && bindings.byId.get(input.parentRunId)?.workspaceId;
        if (workspaceId !== p.id) throw fail(403,'父任务不在目标项目');
      }
    }
    const requestedMachine = input.machineId || input.node || owner?.machineId;
    const requestedEngine = input.engine || owner?.engine;
    checkLimits(grant, requestedMachine, requestedEngine, true);
    function authorizeLocation(location, currentOwner, requested, engine) {
      const fresh = jobGrant(jobOps.get('jobs.submit'), principal);
      checkLimits(fresh, location.machineId, engine);
      if (p) {
        const current = project(p.id);
        if ((requested && !within(current,currentOwner)) || !within(current,{machineId:location.machineId,cwd:location.cwd,worktree:currentOwner?.worktree}) || location.handoff || (location.workspaceId && location.workspaceId !== p.id)) throw fail(403,'执行位置超出授权项目');
      }
    }
    const route = receiving ? request.route : await execution?.route(input);
    if (route) {
      checkRoute(route);
      if (requestedMachine && requestedMachine !== route.target) throw fail(409,'任务执行机器不匹配');
      if (requestedEngine && route.engineId && requestedEngine !== route.engineId) throw fail(409,'任务执行引擎不匹配');
      authorizeLocation(route.location, owner, input.sessionId, route.engineId || requestedEngine);
    }
    await reserveQuota(grant, receiving, messageId);
    jobGrant(jobOps.get('jobs.submit'), principal);
    const agentRequest = { principal, hash, workspaceId:p?.id, ...(route && {machineId:route.target}) };
    if (receiving) {
      input.machineId = route.target;
      input.engine ||= route.engineId;
    }
    if (route && !receiving) {
      const item = { ...agentRequest, messageId, target:route.target, machineId:route.target, engine:route.engineId || requestedEngine };
      bindings.save(item);
      let result;
      try { result = await callJob(route.target, { ...request, route, projectId:p?.id }); }
      catch (error) {
        // Only an explicit rejection can release the reservation. Transport
        // failures leave the original binding in place for receipt lookup.
        if (error.delivery === 'not_sent' || ([400,401,403,404,409,429].includes(error.status) && error.delivery !== 'unknown')) bindings.save(item, true);
        throw error;
      }
      updateBinding(item, result.data);
      return result;
    }
    // start() records the task before opening the CLI. Keep execution alive if the HTTP caller disconnects.
    const row = await new Promise((resolve,reject) => {
      manager.start(input, { agentRequest, prepared:resolve, authorizeLocation:grant ? authorizeLocation : undefined,
        ...(receiving && { execution:route }) }).catch(reject);
    }).catch(error => { const existing = runs.byMessage(messageId); if (existing) return existing; throw error; });
    if (!row || row.agentRequest?.principal !== principal || row.agentRequest.hash !== hash) throw fail(409,'messageId 已用于其他请求');
    return reply(202, receipt(row));
  }
  async function localJob(op, row, input, query, redactTools) {
    async function summarizeProgress(jobRow) {
      const view = createView();
      let lastEventAt = null, lastEventSeq = 0;
      const liveJob = jobRow.sessionId && manager.current(jobRow.sessionId)?.job;
      const consume = item => {
        if (!item) return;
        if (item.seq) lastEventSeq = Math.max(lastEventSeq, item.seq);
        const ts = item.timestamp || item.data?.timestamp;
        if (ts) lastEventAt = typeof ts === 'number' ? new Date(ts).toISOString() : String(ts);
        applyView(view, item.event, item.data || {});
      };
      if (liveJob && liveJob.meta?.jobId === jobRow.id && Array.isArray(liveJob.events)) {
        for (const item of liveJob.events) consume(item);
      } else {
        for await (const item of runs.eventRows(jobRow.id)) consume(item);
      }
      const activeTools = [...view.tools.values()].filter(t => t.state === '执行中').map(t => t.name).slice(0, 10);
      const blockingChildren = typeof runs.blockingChildren === 'function' ? runs.blockingChildren(jobRow.id).length : 0;
      const liveBlocking = typeof liveJob?.activeBlockingTasks === 'function' ? liveJob.activeBlockingTasks().length : 0;
      const totalBlocking = blockingChildren + liveBlocking;
      const phase = !view.done && totalBlocking > 0 ? '等待后台任务'
        : !view.done && activeTools.length && ['正在处理', '正在思考', '正在输出'].includes(view.phase) ? '正在执行工具' : view.phase;
      const trimmed = view.text.trim();
      const textPreview = trimmed.length > 600 ? '…' + trimmed.slice(-600) : trimmed;
      return {
        phase,
        status: mapRunStateToStatus(jobRow.state),
        activeTools,
        toolCount: view.tools.size,
        pendingPermissions: view.permissions.size,
        blockingChildren: totalBlocking,
        ...(view.warning ? { warning: view.warning } : {}),
        ...(lastEventAt ? { lastEventAt } : {}),
        lastEventSeq,
        ...(textPreview ? { textPreview } : {}),
      };
    }
    if (op.name==='jobs.show') return reply(200,{...receipt(row),progress:await summarizeProgress(row)});
    if (op.name==='jobs.result') {
      const id=query.messageId || row.messageId;
      if (id!==row.messageId && !row.messageIds?.includes(id) && !row.uncertainIds?.includes(id)) throw fail(404,'此任务没有该轮消息');
      let text='', artifacts=[], error=id===row.messageId ? row.error : undefined, truncated=false, finished=false;
      let provisional = false, turnStatus;
      const max=256*1024;
      for await (const event of runs.eventRows(row.id)) {
        const data=event.data;
        if ((data.messageId||data.id)!==id) continue;
        // A lost RPC reply is not a turn failure once the executor confirms it.
        // Keep the raw error in jobs.events but withdraw it from this result.
        if (provisional && ['input','turn','done'].includes(event.event)) {
          provisional=false; finished=false; turnStatus=undefined; error=undefined; artifacts=[];
        }
        if (event.event==='text' && typeof data.text==='string') {
          if (text.length+data.text.length>max) truncated=true;
          text+=data.text.slice(0,Math.max(0,max-text.length));
        }
        if (event.event==='done'||event.event==='error') {
          const outcome = event.event==='done' ? turnOutcome(data) : null;
          if (outcome?.finalText) {
            truncated = outcome.finalText.length > max;
            text = outcome.finalText.slice(0, max);
          }
          provisional=event.event==='error' && data.delivery==='unknown';
          turnStatus=mapRunStateToStatus(outcome?.state || 'failed',data);
          finished=true;error=data.error||error;artifacts=outcome?.artifacts || [];
        }
      }
      const delivery = row.uncertainIds?.includes(id) ? 'unknown' : id === row.messageId && !row.uncertainIds?.length ? row.delivery : undefined;
      return reply(200,{...receipt(row),messageId:id,delivery,finished,turnStatus,text,artifacts,error,truncated});
    }
    if (op.name==='jobs.input') {
      if (!row.sessionId || manager.current(row.sessionId)?.job.meta.jobId!==row.id) throw fail(409,'任务已结束或已被另一轮取代');
      return reply(202,await manager.continueInput(row.sessionId,{jobId:row.id,prompt:input.prompt,images:input.images,messageId:input.messageId,mode:input.mode||'insert'}));
    }
    if (op.name==='jobs.stop') return reply(200,{stopped:await manager.stop(row.sessionId||row.id,{jobId:row.id}),jobId:row.id});
    if (op.name==='jobs.events') {
      const after=Number(query.after||0), limit=Number(query.limit||100);
      const format = query.format || 'raw';
      if (!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>500) throw fail(400,'after 应为非负整数，limit 为 1–500');
      if (!['raw', 'standard'].includes(format)) throw fail(400,'format 应为 raw 或 standard');
      const events=[];
      for await (const event of runs.eventRows(row.id,after)) {
        events.push(event); if(events.length>limit)break;
      }
      const rawItems = events.slice(0,limit).map(ev => {
        if (redactTools && ev.event === 'tool' && (ev.data.input?.agents_states || ev.data.input?.agentsStates)) {
          return { ...ev, data:{ ...ev.data, input:{} } };
        }
        if (redactTools && ev.event === 'tool_result') {
          return { ...ev, data: { ...ev.data, output: '[redacted by grant scope]' } };
        }
        if (redactTools && ev.event === 'status' && ['codex_task','background_task'].includes(ev.data?.kind)) {
          const {kind,messageId,id,state,task} = ev.data;
          return { ...ev, data: { kind,messageId,id,state,...(task && {task:taskStatus(task)}) } };
        }
        return ev;
      });
      const next = rawItems.at(-1)?.seq || after;
      const items = format === 'standard'
        ? [
          ...(after === 0 ? [makeInitEvent({ id: row.id, sessionId: row.sessionId, engine: row.engine, machineId: row.jobMeta?.machineId || row.node, parentRunId: row.parentRunId, rootRunId: row.rootRunId, kind: row.kind })] : []),
          ...rawItems.map(ev => projectStandardEvent(ev, { runId: row.id, state: row.state })).filter(Boolean),
        ]
        : rawItems;
      return reply(200,{...receipt(row),format,items,next,more:events.length>limit});
    }
    return false;
  }
  async function redeem(req, res) {
    const { code } = await body(req, 1024);
    const { token, proof } = prepareRedemption(code);
    const grant = await forwardAccess?.('redeem', proof) || access.redeemProof(proof, machineId());
    res.setHeader('Cache-Control', 'no-store');
    sendJSON(res, 200, { grant, token, ...discovery(grant) });
  }
  function checkSessionScope(grant, meta) {
    const scope = projectScope(grant);
    if (scope && !scope.some(item => within(item, meta))) throw fail(403,'会话不在授权项目');
  }
  return { authenticate, handle, executeJob, checkSessionScope, access, redeem, endpointProof, recordConnections };
}
module.exports = { createAgentPanel, historyForGrant };
