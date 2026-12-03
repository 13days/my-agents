const crypto = require('node:crypto');
const { operations, allowed, match } = require('./catalog');
const { createAgentAccess, fail } = require('./access');
const { sessionGroups } = require('../conversation-state');

const views = ['sessions','heartflow','im','proxy','commands','skills','agents','plugins','workflows','stats','connections','capabilities','voyage','inspector','config','settings','guide'];
const receipt = row => ({
  jobId: row.id, messageId: row.messageId, state: row.state, engine: row.engine, machineId: row.jobMeta?.machineId || row.node,
  sessionId: row.sessionId || null, sessionPath: row.sessionId ? '/sessions/' + encodeURIComponent(row.sessionId) : null,
  updatedAt: row.updatedAt, error: row.error || row.reason || undefined,
});
function createAgentPanel({ dir, workspaces, directory, tags, ownerOf, manager, runs, machineId, readBody, sendJSON, connectionInfo }) {
  const access = createAgentAccess(dir);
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
  function within(p, row) {
    if (!row) return false;
    const machine = row.machineId || row.node;
    const root = p.paths[machine && machine !== 'local' ? machine : machineId()];
    return !!root && root === (row.worktree?.repository || row.repository || row.project || row.cwd);
  }
  async function ensureSession(p, id) {
    if (!id || !within(p,await ownerOf(id))) throw fail(403,'会话不在授权项目');
  }
  function authenticate(req) {
    const value = String(req.headers.authorization || '').match(/^Bearer\s+(ma_agent_\S*)$/i);
    return value ? access.authenticate(value[1]) : null;
  }
  async function handle(req,res,url,parts,grant) {
    const route = parts.slice(1).join('/'), role = grant?.role || 'owner';
    const display = (code, data) => { res.setHeader('Cache-Control','no-store'); sendJSON(res,code,data); return true; };
    if (route === 'capabilities' && req.method === 'GET') return display(200,{ version:1, role, workspaceId:grant?.workspaceId || null, operations:operations.filter(op=>allowed(op,role)) });
    const op = match(req.method,route);
    if (grant && (!op || !allowed(op,role))) throw fail(403,'当前授权不包含此操作');
    if (!op) return false;
    const p = role === 'project' ? project(grant.workspaceId) : null;
    if (op.name === 'access.list') return display(200,{grants:access.list(), ...connectionInfo()});
    if (op.name === 'access.pair') {
      const input = await body(req,4096);
      if (input.role === 'project') project(input.workspaceId);
      return display(201,access.issue(input));
    }
    if (op.name === 'access.revoke') { access.revoke(parts[2]); return display(200,{revoked:true}); }
    if (op.name === 'panel.views') return display(200,{views:views.map(name=>({name,path:'/'+name}))});
    if (op.name === 'sessions.find') {
      const {sessions,unavailable} = await directory.list();
      const byId = new Map();
      for (const tag of tags.read().tags) for (const key of tag.sessions) {
        if (!byId.has(key)) byId.set(key,[]);
        byId.get(key).push(tag.name);
      }
      const wanted=url.searchParams.getAll('tag'), words=(url.searchParams.get('q')||'').toLowerCase().split(/\s+/).filter(Boolean);
      const rows=sessions.filter(row=>!p||within(p,row)).map(row=>({...row,key:row.id,name:row.title||row.id}));
      const found=sessionGroups(rows).map(group=>{
        const labels=[...new Set((group.stages||[group]).flatMap(row=>byId.get(row.key)||[]))];
        return {id:group.key,title:group.name,engine:group.engine,machineId:group.machineId,project:group.project,running:!!group.running,tags:labels};
      }).filter(row=>wanted.every(tag=>row.tags.includes(tag)) && words.every(word=>[row.id,row.title,row.engine,row.project,...row.tags].join(' ').toLowerCase().includes(word)));
      const offset=Math.max(0,Number(url.searchParams.get('offset'))||0), limit=Math.max(1,Math.min(200,Number(url.searchParams.get('limit'))||40));
      return display(200,{items:found.slice(offset,offset+limit),total:found.length,...(!p && {unavailable})});
    }
    if (p && ['sessions.messages','sessions.artifacts'].includes(op.name)) await ensureSession(p,decodeURIComponent(parts[2]));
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
        return display(200,receipt(row));
      }
      const previous=runs.byMessage(input.messageId);
      if (previous) return retry(previous);
      if (p) {
        const fields=['messageId','prompt','images','engine','model','sessionId','machineId','workspaceId','worktree'];
        if (Object.keys(input).some(k=>!fields.includes(k)) || (input.workspaceId && input.workspaceId!==p.id)) throw fail(403,'请求超出授权项目');
        if (input.sessionId) await ensureSession(p,input.sessionId);
        input.workspaceId=p.id;
        input.allowFailover=false;
      }
      // start() records the task before opening the CLI. Keep execution alive if the HTTP caller disconnects.
      const row=await new Promise((resolve,reject)=>{
        manager.start(input,{
          agentRequest:{principal,hash,workspaceId:p?.id}, prepared:resolve,
          authorizeLocation: p ? (location,owner,requested) => {
            const current=project(p.id);
            if ((requested && !within(current,owner)) || !within(current,{...location,worktree:owner?.worktree}) || location.handoff) throw fail(403,'执行位置超出授权项目');
          } : undefined,
        }).catch(reject);
      }).catch(error=>{const existing=runs.byMessage(input.messageId);if(existing)return existing;throw error;});
      if (!row || row.agentRequest?.principal!==principal || row.agentRequest.hash!==hash) throw fail(409,'messageId 已用于其他请求');
      return display(202,receipt(row));
    }
    const row=runs.byId(parts[2]);
    if (!row || (p && row.agentRequest?.workspaceId!==p.id)) throw fail(404,'任务不存在或未授权');
    if (op.name==='jobs.show') return display(200,receipt(row));
    if (op.name==='jobs.result') {
      const id=url.searchParams.get('messageId') || row.messageId;
      if (id!==row.messageId && !row.messageIds?.includes(id)) throw fail(404,'此任务没有该轮消息');
      let text='', artifacts=[], error=row.error, truncated=false, finished=false;
      const max=256*1024;
      for await (const event of runs.eventRows(row.id)) {
        const data=event.data;
        if ((data.messageId||data.id)!==id) continue;
        if (event.event==='text' && typeof data.text==='string') {
          if (text.length+data.text.length>max) truncated=true;
          text+=data.text.slice(0,Math.max(0,max-text.length));
        }
        if (event.event==='done'||event.event==='error') {finished=true;error=data.error||error;artifacts=data.replyArtifacts||[];}
      }
      return display(200,{...receipt(row),messageId:id,finished,text,artifacts,error,truncated});
    }
    if (op.name==='jobs.input') {
      const input=await body(req,30*1024*1024);
      if (!input.messageId || !/^[-\w]{8,100}$/.test(input.messageId) || !['insert','queue',undefined].includes(input.mode)) throw fail(400,'需要有效 messageId 和投递模式');
      if (!row.sessionId || manager.current(row.sessionId)?.job.meta.jobId!==row.id) throw fail(409,'任务已结束或已被另一轮取代');
      return display(202,await manager.continueInput(row.sessionId,{prompt:input.prompt,images:input.images,messageId:input.messageId,mode:input.mode||'insert'}));
    }
    if (op.name==='jobs.stop') return display(200,{stopped:manager.stop(row.sessionId||row.id,{jobId:row.id}),jobId:row.id});
    if (op.name==='jobs.events') {
      const after=Number(url.searchParams.get('after')||0), limit=Number(url.searchParams.get('limit')||100);
      if (!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>500) throw fail(400,'after 应为非负整数，limit 为 1–500');
      const events=[];
      for await (const event of runs.eventRows(row.id,after)) {
        events.push(event); if(events.length>limit)break;
      }
      const items=events.slice(0,limit);
      return display(200,{...receipt(row),items,next:items.at(-1)?.seq||after,more:events.length>limit});
    }
    return false;
  }
  return {authenticate,handle,redeem:async(req,res)=>{const {code}=await body(req,1024);res.setHeader('Cache-Control','no-store');sendJSON(res,200,access.redeem(code));}};
}
module.exports = { createAgentPanel };
