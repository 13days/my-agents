const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { createAcpServer, ERR_SESSION_NOT_FOUND } = require('../core/acp-server');

test('ACP stdio JSON-RPC server handles initialize, session lifecycle, -32002 missing session, and prompt updates', async () => {
  const sessions = new Map([['sess-1', { id: 'sess-1', title: 'Demo', engine: 'claude', model: 'sonnet' }]]);
  const backend = {
    listSessions: async () => [...sessions.values()],
    getSession: async id => sessions.get(id) || null,
    forkSession: async id => {
      const next = { id: id + '-fork', title: 'Fork', engine: 'claude' };
      sessions.set(next.id, next);
      return { sessionId: next.id };
    },
    validateModel: async (_s, model) => model !== 'unknown-model',
    cancelSession: async () => true,
    prompt: async ({ sessionId, prompt, onEvent }) => {
      onEvent({ seq: 1, event: 'tool', data: { id: 't1', name: 'Read', input: {} } }, { runId: 'run-1', sessionId });
      onEvent({ seq: 2, event: 'done', data: { finalText: 'Reply to: ' + prompt } }, { runId: 'run-1', sessionId });
      return { jobId: 'run-1', sessionId, status: 'SUCCESS', response: 'Reply to: ' + prompt };
    },
  };

  const out = new PassThrough();
  const messages = [];
  out.on('data', chunk => {
    for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) messages.push(JSON.parse(line));
  });
  const server = createAcpServer({ backend, output: out });

  await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(messages.at(-1).result.serverInfo.name, 'my-agents');

  await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'session/load', params: { sessionId: 'missing' } });
  assert.equal(messages.at(-1).error.code, ERR_SESSION_NOT_FOUND);

  await server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'session/set_mode', params: { sessionId: 'sess-1', mode: 'plan' } });
  assert.equal(messages.at(-1).result.mode, 'plan');

  await server.handleMessage({ jsonrpc: '2.0', id: 4, method: 'session/set_model', params: { sessionId: 'sess-1', model: 'unknown-model' } });
  assert.equal(messages.at(-1).error.code, -32602);

  await server.handleMessage({ jsonrpc: '2.0', id: 5, method: 'session/fork', params: { sessionId: 'sess-1' } });
  assert.equal(messages.at(-1).result.sessionId, 'sess-1-fork');

  await server.handleMessage({ jsonrpc: '2.0', id: 6, method: 'session/prompt', params: { sessionId: 'sess-1', prompt: 'hello acp' } });
  const promptReply = messages.find(m => m.id === 6);
  assert.equal(promptReply.result.status, 'SUCCESS');
  assert.equal(promptReply.result.response, 'Reply to: hello acp');
  assert.ok(messages.some(m => m.method === 'session/update' && m.params.update?.event === 'step_update'));
});

const { createHttpAcpBackend } = require('../core/acp-server');
async function panel(t, dispatch) {
  const calls = [];
  const http = require('node:http').createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://localhost');
    const input = { route:url.pathname.slice(5), query:url.searchParams, method:req.method,
      body:body && JSON.parse(body), auth:req.headers.authorization };
    calls.push(input);
    const [status, result] = await dispatch(input);
    res.writeHead(status, {'content-type':'application/json'});
    res.end(JSON.stringify(result));
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const backend = createHttpAcpBackend({ base:'http://127.0.0.1:'+http.address().port, token:'fixture' });
  const messages = [];
  const server = createAcpServer({backend, output:{write:line=>messages.push(JSON.parse(line))}});
  let seq = 0;
  async function rpc(method,params={}) {
    const id = ++seq;
    await server.handleMessage({ jsonrpc:'2.0', id, method, params });
    return messages.find(m=>m.id===id);
  }
  return {calls,backend,messages,rpc};
}
const listing = { items:[{id:'older',engine:'codex'}],total:1 };

test('HTTP ACP reports the package version and rejects unsupported execution modes and model syntax before submission', async t => {
  const {calls,rpc} = await panel(t, () => [200,listing]);
  const {result} = await rpc('initialize');
  assert.equal(result.serverInfo.version, require('../package.json').version);
  assert.deepEqual(result.capabilities.modes,['default']);
  assert.equal(result.capabilities.prompt.midTurnSteer,false);
  for (const mode of ['plan','accept-edits','typo']) {
    for (const method of ['session/set_mode','session/prompt'])
      assert.equal((await rpc(method,{sessionId:'older',mode,prompt:'test'})).error.code,-32602);
  }
  for (const model of ['bad model','sonnet']) for (const method of ['session/set_model','session/prompt'])
    assert.equal((await rpc(method,{sessionId:'older',model,prompt:'test'})).error.code,-32602);
  assert.equal(calls.filter(c=>c.method!=='GET').length,0);
});

test('HTTP ACP finds old sessions by exact scoped ID through paged partial matches', async t => {
  const {backend,calls} = await panel(t, ({query}) => query.get('q')==='older' && query.get('offset')==='200'
    ? [200,{...listing,total:201}] : [200,{items:Array(200).fill({id:'older-copy'}),total:201}]);
  assert.equal((await backend.getSession('older'))?.id,'older');
  assert.equal(calls.length,2);
  assert.ok(calls.every(c=>c.auth==='Bearer fixture' && c.query.get('q')==='older'));
});

test('HTTP ACP requires a reply location and checks native fork receipts and permission errors without write retries', async t => {
  const good = {sessionId:'new-session',native:true,forked:true,started:false,sourceId:'older'};
  let next;
  const {rpc,calls} = await panel(t, ({route}) => route==='agent-sessions' ? [200,listing] : next);
  const params = {sessionId:'older',title:'copy',forkAt:{index:3}};
  assert.equal((await rpc('session/fork',{sessionId:'older'})).error?.code,-32602);
  for (const data of [{native:false},{started:true},{sourceId:'another'},{sessionId:'older'},{forked:false}]) {
    next = [200,{...good,...data}];
    assert.ok((await rpc('session/fork',params)).error);
  }
  for(const status of [403,409]) {
    next = [status,{error:'denied'}];
    assert.equal((await rpc('session/fork',params)).error.data.status,status);
  }
  next = [200,good];
  assert.equal((await rpc('session/fork',params)).result.sessionId,'new-session');
  const forks = calls.filter(c=>c.method==='POST');
  assert.equal(forks.length,8);
  assert.ok(forks.every(c=>c.route==='sessions/older/fork'));
  assert.deepEqual(forks.at(-1).body,{title:'copy',forkAt:{index:3}});
});

test('HTTP ACP cancellation targets only its outstanding job, preserves unknown delivery and never resubmits', {timeout:5000},async t=>{
  let unblock, notify;
  const polling = new Promise(resolve=>{notify=resolve});
  const gate = new Promise(resolve=>{unblock=resolve});
  t.after(unblock);
  const job = {jobId:'job-1',sessionId:'older',messageId:'request-1'};
  const {rpc,calls,messages} = await panel(t,async ({route,query})=>{
    if (route==='agent-sessions') return [200,listing];
    if (route==='agent-jobs') return [202,job];
    if (route==='agent-jobs/job-1/stop') return [200,{jobId:'job-1',stopped:true}];
    if (route.endsWith('/events')) {
      if (query.get('after')==='0') return [200,{...job,state:'unknown',more:true,next:1,items:[{seq:1,event:'text',data:{text:'partial'}}]}];
      notify(); await gate;
      return [200,{...job,state:'unknown',more:false,next:1,items:[]}];
    }
    return [200,{...job,state:'unknown',status:'UNKNOWN',finished:false,delivery:'unknown',text:'partial'}];
  });
  const params={sessionId:'older'};
  const prompt=rpc('session/prompt',{...params,messageId:job.messageId,prompt:'do'});
  await polling;
  try {
    assert.equal((await rpc('session/cancel',{...params,jobId:'other'})).result.cancelled,false);
    assert.equal((await rpc('session/cancel',params)).result.cancelled,true);
  } finally { unblock(); }
  const {result}=await prompt;
  assert.equal(result.status,'UNKNOWN');
  assert.equal(result.delivery,'unknown');
  assert.equal(result.finished,false);
  assert.equal((await rpc('session/cancel',params)).result.cancelled,false);
  assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>c.route),['agent-jobs','agent-jobs/job-1/stop']);
  assert.equal(messages.filter(m=>m.method==='session/update' && m.params.update).length,1);
});

test('HTTP ACP refuses invalid or mismatched job pages and results without replaying a write', {timeout:5000}, async t=>{
  let page, answer;
  const job={jobId:'job-1',messageId:'request-1',sessionId:'older'};
  const {rpc,calls}=await panel(t,({route})=>route==='agent-jobs'?[202,job]:[200,route.endsWith('/events')?page:answer]);
  const valid={...job,state:'completed',next:0,items:[],more:false};
  for (const patch of [{jobId:'job-2'},{items:null},{state:'bogus'},{more:true},{next:-1},{}]) {
    page = {...valid,...patch};
    answer = {...job,messageId:'another'};
    assert.ok((await rpc('session/prompt',{prompt:'do',messageId:job.messageId})).error);
  }
  assert.equal(calls.filter(c=>c.method==='POST').length,6);
  assert.equal(calls.filter(c=>c.route.endsWith('/result')).length,1);
});

test('ACP retains the write key on observation failure, never retries or stops an unconfirmed job', async t=>{
  let submit = true;
  const {rpc,calls}=await panel(t,({route})=>{
    if (route==='agent-sessions') return [200,listing];
    if (route==='agent-jobs' && submit) return [202,{jobId:'observed',messageId:'request-1',sessionId:'older'}];
    return [503,{error:'temporarily unavailable'}];
  });
  for (const id of ['request-1','request-2']) {
    const {error}=await rpc('session/prompt',{sessionId:'older',messageId:id,prompt:'do'});
    assert.equal(error.data.status,503);
    assert.equal(error.data.messageId,id);
    assert.equal(error.data.jobId,submit?'observed':undefined);
    assert.equal((await rpc('session/cancel',{sessionId:'older'})).result.cancelled,false);
    submit=false;
  }
  assert.deepEqual(calls.filter(c=>c.method==='POST').map(c=>c.body.messageId),['request-1','request-2']);
});
