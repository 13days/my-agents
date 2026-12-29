const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createConversations,createCheckpointMirror}=require('../core/conversations');
test('portable checkpoints retain user messages and partial responses across restarts',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'conversation-checkpoints-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=createConversations({dir});store.put('saved-session',{machineId:'mac',project:'/Users/test/app',engine:'claude'});
 store.record('saved-session','input',{id:'turn',prompt:'hello'});store.record('saved-session','text',{messageId:'turn',text:'partial'});store.record('saved-session','error',{});store.flush();
 const restored=createConversations({dir}).get('saved-session');assert.equal(restored.machineId,'mac');assert.equal(restored.state,'interrupted');assert.deepEqual(restored.messages.map(m=>m.text),['hello','partial']);
 store.merge({...restored,updatedAt:restored.updatedAt-1,messages:[]});assert.equal(store.get('saved-session').messages.length,2);
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const file = path.join(dir, 'panel-conversations.json');
  let writes = 0;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (src, dest) => {
    if (dest === file) writes++;
    return rename(src, dest);
  });
  return { dir, file, store:createConversations({dir}), writes:() => writes };
}

test('replaying identical checkpoints does not rewrite the table; same-ms progress still persists', t => {
  const {dir, file, store, writes} = fixture(t);
  const rows = Array.from({length:157}, (_, n) => ({id:`session-${n}`, updatedAt:100+n,
    machineId:'worker', messages:[{text:'a'.repeat(12000)}]}));
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(rows.map(row => [row.id, row]))));
  for (const row of rows) store.merge(row);
  assert.equal(writes(), 0);
  const next = {...rows[0], messages:[{text:'done'}]};
  store.merge(next);
  store.merge({...next, updatedAt:99, messages:[]});
  assert.equal(writes(), 1);
  assert.deepEqual(createConversations({dir}).get(next.id), next);
  // Another writer (snapshot replication) can replace the file while this cache is warm.
  const external = {...next, updatedAt:200, messages:[{text:'fresh'}]};
  createConversations({dir}).merge(external);
  store.merge(next);
  assert.deepEqual(store.get(next.id), external);
  assert.equal(writes(), 2);
});

test('a checkpoint outside the 1000 most recent sessions cannot cause a rewrite', t => {
  const {store, writes, file} = fixture(t);
  const rows = Array.from({length:1000}, (_, i) => ({id:`session-${i}`, updatedAt:i+2}));
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(rows.map(row => [row.id,row]))));
  store.merge({id:'too-old-session', updatedAt:1});
  assert.equal(writes(), 0);
  store.merge({id:'recent-session', updatedAt:1002});
  assert.equal(writes(), 1);
  assert.equal(store.get('session-0'), undefined);
  assert.equal(Object.keys(store.read()).length, 1000);
});

test('an unchanged checkpoint after message-budget trimming is not rewritten', t => {
  const {store, writes} = fixture(t);
  const big = {id:'over-budget', updatedAt:10, messages:[{text:'x'.repeat(2*1024*1024)}]};
  store.merge(big);
  assert.deepEqual(store.get(big.id).messages, []);
  store.merge({...big, messages:[{text:'x'.repeat(2*1024*1024)}]});
  assert.equal(writes(), 1);
  assert.equal(big.messages.length, 1, 'trimming must not mutate the caller');
  store.merge({...big, updatedAt:11, messages:[{text:'small'}]});
  assert.equal(writes(), 2);
  assert.equal(store.get(big.id).messages[0].text, 'small');
});

test('reconnect mirror bounds outstanding RPCs and never forwards a foreign checkpoint or overlaps ticks', async () => {
  const rows = Array.from({length:157}, (_,n) => ({id:`mirrored-${n}`,machineId:'worker'}));
  const seen = [];
  let pending = 0, peak = 0;
  const peer = { async call(method,row,opts) {
    assert.equal(method,'conversations.put'); assert.equal(opts.timeout,5000);
    peak = Math.max(peak,++pending); seen.push(row.id);
    await new Promise(resolve => setImmediate(resolve)); pending--;
    return {ok:true};
  }};
  const mirror = createCheckpointMirror({ self:'worker', read:() => [...rows,{id:'another-one',machineId:'other'}], target:() => ({peer,term:1}) });
  await Promise.all([mirror(), mirror()]);
  await mirror();
  assert.deepEqual(seen, rows.map(r=>r.id));
  assert.ok(peak > 0 && peak <= 4);
});

test('a failed mirror or leadership change cannot mark the new peer or term as synchronized', async () => {
  const rows = Array.from({length:12}, (_,n) => ({id:`mirrored-${n}`,machineId:'worker'}));
  let term = 3, oldCalls = 0, calls = 0, fail = true;
  const fresh = {async call(){ calls++; if(fail) throw Error('timeout'); return {ok:true}; }};
  let peer = {async call(){ oldCalls++; peer=fresh; return {ok:true}; }};
  const mirror = createCheckpointMirror({self:'worker', read:()=>rows, target:()=>({peer,term})});
  await mirror();
  assert.ok(oldCalls > 0 && oldCalls <= 4);
  assert.equal(calls,0);
  await mirror();
  assert.ok(calls > 0 && calls <= 4);
  calls = 0; fail = false;
  await mirror(); await mirror();
  assert.equal(calls,rows.length);
  term++;
  await mirror();
  assert.equal(calls,2*rows.length);
});

test('an authoritative final answer retains tool truncation and survives duplicate completion',t=>{
  const {store,dir}=fixture(t);
  const id='test-session', messageId='question';
  store.put(id,{engine:'claude'});
  store.record(id,'input',{id:messageId,prompt:'check'});
  for(let i=0;i<12;i++) store.record(id,'tool',{id:'t'+i,messageId,name:'Read'});
  for(let i=0;i<2;i++) store.record(id,'done',{messageId,finalText:'answer'});
  const messages=createConversations({dir}).get(id).messages;
  assert.equal(messages.length,2);
  assert.equal(messages[1].truncated,true);
  assert.equal(messages[1].tools.length,8);
  assert.equal(messages[1].text,'answer');
});

test('tool identifiers reused by another turn cannot steal a late result',t=>{
  const {store}=fixture(t);
  const id='test-session';
  store.put(id,{engine:'codex'});
  for (const messageId of ['earlier','later']) {
    store.record(id,'input',{id:messageId,prompt:'check'});
    store.record(id,'tool',{id:'call-0',messageId,name:'Read'});
  }
  store.record(id,'tool_result',{id:'call-0',output:'ambiguous'});
  store.record(id,'tool_result',{id:'call-0',messageId:'earlier',output:'ok'});
  const replies=store.get(id).messages.filter(m=>m.tools);
  assert.deepEqual(replies.map(m=>m.tools[0].state),['done','unknown']);
  store.flush();
});

test('late tool evidence does not reopen a completed checkpoint',t=>{
  const {store}=fixture(t);
  const id='test-session', messageId='first';
  store.put(id,{engine:'claude'});
  store.record(id,'input',{id:messageId,prompt:'check'});
  store.record(id,'tool',{id:'t',messageId,name:'Read'});
  store.record(id,'done',{messageId,finalText:'done'});
  store.record(id,'tool_result',{id:'t',messageId});
  assert.equal(store.get(id).state,'completed');
  assert.equal(store.get(id).messages.at(-1).tools[0].state,'done');
  store.flush();
});

test('Codex proxy failures survive reload by turn, not by repeated prompt, without storing upstream details', t=>{
  const {store,dir}=fixture(t), id='codex-saved';
  const {withInputFailures}=require('../core/conversations');
  const {explainCodexError}=require('../engines/codex/runner');
  const at=n=>new Date(n*1000).toISOString();
  store.put(id,{engine:'codex'});
  for(const [i,code] of ['model_unavailable','no_available_model','provider_rejected','context_length_exceeded','invalid_image','invalid_encrypted_content',null].entries()) {
    const messageId=`turn-${i}`;
    store.record(id,'input',{id:messageId,prompt:'continue',timestamp:at(i*10)});
    const raw=JSON.stringify({error:{code,message:'sensitive-error'}});
    const error=code && explainCodexError(raw);
    if(code)assert.doesNotMatch(error,/sensitive-error|[{}]/);
    store.record(id,'done',{messageId,timestamp:at(i*10+6),isError:!!code,error});
  }
  const saved=createConversations({dir}).get(id);
  assert.doesNotMatch(JSON.stringify(saved),/sensitive-error/);
  const messages=Array.from({length:7},(_,i)=>({role:'user',text:'continue',timestamp:at(i*10+1)}));
  assert.deepEqual(withInputFailures(messages,saved.messages).map(m=>m.failureCode),
    ['model_unavailable','no_available_model','provider_rejected','context_length_exceeded','invalid_image','invalid_encrypted_content',undefined]);
  assert.equal(withInputFailures([{...messages[0],messageId:'different'}],saved.messages)[0].failureCode,undefined);
});

test('older Codex failures are recovered per delivery from closed jobs, not the latest successful reply', async t=>{
  const {store,dir}=fixture(t), id='prior-thread';
  const at=n=>new Date(n*1000).toISOString();
  const messages=['first','second','third','unknown'].map((key,i)=>({role:'user',text:'continue',id:key,timestamp:at(i*10)}));
  store.put(id,{engine:'codex',messages});
  const job={id:'legacy-run',sessionId:id,engine:'codex',state:'completed',messageIds:messages.map(m=>m.id),uncertainIds:['unknown']};
  const run=path.join(dir,'runs',job.id);fs.mkdirSync(run,{recursive:true});
  const rows=messages.map((m,i)=>JSON.stringify({event:'done',data:{messageId:m.id,timestamp:at(i*10+5),
    ...(i===2?{}:{isError:true,error:'{"error":{"message":"配置的代理不可用（HTTP 400）"}}'})}}));
  fs.writeFileSync(path.join(run,'events.jsonl'),'x'.repeat(600000)+'\n'+rows.join('\n')+'\n');
  const projected=await store.recoverInputFailures(id,messages,{byDelivery:()=>job});
  assert.deepEqual(projected.map(m=>m.failureCode),['provider_rejected','provider_rejected',undefined,undefined]);
  assert.ok(!store.get(id).messages.some(m=>m.failureCode));
  const other=await store.recoverInputFailures(id,messages,{byDelivery:()=>({...job,sessionId:'unrelated'})});
  assert.ok(!other.some(m=>m.failureCode));
});

test('payload failure remains attached to the right input across native reloads', t=>{
  const {store,dir}=fixture(t);
  const id='codex-test';
  store.put(id,{engine:'codex'});
  const at=n=>new Date(n*1000).toISOString();
  store.record(id,'input',{id:'first',prompt:'continue',timestamp:at(1)});
  store.record(id,'done',{messageId:'first',timestamp:at(12),isError:true,error:'unexpected status 413 Payload Too Large: secret'});
  store.record(id,'input',{id:'second',prompt:'continue',timestamp:at(15)});
  store.record(id,'done',{messageId:'second',timestamp:at(20)});
  const saved=createConversations({dir}).get(id);
  assert.equal(saved.messages[0].failureCode,'request_too_large');
  assert.ok(!JSON.stringify(saved).includes('secret'));
  const native=[2,16].map(n=>({role:'user',text:'continue',timestamp:at(n)}));
  const {withInputFailures}=require('../core/conversations');
  const result=withInputFailures(native,saved.messages);
  assert.equal(result[0].failureCode,'request_too_large');
  assert.equal(result[1].failureCode,undefined);
  assert.equal(native[0].failureCode,undefined);
});

test('Harness checkpoints keep prose boundaries across tools and never expose raw inputs',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'work-checkpoint-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=createConversations({dir});store.put('saved-session',{engine:'antigravity'});
 const send=(event,data)=>store.record('saved-session',event,{...data,messageId:'first'});
 send('input',{id:'first',prompt:'go'});
 send('text',{text:'checking'});
 send('tool',{id:'one',name:'Read',input:{path:'private-path'}});
 send('tool_result',{id:'one',output:'secret-output'});
 send('text',{text:'answer'});send('text',{text:'\n\nnext'});
 send('done',{finalText:'answer\n\nnext'});
 const reply=store.get('saved-session').messages.at(-1);
 assert.equal(reply.text,'checkinganswer\n\nnext');
 assert.deepEqual(reply.workMessages,[{start:0,toolsBefore:0},{start:8,toolsBefore:1}]);
 assert.doesNotMatch(JSON.stringify(reply),/private-path|secret-output/);
 send('text',{text:'x'.repeat(9000)});
 assert.equal(store.get('saved-session').messages.at(-1).workMessages,undefined);
});
