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
