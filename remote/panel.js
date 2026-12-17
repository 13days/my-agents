const crypto = require('node:crypto');
const { PROTOCOL, operations, allowed, match } = require('./catalog');
const { createAgentAccess, prepareRedemption, fail } = require('./access');
const { sessionGroups, create: createView, apply: applyView } = require('../conversation-state');
const { mapRunStateToStatus, projectStandardEvent, makeInitEvent } = require('../core/standard-events');

const views = ['sessions','heartflow','im','proxy','commands','skills','agents','plugins','workflows','stats','connections','toolbox','capabilities','inspector','config','settings','guide'];
const receipt = row => ({
  jobId: row.id, messageId: row.messageId, state: row.state, status: mapRunStateToStatus(row.state), engine: row.engine, machineId: row.jobMeta?.machineId || row.node,
  sessionId: row.sessionId || null, sessionPath: row.sessionId ? '/sessions/' + encodeURIComponent(row.sessionId) : null,
  ...(row.parentRunId ? { parentRunId: row.parentRunId } : {}),
  ...(row.rootRunId ? { rootRunId: row.rootRunId } : {}),
  ...(row.kind && row.kind !== 'foreground' ? { kind: row.kind } : {}),
  ...(row.delivery && { delivery: row.delivery }),
  updatedAt: row.updatedAt, error: row.error || row.reason || undefined,
});
function createAgentPanel({ dir, workspaces, directory, tags, ownerOf, manager, runs, machineId, readBody, sendJSON, connectionInfo, routes = () => null, forwardAccess = null, capabilitiesContext = null }) {
  const access = createAgentAccess(dir);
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
    if (!root || !target) return false;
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
    const scope = role === 'projects' ? workspaces.read().projects : role === 'project' ? [project(grant.workspaceId)] : null;
    const includesJob = row => !scope || scope.some(item => item.id === row.agentRequest?.workspaceId);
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
    if (!op.name.startsWith('jobs.') || op.name==='jobs.list') return false;
    if (op.name==='jobs.submit') {
      const input=await body(req,30*1024*1024);
      if (typeof input.messageId!=='string'||!/^[-\w]{8,100}$/.test(input.messageId)) throw fail(400,'请提供稳定的 messageId，重试时使用同一个值');
      const principal=grant?.id||'owner';
      const canonical = value => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])) : Array.isArray(value) ? value.map(canonical) : value;
      const hash=crypto.createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');
      function retry(row) {
        if (row.agentRequest?.principal!==principal || row.agentRequest.hash!==hash) throw fail(409,'messageId 已用于其他请求');
        if (!includesJob(row)) throw fail(403,'任务不在授权项目');
        return display(200,receipt(row));
      }
      const previous=runs.byMessage(input.messageId);
      if (previous) return retry(previous);
      const existingOwner = input.sessionId ? await ownerOf(input.sessionId) : null;
      if (input.sessionId && !existingOwner) throw fail(404, '目标会话不存在，未自动新建（如需新建请不要传 sessionId）');
      const p = scope && executionProject(scope, input, existingOwner);
      if (existingOwner) {
        if (input.engine && existingOwner.engine && input.engine !== existingOwner.engine) throw fail(409, `会话引擎不匹配：原会话为 ${existingOwner.engine}，请求为 ${input.engine}`);
        if (input.machineId && existingOwner.machineId && input.machineId !== existingOwner.machineId && !(input.machineId === 'local' && existingOwner.machineId === machineId())) {
          throw fail(409, `会话所在机器不匹配：原会话在 ${existingOwner.machineId}，请求在 ${input.machineId}`);
        }
      }
      if (grant?.allowedEngines?.length && input.engine && !grant.allowedEngines.includes(input.engine)) {
        throw fail(403, `当前授权不允许使用引擎：${input.engine}`);
      }
      if (grant?.allowedMachines?.length && input.machineId && !grant.allowedMachines.includes(input.machineId)) {
        throw fail(403, `当前授权不允许在机器 ${input.machineId} 上执行`);
      }
      if (grant?.maxConcurrentJobs) {
        const active = runs.list().filter(r => r.agentRequest?.principal === principal && !['completed', 'failed', 'cancelled', 'unknown'].includes(r.state)).length;
        if (active >= grant.maxConcurrentJobs) throw fail(429, `当前授权已达到最大并发任务数 (${grant.maxConcurrentJobs})`);
      }
      if (p) {
        const fields=['messageId','prompt','images','engine','model','sessionId','machineId','workspaceId','worktree','parentRunId','kind','blocksParentCompletion'];
        if (Object.keys(input).some(k=>!fields.includes(k))) throw fail(403,'请求超出授权项目');
        if (input.parentRunId && runs.byId(input.parentRunId)?.agentRequest?.workspaceId !== p.id) throw fail(403,'父任务不在目标项目');
        input.workspaceId=p.id;
        input.allowFailover=false;
      }
      // start() records the task before opening the CLI. Keep execution alive if the HTTP caller disconnects.
      const row=await new Promise((resolve,reject)=>{
        manager.start(input,{
          agentRequest:{principal,hash,workspaceId:p?.id}, prepared:resolve,
          authorizeLocation: p ? (location,owner,requested,engine) => {
            const current=project(p.id);
            if ((requested && !within(current,owner)) || !within(current,{...location,worktree:owner?.worktree}) || location.handoff) throw fail(403,'执行位置超出授权项目');
            if (grant.allowedEngines?.length && !grant.allowedEngines.includes(engine)) throw fail(403,'执行引擎超出授权范围');
            if (grant.allowedMachines?.length && !grant.allowedMachines.includes(location.machineId)) throw fail(403,'执行机器超出授权范围');
          } : undefined,
        }).catch(reject);
      }).catch(error=>{const existing=runs.byMessage(input.messageId);if(existing)return existing;throw error;});
      if (!row || row.agentRequest?.principal!==principal || row.agentRequest.hash!==hash) throw fail(409,'messageId 已用于其他请求');
      return display(202,receipt(row));
    }
    const row=runs.byId(parts[2]);
    if (!row || !includesJob(row)) throw fail(404,'任务不存在或未授权');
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
    if (op.name==='jobs.show') return display(200,{...receipt(row),progress:await summarizeProgress(row)});
    if (op.name==='jobs.result') {
      const id=url.searchParams.get('messageId') || row.messageId;
      if (id!==row.messageId && !row.messageIds?.includes(id) && !row.uncertainIds?.includes(id)) throw fail(404,'此任务没有该轮消息');
      let text='', artifacts=[], error=id===row.messageId ? row.error : undefined, truncated=false, finished=false;
      let provisional = false;
      const max=256*1024;
      for await (const event of runs.eventRows(row.id)) {
        const data=event.data;
        if ((data.messageId||data.id)!==id) continue;
        // A lost RPC reply is not a turn failure once the executor confirms it.
        // Keep the raw error in jobs.events but withdraw it from this result.
        if (provisional && ['input','turn','done'].includes(event.event)) {
          provisional=false; finished=false; error=undefined; artifacts=[];
        }
        if (event.event==='text' && typeof data.text==='string') {
          if (text.length+data.text.length>max) truncated=true;
          text+=data.text.slice(0,Math.max(0,max-text.length));
        }
        if (event.event==='done'||event.event==='error') {
          if (event.event==='done' && typeof data.finalText==='string' && data.finalText && !data.isError && !data.interrupted) {
            truncated = data.finalText.length > max;
            text = data.finalText.slice(0, max);
          }
          provisional=event.event==='error' && data.delivery==='unknown';
          finished=true;error=data.error||error;artifacts=data.replyArtifacts||[];
        }
      }
      const delivery = row.uncertainIds?.includes(id) ? 'unknown' : id === row.messageId && !row.uncertainIds?.length ? row.delivery : undefined;
      return display(200,{...receipt(row),messageId:id,delivery,finished,text,artifacts,error,truncated});
    }
    if (op.name==='jobs.input') {
      const input=await body(req,30*1024*1024);
      if (!input.messageId || !/^[-\w]{8,100}$/.test(input.messageId) || !['insert','queue','steer',undefined].includes(input.mode)) throw fail(400,'需要有效 messageId 和投递模式');
      if (!row.sessionId || manager.current(row.sessionId)?.job.meta.jobId!==row.id) throw fail(409,'任务已结束或已被另一轮取代');
      return display(202,await manager.continueInput(row.sessionId,{jobId:row.id,prompt:input.prompt,images:input.images,messageId:input.messageId,mode:input.mode||'insert'}));
    }
    if (op.name==='jobs.stop') return display(200,{stopped:await manager.stop(row.sessionId||row.id,{jobId:row.id}),jobId:row.id});
    if (op.name==='jobs.events') {
      const after=Number(url.searchParams.get('after')||0), limit=Number(url.searchParams.get('limit')||100);
      const format = url.searchParams.get('format') || 'raw';
      if (!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>500) throw fail(400,'after 应为非负整数，limit 为 1–500');
      if (!['raw', 'standard'].includes(format)) throw fail(400,'format 应为 raw 或 standard');
      const events=[];
      for await (const event of runs.eventRows(row.id,after)) {
        events.push(event); if(events.length>limit)break;
      }
      const rawItems = events.slice(0,limit).map(ev => {
        if (grant?.canReadToolOutput === false && ev.event === 'tool_result') {
          return { ...ev, data: { ...ev.data, output: '[redacted by grant scope]' } };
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
      return display(200,{...receipt(row),format,items,next,more:events.length>limit});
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
  return { authenticate, handle, access, redeem, endpointProof, recordConnections };
}
module.exports = { createAgentPanel };
