const test=require('node:test'),assert=require('node:assert/strict');
const {createPeer}=require('../node/rpc'),{pairTransports}=require('../node/transports');
test('large Unicode requests and replies use bounded frames without closing the control channel',async t=>{
 const [left,right]=pairTransports(),frames=[];const tracked={...left,send:text=>{frames.push(Buffer.byteLength(text));left.send(text)}};
 const a=createPeer(tracked),b=createPeer(right);t.after(()=>{a.close();b.close()});b.handle('echo',input=>input);await a.call('echo','handshake');
 const text='文件与代码🙂'.repeat(150000),result=await a.call('echo',{text});assert.equal(result.text,text);assert.ok(Math.max(...frames)<1024*1024);assert.equal(await a.call('echo','still connected'),'still connected');
});
test('oversized calls to legacy nodes fail locally without disconnecting unrelated work',async t=>{
 const [left,right]=pairTransports(),a=createPeer(left);t.after(()=>a.close());right.onMessage(raw=>{const message=JSON.parse(raw);if(message.id)right.send(JSON.stringify({id:message.id,result:'ok'}))});
 await assert.rejects(a.call('large',{text:'x'.repeat(7*1024*1024)}),{status:413});assert.equal(await a.call('small',{}),'ok');
});
test('backpressured model data does not prevent small control RPCs from completing',async t=>{
 const [left,right]=pairTransports();let blocked=false;
 const a=createPeer({...left,get bufferedBytes(){return blocked?300*1024:0}}),b=createPeer(right);t.after(()=>{a.close();b.close()});b.handle('echo',x=>x);await a.call('echo','ready');
 blocked=true;let finished=false;const large=a.call('echo','x'.repeat(1024*1024)).then(()=>{finished=true});
 assert.equal(await a.call('echo','heartbeat'),'heartbeat');assert.equal(finished,false);blocked=false;await large;
});

test('large output precedes done and close without delaying unrelated traffic', async t => {
  const [left,right] = pairTransports(); let blocked = false;
  const a = createPeer({...left, get bufferedBytes(){return blocked ? 300000 : 0;}}), b = createPeer(right);
  t.after(() => a.close()); const seen = [];
  b.handle('ping', () => true).on('session.event', x => seen.push(x.event)).on('session.closed', () => seen.push('closed'));
  await a.call('ping'); blocked = true;
  a.notify('session.event', {sid:'one', event:'tool_result', data:'x'.repeat(180000)});
  a.notify('session.event', {sid:'one', event:'done'});
  const last = a.notify('session.closed', {sid:'one'});
  a.notify('session.event', {sid:'two', event:'other'});
  await a.call('ping'); assert.deepEqual(seen, ['other']);
  blocked = false; await last; await a.call('ping');
  assert.deepEqual(seen, ['other','tool_result','done','closed']);
});

test('timeout before first frame and abort mid-frame never invoke handlers', async t => {
  const [left,right] = pairTransports(), controller = new AbortController(); let blocked = true, writes = 0, discarded = 0;
  const a = createPeer({...left, get bufferedBytes(){return blocked ? 300000 : 0;}, send(raw) {
    left.send(raw); const {method} = JSON.parse(raw);
    if (method === '$fragment') controller.abort();
    if (method === '$discard') discarded++;
  }}), b = createPeer(right);
  t.after(() => a.close()); b.handle('ping', () => true).handle('session.submit', () => ++writes).handle('relay.request', () => ++writes);
  await a.call('ping'); const input = 'x'.repeat(280000);
  await assert.rejects(a.call('session.submit', {sid:'s',input}, {timeout:20}), {code:'NODE_TIMEOUT',delivery:'not_sent'});
  blocked = false;
  await assert.rejects(a.call('relay.request', {rid:'r',input}, {signal:controller.signal}), {code:'NODE_CANCELLED'});
  await a.call('ping'); assert.equal(writes,0); assert.equal(discarded,1);
});
