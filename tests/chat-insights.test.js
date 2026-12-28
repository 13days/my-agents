const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { planSteps, captures, inputUsage } = require('../chat-insights');
const html = fs.readFileSync(require.resolve('../index.html'),'utf8');

test('Codex legacy tool boundaries and flagged native deltas preserve paragraphs and the original transcript', () => {
  const {appendCodexText,codexReply}=require('../chat-insights');
  const history={text:'',tools:[]};
  appendCodexText(history,{text:'progress'});
  history.tools.push({name:'shell'});
  assert.equal(codexReply(history,true).reply,'');
  appendCodexText(history,{text:'done\n\nparagraph'});
  assert.deepEqual(codexReply(history,false),{reply:'done\n\nparagraph',steps:[{text:'progress',toolsBefore:0}]});
  assert.equal(history.text,'progressdone\n\nparagraph');
  const native={text:'',tools:[]};
  appendCodexText(native,{text:'note',codexPhase:'commentary'},true);
  appendCodexText(native,{text:'\n\nfirst',codexPhase:'final_answer'},true);
  appendCodexText(native,{text:'\n\nsecond'},true);
  assert.equal(codexReply(native,false).reply,'first\n\nsecond');
});

test('global task search retains explicit and elapsed monitor states', () => {
  const search = fs.readFileSync(require.resolve('../panel/conversation-search.js'),'utf8');
  assert.match(search,/deadline_passed: \['elapsed', '监控已过预计期限，结果未知'/);
  assert.match(search,/timed_out: \['elapsed'/);
});

test('only confirmed plan edits appear in the plan, separate from child runs', () => {
  const tools = [
    { name:'TaskCreate',input:{subject:'Build'},output:[{type:'text',text:'Task #2 created successfully: Build'}] },
    { name:'TaskUpdate',input:{taskId:'2',status:'in_progress'} },
    { name:'TaskUpdate',input:{taskId:'2',status:'completed'},state:'error' },
    { name:'Agent',input:{description:'Review',run_in_background:true} },
    { name:'Monitor',input:{description:'Watch'} },
  ].map(t => ({ state:'done',...t }));
  const rows = planSteps([{role:'user',tools},{role:'assistant',tools}]);
  assert.deepEqual(rows.map(r => [r.name,r.state]),[['#2 Build','in_progress']]);
});

test('captures use only successful matching session and engine requests; summary separate', () => {
  const base = { sessionId:'s',engine:'codex',purpose:'model_request',status:200 };
  const items = [{}, {sessionId:'other'}, {engine:'claude'}, {purpose:'compaction'}, {}, {status:503}, {purpose:'count_tokens'}]
    .map((row,i) => ({...base,...row,ts:`2026-01-0${i+1}T00:00:00Z`}));
  const result = captures(items,'s','codex');
  assert.equal(result.request,items[4]); assert.equal(result.compact,items[3]);
});

test('normalized input includes cache once, no output, incomplete or invented counters', () => {
  const record = {sessionId:'s',usage:{input_tokens:13,cache_read_input_tokens:12,cache_creation_input_tokens:0,output_tokens:100}};
  assert.equal(inputUsage(record,'s'),25);
  assert.equal(inputUsage(record,'another'),null);
  assert.equal(inputUsage({...record,incomplete:true},'s'),null);
  for (const invalid of [undefined,null,'1',NaN,-1]) {
    assert.equal(inputUsage({...record,usage:{...record.usage,input_tokens:invalid}},'s'),null);
  }
});

test('annotation replaces one pending attachment before direct submission', () => {
  const vm = require('node:vm');
  const paint = html.slice(html.indexOf('function paintChatAttachments('),html.indexOf('function supportsLiveInput('));
  const gallery = {replaceChildren(){},append(){}};
  const original = {mimeType:'image/jpeg',data:'AA=='}, next = {mimeType:'image/png',data:'AQ=='};
  const callbacks = [];
  const v = {attachments:[original,original]};
  const ctx = {v,chatView:v,ConversationState:require('../conversation-state'),$:()=>gallery,rt:s=>s,updateChatSendState(){},
    document:{createElement:()=>({isConnected:true,append(){},setAttribute(){}})},
    ChatInsights:{annotate:(p,i,t,fn)=>callbacks.push(fn)}};
  vm.runInNewContext(paint + '\npaintChatAttachments(v)',ctx);
  callbacks[1](next); assert.deepEqual(v.attachments,[original,next]);
  callbacks[1](original); assert.deepEqual(v.attachments,[original,next]);
  assert.equal(require('../core/chat-input').imageContent(v.attachments)[1].source.data,next.data);
});

test('activity only expires started monitors and respects explicit results', () => {
  const { monitorState } = require('../chat-insights');
  assert.equal(monitorState({state:'started',expiresAt:100},99), 'started');
  assert.equal(monitorState({state:'started',expiresAt:100},100), 'deadline_passed');
  for (const state of ['failed','completed','stopped','recorded']) {
    assert.equal(monitorState({state,expiresAt:100},101),state);
  }
});

test('reply-level monitors replace toolbar activity and its jump shortcut', () => {
  assert.doesNotMatch(html, /chat-activity-toggle|chat-monitor-shortcut|showMonitor/);
  assert.match(html, /ChatInsights.*contextUsage/);
});

test('Codex plan snapshots replace older steps, preserve unknown statuses and exclude failed writes', () => {
  const tools = [
    { name:'update_plan',state:'done',input:{items:[{text:'one',completed:true},{text:'two',completed:false}]} },
    { name:'update_plan',state:'error',input:{plan:[]} },
  ];
  const read = () => planSteps([{role:'assistant',tools}]);
  assert.deepEqual(read().map(row=>row.state), ['completed','pending']);
  tools.push({name:'update_plan',state:'done',input:{plan:[{step:'latest',status:'in_progress'},{step:'unknown'}]}});
  assert.deepEqual(read(), [{name:'latest',state:'in_progress'},{name:'unknown',state:'unknown'}]);
});

test('Codex memory citations stay out of answers and steps, with the transcript and normal Markdown intact',()=>{
  const {codexReply,appendCodexText}=require('../chat-insights');
  const citation='<oai-mem-citation>\n<citation_entries>MEMORY.md:4-6|note=[internal]</citation_entries>\n<rollout_ids>hidden</rollout_ids>\n</oai-mem-citation>';
  const final='**答复**\n\n检查 `MEMORY.md`。';
  const answer={text:'',tools:[]};
  appendCodexText(answer,{text:'过程'+citation,codexPhase:'commentary'});
  appendCodexText(answer,{text:'\n\n'+final,codexPhase:'final_answer'});
  for(const char of citation){
    appendCodexText(answer,{text:char},true);
    assert.deepEqual(codexReply(answer,true),{reply:final,steps:[{text:'过程',toolsBefore:0}]});
  }
  assert.equal(codexReply(answer,false).reply,final);
  assert.equal(answer.text,'过程'+citation+'\n\n'+final+citation);
  assert.equal(codexReply({text:final+'\n\n'+citation},false).reply,final);
  assert.equal(codexReply({text:'前'+citation+'后'+citation},false).reply,'前后');
  assert.equal(codexReply({text:'正常 <oai-mentoring> 和 MEMORY.md'},true).reply,'正常 <oai-mentoring> 和 MEMORY.md');
  assert.equal(codexReply({text:'正文<oai-mem-citation>\n<citation_entries>unfinished'},false).reply,'正文');
  const example='示例 `<oai-mem-citation>`\n\n```xml\n'+citation+'\n```';
  assert.equal(codexReply({text:example+'\n'+citation},false).reply,example);
});

test('Codex memory citations in a separate final item cannot displace the answer or mask a stop notice',()=>{
  const {codexReply,appendCodexText}=require('../chat-insights');
  const answer={text:'',tools:[]};
  appendCodexText(answer,{text:'答案',codexPhase:'final_answer'});
  appendCodexText(answer,{text:'\n\n<oai-mem-citation><citation_entries>internal',codexPhase:'final_answer'});
  assert.deepEqual(codexReply(answer,true),{reply:'答案',steps:[]});
  answer.codexNoticeAt=answer.text.length;
  answer.text+='\n\n已停止';
  assert.deepEqual(codexReply(answer,false),{reply:'答案\n\n已停止',steps:[]});
});

test('Claude prose follows response and tool boundaries, never blank lines or partial Markdown',()=>{
  const {appendClaudeText,claudeReply}=require('../chat-insights');
  const msg={text:'',tools:[]};
  appendClaudeText(msg,{text:'检查记录'});
  msg.tools.push({id:'a'});
  assert.deepEqual(claudeReply(msg,true),{reply:'',steps:[{text:'检查记录',toolsBefore:0}]});
  appendClaudeText(msg,{text:'核实版本'});
  appendClaudeText(msg,{text:'最终说明',claudeMessageStart:true});
  appendClaudeText(msg,{text:'\n\n第二段\n\n```js\n1\n\n2\n```'});
  assert.equal(msg.text,'检查记录核实版本最终说明\n\n第二段\n\n```js\n1\n\n2\n```');
  assert.deepEqual(claudeReply(msg,false),{reply:'最终说明\n\n第二段\n\n```js\n1\n\n2\n```',
    steps:[{text:'检查记录',toolsBefore:0},{text:'核实版本',toolsBefore:1}]});
  assert.deepEqual(claudeReply({text:'旧记录\n\n原样保留'},false),{reply:'旧记录\n\n原样保留',steps:[]});
});
