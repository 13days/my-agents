const test = require('node:test');
const assert = require('node:assert/strict');
const {replyTasks} = require('../conversation-state');
const path = require('node:path');
const root = path.resolve(__dirname,'..');

test('command titles skip shell setup and retain only programs and recognized actions',()=>{
  const title=replyTasks.commandTitle;
  for(const [cmd,want] of [
    ['export SECRET='+ 'x'.repeat(350)+'; set -e; cd /private && node --test tests/unit.js','node --test'],
    ['export A="fake;secret" B=private\nfor i in 1 2; do node --test --test-name-pattern="token"; done','node --test'],
    ['A="fake;key" B=2 env COLOR=1 /opt/tools/npm run test:package --secret xxx','npm run test:package'],
    ['# comment\ncd "repo;name" && git diff --check && echo hidden','git diff --check'],
    ['D=/tmp/scratch; gh run watch 123 --repo org/repo','gh run watch'],
    ['set -eu; /usr/bin/python3 -m pytest -q','python3 -m pytest'],
    ['git -C /private/project status --short','git status'],
    ['npm run hidden-api-key','npm run'],
    ['curl -H "Bearer fake" https://example.test','curl'],
    ['node <<\'JS\'\nconsole.log("secret")\nJS','node'],
    ['export KEY="private;not-a-program',''],
    ['export KEY=hidden\ncd /private',''],
    ['',''],[null,''],
  ]) assert.equal(title(cmd),want);
});

test('late notifications update only their launcher; unrelated or user-authored content cannot mark it done', () => {
  const index = replyTasks.create();
  const agent = {id:'call-a',name:'Agent',input:{description:'Review',run_in_background:true},state:'done'};
  const bash = {id:'call-b',name:'Bash',input:{command:'test'},state:'done'};
  index.result(agent,1,{agentId:'a',isAsync:true,resolvedModel:'worker-model'});
  index.result(bash,2,{backgroundTaskId:'b'});
  assert.equal(agent.task.state,'started');
  assert.equal(agent.task.model,'worker-model');
  const prompt = '<task-notification><task-id>a</task-id><status>completed</status><summary>Passed</summary></task-notification>';
  index.claude({type:'user',message:{content:prompt}});
  index.claude({type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',prompt}});
  assert.equal(agent.task.state,'started');
  index.claude({type:'attachment',attachment:{type:'queued_command',commandMode:'task-notification',prompt}});
  assert.equal(agent.task.state,'completed');
  assert.equal(agent.task.detail,'Passed');
  index.update('a','running','late');
  assert.equal(agent.task.state,'completed');
  assert.equal(bash.task.state,'started');
  index.result({name:'TaskStop',input:{task_id:'b'},state:'done'},4,{task_id:'b'});
  assert.equal(bash.task.state,'cancelled');
  assert.equal(replyTasks.fromTool({name:'Bash',state:'done'}),undefined);
});

test('native monitor event-only reports update the original monitor without declaring it finished', () => {
  const index=replyTasks.create(), tool={name:'Monitor',id:'start',state:'done',input:{description:'Check build'}};
  index.result(tool,1000,{taskId:'watch',timeoutMs:90000});
  const message={content:'<task-notification><task-id>watch</task-id><summary>Progress</summary><event>3/7 passed</event></task-notification>'};
  index.claude({type:'user',message,timestamp:1500});
  index.claude({type:'user',turnOrigin:'task_notification',isSidechain:true,message,timestamp:1800});
  assert.equal(tool.task.detail,undefined);
  index.claude({type:'user',turnOrigin:'task_notification',message,timestamp:2000});
  assert.equal(tool.task.detail,'3/7 passed');
  assert.equal(tool.task.updatedAt,2000);
  assert.equal(tool.task.state,'started');
  index.claude({type:'attachment',attachment:{type:'queued_command',commandMode:'task-notification',prompt:message.content.replace('3/7','5/7')},timestamp:3000});
  assert.equal(tool.task.detail,'5/7 passed');
  index.update('watch','completed','done',4000);
  index.claude({type:'user',turnOrigin:'task_notification',message,timestamp:5000});
  assert.equal(tool.task.detail,'done');
  assert.equal(tool.task.state,'completed');
});

test('live tasks and progress remain on the original reply across a follow-up and a replay', () => {
  const a = {answer:{}}, b = {answer:{}};
  const run = {turns:new Map([['a',a],['b',b]]),activeId:'a'};
  const paints = [];
  const live = replyTasks.stream(run, turn=>paints.push(turn));
  const tool = {name:'Agent',id:'launch',input:{description:'Read'},state:'running'};
  live.tool(a,tool,{});
  live.event('status',{kind:'background_task',id:'worker',toolId:'launch',state:'running',detail:'Starting checks'});
  assert.equal(tool.task.id,'worker');
  assert.equal(tool.task.detail,'Starting checks');
  live.event('subtask_started',{taskId:'job',name:'Build'});
  run.activeId = 'b';
  tool.state = 'done';
  live.tool(a,tool,{taskReceipt:{isAsync:true,agentId:'worker'}});
  assert.equal(tool.task.state,'running','a launch receipt cannot erase a running event');
  live.event('status',{kind:'background_task',id:'worker',state:'running',detail:'Running checks'});
  assert.equal(tool.task.detail,'Running checks');
  live.event('status',{kind:'background_task',id:'worker',state:'failed'});
  live.event('subtask_finished',{taskId:'job'});
  live.event('subtask_finished',{taskId:'job',isError:true});
  assert.equal(tool.task.state,'failed');
  assert.equal(tool.task.detail,undefined);
  assert.deepEqual(a.answer.subtasks.map(t=>t.state),['completed']);
  assert.equal(b.answer.subtasks,undefined);
  assert.ok(paints.length && paints.every(turn=>turn===a));
});

test('a regular shell moved to the background updates its launcher after a follow-up', () => {
  const shell={name:'Bash',id:'build',state:'running',input:{command:'make'}};
  const a={answer:{tools:[shell]}}, b={answer:{tools:[]}};
  const run={turns:new Map([['first',a],['next',b]]),activeId:'next'};
  const live=replyTasks.stream(run,owner=>assert.equal(owner,a));
  live.tool(a,shell,{});
  assert.equal(shell.task,undefined);
  const event={kind:'background_task',messageId:'first',id:'work',toolId:'build'};
  live.event('status',{...event,state:'running'});
  assert.equal(shell.task.name,'make');
  live.event('status',{...event,state:'cancelled'});
  shell.state='done';
  live.tool(a,shell,{});
  assert.equal(shell.task.state,'cancelled');
});

test('Codex wait and notification update a spawned agent, without conflating spawn success and agent success', () => {
  const index=replyTasks.create();
  const spawn={id:'c',name:'collaboration.spawn_agent',input:{task_name:'audit'},state:'done',output:'{"agent_id":"abc"}'};
  index.result(spawn,1);
  assert.equal(spawn.task.state,'started');
  index.codex([{text:'<subagent_notification>{"agent_id":"abc","status":{"completed":"reviewed"}}</subagent_notification>'}],2);
  assert.equal(spawn.task.detail,'reviewed');
  const second={id:'d',name:'spawnAgent',state:'done',output:{receiverThreadIds:['def']}};
  index.result(second,3);
  index.result({name:'wait',state:'done',output:{agentsStates:{def:{status:'failed',message:'failed build'}}}},4);
  assert.equal(second.task.state,'failed');
  assert.equal(second.task.detail,'failed build');
});

test('yielded Codex commands follow their shell session and ignore status text in stdout', () => {
  const index=replyTasks.create();
  const shell={name:'exec_command',id:'run',input:{cmd:'npm test'},state:'done',output:'Wall time: 1 seconds\nProcess running with session ID 317\nOutput:\nstarting'};
  index.result(shell,1);
  assert.equal(shell.task.name,'npm test');
  assert.equal(shell.task.state,'started');
  const ordinary={...shell,task:undefined,output:'Process exited with code 0\nOutput:\nProcess running with session ID 317'};
  index.result(ordinary,2);
  assert.equal(ordinary.task,undefined);
  index.result({name:'write_stdin',input:{session_id:317},output:'Process exited with code 1\nOutput:\ntest failed'},3);
  assert.equal(shell.task.state,'failed');
  assert.equal(shell.task.detail,'test failed');
});

test('mobile, split and desktop: inspect only this reply and preserve disclosure through status updates', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage({hasTouch:true,viewport:{width:380,height:700}});
  await page.setContent('<div id="render"><article class="chat-message assistant"><div class="chat-message-body">正在检查部署和消息同步。</div></article></div>');
  for(const file of ['panel.css','chat-insights.css','themes/paper.css','themes/obsidian.css']) await page.addStyleTag({path:path.join(root,file)});
  for(const file of ['conversation-state.js','chat-insights.js']) await page.addScriptTag({path:path.join(root,file)});
  await page.addStyleTag({content:'body{display:block;padding:12px} #render{width:100%;display:block;padding:0} .chat-message{width:100%;max-width:100%}'});
  await page.evaluate(()=>{
    document.documentElement.dataset.skin='paper';
    const view={run:{turns:new Map()}}, body=document.querySelector('.chat-message-body');
    const message={role:'assistant',tools:[{name:'Agent',input:{description:'检查执行机直连',prompt:'部署前验证连接'},task:{key:'a',state:'running',kind:'agent',name:'检查执行机直连'}},
      {name:'Bash',input:{command:'npm test'},task:{key:'b',state:'completed',kind:'background',name:'运行回归测试'}}]};
    message.messageId='turn';
    view.run.turns.set('turn',{answer:message});
    window.drawTasks=(state, reconnecting=false)=>{
      view.run.reconnecting=reconnecting;
      message.tools[0].task.state=state;
      if(state==='failed') message.tools[0].task.detail='<img src=x onerror=alert(1)>网络错误';
      ChatInsights.replyTasks(body,message,view,zh=>zh);
    };
    window.drawTasks('running');
  });
  const group=page.locator('.reply-tasks');
  const summary=group.locator(':scope > summary');
  assert.match(await summary.innerText(),/检查执行机直连/);
  assert.match(await summary.innerText(),/执行中/);
  const animation=()=>summary.evaluate(e=>getComputedStyle(e,'::before').animationName);
  assert.notEqual(await animation(),'none');
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await animation(),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>drawTasks('started'));
  assert.equal(await animation(),'none');
  assert.match(await summary.innerText(),/待确认/);
  await page.evaluate(()=>drawTasks('running',true));
  assert.equal(await animation(),'none');
  assert.match(await summary.innerText(),/待确认/);
  await page.evaluate(()=>drawTasks('running'));
  await summary.tap();
  await group.locator('details summary').first().tap();
  await page.waitForFunction(()=>document.querySelector('.reply-tasks details[open]'));
  await group.evaluate(g=>{g.style.width='224px';document.documentElement.style.fontSize='24px';});
  assert.ok(await group.evaluate(g=>g.scrollWidth<=g.clientWidth+1));
  await group.evaluate(g=>{g.style.width='';document.documentElement.style.fontSize='';});
  await page.evaluate(()=>drawTasks('failed'));
  assert.equal(await group.locator('details[open]').count(),1);
  assert.equal(await animation(),'none');
  assert.match(await group.innerText(),/网络错误/);
  assert.equal(await group.locator('img').count(),0);
  for(const [width,theme] of [[320,'paper'],[380,'obsidian'],[900,'light']]) {
    await page.evaluate(theme=>document.documentElement.dataset.skin=theme,theme);
    await page.setViewportSize({width,height:720});
    for (const fontSize of ['100%','150%']) {
      await page.evaluate(size=>document.documentElement.style.fontSize=size,fontSize);
      assert.ok(await group.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    }
  }
  await group.locator(':scope > summary').press('Enter');
  assert.equal(await group.locator('details:visible').count(),0);
});

test('live monitor receipts use the launch event time and retain separate deadlines', () => {
  const {chatMonitors}=require('../conversation-state');
  const tools=['one','two'].map(id=>({id,name:'Monitor',state:'done',input:{description:id}}));
  const index=replyTasks.create();
  tools.forEach((tool,i)=>index.result(tool,1000,{taskId:tool.id,timeoutMs:500*(i+1)}));
  const rows=chatMonitors([],{messages:[{role:'assistant',timestamp:'2026-01-01',tools}]});
  assert.deepEqual(rows.map(r=>r.expiresAt).sort(),[1500,2000]);
  assert.equal(chatMonitors(rows,{messages:[{role:'assistant',tools:[{name:'TaskStop',state:'done',input:{task_id:'one'},output:{task_id:'one'}}]}]}).find(r=>r.id==='one').state,'stopped');
});

test('one click reveals only the monitors launched in this reply, including late stops and expiry', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage({hasTouch:true,viewport:{width:320,height:720}});
  await page.setContent('<main><article><div></div></article><article><div></div></article></main>');
  for (const file of ['panel.css','chat-insights.css','themes/paper.css','themes/obsidian.css']) await page.addStyleTag({path:path.join(root,file)});
  for (const file of ['conversation-state.js','chat-insights.js']) await page.addScriptTag({path:path.join(root,file)});
  await page.addStyleTag({content:'body{display:block}main{width:224px}html{font-size:24px}'});
  await page.evaluate(()=>{
    document.documentElement.dataset.skin='paper';
    const tools=['watch-a','watch-b'].map(id=>({id,name:'Monitor',input:{description:id},state:'done',output:{taskId:id}}));
    tools.push({name:'Agent',id:'agent',state:'running'},{name:'update_plan',id:'plan',state:'done',input:{plan:[{step:'检查结果',status:'in_progress'}]}});
    const msg={role:'assistant',tools}, other={role:'assistant',tools:[]};
    const view={messages:[msg,other],monitorRows:['watch-a','watch-b','other'].map((id,i)=>({id,description:'部署核验 '+id,state:'started',expiresAt:Date.now()+(i?60000:-100)}))};
    const box=document.querySelector('main');
    view.messages.forEach((m,i)=>ChatInsights.replyTasks(box.children[i].firstChild,m,view,zh=>zh));
    window.change=(state,expiresAt)=>{
      Object.assign(view.monitorRows[1],{state,expiresAt});
      ChatInsights.refresh(view,box);
    };
  });
  const group=page.locator('.reply-monitors');
  assert.equal(await group.count(),1);
  assert.equal(await page.locator('article').last().locator('.reply-work').count(),0);
  assert.equal(await page.locator('.reply-tasks > summary span').first().textContent(),'子 Agent 1');
  assert.equal(await group.locator('button').count(),0);
  await group.locator('summary').tap();
  await page.waitForFunction(()=>document.querySelector('.reply-monitors').innerText.includes('预计到期'));
  const content=await group.innerText();
  assert.match(content,/部署核验 watch-a/);
  assert.match(content,/已过预计期限，结果未知/);
  assert.match(content,/部署核验 watch-b/);
  assert.doesNotMatch(content,/other/);
  await page.evaluate(()=>change('started',Date.now()+80));
  await page.waitForFunction(()=>document.querySelectorAll('.reply-monitors > div > [data-state=deadline_passed]').length===2);
  await page.evaluate(()=>change('stopped'));
  assert.match(await group.innerText(),/已停止/);
  assert.ok(await group.evaluate(g=>g.open && g.scrollWidth<=g.clientWidth+1));
  await group.locator('summary').press('Enter');
  await page.evaluate(()=>document.documentElement.dataset.skin='obsidian');
  await page.locator('.reply-plan summary').press('Enter');
  await page.waitForFunction(()=>document.querySelector('.reply-plan').innerText.includes('检查结果'));
});

test('Codex spawn, wait and list snapshots preserve known agent states across follow-ups',()=>{
  const index=replyTasks.create();
  const spawn={id:'start',name:'spawnAgent',state:'done',input:{prompt:'check'},output:{receiverThreadIds:['a'],agentsStates:{a:{status:'running'}}}};
  index.result(spawn,1000);
  assert.equal(spawn.task.state,'running');
  index.result({name:'collaboration.list_agents',state:'done',output:JSON.stringify({agents:[{agent_name:'a',agent_status:{completed:'passed'}}]})},4000);
  index.result({name:'waitAgent',output:{agentsStates:{a:{status:'running'}}}},4500);
  assert.deepEqual([spawn.task.state,spawn.task.detail,spawn.task.updatedAt],['completed','passed',4000]);
});

test('Codex task snapshots follow their originating turn, survive replay and never complete the main turn',()=>{
  const a={answer:{tools:[]}}, b={answer:{tools:[]}};
  const run={turns:new Map([['a',a],['b',b]]),activeId:'b'};
  const live=replyTasks.stream(run,owner=>assert.equal(owner,a));
  const send=(state,messageId='a')=>live.event('status',{kind:'codex_task',messageId,task:{key:'cmd',id:'shell:1',kind:'background',state}});
  send('running','missing');send('running');send('completed');send('running');
  assert.deepEqual(a.answer.subtasks.map(t=>t.state),['completed']);
  assert.equal(b.answer.subtasks,undefined);
  assert.ok(!run.ended);
});

test('worker activity and a CLI spawn receipt share a single task in either order',()=>{
  for(const first of [true,false]){
    const owner={answer:{tools:[]}},live=replyTasks.stream({turns:new Map([['m',owner]])},()=>{});
    const send=state=>live.event('status',{kind:'codex_task',messageId:'m',task:{kind:'agent',key:'agent-key',id:'/root/check',threadId:'worker',name:'check',state}});
    if(first) send('running');
    const tool={name:'spawn_agent',id:'a',state:'running',input:{}};
    owner.answer.tools.push(tool);
    live.tool(owner,tool,{});
    live.event('status',{kind:'background_task',messageId:'m',toolId:'a',id:'worker',state:'running'});
    tool.state='done';tool.output={receiver_thread_ids:['worker']};
    live.tool(owner,tool,{});
    if(!first) send('running');
    send('completed');
    assert.equal(owner.answer.subtasks?.length||0,0);
    assert.equal(tool.task.state,'completed');
    assert.equal(tool.task.name,'check');
  }
});

test('late launch and repeated terminal snapshots do not discard a worker name or final report',()=>{
  const owner={answer:{tools:[]}},live=replyTasks.stream({turns:new Map([['m',owner]])},()=>{});
  const tool={name:'spawn_agent',id:'a',state:'running',input:{}};
  owner.answer.tools.push(tool);live.tool(owner,tool,{});
  live.event('status',{kind:'background_task',messageId:'m',toolId:'a',id:'worker',state:'running'});
  const send=(state,extra)=>live.event('status',{kind:'codex_task',messageId:'m',task:{kind:'agent',key:'agent-key',id:'/root/check',threadId:'worker',name:'check',state,...extra}});
  send('running',{detail:'checking'});
  tool.state='done';tool.output={receiver_thread_ids:['worker']};live.tool(owner,tool,{});
  assert.equal(tool.task.name,'check');
  send('completed');
  assert.equal(tool.task.detail,undefined);
  send('completed',{detail:'passed'});send('completed');send('running');
  assert.equal(tool.task.detail,'passed');
  assert.equal(tool.task.state,'completed');
});
