const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { createRunStore } = require('../core/run-store');
const { createSessionManager } = require('../core/session-manager');
const { subscribeExecution } = require('../core/direct-execution');

const sessionId = 'real-session', machineId = 'worker-b', messageId = 'first-message';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'execution-read-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const store = createRunStore({dir});
  const manager = createSessionManager({runStore:store, history:{}});
  const read = require('../core/execution-read').createExecutionRead({store, manager, self:() => machineId,
    authorize(request,op,meta) {
      assert.equal(op, 'chat.receipt'); assert.equal(meta.engine,'test');
      if (request.grantId === 'denied') throw Object.assign(Error('out of scope'),{status:403});
    }});
  const make = (id, resumedFrom) => {
    const {id:jobId} = store.begin({requestedId:'draft-session',node:'local',machineId,engine:'test'}, {messageId:id});
    store.update(jobId,{sessionId,jobMeta:{jobId,sessionId,machineId,engine:'test',node:'local',resumedFrom}});
    return {jobId,journal:store.journal(jobId)};
  };
  return {store,read,make};
}

test('ingress route and ownership probe errors are not_sent, a lost start RPC is still unknown',async()=>{
  const {createDirectExecution}=require('../core/direct-execution');
  const network={call:async()=>{throw Object.assign(Error('timeout'),{status:503});}};
  const worker={info:{directExecution:true},peer:network};
  const direct=createDirectExecution({self:()=> 'local',members:()=>[{id:machineId}],node:()=>worker,peer:()=>network,
    manager:{current:()=>null},locate:()=>null,ownerOf:async()=>{throw Object.assign(Error('preflight'),{status:503});},
    resolve:()=>({machineId}),plan:()=>null});
  await assert.rejects(direct.start({sessionId,machineId,engine:'codex'}),{delivery:'not_sent',message:'preflight'});
  await assert.rejects(direct.control(sessionId),{delivery:'not_sent',message:'timeout'});
  await assert.rejects(direct.start({machineId,engine:'codex'}),{delivery:'unknown',message:'timeout'});
});

test('receipts distinguish reservations and uncertain deliveries, pin the worker and verify authorization', t => {
  const {read,make} = fixture(t);
  const {jobId,journal} = make(messageId);
  const request = {messageId,machineId,sessionId,jobId};
  const unknown = {delivery:'unknown'};
  assert.deepEqual(read.receipt(request),unknown);
  journal.append('input',{id:messageId});
  journal.append('error',{messageId,delivery:'unknown'});
  assert.deepEqual(read.receipt(request),unknown);
  journal.append('turn',{id:messageId});
  assert.deepEqual(read.receipt(request),{...request,delivery:'accepted'});
  for (const key of Object.keys(request)) assert.deepEqual(read.receipt({...request,[key]:'wrong-id'}),unknown);
  assert.throws(() => read.receipt({...request,grantId:'denied'}),{status:403});
  assert.equal(read.receipt({messageId,sessionId:'draft-session'}).sessionId,sessionId);
});

test('a lost startup rejection is recoverable only with unique evidence on the executor',t=>{
  const {store,read}=fixture(t);
  const {id}=store.begin({node:'local',machineId,engine:'test',requestedId:sessionId},{messageId});
  const request={machineId,messageId,sessionId};
  const unknown={delivery:'unknown'};
  store.update(id,{state:'failed',error:'private diagnostic'});
  assert.deepEqual(read.receipt(request),unknown);
  store.update(id,{delivery:'not_sent'});
  assert.deepEqual(read.receipt(request),{...request,jobId:id,delivery:'not_sent'});
  for (const patch of [{machineId:'other'},{sessionId:'other'},{jobId:'other'},{messageId:'other'}])
    assert.deepEqual(read.receipt({...request,...patch}),unknown);
  assert.throws(()=>read.receipt({...request,grantId:'denied'}),{status:403});
  store.update(id,{resumedFrom:'old-job'});
  assert.equal(read.receipt({...request,jobId:'old-job'}).delivery,'not_sent');
  store.update(id,{uncertainIds:[messageId]});assert.deepEqual(read.receipt(request),unknown);
  store.update(id,{uncertainIds:[],messageIds:[messageId]});assert.deepEqual(read.receipt(request),unknown);
});

test('IM replay binds one accepted turn to its original job, even after replacement; only receipts follow resumedFrom', async t => {
  const {read,make} = fixture(t);
  const {jobId,journal} = make(messageId);
  const request = {messageId,machineId,sessionId,jobId,after:0};
  assert.equal(await read.recoverTurn(request),null);
  journal.append('input',{id:messageId});
  for (let n=0;n<130;n++) journal.append('text',{messageId,text:'part'});
  journal.append('done',{messageId}); journal.append('end',{});
  const next = make('second-message',jobId);
  next.journal.append('input',{id:'second-message'});
  const second = {...request,messageId:'second-message'};
  assert.equal(read.receipt(second).resumedFrom,jobId);
  assert.equal(read.receipt(second).jobId,next.jobId);
  // Concurrent continuations can share one replacement; the second is not its initial input.
  next.journal.append('input',{id:'third-message'});
  assert.equal(read.receipt({...request,messageId:'third-message'}).jobId,next.jobId);
  assert.equal(read.receipt({...request,messageId:'third-message',sessionId:'draft-session'}).delivery,'unknown');
  assert.equal(await read.recoverTurn(second),null);
  assert.equal(await read.recoverTurn({...request,sessionId:'other-session'}),null);
  assert.equal(await read.recoverTurn({...request,machineId:'other'}),null);
  const first = await read.recoverTurn({...request,jobId:undefined,sessionId:'draft-session'});
  assert.equal(first.jobId,jobId); assert.equal(first.sessionId,sessionId);
  assert.equal(first.rows.length,128); assert.equal(first.sequence,133); assert.equal(first.closed,true);
  const final = await read.recoverTurn({...request,after:128});
  assert.deepEqual(final.rows.map(r=>r.seq),[129,130,131,132,133]);
  assert.equal(final.rows.at(-1).event,'end');
  assert.throws(()=>read.exact('wrong-session',jobId),{status:409});
});

test('IM without a job receipt cannot select a conflicting message index or a legacy remote proxy', async t => {
  const {read,make,store} = fixture(t);
  const original = make(messageId);
  original.journal.append('input',{id:messageId});
  const request = {sessionId,messageId,machineId};
  const duplicate = make('different-id');
  duplicate.journal.append('input',{id:messageId});
  assert.equal(await read.recoverTurn(request),null);
  store.update(duplicate.jobId,{node:'another-machine'});
  assert.equal(read.receipt(request).delivery,'unknown');
  assert.throws(()=>read.exact(sessionId,duplicate.jobId),{status:409});
});

test('closed remote replay terminates even if the journal or the remaining page has no end frame', async () => {
  const meta = {sessionId,jobId:'archived-job'};
  const done = {seq:1,event:'done',data:{messageId}};
  for (const [rows,after] of [[[done],0], [[],1], [[done,{seq:2,event:'end',data:{state:'unknown'}}],0]]) {
    let body = '';
    const res = Object.assign(new EventEmitter(), {writeHead(){},write(text){body+=text;return true;},end(){this.writableEnded=true;}});
    await subscribeExecution(async () => ({rows,sequence:after+rows.length,closed:true}),
      machineId,{meta,after},{headers:{}},res,new URL('http://localhost/'));
    assert.equal(res.writableEnded,true);
    assert.equal(body.match(/event: end\n/g)?.length,1);
    assert.match(body,/event: replay_end/);
    if (rows.length === 2) assert.match(body,/id: archived-job:2\nevent: end\ndata: \{"state":"unknown"\}/);
    else assert.doesNotMatch(body,/id: .*\nevent: end/);
  }
});

test('SSE only retries transient page reads with the identical job and cursor, never a stale generation', async () => {
  for (const status of [503,409,403]) {
    const meta = {sessionId,jobId:'original-job'}, calls = [];
    let body = '';
    const res = Object.assign(new EventEmitter(), { writeHead(){},write(text){body+=text;return true;},end(){this.writableEnded=true;},destroy(){this.destroyed=true;this.emit('close');} });
    await subscribeExecution(async (worker,method,input) => {
      calls.push([worker,method,input.jobId,input.after]);
      if(calls.length===2) throw Object.assign(Error('lost'),{status});
      const seq = input.after+1;
      return {rows:[{event:seq===3?'end':'text',seq,data:{}}],sequence:seq,closed:seq===3};
    },machineId,{meta},{headers:{'last-event-id':'original-job:1'}},res,new URL('http://localhost/'));
    assert.deepEqual(calls,(status===503?[1,2,2]:[1,2]).map(cursor=>[machineId,'page',meta.jobId,cursor]));
    assert.equal(!!res.writableEnded,status===503);
    assert.equal(body.match(/id: original-job:2\n/g)?.length,1);
  }
});
