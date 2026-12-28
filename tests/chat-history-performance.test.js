const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..');

test('chat history defers large payloads without mutating full history or mixing offsets', () => {
  const { chatHistoryPage } = require('../http/chat-history');
  const image = { mimeType:'image/png', data:'a'.repeat(100000) };
  const tool = { id:'call', name:'exec_command', state:'done', input:{cmd:'test'}, output:'abc'.repeat(5000) };
  const page = { id:'one', revision:'r1', historyBefore:20, messages:[
    {role:'user',text:'first',images:[image]},
    {role:'assistant',text:'ok',tools:[tool,{...tool,id:'task',task:{id:'bg'}},{...tool,id:'small',output:'OK'}]},
  ] };
  const raw = JSON.stringify(page);
  const summary = chatHistoryPage(page,'chat');
  const [user,reply] = summary.messages;
  assert.equal(user.images[0].data,undefined);
  assert.equal(user.detailRef.before,21);
  assert.equal(reply.detailRef.before,22);
  assert.equal(reply.tools[0].output,undefined);
  assert.equal(reply.tools[0].outputDeferred,true);
  assert.equal(reply.tools[0].input.cmd,'test');
  assert.equal(reply.tools[1].output,tool.output);
  assert.equal(reply.tools[2].output,'OK');
  assert.equal(JSON.stringify(page),raw);
  assert.equal(chatHistoryPage(page,''),page);
  for(const extra of [{liveReplay:true},{checkpoint:true},{revision:''}]) {
    const special={...page,...extra};
    assert.equal(chatHistoryPage(special,'chat'),special);
  }
  const single = { ...page,revision:'r2',historyBefore:21,messages:page.messages.slice(1) };
  const restored=chatHistoryPage(single,'chat-detail').messages[0];
  assert.deepEqual(restored.detailRef,reply.detailRef);
  assert.equal(restored.tools[0].output,tool.output);
  tool.output='changed'.repeat(3000);
  assert.notEqual(chatHistoryPage(single,'chat-detail').messages[0].detailRef.key,reply.detailRef.key);
  const redacted=require('../remote/panel').historyForGrant(page,{canReadToolOutput:false});
  assert.equal(chatHistoryPage(redacted,'chat').messages[1].detailRef,undefined);
});

test('large JSON reads do not synchronously compress on the execution event loop', async () => {
  const source = fs.readFileSync(path.join(root,'server.js'),'utf8');
  const zlib = require('node:zlib'), payload={text:'原始内容'.repeat(40000)};
  const context = { zlib, Buffer };
  vm.runInNewContext(source.slice(source.indexOf('function sendJSON('),source.indexOf('function readBody(')),context);
  let data, headers;
  const res = {req:{method:'GET',headers:{'accept-encoding':'gzip'}},writeHead(status,h){ assert.equal(status,200); headers=h; },end(buf){ data=buf; }};
  const pending = context.sendJSON(res,200,payload);
  assert.equal(!!data,false,'large gzip must yield before returning the body');
  await pending;
  assert.equal(headers['Content-Encoding'],'gzip');
  assert.deepEqual(JSON.parse(zlib.gunzipSync(data)),payload);
  data=null;
  const closed=context.sendJSON(res,200,payload);
  res.destroyed=true;
  await closed;
  assert.equal(data,null);
});

test('one detail request per message, with safe retry on stale content, ownership or offsets',async()=>{
  const context = {globalThis:null};
  context.globalThis=context;
  vm.runInNewContext(fs.readFileSync(path.join(root,'chat-window.js'),'utf8'),context);
  const ref={before:21,key:'a'.repeat(64)}, message={role:'assistant',detailRef:ref};
  const full={role:'assistant',detailRef:ref,tools:[{id:'t',output:'full'}]};
  const good={id:'thread',historyBefore:20,messages:[full]};
  let calls=0, response=good;
  const api=async(method,path)=>{
    calls++;
    assert.equal(method,'GET');
    const url = new URL(path,'http://test/');
    assert.equal(url.pathname,'/sessions/thread/messages');
    for (const [k,v] of Object.entries({source:'transcript',view:'chat-detail',before:'21',limit:'1'})) assert.equal(url.searchParams.get(k),v);
    return response;
  };
  const read=()=>context.ChatWindow.detail(api,'thread',message);
  for(const bad of [{id:'other'},{historyBefore:21},{checkpoint:true},{messages:[{...full,detailRef:{...ref,key:'other'}}]}]) {
    response={...good,...bad};
    await assert.rejects(read());
  }
  response=good;
  assert.deepEqual(await Promise.all([read(),read()]),[full,full]);
  assert.equal(calls,5);
});

test('Find expanding many results cannot launch an unbounded batch of history reads',async()=>{
  const context={};
  vm.runInNewContext(fs.readFileSync(path.join(root,'chat-window.js'),'utf8'),context);
  let pending=0,peak=0;
  const requests=Array.from({length:14},(_,i)=>{
    const message={role:'assistant',detailRef:{before:i+1,key:'key'+i}};
    return context.ChatWindow.detail(async()=>{
      pending++;peak=Math.max(peak,pending);
      await new Promise(resolve=>setImmediate(resolve));
      pending--;
      return {id:'thread',historyBefore:i,messages:[message]};
    },'thread',message);
  });
  await Promise.all(requests);
  assert.ok(peak<=3,'peak reads: '+peak);
  assert.equal(pending,0);
});
