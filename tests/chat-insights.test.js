const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { jobs, toolTasks, captures, inputUsage } = require('../chat-insights');
const html = fs.readFileSync(require.resolve('../index.html'),'utf8');

test('session jobs include child runs, not expired monitors or another session', () => {
  const rows = jobs({ items:[
    { id:'run',sessionId:'s',state:'failed',messageId:'m' },
    { id:'child',parentRunId:'run',state:'unknown' },
    { id:'monitor',sessionId:'s',kind:'monitor',state:'deadline_passed' },
    { id:'other',sessionId:'other',conversationId:'s',state:'completed' },
  ], preparing:[{ requestedId:'s',messageId:'m',state:'preparing' }] },'s');
  assert.deepEqual(rows.map(r => [r.child,r.state]),[[false,'failed'],[true,'unknown']]);
  assert.match(html,/deadline_passed: \['elapsed', '监控已过预计期限，结果未知'/);
  assert.match(html,/timed_out: \['elapsed'/);
});

test('only confirmed task edits and assistant tools count; launch does not imply completion', () => {
  const tools = [
    { name:'TaskCreate',input:{subject:'Build'},output:[{type:'text',text:'Task #2 created successfully: Build'}] },
    { name:'TaskUpdate',input:{taskId:'2',status:'in_progress'} },
    { name:'TaskUpdate',input:{taskId:'2',status:'completed'},state:'error' },
    { name:'Agent',input:{description:'Review',run_in_background:true} },
    { name:'Monitor',input:{description:'Watch'} },
  ].map(t => ({ state:'done',...t }));
  const rows = toolTasks([{role:'user',tools},{role:'assistant',tools}]);
  assert.deepEqual(rows.map(r => [r.name,r.state]),[['#2 Build','in_progress'],['Review','receipt']]);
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

test('annotation replaces one pending attachment and persists through existing draft capture', () => {
  const vm = require('node:vm');
  const paint = html.slice(html.indexOf('function paintChatAttachments('),html.indexOf('function supportsLiveInput('));
  const gallery = {replaceChildren(){},append(){}};
  const original = {mimeType:'image/jpeg',data:'AA=='}, next = {mimeType:'image/png',data:'AQ=='};
  const callbacks = []; let captured;
  const v = {attachments:[original,original],outbox:{capture(){ captured = v.attachments.slice(); }}};
  const ctx = {v,chatView:v,$:()=>gallery,rt:s=>s,updateChatSendState(){},
    document:{createElement:()=>({isConnected:true,append(){},setAttribute(){}})},
    ChatInsights:{annotate:(p,i,t,fn)=>callbacks.push(fn)}};
  vm.runInNewContext(paint + '\npaintChatAttachments(v)',ctx);
  callbacks[1](next); assert.deepEqual(captured,[original,next]);
  callbacks[1](original); assert.deepEqual(v.attachments,[original,next]);
  assert.equal(require('../core/chat-input').imageContent(captured)[1].source.data,next.data);
});

test('activity only expires started monitors and respects explicit results', () => {
  const { monitorState } = require('../chat-insights');
  assert.equal(monitorState({state:'started',expiresAt:100},99), 'started');
  assert.equal(monitorState({state:'started',expiresAt:100},100), 'deadline_passed');
  for (const state of ['failed','completed','stopped','recorded']) {
    assert.equal(monitorState({state,expiresAt:100},101),state);
  }
});

test('conversation activity is anchored in the toolbar and monitor shortcuts open its monitor list', () => {
  assert.match(html, /class="chat-top-actions">[^\n]*id="chat-activity-toggle"/);
  assert.doesNotMatch(html, /<details class="chat-monitors"/);
  assert.match(html, /ChatInsights\?\.showMonitor\(chatView, shortcut.dataset.monitorId\)/);
});

test('Codex plan snapshots replace older steps, preserve unknown statuses and exclude failed writes', () => {
  const tools = [
    { name:'update_plan',state:'done',input:{items:[{text:'one',completed:true},{text:'two',completed:false}]} },
    { name:'update_plan',state:'error',input:{plan:[]} },
  ];
  const read = () => toolTasks([{role:'assistant',tools}]);
  assert.deepEqual(read().map(row=>row.state), ['completed','pending']);
  tools.push({name:'update_plan',state:'done',input:{plan:[{step:'latest',status:'in_progress'},{step:'unknown'}]}});
  assert.deepEqual(read(), [{name:'latest',state:'in_progress'},{name:'unknown',state:'unknown'}]);
});
