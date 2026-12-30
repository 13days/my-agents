const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { claudeRelayMessage } = require('../core/claude-relay-message');
const relay = text => ({type:'user',isMeta:true,timestamp:'2026-11-24T06:07:21Z',message:{content:`Another Claude session sent a message:\n[来自飞书 · my-agents-im:message-1]\n\n${text}\n\nThis came from another Claude session — not typed by your user, but very likely working on their behalf.`}});
test('bridge display extracts the prompt and hides internal context without exposing arbitrary meta messages',()=>{
 assert.equal(claudeRelayMessage(relay('查到关键问题了吗')).text,'查到关键问题了吗');
 assert.equal(claudeRelayMessage(relay('[my-agents 飞书发送上下文，本轮有效]\nInternal routing\n[/my-agents 飞书发送上下文]\n\n现在是什么问题')).text,'现在是什么问题');
 const array=relay('正文');array.message.content=[{type:'text',text:array.message.content}];assert.equal(claudeRelayMessage(array).text,'正文');
 assert.equal(claudeRelayMessage({...relay('正文'),isSidechain:true}),null);
 assert.equal(claudeRelayMessage({type:'user',isMeta:true,message:{content:'Skill instructions'}}),null);
 assert.equal(claudeRelayMessage(relay('[my-agents 飞书发送上下文，本轮有效]\nmissing close')),null);
 const peer=relay('正文');peer.message.content=peer.message.content.replace('[来自飞书 · my-agents-im:message-1]','Other agent');assert.equal(claudeRelayMessage(peer),null);
});
test('native history retains IM user boundaries and does not glue answers across turns',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-history-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'session.jsonl');
 const assistant=text=>({type:'assistant',message:{content:[{type:'text',text}]}});
 const rows=[{type:'user',message:{content:'首次提问'}},assistant('第一轮'),{type:'user',isMeta:true,message:{content:'Skill instructions'}},relay('接下来呢'),assistant('第二轮'),relay('查到关键问题了吗'),assistant('第三轮'),{type:'user',isCompactSummary:true,message:{content:'internal summary'}}];
 rows.push({type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',isMeta:true,origin:{kind:'peer'},prompt:'<agent-message from="worker">update</agent-message>'}});
 fs.writeFileSync(file,rows.map(JSON.stringify).join('\n'));
 const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const c=vm.createContext({ ChatTasks:require('../conversation-state').replyTasks, ...require('../core/tool-model'), ...require('../core/claude-monitors'), ...require('../engines/claude/result'), ...require('../engines/claude/turn-usage'), ...require('../message-timing'),...require('../core/incremental-jsonl'),visiblePromptText:require('../conversation-state').visiblePromptText,claudeRelayMessage,fs,path,Buffer,normalizeTitle:x=>x,isCodexSession:()=>false,readHistory:()=>[],transcriptPathFor:()=>file,transcriptHead:()=>({cwd:dir}),CLAUDE_DIR:dir});
 vm.runInContext(source.slice(source.indexOf('function transcriptUserText('),source.indexOf('// Codex rollouts are keyed')),c);
 const result=c.sessionMessages('session');assert.deepEqual(Array.from(result.messages,m=>[m.role,m.text]),[['user','首次提问'],['assistant','第一轮'],['user','接下来呢'],['assistant','第二轮'],['user','查到关键问题了吗'],['assistant','第三轮']]);
 assert.equal(result.messages[2].source,'feishu');assert.equal(c.latestTranscriptPrompt(file).title,'查到关键问题了吗');
 const header='执行位置已从 a 切换到 b。这是新的原生 Agent 会话。\n摘要';
 const prompt='第一行\n第二行';
 fs.appendFileSync(file,'\n'+JSON.stringify({type:'user',message:{content:[header,prompt].map(text=>({type:'text',text}))}}));
 const msg=c.sessionMessages('session').messages.at(-1);
 assert.equal(msg.handoffLength,header.length);assert.equal(msg.text.slice(msg.handoffLength+1),prompt);
 const launch=[
  {type:'assistant',message:{content:[{type:'tool_use',name:'Agent',id:'a',input:{description:'Review'}}]}},
  {type:'user',toolUseResult:{isAsync:true,agentId:'worker'},message:{content:[{type:'tool_result',tool_use_id:'a',content:'started'}]}},
  relay('还有进展吗'),assistant('在检查'),
 ];
 fs.appendFileSync(file,'\n'+launch.map(JSON.stringify).join('\n'));
 const earlier=c.sessionMessages('session',{limit:2}).historyBefore;
 const read=()=>c.sessionMessages('session',{limit:1,before:earlier}).messages[0].tools[0].task;
 assert.equal(read().state,'started');
 fs.appendFileSync(file,'\n'+JSON.stringify({type:'attachment',attachment:{type:'queued_command',commandMode:'task-notification',prompt:'<task-notification><task-id>worker</task-id><status>completed</status></task-notification>'}}));
 assert.equal(read().state,'completed');
 assert.equal(c.sessionMessages('session',{limit:1}).messages[0].tools.length,0);
});

test('mid-turn native prompts support text blocks without exposing job notifications', () => {
  const queued = prompt => ({type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',delivery_id:'abc',prompt}});
  assert.deepEqual(claudeRelayMessage(queued([{type:'text',text:'进度如何'}])),{text:'进度如何',source:'cli',relayMessageId:'abc'});
  assert.equal(claudeRelayMessage(queued([{type:'text',text:'[来自my-agents · my-agents-im:test]\n请继续'}])).relayMessageId,'test');
  assert.equal(claudeRelayMessage(queued('<task-notification>internal</task-notification>')),null);
  assert.equal(claudeRelayMessage({...queued('internal'),isMeta:true}),null);
  assert.equal(claudeRelayMessage(queued([{type:'tool_result',content:'internal'}])),null);
});

test('peer reports are internal attachments, including when they quote a bridge marker',()=>{
  const queued=(prompt,extra={})=>({type:'attachment',renderedRole:'system',attachment:{type:'queued_command',commandMode:'prompt',prompt,...extra}});
  const report='<agent-message from="worker">\nprogress\n</agent-message>';
  assert.equal(claudeRelayMessage(queued(report,{isMeta:true,origin:{kind:'peer'}})),null);
  assert.equal(claudeRelayMessage(queued('internal',{isMeta:true})),null);
  assert.equal(claudeRelayMessage(queued('[来自飞书 · my-agents-im:test]\nquoted',{origin:{kind:'peer'}})),null);
  assert.equal(claudeRelayMessage(queued('human follow-up')).text,'human follow-up');
  assert.equal(claudeRelayMessage(queued('explain '+report)).text,'explain '+report);
  assert.equal(claudeRelayMessage(queued('[来自飞书 · my-agents-im:test]\n'+report)).text,report);
});
