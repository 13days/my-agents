const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createSessionTags } = require('../core/session-tags');
const { createTopicClassifier } = require('../core/session-topic-classifier');
const { userMessagePage } = require('../core/session-previews');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'session-topics-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const store = createSessionTags(dir), ids = ['skill-one','skill-two','other-chat'];
  const samples = ids.map((id,index) => ({id,title:'Assistant-generated: Payroll',last:1,secret:'do not share',messages:[
    {role:'user',text:['写一个 Skill','发布之前做的技能','继续'][index]},
    {role:'assistant',text:'Payroll is the answer'},
    {role:'tool',text:'Payroll output'},
  ]}));
  const requests = [];
  const options = {store,sessions:async()=>samples,canRun:()=>true,machineNames:()=>['Mac'],
    userPage:(row,page)=>userMessagePage(row,page), model:async input=>{
      requests.push(input);
      return {items:input.conversations.map(({queries,index})=>({index,tags:queries.includes('继续') ? [] : [index===1?'Skills':'Skill']}))};
    }};
  return {store,dir,ids,samples,requests,options,toggle:enabled=>store.apply({action:'configureTopics',enabled})};
}
test('AI groups by user questions only, reuses spelling, skips unchanged conversations and honors manual corrections', async t=>{
  const f=setup(t), runner=createTopicClassifier(f.options);
  const manual=f.store.apply({action:'create',name:'Skill'}).tags[0];
  f.store.attachFeishu({appId:'app',chatId:'group',sessionId:f.ids[0],chatType:'group',chatName:'Design'});
  await runner.tick(); assert.equal(f.requests.length,0);
  f.toggle(true); await runner.tick();
  assert.deepEqual(f.requests[0].existing,['Skill']);
  assert(!/Payroll|do not share|assistant|skill-one|Design/.test(JSON.stringify(f.requests[0])));
  assert.deepEqual(f.store.read().tags.find(t=>t.id===manual.id).sessions,f.ids.slice(0,2));
  assert.equal(f.store.read().automation.used,3);
  await runner.tick(); f.samples[0].last++; await runner.tick();
  assert.equal(f.requests.length,1);
  f.store.apply({action:'detach',id:manual.id,sessions:[f.ids[0]]});
  f.samples[0].last++; f.samples[0].messages.push({role:'user',text:'再帮我安装这项技能'});
  await runner.tick(); assert.deepEqual(f.store.read().tags[0].sessions,[f.ids[1]]);
  assert.deepEqual(createSessionTags(f.dir).read(),f.store.read());
});
test('new short tags are shared across conversations and user-created bindings survive topic changes',async t=>{
  const f=setup(t); f.toggle(true);const runner=createTopicClassifier(f.options);
  await runner.tick();const tag=f.store.read().tags[0];
  assert.equal(tag.source,'ai');assert.equal(tag.name,'Skill');assert.deepEqual(tag.sessions,f.ids.slice(0,2));
  f.store.apply({action:'attach',id:tag.id,sessions:[f.ids[0]]});
  for(const row of f.samples) {row.last++;row.messages=[{role:'user',text:'继续'}];}
  await runner.tick();assert.deepEqual(f.store.read().tags[0].sessions,[f.ids[0]]);
  f.store.apply({action:'delete',id:tag.id});
  f.samples[0].messages=[{role:'user',text:'安装技能'}];f.samples[0].last++;
  await runner.tick();assert.equal(f.store.read().tags.length,0);
});
test('accounting is durable, invalid batches do not write labels, and loss of leadership or opt-out discards late output',async t=>{
  const f=setup(t);f.toggle(true);let leader=true;let during=()=>{};
  const runner=()=>createTopicClassifier({...f.options,canRun:()=>leader,model:async input=>{
    during();
    return {items:input.conversations.map(({index})=>({index,tags:['a paragraph is not a compact label']}))};
  }});
  await runner().tick();
  assert.equal(f.store.read().automation.lastError,'model');assert.deepEqual(f.store.read().tags,[]);
  during=()=>{leader=false};await runner().tick();leader=true;
  during=()=>f.toggle(false);await runner().tick();assert.equal(f.store.read().automation.enabled,false);
  assert.deepEqual(f.store.read().tags,[]);
  f.toggle(true);during=()=>{};for(let i=0;i<24;i++) await runner().tick();
  assert.equal(f.store.read().automation.used,f.store.read().automation.dailyLimit);
});
test('a handoff uses the root and current user questions but binds only once',async t=>{
  const f=setup(t);f.samples.splice(2);
  f.samples[1].previousSessionId=f.ids[0];f.samples[1].last++;
  f.toggle(true);await createTopicClassifier(f.options).tick();
  assert.equal(f.requests[0].conversations.length,1);
  assert.deepEqual(f.requests[0].conversations[0].queries,['写一个 Skill','发布之前做的技能']);
  assert.deepEqual(f.store.read().tags[0].sessions,[f.ids[0]]);
});
