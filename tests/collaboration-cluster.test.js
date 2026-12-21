'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createClusterSharing } = require('../core/collaboration/cluster');
const { operations } = require('../remote/catalog');

function pair({target='executor',otherCluster=false}={}) {
  const config = {
    clusterId:'fixture', token:'test-only',
    members:[{id:'entry'},{id:target,label:'Host'},{id:'witness',witness:true}],
  };
  const handlers = new Map(), calls = [], writes = [], reads = [];
  const host = {handle:(method,fn)=>handlers.set(method,fn)};
  const entry = {async call(method,input) {
    const result = await handlers.get(method)(input);
    calls.push({method,input,result});
    return result;
  }};
  const local = node => (method,input) => {
    if (method !== 'list') {
      writes.push({node,method,input});
      return {ok:true,code:'private-invitation'};
    }
    reads.push(node);
    return {origin:'address-'+node,relay:{configured:false},hosted:[{id:'share-'+node}],joined:[{id:'guest-'+node}]};
  };
  const client = createClusterSharing({config:{...config,nodeId:'entry'},peer:id=>id===target && entry,local:local('entry')});
  const server = createClusterSharing({
    config:{...config,nodeId:target,clusterId:otherCluster?'another':config.clusterId},
    peer:id=>id==='entry' && host,local:local(target),
  });
  server.bind('entry',host);
  return {client,entry,host,calls,reads,writes,handlers,config,server};
}

test('同集群只聚合发出的分享，合并并发读取，不带回远端加入的会话',async()=>{
  const {client,calls,reads,writes}=pair();
  const [a,b]=await Promise.all([client.owner('list',{}),client.owner('list',{})]);
  assert.deepEqual(a,b);
  assert.deepEqual(a.hosted,[{id:'share-entry'},{id:'share-executor',machineId:'executor'}]);
  assert.deepEqual(a.hosts,[{label:'Host',machineId:'executor',origin:'address-executor',relay:{configured:false}}]);
  assert.deepEqual(a.joined,[{id:'guest-entry'}]);
  assert.equal(reads.filter(id=>id==='executor').length,1);
  assert.deepEqual(writes,[]);
  const data=await client.owner('invite',{machineId:'executor',sessionId:'private-session'});
  assert.equal(data.code,'private-invitation');
  assert.doesNotMatch(JSON.stringify(calls),/private-session|private-invitation|guest-executor|share-executor/);
  assert.deepEqual(writes,[{node:'executor',method:'invite',input:{sessionId:'private-session'}}]);
  assert.equal(calls.filter(c=>c.method==='collaboration.identity').length,1);
});

test('跨集群、非成员、见证节点、过期连接和额外转发均不能管理分享',async()=>{
  const {client,config,server,handlers,host,writes}=pair();
  const denied={status:403,delivery:'not_sent'};
  for(const machineId of ['unknown','witness','',null]) await assert.rejects(client.owner('invite',{machineId}),denied);
  for(const action of ['receive','join','inspect','leave','send','read','relayTest','relaySave','relayDisable','list']) {
    await assert.rejects(client.owner(action,{machineId:'executor'}),denied);
  }
  await assert.rejects(client.owner('approve',{machineId:'executor',grantId:'paired'}),denied);
  const reused=pair({otherCluster:true});
  await assert.rejects(reused.client.owner('invite',{machineId:'executor'}),denied);
  assert.deepEqual(reused.writes,[]);
  assert.throws(()=>handlers.get('collaboration.identity')({target:'another'}),denied);
  const old = new Map();
  server.bind('entry',{handle:(method,fn)=>old.set(method,fn)});
  assert.throws(()=>old.get('collaboration.identity')({target:'executor'}),denied);
  config.members[0].witness=true;
  assert.throws(()=>handlers.get('collaboration.identity')({target:'executor'}),denied);
  await assert.rejects(client.owner('invite',{machineId:'executor'}),denied);
  config.members[0].witness=false;
  host.closed=true;
  assert.throws(()=>handlers.get('collaboration.identity')({target:'executor'}),denied);
  assert.deepEqual(writes,[]);
});

test('离线和旧节点不能降级，执行后丢回执只返回结果未知，禁止补投或改走本机',async()=>{
  const {client,entry,writes,handlers}=pair();
  const input={machineId:'executor',id:'invite-1'};
  entry.closed=true;
  assert.equal((await client.owner('list',{})).hosts[0].unavailable,true);
  await assert.rejects(client.owner('approve',input),{status:503,delivery:'not_sent'});
  entry.closed=false;
  const call=entry.call;
  entry.call=async method=>{assert.equal(method,'collaboration.identity');return {publicKey:'old'};};
  await assert.rejects(client.owner('approve',input),{status:503,delivery:'not_sent'});
  assert.deepEqual(writes,[]);
  let sent;
  entry.call=async (method,body)=>{
    const reply=await call(method,body);
    if(method==='collaboration.manage') {
      sent=body;
      throw Error('lost acknowledgement');
    }
    return reply;
  };
  await assert.rejects(client.owner('approve',input),{status:503,delivery:'unknown'});
  await assert.rejects(handlers.get('collaboration.manage')(sent),{status:403});
  assert.deepEqual(writes,[{node:'executor',method:'approve',input:{id:input.id}}]);
});

test('配置的成员 ID 即使叫 local 也不会让远程邀请在入口签发',async()=>{
  const {client,writes}=pair({target:'local'});
  await client.owner('invite',{machineId:'local'});
  await client.owner('invite',{});
  assert.deepEqual(writes.map(w=>w.node),['local','entry']);
});

test('CLI 只有针对主人发出分享的五个写操作支持可选的执行机',()=>{
  const writes=operations.filter(o=>o.group==='collaboration' && o.inputSchema?.properties?.machineId);
  assert.deepEqual(writes.map(o=>o.name).sort(),['approve','decide','delivery','invite','revoke'].map(n=>'collaboration.'+n));
  for (const op of writes) {
    assert.equal(op.access,'owner');
    assert.ok(!op.inputSchema.required.includes('machineId'));
  }
});
