const test=require('node:test'), assert=require('node:assert/strict');
const {createSuperagent,candidates}=require('../core/superagent');
const {match,allowed}=require('../remote/catalog');
const rows=[{id:'example-old',title:'构建性能',last:1},{id:'example-new',title:'文档计划',last:4}];
function fixture(output) {
  let body, signal;
  const route=createSuperagent({url:'https://example.invalid',token:'fixture',defaultModel:()=> 'test-model',
    fetchImpl:async(_url, options)=>{
      body=JSON.parse(options.body);signal=options.signal;
      const event={type:'response.output_text.delta',delta:JSON.stringify(output)};
      return new Response('data: '+JSON.stringify(event)+'\n');
    }},async()=>rows,()=>[]);
  return {route,context:()=>JSON.parse(body.input[0].content[0].text),signal:()=>signal};
}
test('foreground and recent assistant context reach the configured model even without matching words',async()=>{
  const f=fixture({action:'existing',index:0,reason:'接续之前的建议'});
  const signal=new AbortController().signal;
  const result=await f.route({prompt:'那先减半',foreground:'example-old',context:[{role:'tool',text:'private'},{role:'assistant',text:'可降低并行度'}]},signal);
  assert.equal(result.id,'example-old');assert.equal(result.model,'test-model');
  assert.deepEqual(f.context().recent,[{role:'assistant',text:'可降低并行度'}]);
  assert.equal(f.context().foreground,0); assert.equal(f.signal(),signal);
});
test('a model can suggest new, ask, or choose only a supplied candidate',async()=>{
  for(const action of ['ask','new']){
    const result=await fixture({action,index:0}).route({prompt:'看看'});assert.equal(result.action,action);assert.equal(result.id,undefined);
  }
  for(const output of [{action:'existing',index:500},{action:'existing',index:'1'},{action:'send'}])
    await assert.rejects(fixture(output).route({prompt:'看看'}),/有效/);
  await assert.rejects(fixture({}).route({prompt:''}),{status:400});
});
test('foreground and matching tags rank first without discarding older semantic candidates',()=>{
  const many=Array.from({length:500},(_,i)=>({id:'example-'+i,title:'工作',last:i+1}));
  const result=candidates(many,'预算复核','example-1',[{name:'预算',sessions:['example-0']}]);
  assert.equal(result.length,500);assert.equal(result[0].id,'example-1');assert.equal(result[1].id,'example-0');
  const op=match('POST','superagent/route');assert.equal(allowed(op,'owner'),true);assert.equal(allowed(op,'read'),false);
});

test('a slow model does not gate lexical, related and recent destinations',()=>{
  const {createIndex}=require('../panel/superagent');
  const index=createIndex([
    {id:'seed',title:'构建并发调优',tags:['编译工具链'],last:1},
    {id:'related',title:'工具进程限额',tags:['编译工具链'],last:2},
    {id:'recent',title:'周报',last:9},
  ]);
  assert.equal(index.search('')[0].id,'recent');
  const hits=index.search('构建并发调优');
  assert.equal(hits[0].id,'seed');
  assert.equal(hits.find(h=>h.id==='related').source,'related');
  assert.equal(index.search('完全陌生的事')[0].source,'recent');
  assert.equal(index.search('完全陌生的事')[0].confident,false);
});

test('a web shortlist bounds the model payload and retains the foreground conversation',async()=>{
  const rows=Array.from({length:400},(_,i)=>({id:'example-'+i,title:'Example '+i,last:i+1}));
  let context;
  const route=createSuperagent({url:'https://example.invalid',token:'fixture',defaultModel:()=> 'test-model',
    fetchImpl:async(_url, options)=>{
      context=JSON.parse(JSON.parse(options.body).input[0].content[0].text);
      return new Response('data: '+JSON.stringify({type:'response.output_text.delta',delta:'{"action":"ask"}'})+'\n');
    }},async()=>rows,()=>[]);
  await route({prompt:'follow up',shortlist:['example-0','unknown-session'],foreground:'example-1'});
  assert.equal(context.candidates.length,24);
  assert.equal(context.candidates[context.foreground].title,'Example 1');
  assert.ok(context.candidates.some(item=>item.title==='Example 0'));
});

test('workspace merges evidence, keeps manual selection and avoids guessing from recency',()=>{
  const {destinations}=require('../panel/superagent');
  const hits=[{id:'one',source:'keyword',confident:true},{id:'two',source:'recent'}];
  const ai={id:'one',action:'existing'};
  const result=destinations(hits,ai);
  assert.deepEqual(result.map(row=>row.id),['one','two']);
  assert.equal(result[0].confidence,'high');
  assert.equal(destinations(hits,ai,{id:'two',action:'existing'})[0].confidence,'manual');
  assert.equal(destinations(hits.slice(1))[0].confidence,'recent');
  assert.equal(destinations(hits,{action:'new'})[0].action,'new');
  assert.equal(destinations(hits,{action:'ask'})[0].id,'one');
});
test('workspace mounts inside the standard chat form without its own editor',()=>{
  const html=require('node:fs').readFileSync(require.resolve('../index.html'),'utf8');
  assert.doesNotMatch(html,/data-sa-input|data-sa-send/);
  assert.match(html,/superagent\.mount\(/);
});

test('short follow-ups prefer current work and a later model cannot displace a settled preview',()=>{
  const {routeChoices}=require('../panel/superagent');
  const hits=[{id:'old',title:'旧任务',source:'keyword',last:1},{id:'now',title:'当前任务',source:'current',last:Date.now()}];
  const ai={id:'old',action:'existing'};
  for(const q of ['写好了吗','完成了吗？','继续','any updates?']){
    assert.equal(routeChoices(hits,q,'now',ai)[0].id,'now');
  }
  assert.equal(routeChoices(hits,'继续优化布局','now',ai,null,{id:'now',confidence:'high'})[0].id,'now');
  assert.equal(routeChoices(hits,'写好了吗','now',ai,{id:'old'})[0].id,'old');
});
test('model completion uses only recent dialogue and cannot send or navigate',async()=>{
  const f=fixture({suggestion:'请解释下测试结果。',action:'new'});
  const out=await f.route({mode:'suggest',context:[{role:'tool',text:'hidden'},{role:'assistant',text:'测试已完成'}]});
  assert.equal(out.suggestion,'请解释下测试结果。');
  assert.equal(out.action,undefined);
  assert.equal(f.context().recent.length,1);
  assert.equal(f.context().candidates,undefined);
});
