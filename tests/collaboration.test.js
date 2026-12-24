'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCollaboration } = require('../core/collaboration/service');
const { decodeInvite } = require('../core/collaboration/transport');
const { createSessionBridge } = require('../core/collaboration/session');
const { operations, allowed } = require('../remote/catalog');

const sessionId = 'session-1234', messageId = 'request-1234', text = '一起完成';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  let time = Date.now(), calls = 0;
  const origin = () => 'http://127.0.0.1:1234';
  const sent = [], sessions = {
    bind: id => ({ sessionId:id }),
    current: target => { assert.equal(target.sessionId, sessionId); return 'job-1'; },
    read: () => ({ busy:false, messages:[{ role:'assistant', text:'私有正文' }] }),
    submit: async (...args) => sent.push(args),
    accepted: () => false,
  };
  // Emulate an authenticated transport; exercise the real wire separately in the server test.
  const transport = {
    receive({ peer, data }, lookup, dispatch) {
      const key = lookup(peer.id);
      if (!key || key !== peer.key) throw Object.assign(new Error('denied'), { status:key ? 403 : 410 });
      return dispatch(peer.id, data);
    },
    async send(peer, data) { calls++; return owner.receive({ peer, data }); },
  };
  const panel = name => createCollaboration({ dir:path.join(dir,name), origin, sessions, transport, now:() => time });
  let owner = panel('owner');
  const guest = panel('guest');
  async function pair(role = 'write') {
    const { code, id } = await owner.invite({ sessionId, role, title:'讨论' });
    assert.deepEqual(await guest.inspect({ code }), { origin:origin() });
    assert.equal(calls, 0);
    const { check } = await guest.join({ code, name:'小北' });
    assert.match(check, /^[0-9A-F]{8}$/);
    assert.equal((await owner.list()).hosted[0].check, check);
    return { code, check, id };
  }
  return { dir, guest, sessions, sent, transport, pair, panel, get owner() { return owner; },
    restart: () => { owner = panel('owner'); }, advance: ms => { time += ms; } };
}

test('协作入口仅属于面板所有者，不给配对管理者，wire 不进目录', () => {
  const list = operations.filter(op => op.group === 'collaboration');
  assert.equal(list.length, 14);
  const invite = list.find(op => op.name === 'collaboration.invite').inputSchema;
  assert.ok(invite.required.includes('role'));
  assert.deepEqual(invite.properties.role.enum, ['view','write']);
  assert.match(invite.properties.role.description,/view.*只读.*write.*逐条确认/);
  assert.equal(invite.properties.mode.default,'direct');
  const policy = list.find(op => op.name === 'collaboration.delivery');
  assert.equal(policy.method,'POST');
  assert.deepEqual(policy.inputSchema.required,['id','check','directSend']);
  assert.equal(policy.inputSchema.properties.directSend.type,'boolean');
  assert.equal(invite.properties.guestPort.default,4321);
  for (const name of ['relay-test','relay-save','relay-disable']) {
    const op = list.find(op => op.name === 'collaboration.' + name);
    assert.equal(op.method, 'POST');
    assert.equal(op.path, 'collaboration/' + name);
  }
  for (const op of list) {
    assert.equal(op.access, 'owner');
    assert.ok(allowed(op, 'owner'));
    assert.ok(!op.path.endsWith('wire'));
    for (const role of ['manage','project','projects','read']) assert.equal(allowed(op,role), false);
  }
});

test('分享链接只打开对方的本机面板；预检不联系原机，旧码共用一次授权', async t => {
  const { owner, guest, panel } = fixture(t);
  const invite = { sessionId, role:'view' };
  for (const guestPort of [0,-1,65536,3.5,'4321','4321@other.test',null]) {
    assert.throws(() => owner.invite({...invite,guestPort}), {status:400});
  }
  assert.equal(owner.list().hosted.length,0);
  const {id, code, link} = owner.invite(invite);
  assert.equal(link, 'http://127.0.0.1:4321/#share/' + code);
  assert.deepEqual(guest.inspect({code:link}), guest.inspect({code}));
  for (const prefix of ['https://wrong.test/', 'http://127.0.0.1:4321@other.test/', 'http://127.1:4321/',
    'http://127.0.0.1:4321/?token=secret', 'http://127.0.0.1:4321/panel-access', 'http://127.0.0.1:65536/']) {
    assert.throws(() => guest.inspect({code:prefix + '#share/' + code}), e => e.status === 400 && !e.message.includes(code));
  }
  for (const bad of [link+'#', link+'?foo', link.replace('#share/', '#'), link.replace('/#','//sequence/../#')]) {
    await assert.rejects(guest.join({code:bad,name:'Lin'}), {status:400});
  }
  assert.equal(owner.list().hosted[0].state, 'invited');
  await guest.join({code:link,name:'Lin'});
  assert.equal(owner.list().hosted[0].state, 'pending');
  assert.deepEqual((await guest.read({id})).messages, []);
  await assert.rejects(panel('another').join({code,name:'Lin'}));
  assert.ok(!JSON.stringify([guest.list(),owner.list()]).includes(code));
  const next = owner.invite({...invite,guestPort:5555});
  assert.equal(next.link, 'http://127.0.0.1:5555/#share/' + next.code);
  owner.revoke({id:next.id});
  await assert.rejects(guest.join({code:next.link,name:'Lin'}));
});

test('一次性邀请、双端核对、只读、重启与撤销；不保存邀请码密钥或访客正文缓存', async t => {
  const f = fixture(t), { id, code, check } = await f.pair('view');
  const { guest } = f;
  assert.deepEqual((await guest.read({ id })).messages, []);
  await assert.rejects(f.panel('other').join({ code, name:'其他' }));
  await assert.rejects(async () => f.owner.approve({ id, check:'wrong' }));
  await f.owner.approve({ id, check });
  f.restart();
  assert.equal((await guest.read({ id })).messages[0].text, '私有正文');
  await assert.rejects(guest.send({ id, text, messageId }), { status:403 });
  for (const name of ['owner','guest']) {
    const file = path.join(f.dir,name,'collaboration.json');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const saved = fs.readFileSync(file,'utf8');
    assert.ok(!saved.includes(decodeInvite(code).key));
    assert.ok(!saved.includes('私有正文'));
    assert.doesNotMatch(JSON.stringify(await f.panel(name).list()), /"key"|"target"|"jobId"/);
  }
  await f.owner.revoke({ id });
  assert.equal((await guest.read({ id })).state, 'revoked');
  assert.equal((await guest.list()).joined.length, 1);
  await guest.leave({ id });
  assert.equal((await guest.list()).joined.length, 0);
});

test('旧授权保留待确认，消息并发、改文重用、取消与重复批准不会重复提交', async t => {
  const f = fixture(t), { id, check } = await f.pair();
  const input = { id, text, messageId }, decision = { id, requestId:messageId, accept:true };
  await assert.rejects(f.guest.send(input));
  await f.owner.approve({ id, check });
  await Promise.all([f.guest.send(input), f.guest.send(input)]);
  await assert.rejects(f.guest.send({ ...input, text:'修改' }), { status:409 });
  assert.equal((await f.owner.list()).hosted[0].requests.length, 1);
  assert.equal(f.sent.length, 0);
  await Promise.allSettled([f.owner.decide(decision), f.owner.decide(decision)]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][1].prompt, `[协作者 小北 · ${check}]\n${text}`);
  assert.notEqual(f.sent[0][1].messageId, messageId);
  assert.equal((await f.guest.read({ id })).requests[0].state, 'accepted');
  f.restart();
  await f.guest.send(input);
  await f.guest.send({ ...input, messageId:'request-2' });
  await f.owner.decide({ ...decision, requestId:'request-2', accept:false });
  assert.equal((await f.guest.read({ id })).requests.at(-1).state, 'not_sent');
  assert.equal(f.sent.length, 1);
  assert.deepEqual((await f.owner.list()).hosted[0].requests, []);
});

test('提交丢回执后只核实不重放；批准时的授权可在异步准备期间撤销', async t => {
  const f = fixture(t), { id, check } = await f.pair();
  await f.owner.approve({ id, check });
  const decision = { id, requestId:messageId, accept:true };
  await f.guest.send({ id, text, messageId });
  let guard, calls = 0;
  f.sessions.submit = async (target, input, validate) => { calls++; guard = validate; throw new Error('/private/unexpected'); };
  await assert.rejects(f.owner.decide(decision), { delivery:'unknown' });
  f.restart();
  await assert.rejects(f.owner.decide(decision));
  assert.equal(calls, 1);
  assert.equal((await f.guest.read({ id })).requests[0].state, 'unknown');
  f.sessions.accepted = () => true;
  assert.equal((await f.guest.read({ id })).requests[0].state, 'accepted');
  await f.owner.revoke({ id });
  assert.throws(guard);
  await assert.rejects(f.guest.send({ id, text, messageId:'request-2' }));
});

test('等待执行器期间撤销，不能发出或被迟回重新授权', async t => {
  const f = fixture(t), { id, check } = await f.pair();
  await f.owner.approve({ id, check });
  await f.guest.send({ id, text, messageId });
  let release;
  f.sessions.submit = async (target, input, validate) => {
    await new Promise(resolve => { release = resolve; });
    validate();
    f.sent.push(input);
  };
  const pending = f.owner.decide({ id, requestId:messageId, accept:true });
  f.owner.revoke({ id });
  release();
  await assert.rejects(pending, { delivery:'not_sent' });
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.owner.list().hosted, []);
});

test('准备持久化失败时保持待确认，旧代不能被新任务批准，恢复后不重复执行', async t => {
  const f = fixture(t), { id, check } = await f.pair();
  await f.owner.approve({ id, check });
  await f.guest.send({ id, text, messageId });
  const decision = { id, requestId:messageId, accept:true };
  const file = path.join(f.dir,'owner','collaboration.json');
  fs.renameSync(file, file + '.saved'); fs.mkdirSync(file);
  await assert.rejects(f.owner.decide(decision));
  assert.equal(f.owner.list().hosted[0].requests[0].state, 'pending');
  fs.rmdirSync(file); fs.renameSync(file + '.saved',file);
  f.sessions.current = () => 'new-job';
  await assert.rejects(f.owner.decide(decision), { delivery:'not_sent' });
  assert.deepEqual(f.sent, []);
  f.sessions.current = () => 'job-1';
  let release;
  f.sessions.submit = () => new Promise(resolve => { release = resolve; });
  const original = f.owner.decide(decision);
  const restored = f.panel('owner');
  assert.equal(restored.list().hosted[0].requests[0].state, 'unknown');
  await assert.rejects(restored.decide(decision));
  release(); await original;
});

test('可见正文只投影本会话的托管消息，拒绝别名、原生、已删除、切机和过代任务', async () => {
  const meta = { sessionId, jobId:'job-1', engine:'test', machineId:'A', conversationId:'thread', node:'local', cwd:'/test' };
  const events = [
    { event:'input', data:{ id:'a', prompt:'[my-agents 飞书发送上下文，本轮有效]secret[/my-agents 飞书发送上下文]\n实际提问', images:['secret'] } },
    { event:'tool', data:{ input:'secret' } }, { event:'tool_result', data:{ output:'secret' } },
    { event:'text', data:{ messageId:'a', text:'增量' } }, { event:'done', data:{ messageId:'a', finalText:'最终回复', replyArtifacts:['secret'] } },
    { event:'done', data:{ messageId:'b', isError:true, finalText:'secret' } },
  ];
  const run = { id:sessionId, engine:'test', node:'local', job:{ meta, events }, baseMessages:[{ role:'system', text:'secret' }] };
  const row = { id:meta.jobId, sessionId, node:'local', jobMeta:{ ...meta } };
  let available = true, machine = 'A', submission;
  const manager = { get:() => run, busy:() => true, continueInput:async (id, input, authorize, guard) => {
    await authorize({ ...meta }, {}, id, meta.engine); guard(meta); submission = input; return { messageId:input.messageId };
  } };
  const runs = { byId:() => row, sessionJobs:() => [row.id], uniqueDelivery:() => row, acceptedByJob:() => true };
  const bridge = createSessionBridge({ manager, runs, available:() => available, self:() => machine, withInput:fn => fn() });
  const target = bridge.bind(sessionId);
  assert.throws(() => bridge.bind('other-id'));
  assert.deepEqual(bridge.read(target), { busy:true, messages:[{ role:'user', text:'实际提问' },{ role:'assistant', text:'最终回复' }] });
  await bridge.submit(target, { prompt:text, messageId, jobId:meta.jobId }, () => {});
  assert.equal(submission.mode, 'queue');
  for (const patch of [{ sessionId:'other' }, { jobId:'expired' }, { nativeAttached:true }, { node:'remote' }, { engine:'other' }, { cwd:'/other' }, { machineId:'other' }]) {
    run.job.meta = { ...meta, ...patch };
    assert.throws(() => bridge.read(target));
  }
  run.job.meta = meta;
  available = false; assert.throws(() => bridge.read(target));
  available = true; machine = 'B'; assert.throws(() => bridge.read(target));
});

test('只有明确批准的有效成员能读取，损坏的本地授权状态不能视为同意', async t => {
  const f = fixture(t), { id } = await f.pair();
  const file = path.join(f.dir, 'owner', 'collaboration.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete data.hosted[0].state;
  fs.writeFileSync(file, JSON.stringify(data));
  f.restart();
  await assert.rejects(f.guest.read({ id }), { status:403 });
});

test('只有原任务或其直接续接代的匹配回执才能确认，拒绝不一致的任务元数据', () => {
  const target = { sessionId, engine:'test', machineId:'A', conversationId:'thread', cwd:'/test' };
  const row = { id:'job-1', node:'local', sessionId, jobMeta:{ ...target, node:'local', jobId:'other' } };
  const runs = { uniqueDelivery:() => row, acceptedByJob:() => true };
  const sessions = createSessionBridge({ runs, self:() => 'A' });
  const request = { jobId:'job-1', messageId };
  assert.equal(sessions.accepted(target, request), false);
  row.jobMeta.jobId = row.id = 'new-job';
  assert.equal(sessions.accepted(target, request), false);
  row.jobMeta.resumedFrom = request.jobId;
  assert.equal(sessions.accepted(target, request), true);
  row.uncertainIds = [messageId];
  assert.equal(sessions.accepted(target, request), false);
});

test('过期邀请、待确认和已加入者不能再读写，离开同步注销', async t => {
  const f = fixture(t), { id, check } = await f.pair();
  const { code } = await f.owner.invite({ sessionId, role:'view', title:'[讨论] 短期' });
  f.advance(600001);
  await assert.rejects(async () => f.owner.approve({ id, check }));
  await assert.rejects(f.guest.join({ code, name:'小北' }));
  assert.deepEqual((await f.owner.list()).hosted, []);
  for (const expire of [false,true]) {
    const g = fixture(t), pair = await g.pair();
    await g.owner.approve(pair);
    if (expire) {
      g.advance(7 * 86400000 + 1);
      assert.equal((await g.guest.read(pair)).state, 'revoked');
    } else await g.guest.leave(pair);
    assert.deepEqual((await g.owner.list()).hosted, []);
  }
});

test('直发只在核对授权后可用，并发与重启去重，不能用访客字段升级权限', async t => {
  const f=fixture(t), {id,check}=await f.pair();
  const input={id,messageId,text};
  await assert.rejects(f.guest.send(input),{status:403});
  assert.throws(()=>f.owner.approve({id,check,directSend:'true'}));
  f.owner.approve({id,check,directSend:true});
  assert.equal((await f.guest.read({id})).directSend,true);
  await Promise.all([f.guest.send(input),f.guest.send(input)]);
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0][1].prompt,'[协作者 小北 · '+check+']\n'+text);
  assert.deepEqual(f.owner.list().hosted[0].requests,[]);
  f.restart();
  assert.equal((await f.guest.send(input)).state,'accepted');
  await assert.rejects(f.guest.send({...input,text:'different'}),{status:409});
  await assert.rejects(f.owner.decide({id,requestId:messageId,accept:true}));
  assert.equal(f.sent.length,1);
  f.advance(7*86400000);
  await assert.rejects(f.guest.send({...input,messageId:'request-expired'}));
  assert.equal(f.sent.length,1);
});

test('切换直发仅作用于新消息，读者无权升级，停止直发使准备中的消息失效',async t=>{
  const f=fixture(t), {id,check}=await f.pair();
  const enable={id,check,directSend:true};
  assert.throws(()=>f.owner.delivery(enable));
  f.owner.approve({id,check});
  assert.throws(()=>f.owner.delivery({...enable,check:'bad'}));
  const member=JSON.parse(fs.readFileSync(path.join(f.dir,'guest','collaboration.json'))).joined[0];
  assert.equal((await f.transport.send(member,{op:'delivery',...enable})).status,400);
  await f.transport.send(member,{op:'send',directSend:true,messageId,text});
  assert.equal(f.sent.length,0);
  f.owner.delivery(enable);
  assert.equal((await f.guest.read({id})).directSend,true);
  await f.guest.send({id,text,messageId});
  assert.equal(f.sent.length,0);
  let release;
  f.sessions.submit=async(target,input,validate)=>{await new Promise(r=>{release=r;});validate();f.sent.push(input);};
  const send=f.guest.send({id,text,messageId:'request-next'});
  f.owner.delivery({...enable,directSend:false});
  f.owner.delivery(enable);
  release();
  await assert.rejects(send);
  assert.equal(f.sent.length,0);
  assert.deepEqual((await f.guest.read({id})).requests.map(r=>r.state),['pending','not_sent']);
  const v=fixture(t),view=await v.pair('view');
  assert.throws(()=>v.owner.approve({...view,directSend:true}));
  v.owner.approve(view);
  assert.throws(()=>v.owner.delivery({...view,directSend:true}));
});

test('直发丢回执和撤权均不补投，也不复活已撤销成员',async t=>{
  const f=fixture(t), {id,check}=await f.pair();
  f.owner.approve({id,check,directSend:true});
  let count=0;
  f.sessions.submit=async()=>{count++;throw Error('lost');};
  await assert.rejects(f.guest.send({id,text,messageId}),{delivery:'unknown'});
  f.restart();
  await assert.rejects(f.guest.send({id,text,messageId}),{delivery:'unknown'});
  assert.equal(count,1);
  assert.equal((await f.guest.read({id})).requests[0].state,'unknown');
  f.sessions.accepted=()=>true;
  assert.equal((await f.guest.read({id})).requests[0].state,'accepted');
  f.sessions.submit=async(target,input,validate)=>{f.owner.revoke({id});validate();};
  await assert.rejects(f.guest.send({id,text,messageId:'request-revoke'}));
  assert.deepEqual(f.owner.list().hosted,[]);
});

test('直发未投递与人工审核分离，重启和重复请求不会重放',async t=>{
  const f=fixture(t), {id,check}=await f.pair();
  f.owner.approve({id,check,directSend:true});
  let count=0;
  f.sessions.submit=async()=>{count++;throw Object.assign(Error('private path'),{delivery:'not_sent'});};
  for (let i=0;i<2;i++) {
    await assert.rejects(f.guest.send({id,text,messageId}),{status:409,delivery:'not_sent',message:/未投递/});
    f.restart();
    assert.equal((await f.guest.read({id})).requests[0].state,'not_sent');
  }
  assert.equal(count,1);
});
