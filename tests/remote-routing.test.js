const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createClient, routeCacheFile } = require('../remote/client');
const { proof, panelRoutes, backups } = require('../remote/routes');

const primary='https://entry.example', secondary='https://other.example', third='https://third.example';
const token='ma_agent_route_fixture', key=crypto.createHash('sha256').update(token).digest('hex');
const members = [{id:'one',url:primary},{id:'two',url:secondary},{id:'three',url:third},{id:'vote',url:'https://vote.example',witness:true}];
const topology={...panelRoutes({clusterId:'cluster',nodeId:'one',members},()=>''),grantId:'grant'};
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'remote-routing-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'profile.json'), calls=[];
  const state={topology,failed:new Map(),badProof:new Set(),refuse:new Set()};
  const transport=async(base,bearer,endpoint,method,data)=>{
    calls.push({base,bearer,endpoint,method,data});
    const failure=state.failed.get(base+' '+endpoint);
    if(failure)throw Object.assign(Error('untrusted body: '+base),typeof failure==='number'?{status:failure}:{networkCode:failure});
    if(endpoint==='agent-access/endpoint-proof'){
      assert.equal(bearer,'');
      assert.equal(data.challenge,proof(key,data,'client'));
      return {json:async()=>({proof:state.badProof.has(base)?'wrong':proof(key,data,'panel')})};
    }
    if(state.refuse.has(base))throw Object.assign(Error('denied'),{status:401});
    const selfId=state.topology.members.find(m=>m.origins.includes(base))?.id || 'one';
    return {json:async()=>({version:1,role:'read',operations:[{name:'jobs.submit'}],endpoints:{...state.topology,selfId}})};
  };
  const client=(initial)=>createClient({file,primary,token,initial,transport});
  return {file,calls,state,client};
}

test('pairing cache excludes witnesses, unsafe downgrades, loops and duplicate origins',()=>{
  assert.deepEqual(topology.members.map(m=>m.id),['one','two','three']);
  const mixed={members:[{id:'two',origins:[secondary,secondary,'https://127.0.0.1:4321','http://unsecured.example','file:///tmp','https://secret@host/']}]};
  assert.deepEqual(backups(primary,mixed),[{id:'two',base:secondary}]);
});

test('new and legacy profiles refresh their grant-specific endpoint cache without overwriting credentials',async t=>{
  const {client,state,file}=fixture(t);
  const original={base:primary,token};
  fs.writeFileSync(file,JSON.stringify(original));
  const c=client(); await c.select(); await new Promise(setImmediate);
  const cache=routeCacheFile(file,primary,token);
  assert.equal(JSON.parse(fs.readFileSync(cache)).members.length,3);
  state.topology={...topology,members:topology.members.slice(0,2)};
  await client().select(); await new Promise(setImmediate);
  assert.deepEqual(client().origins,[primary,secondary]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),original);
  assert.ok(!fs.readFileSync(cache,'utf8').includes(token));
});

test('an unreachable primary and an unverified backup receive no bearer on discovery',async t=>{
  const {client,state,calls}=fixture(t);
  state.failed.set(primary+' agent-access/endpoint-proof','ECONNREFUSED');
  state.badProof.add(secondary);
  const c=client(topology); await c.select();
  assert.equal(c.active,third);
  assert.ok(calls.filter(x=>x.base!==third).every(x=>!x.bearer));
  state.failed.clear();calls.length=0;
  const next=client();await next.select();assert.equal(next.active,primary);
  assert.ok(calls.every(x=>x.base===primary));
});

test('failed paired discovery reports each stage without addresses, response bodies or a new pairing request',async t=>{
  const {client,state,calls}=fixture(t);
  state.failed.set(primary+' agent-access/endpoint-proof',502);
  state.failed.set(secondary+' capabilities',504);
  state.failed.set(third+' agent-access/endpoint-proof','ECONNREFUSED');
  await assert.rejects(client(topology).select(),error=>{
    assert.equal(error.networkCode,'ECONNREFUSED');
    assert.match(error.message,/首选.*入口验证.*HTTP 502.*备选1.*能力查询.*HTTP 504.*备选2.*入口验证.*ECONNREFUSED/);
    assert.match(error.message,/调用方.*网络.*不能据此判断授权失效/);
    assert.doesNotMatch(error.message,/example|untrusted|ma_agent_|grant|重新配对/);
    return true;
  });
  assert.deepEqual(calls.filter(x=>x.bearer).map(x=>x.base),[secondary]);
  assert.equal(calls.length,4);
});

test('verification failures are not disguised as connectivity issues or used to bypass a denial',async t=>{
  const {client,state,calls}=fixture(t);
  state.badProof.add(primary);
  state.failed.set(secondary+' agent-access/endpoint-proof',403);
  state.failed.set(third+' agent-access/endpoint-proof',502);
  await assert.rejects(client(topology).select(),error=>{
    assert.equal(error.status,502);
    assert.match(error.message,/入口验证失败.*HTTP 403.*HTTP 502/);
    assert.doesNotMatch(error.message,/example|untrusted|仅.*网络/);
    return true;
  });
  assert.ok(calls.every(x=>!x.bearer));
  calls.length=0;
  state.failed.set(primary+' agent-access/endpoint-proof',403);
  await assert.rejects(client().select(),{status:403});
  assert.equal(calls.length,1);
});

test('a gateway status on a business request does not trigger discovery or replay a write',async t=>{
  const {client,state,calls}=fixture(t);
  const c=client(topology);await c.select();calls.length=0;
  state.failed.set(primary+' agent-jobs',502);
  await assert.rejects(c.call('agent-jobs','POST',{messageId:'original'},'jobs.submit'),{status:502});
  assert.equal(calls.length,1);
});

test('an authenticated denial is terminal; a possibly dispatched write is never replayed',async t=>{
  const {client,state,calls}=fixture(t);
  const c=client(topology);
  state.refuse.add(primary);
  await assert.rejects(c.select(),{status:401});
  assert.ok(calls.every(x=>x.base===primary));
  state.refuse.clear();await c.select();
  state.failed.set(primary+' agent-jobs','ECONNRESET');calls.length=0;
  await assert.rejects(c.call('agent-jobs','POST',{messageId:'original'},'jobs.submit'),/核对结果/);
  assert.equal(calls.length,1);
  state.failed.set(primary+' agent-jobs','ECONNREFUSED');calls.length=0;
  await c.call('agent-jobs','POST',{messageId:'original'},'jobs.submit');
  assert.equal(c.active,secondary);
  const writes=calls.filter(x=>x.endpoint==='agent-jobs');
  assert.deepEqual(writes.map(x=>x.data.messageId),['original','original']);
});

test('a read reconnects if the panel goes away between discovery and the actual query',async t=>{
  const {client,state}=fixture(t);
  const c=client(topology);await c.select();
  state.failed.set(primary+' agent-jobs/abc','ECONNRESET');
  await c.call('agent-jobs/abc');
  assert.equal(c.active,secondary);
});
