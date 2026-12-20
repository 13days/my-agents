const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createAgentPanel } = require('../remote/panel');
const { createRunStore } = require('../core/run-store');

const job = { prompt:'do something', messageId:'request-0001' };
const scoped = { role:'project', workspaceId:'demo', allowedMachines:['worker'], allowedEngines:['claude'] };
function fixture(t, permissions = scoped) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-jobs-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const nodes = {}, calls = [];
  for (const id of ['entry','worker','other']) {
    const dir = path.join(root,id);
    const runs = createRunStore({dir});
    const state = nodes[id] = {
      dir, runs, starts:[], inputs:[], stops:[],
      projects:[{ id:'demo', paths:{ entry:'/local', worker:'/demo', other:'/other' } }],
      accessFile:path.join(dir,'panel-external-agents.json'),
      changeGrant(patch) {
        const [row] = JSON.parse(fs.readFileSync(this.accessFile));
        fs.writeFileSync(this.accessFile, JSON.stringify([{ ...row, ...patch }]));
      },
      execution:{
        async route() { throw Error('executor must not route'); },
        async call() { throw Error('executor must not forward'); },
        async findJob() { throw Error('executor must not discover'); },
      },
      open() {
        this.panel = createAgentPanel({
          dir, runs, machineId:() => id, workspaces:{read:() => ({projects:this.projects})},
          execution:this.execution, ownerOf:async () => this.owner,
          readBody:req => req.body, sendJSON(res,status,data) { Object.assign(res,{status,data}); },
          manager:{
            async start(input, options) {
              state.starts.push({input,options});
              const location = options.execution?.location || {machineId:id,cwd:'/local'};
              options.authorizeLocation?.(location, state.owner, input.sessionId, input.engine || 'claude');
              const row = runs.begin({agentRequest:options.agentRequest,node:'local',engine:input.engine || 'claude'},input);
              options.prepared(row);
              runs.update(row.id,{ sessionId:'session-'+row.id, machineId:id, state:'running' });
            },
            current(sessionId) { return {job:{meta:{jobId:sessionId.slice(8)}}}; },
            async continueInput(sessionId,turn) {
              state.inputs.push({sessionId,turn});
              runs.journal(turn.jobId).append('input',{id:turn.messageId,prompt:turn.prompt});
              return {messageId:turn.messageId};
            },
            async stop(sessionId,{jobId}) {
              state.stops.push({sessionId,jobId});
              runs.update(jobId,{state:'cancelled'});
              return true;
            },
          },
        });
      },
      async request(suffix = '', data, auth = token) {
        const url = new URL('http://test/api/agent-jobs'+suffix);
        const req = { method:data ? 'POST' : 'GET', body:JSON.stringify(data), headers:{authorization:'Bearer '+auth} };
        const res = { setHeader() {} };
        const grant = auth && this.panel.authenticate(req);
        await this.panel.handle(req,res,url,url.pathname.slice(1).split('/'),grant);
        return res;
      },
    };
    state.open();
  }
  const { entry,worker,other } = nodes;
  const {code} = entry.panel.access.issue({name:'external', ...permissions});
  const {grant,token} = entry.panel.access.redeem(code,'entry');
  for (const target of [worker,other]) {
    fs.mkdirSync(target.dir,{recursive:true});
    fs.copyFileSync(entry.accessFile,target.accessFile);
  }
  const route = { target:'worker', engineId:'claude', location:{machineId:'worker',cwd:'/demo',workspaceId:'demo'}, plan:{accountId:'shared'} };
  Object.assign(entry.execution, {
    async route(input) {
      if (permissions.role === 'project') {
        assert.equal(input.workspaceId,'demo');
        assert.equal(input.allowFailover,false);
      }
      return route;
    },
    async findJob(id) { return worker.runs.byId(id) && 'worker'; },
    async call(target, method, payload) {
      assert.equal(method,'jobs');
      const wire = JSON.stringify(payload);
      assert.ok(!wire.includes(token));
      assert.doesNotMatch(wire,/authorization|tokenHash|codeHash|headers|https?:\/\//i);
      calls.push(JSON.parse(wire));
      return nodes[target].panel.executeJob(JSON.parse(wire));
    },
  });
  return { ...nodes, grant, token, calls, route };
}

test('six jobs operations run on the executor, preserve grant scope, and only send job arguments', async t => {
  const {entry, worker, calls, route, token, grant} = fixture(t,{...scoped,canReadToolOutput:false});
  const first = await entry.request('',job);
  assert.equal(first.status,202);
  const {jobId} = first.data;
  assert.equal(first.data.machineId,'worker');
  assert.equal(entry.runs.list().length,0);
  assert.equal(entry.starts.length,0);
  const [{input,options}] = worker.starts;
  assert.deepEqual(options.execution,route);
  assert.equal(options.agentRequest.principal,grant.id);
  assert.equal(input.workspaceId,'demo');
  assert.equal(input.allowFailover,false);
  assert.equal(calls[0].grantId,grant.id);
  assert.equal(calls[0].op,'jobs.submit');
  const base = '/'+jobId;
  assert.equal((await entry.request(base)).data.progress.lastEventSeq,0);
  const turn = { messageId:'request-0002',prompt:'more',mode:'queue' };
  const added = await entry.request(base+'/input',{...turn,token,headers:{authorization:token},url:'https://test.invalid'});
  assert.equal(added.status,202);
  assert.equal(worker.inputs[0].turn.jobId,jobId);
  assert.equal(worker.inputs[0].turn.mode,'queue');
  const log = worker.runs.journal(jobId);
  log.append('tool_result',{output:'hidden'});
  log.append('status',{kind:'codex_task',task:{state:'failed',name:'hidden command',detail:'hidden output'}});
  log.append('status',{kind:'background_task',state:'completed',detail:'hidden result'});
  log.append('done',{messageId:turn.messageId,finalText:'final answer'});
  worker.changeGrant({canReadToolOutput:true}); // stale replica must not relax ingress redaction
  const page = await entry.request(base+'/events?after=1&limit=1&token='+token);
  assert.equal(page.data.items[0].data.output,'[redacted by grant scope]');
  assert.equal(page.data.next,2);
  assert.equal(page.data.more,true);
  const updates = (await entry.request(base+'/events?after=2')).data.items;
  assert.equal(updates[0].data.task.state,'failed');
  assert.equal(updates[1].data.state,'completed');
  assert.doesNotMatch(JSON.stringify(updates),/hidden/);
  assert.equal((await entry.request(base+'/events?format=standard')).data.format,'standard');
  assert.equal((await entry.request(base+'/result?messageId='+turn.messageId)).data.text,'final answer');
  assert.deepEqual((await entry.request(base+'/stop',{})).data,{jobId,stopped:true});
  assert.equal(worker.stops[0].jobId,jobId);
  await assert.rejects(entry.request(base+'/events?format=http'),{status:400});
  for (const patch of [{op:'access.list'},{op:'jobs.list'},{op:'jobs.show',target:'other'},{grantId:null}]) {
    await assert.rejects(worker.panel.executeJob({...calls[0],...patch}),e=>[403,409].includes(e.status));
  }
  assert.equal(worker.starts.length,1);
});

test('submit is idempotent through concurrent calls, restart, and an RPC reply lost after preparation', async t => {
  const {entry,worker,other,calls,route} = fixture(t);
  const send = entry.execution.call;
  entry.execution.call = async (...args) => {
    await send(...args);
    throw Object.assign(Error('lost reply'),{delivery:'unknown',status:503});
  };
  await assert.rejects(entry.request('',job),{status:503});
  entry.open();
  entry.execution.route = async () => { throw Error('must not re-route'); };
  entry.execution.call = send;
  const retried = await entry.request('',{messageId:job.messageId,prompt:job.prompt});
  assert.equal(retried.status,200);
  assert.equal(retried.data.jobId,worker.runs.list()[0].id);
  assert.equal(calls.at(-1).lookupOnly,true);
  assert.equal(calls.at(-1).input,undefined);
  await assert.rejects(entry.request('',{...job,prompt:'different'}),{status:409});
  await assert.rejects(worker.panel.executeJob({...calls[0],input:{...job,prompt:'different'}}),{status:409});
  assert.equal(worker.starts.length,1);
  assert.equal(other.starts.length,0);
  entry.execution.route = async () => route;
  const next = {...job,messageId:'another-request'};
  const pair = await Promise.all([entry.request('',next),entry.request('',next)]);
  assert.equal(pair[0].data.jobId,pair[1].data.jobId);
  assert.equal(worker.starts.length,2);
});

test('direct routing revalidates locations, engines, grants and parent project at both ends', async t => {
  const {entry,worker,route,calls,token} = fixture(t);
  await assert.rejects(entry.request('',{...job,cwd:'/elsewhere'}),{status:403});
  await assert.rejects(entry.request('',{...job,parentRunId:'missing'}),{status:403});
  await assert.rejects(entry.request('',{...job,machineId:'other'}),{status:403});
  await assert.rejects(entry.request('',{...job,engine:'codex'}),{status:403});
  const original = structuredClone(route);
  route.engineId = 'codex';
  await assert.rejects(entry.request('',job),{status:403});
  Object.assign(route,structuredClone(original));
  route.location.cwd = '/demo/../escape';
  await assert.rejects(entry.request('',job),{status:403});
  assert.equal(calls.length,0);
  Object.assign(route,original);
  worker.projects[0].paths.worker = '/different';
  await assert.rejects(entry.request('',job),{status:403});
  worker.projects[0].paths.worker = '/demo';
  worker.changeGrant({allowedEngines:['codex']});
  await assert.rejects(entry.request('',job),{status:403});
  worker.changeGrant({allowedEngines:['claude'],allowedMachines:['other']});
  await assert.rejects(entry.request('',job),{status:403});
  worker.changeGrant({allowedMachines:['worker'],tokenExpiresAt:1});
  await assert.rejects(entry.request('',job),{status:401});
  worker.changeGrant({tokenExpiresAt:undefined,operationGroups:['sessions']});
  await assert.rejects(entry.request('',job),{status:403});
  assert.equal(worker.starts.length,0);
  worker.changeGrant({operationGroups:['jobs']});
  const {data:{jobId}} = await entry.request('',job);
  await entry.request('',{...job,messageId:'child-request',parentRunId:jobId});
  assert.equal(worker.starts.length,2);
  worker.changeGrant({tokenExpiresAt:1});
  await assert.rejects(entry.request('/'+jobId+'/stop',{}),{status:401});
  assert.equal(worker.stops.length,0);
  const count = calls.length;
  entry.changeGrant({tokenExpiresAt:1});
  await assert.rejects(entry.request('/'+jobId,undefined,token),{status:401});
  assert.equal(calls.length,count);
});

test('resume requires independent session ownership and a live paired grant on the executor', async t => {
  const {entry,worker,route,grant,calls} = fixture(t);
  const resume = {...job,sessionId:'existing-session'};
  entry.owner = {machineId:'worker',project:'/demo',engine:'claude'};
  route.owner = {id:resume.sessionId,...entry.owner};
  await assert.rejects(entry.request('',resume),{status:404});
  worker.owner = {...entry.owner,project:'/demo-elsewhere'};
  await assert.rejects(entry.request('',resume),{status:403});
  worker.owner = entry.owner;
  const {data:{jobId}} = await entry.request('',resume);
  const payload = calls.at(-1);
  const unpaired = worker.panel.access.issue({...scoped,name:'unpaired'});
  await assert.rejects(worker.panel.executeJob({...payload, grantId:unpaired.id}),{status:401});
  worker.panel.access.revoke(grant.id);
  await assert.rejects(entry.request('/'+jobId),{status:401});
  await assert.rejects(entry.request('',resume),{status:401});
  assert.equal(worker.starts.length,1);
});

test('different ingress discovers by job ID and checks local scope before mutation; missing jobs never forward twice', async t => {
  const {entry,worker,other,calls} = fixture(t,{role:'projects'});
  const {data:{jobId}} = await entry.request('',job);
  Object.assign(other.execution,entry.execution);
  other.projects.length = 0;
  await assert.rejects(other.request('/'+jobId+'/stop',{}),{status:404});
  assert.equal(calls.at(-1).metadataOnly,true);
  assert.equal(worker.stops.length,0);
  other.projects.push(...entry.projects);
  assert.equal((await other.request('/'+jobId)).data.jobId,jobId);
  const count = calls.length;
  await assert.rejects(other.request('/no-such-job/stop',{}),{status:404});
  assert.equal(calls.length,count);
  other.execution.findJob = async () => 'worker';
  await assert.rejects(other.request('/no-such-job/stop',{}),{status:404});
  assert.equal(calls.length,count+1);
  assert.equal(other.starts.length,0);
  assert.equal(worker.stops.length,0);
});

test('concurrency reserves in-flight starts, verifies remote receipts, and rejects unverifiable work', async t => {
  const {entry,worker,other} = fixture(t,{...scoped,maxConcurrentJobs:1});
  const second = {...job,messageId:'request-next'};
  const results = await Promise.allSettled([entry.request('',job),entry.request('',second)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status,429);
  assert.equal(worker.starts.length,1);
  const next = worker.starts[0].input.messageId === job.messageId ? second : job;
  entry.open();
  await assert.rejects(entry.request('',next),{status:429});
  Object.assign(other.execution,entry.execution);
  await assert.rejects(other.request('',next),{status:429}); // executor's own admission check
  const send = entry.execution.call;
  entry.execution.call = async () => { throw Object.assign(Error('offline'),{status:503}); };
  await assert.rejects(entry.request('',next),{status:503});
  assert.equal(worker.starts.length,1);
  entry.execution.call = send;
  worker.runs.update(worker.runs.list()[0].id,{state:'completed'});
  assert.equal((await entry.request('',next)).status,202);
  assert.equal(worker.starts.length,2);
});

test('null route preserves local and older execution; no rebroadcast when a target was selected', async t => {
  const {entry,worker,route} = fixture(t,{role:'manage'});
  entry.execution.route = async () => null;
  assert.equal((await entry.request('',job)).status,202);
  assert.equal(entry.starts[0].options.execution,undefined);
  assert.equal((await entry.request('',job)).status,200);
  entry.execution.route = async () => route;
  entry.execution.call = async () => { throw Object.assign(Error('lost'),{status:503}); };
  const unresolved = {...job,messageId:'not-confirmed'};
  await assert.rejects(entry.request('',unresolved),{status:503});
  entry.execution.route = async () => null;
  entry.execution.call = async (_,method,payload) => worker.panel.executeJob(payload);
  await assert.rejects(entry.request('',unresolved),{status:409});
  assert.equal(worker.starts.length,0);
  assert.equal(entry.starts.length,1);
});
