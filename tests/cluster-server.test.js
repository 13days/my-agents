const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const portsUsed = new Set();
async function port() { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const value = server.address().port; await new Promise(resolve => server.close(resolve)); if (portsUsed.has(value)) return port(); portsUsed.add(value); return value; }
test('three real isolated server processes expose build identity and connect their execution runtimes', { timeout: 60000 }, async t => {
 const errors = [], envs = [];
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-boot-')), children = [], ids = ['audit-a','audit-b','audit-c'], ports = await Promise.all(ids.map(port)), proxyPorts = await Promise.all(ids.map(port));
 t.after(async () => { await Promise.all(children.map(child => new Promise(resolve => { if (child.exitCode !== null || child.signalCode) return resolve(); const timer = setTimeout(() => child.kill('SIGKILL'), 5000); child.once('exit', () => { clearTimeout(timer); resolve(); }); child.kill('SIGTERM'); }))); fs.rmSync(dir, { recursive: true, force: true }); });
 const sid = '149381dc-232d-477d-82c6-160fac1a8b3d';
 for (let i = 0; i < ids.length; i++) {
  const home = path.join(dir, ids[i]); fs.mkdirSync(home, { recursive: true });
  const dsh = path.join(home,'dsh');
  fs.writeFileSync(dsh, "#!/bin/sh\ncase \"$1\" in\n--version) echo 1.0.0;;\nheadless) test \"$2\" = --dump-config || exit 1; printf '%s\\n' '- id: local-tools' '  name: test/tools' '  config:' '    secret: private-setting';;\n*) exit 1;;\nesac\n", {mode:0o755});
  fs.writeFileSync(path.join(home, 'panel-captures.jsonl'), JSON.stringify({
    id: 1, sessionId: i === 1 ? 'other-session' : sid, model: 'test-' + ids[i], ts: new Date().toISOString(), path: '/v1/messages', status: i ? 503 : 200,
  }) + '\n');
  const legacy = { id: 'legacy-agent', name: 'old grant', role: 'read', pairedAt: 1 };
  fs.writeFileSync(path.join(home, 'panel-external-agents.json'), JSON.stringify([legacy]));
  if (i === 2) {
    const receipt = path.join(home, 'runs', 'legacy-receipt');
    fs.mkdirSync(receipt, { recursive: true });
    fs.writeFileSync(path.join(receipt, 'meta.json'), JSON.stringify({ id: 'legacy-receipt', state: 'completed', agentRequest: { principal: legacy.id }, node: ids[0] }));
  }
  fs.writeFileSync(path.join(home, 'panel-cluster.json'), JSON.stringify({ clusterId: 'isolated-boot-audit', nodeId: ids[i], token: 'isolated-test-only', members: ids.map((id, n) => ({ id, url: `http://127.0.0.1:${ports[n]}`, voter: true })) }));
  // Only B has a pin for its existing transcript. The other panels have a proxy
  // but no knowledge of that session's account. No real model is contacted.
  fs.writeFileSync(path.join(home,'panel-proxy.json'),JSON.stringify({
    mode:'failover', selected:'', sessionRoutes:i === 1 ? {[sid]:'local-test'} : {},
    accounts:[{id:'local-test',name:'Fixture',enabled:true,token:'fixture-only',authType:'bearer',
      url:'http://127.0.0.1:1',modelMap:{'*':'test-model'}}]
  }));
  const fake = path.join(home,'fake-claude');
  fs.writeFileSync(fake, `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('test-cli'); process.exit(); }
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const msg = JSON.parse(line);
  if (msg.type === 'user' && msg.uuid === 'background-demo') {
    console.log(JSON.stringify({type:'system',subtype:'task_started',task_id:'fixture-monitor'}));
    console.log(JSON.stringify({type:'result',subtype:'success',result:'ready'}));
  }
  if (msg.type === 'user' && msg.uuid === 'schedule-demo') {
    const toolId='run-at-interval';
    console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'CronCreate',id:toolId,input:{cron:'*/5 * * * *',prompt:'private schedule'}}]}}));
    console.log(JSON.stringify({type:'user',message:{content:[{type:'tool_result',tool_use_id:toolId,content:'ok'}]},
      tool_use_result:{id:'job1',recurring:true,nextFireAt:2000000000000,durable:false}}));
    console.log(JSON.stringify({type:'result',subtype:'success',result:'scheduled'}));
  }
  if (msg.type === 'user') require('node:fs').appendFileSync(process.env.MY_AGENTS_HOME + '/fixture-inputs', process.pid + ':' + msg.uuid + '\\n');
});
`, {mode:0o755});
  const codex = path.join(home,'fake-codex');
  fs.writeFileSync(codex,`#!/usr/bin/env node
if (process.argv.includes('--version')) {console.log('codex-cli 0.177.4');process.exit()}
const output=x=>console.log(JSON.stringify(x));
const write=x=>require('node:fs').appendFileSync(process.env.MY_AGENTS_HOME+'/codex-turns',x+'\\n');
const prompt=require('node:fs').readFileSync(0,'utf8').trim();
if (prompt==='cloud-timeout') {
 require('node:fs').appendFileSync(process.env.MY_AGENTS_HOME+'/preflight','x');
 console.error('Error: timed out waiting for cloud config bundle after 20s'); process.exit(1);
}
write(prompt);
if (prompt==='active') {
 process.on('SIGINT',()=>{write('interrupt');process.exit(0)});
 setInterval(()=>{},1000);
}
output({type:'thread.started',thread_id:'c97bc809-0572-4a95-82b3-730bbbeb34cc'});
output({type:'turn.started'});
if (prompt!=='active') output({type:'turn.completed'});
`,{mode:0o755});
  const env = { ...process.env, HOME: home, CODEX_CLI:codex, CLAUDE_CLI:fake, MY_AGENTS_HOME: home, DSH_CLI: dsh, CLAUDE_DIR: path.join(home, 'claude'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'), MY_AGENTS_BIND: '127.0.0.1', MY_AGENTS_NO_PROXY_SETUP: '1', MY_AGENTS_BACKGROUND_SERVICE: '0', PORT: String(ports[i]), PROXY_PORT: String(proxyPorts[i]) }; envs.push(env);
  const child = spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env,stdio:['ignore','ignore','pipe']}); child.stderr.on('data', bytes => { const lines = bytes.toString().split('\n').filter(line => /集群执行连接|集群运行通道|ReferenceError|TypeError/.test(line)); errors.push(...lines); }); children.push(child);
 }
 let states;
 const deadline = Date.now() + 23000;
 while (Date.now() < deadline) {
  assert.ok(children.every(child => child.exitCode === null), 'isolated server exited during bootstrap');
  try {
   states = await Promise.all(ports.map(async port => { const response = await fetch(`http://127.0.0.1:${port}/api/cluster`, { signal: AbortSignal.timeout(1000) }); return response.json(); }));
   if (states.every(s => s.quorum?.online === 3 && s.hasQuorum && s.members.every(m => m.runtimeConnected && m.build?.protocolVersion === 2))) break;
  } catch {}
  await sleep(150);
 }
 assert.ok(states?.every(s => s.quorum?.online === 3 && s.hasQuorum && s.members.every(m => m.runtimeConnected && m.build?.protocolVersion === 2)), 'real cluster runtimes did not finish connecting: ' + JSON.stringify({ states: states?.map(s => ({node:s.nodeId,leader:s.leader,quorum:s.quorum,members:s.members?.map(m=>({id:m.id,runtime:m.runtimeConnected,build:m.build}))})),errors }));
 assert.ok(states.every(s => s.diagnostics.length === 2 && s.diagnostics.every(row => Number.isInteger(row.control?.failures))));
 for (const port of ports) { const response = await fetch(`http://127.0.0.1:${port}/api/health`), health = await response.json(); assert.equal(health.ready, true); assert.ok(Array.isArray(health.restartBlockers)); assert.equal(health.build.protocolVersion, 2); }
 const project = path.join(dir, ids[1], 'claude', 'projects', 'remote');
 fs.mkdirSync(project, { recursive: true });
 fs.writeFileSync(path.join(project, sid + '.jsonl'), JSON.stringify({ type: 'user', sessionId: sid, cwd: project, message: { role: 'user', content: 'Original question' } }) + '\n');
 const timestamp = new Date().toISOString(), past = new Date(Date.now() - 14*86400000).toISOString();
 const usage = (id,model,ts,input) => JSON.stringify({type:'assistant',sessionId:sid,timestamp:ts,message:{id,model,usage:{input_tokens:input,output_tokens:20}}});
 const parent = usage('main','claude-sonnet-4',timestamp,100);
 fs.appendFileSync(path.join(project,sid+'.jsonl'),[parent,usage('older','claude-sonnet-4',past,1000)].join('\n')+'\n');
 fs.mkdirSync(path.join(project,sid,'subagents'),{recursive:true});
 fs.writeFileSync(path.join(project,sid,'subagents','agent-x.jsonl'),[parent,usage('sub','custom-model',timestamp,5)].join('\n')+'\n');
 const codexId = '57ac88fc-655b-4ccf-9111-c66c3edf5529';
 const codexPath = path.join(envs[1].CODEX_HOME,'sessions');
 fs.mkdirSync(codexPath,{recursive:true});
 const event = (type,payload,ts=timestamp) => JSON.stringify({type,timestamp:ts,payload});
 const countEvent = (input,cached,output,ts) => event('event_msg',{type:'token_count',info:{total_token_usage:{input_tokens:input,cached_input_tokens:cached,output_tokens:output,reasoning_output_tokens:5}}},ts);
 fs.writeFileSync(path.join(codexPath,'rollout-test-'+codexId+'.jsonl'),[
   event('session_meta',{id:codexId,cwd:project}),event('turn_context',{model:'custom-model'}),countEvent(90,50,50,past),
   countEvent(100,52,55),countEvent(100,52,55),
   event('event_msg',{type:'token_count',info:{last_token_usage:{total_tokens:15},model_context_window:100}}),
 ].join('\n')+'\n');
 const viewer = `http://127.0.0.1:${ports[0]}/api/sessions`;
 const check = new URLSearchParams({ machineId: ids[1], sessionId: sid, path: project, engine: 'claude' });
 const verified = await fetch(`http://127.0.0.1:${ports[0]}/api/workspaces/check?${check}`);
 assert.equal(verified.status, 200);
 const location = await verified.json();
 assert.equal(location.machineId, ids[1]);
 assert.equal(location.cwd, fs.realpathSync(project));
 assert.equal(location.sessionExists, true);
 // A direct link can start transcript following before the sidebar has loaded the remote directory.
 const firstRead = await fetch(viewer + '/' + sid + '/messages?source=transcript&limit=1');
 assert.equal(firstRead.status, 200, 'resolve the remote session even with a cold directory');
 assert.equal((await firstRead.json()).machineId, ids[1]);
 const renamed = await fetch(viewer + '/' + sid, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Remote title' }) });
 assert.equal(renamed.status, 200);
 for (const port of ports.slice(0, 2)) {
  const response = await fetch(`http://127.0.0.1:${port}/api/sessions?q=${sid}`);
  const row = (await response.json()).items.find(item => item.key === sid);
  assert.equal(row?.name, 'Remote title');
  assert.equal(row.titleSource, 'manual');
  assert.equal(row.machineId, ids[1]);
 }
 const detail = await (await fetch(viewer + '/' + sid)).json();
 assert.equal(detail.machineId, ids[1]);
 assert.equal(detail.hasTranscript, true);
 assert.equal(detail.name, 'Remote title');
 const usageView = await (await fetch(viewer+'/'+codexId+'?view=usage')).json();
 assert.equal(usageView.machineId,ids[1]);
 assert.equal(usageView.contextUsage?.latest.tokens,15);
 assert.equal(usageView.contextUsage?.latest.window,100);
 assert.equal(usageView.contextUsage?.total.tokens,155);
 assert.deepEqual(Object.keys(usageView).sort(),['contextUsage','engine','id','machineId']);
 const replay = await (await fetch(viewer + '/' + sid + '/replay')).json();
 assert.equal(replay.machineId, ids[1]);
 assert.equal(replay.captured, true);
 assert.deepEqual(replay.captures.map(c => [c.machineId, String(c.id), c.status]).sort(), [[ids[0], '1', 200], [ids[2], '1', 503]].sort());
 const scoped = await (await fetch('http://127.0.0.1:'+ports[0]+'/api/inspector?machineId='+ids[1]+'&sessionId='+sid)).json();
 assert.deepEqual(scoped.items, []);
 assert.ok(replay.turns.some(turn=>turn.text==='Original question'));
 assert.equal((await fetch(viewer + '/unknown-session')).status,404);
 assert.equal(new Set(states.map(s => s.leader)).size, 1); assert.ok(states.every(s => s.lease.clock === 'monotonic'));
 const leader = ids.indexOf(states[0].leader), receiver = (leader + 1) % ids.length;
 const request = (i, route, data, token) => fetch(`http://127.0.0.1:${ports[i]}/api/${route}`, {
   method: data ? 'POST' : 'GET', body: data && JSON.stringify(data),
   headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
 });
 const folderResult = await request(receiver,'session-folders',{action:'create',name:'试运行',sessions:[sid]});
 assert.equal(folderResult.status,200);
 const favoriteSnapshot = await folderResult.json();
 assert.equal(favoriteSnapshot.locations[sid],favoriteSnapshot.folders.find(folder=>folder.name==='试运行').id);
 for (const i of [leader,receiver]) assert.deepEqual(await (await request(i,'session-folders')).json(),favoriteSnapshot);
 const directorySnapshot = await (await request(leader,'sessions?q='+sid)).json();
 assert.deepEqual(directorySnapshot.sessionFavorites,favoriteSnapshot);
 assert.equal(directorySnapshot.items.find(item=>item.key===sid).favoriteAt,0);
 assert.deepEqual(favoriteSnapshot.marks,{});
 const reportMachines = await (await request(0, 'reports/machines')).json();
 assert.equal(reportMachines.selfId, ids[0]);
 assert.ok(reportMachines.machines.length === 3 && reportMachines.machines.every(m => m.operations.includes('activity') && m.operations.includes('requests')));
 for (const [i, id] of ids.entries()) {
   const query = '?machineId=' + id;
   const activity = await (await request(0, 'reports/activity' + query)).json();
   assert.equal(activity.items.some(row => row.id === sid), i === 1);
   const work = await (await request(0,'reports/work'+query+'&sort=tokens')).json();
   assert.equal(work.items.some(row=>row.id===sid),i===1);
   if (i===1) {
     assert.equal(work.items.find(row=>row.id===sid).pricing,'partial');
     assert.equal(work.items.find(row=>row.id===codexId).tokens,15);
     assert.equal(work.totals.tokens,160);
     assert.ok(Math.abs(work.totals.costUsd-.0006)<1e-12);
   }
   const record = await (await request(0, 'inspector/1' + query)).json();
   assert.equal(record.model, 'test-' + id);
   const list = await (await request(0, 'inspector' + query)).json();
   assert.equal(list.items[0].status, i ? 503 : 200);
   const delta = await (await request(0, 'inspector' + query + '&since=' + list.revision)).json();
   assert.equal(delta.unchanged, true);
 }
 const rateUrl = 'http://127.0.0.1:'+ports[0]+'/api/reports/rate?machineId='+ids[1];
 const saveRate = body => fetch(rateUrl,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await saveRate({model:'custom-model',inputUsd:-1,outputUsd:1,cachedUsd:1})).status,400);
 assert.equal((await saveRate({model:'custom-model',inputUsd:1,outputUsd:5,cachedUsd:.1})).status,200);
 const priced = await (await request(0,'reports/work?machineId='+ids[1]+'&sort=cost&limit=1')).json();
 assert.equal(priced.totals.pricedItems,2);
 assert.equal(priced.items.length,1);
 assert.ok(Math.abs(priced.totals.costUsd-.0007382)<1e-12);
 assert.deepEqual((await (await request(0,'reports/work?machineId='+ids[0])).json()).rates,[]);
 assert.equal((await saveRate({model:'custom-model',remove:true})).status,200);
 assert.equal((await request(0,'reports/work?days=-1')).status,400);
 assert.equal((await request(0,'reports/activity?machineId=missing')).status,404);
 assert.equal((await request(0,'inspector/absent?machineId='+ids[1])).status,404);
 assert.equal((await (await request(0,'stats?machineId='+ids[1])).json()).totalSessions,1);
 const budget = await fetch('http://127.0.0.1:'+ports[0]+'/api/reports/budget?machineId='+ids[1],{method:'PUT',headers:{'content-type':'application/json'},body:'{"dailyBudget":17}'});
 assert.equal(budget.status,200);
 assert.equal((await (await request(0,'reports/live?machineId='+ids[1])).json()).budget,17);
 assert.equal((await (await request(0,'reports/live?machineId='+ids[0])).json()).budget,0);
 // Same key on multiple machines must always read the selected machine's file.
 for (const id of ids.slice(0,2)) {
   const folder = path.join(dir,id,'claude','skills','ship');
   fs.mkdirSync(folder,{recursive:true});
   fs.writeFileSync(path.join(folder,'SKILL.md'),'# Ship\n'+id);
 }
 const commands = path.join(dir, ids[1], 'claude', 'commands');
 fs.mkdirSync(commands, { recursive: true });
 fs.symlinkSync('uninstalled.md', path.join(commands, 'broken.md'));
 fs.writeFileSync(path.join(commands, 'review.md'), 'Review this change');
 const remoteCommands = await (await request(0, 'toolbox/list?kind=commands&machineId=' + ids[1])).json();
 assert.equal(remoteCommands.engine, 'claude');
 assert.ok(remoteCommands.items.some(item => item.key === 'review'));
 assert.ok(!remoteCommands.items.some(item => item.key === 'broken'));
 const inventory = await (await request(0,'toolbox/machines')).json();
 assert.equal(inventory.selfId, ids[0]);
 assert.ok(inventory.machines.every(m => m.online && m.supported));
 for (const id of ids.slice(0,2)) {
   const query = new URLSearchParams({ machineId:id, engine:'claude', kind:'skills' });
   const list = await (await request(0,'toolbox/list?'+query)).json();
   assert.equal(list.items.find(item => item.key==='ship').description,id);
   query.set('key','ship');
   const item = await (await request(0,'toolbox/get?'+query)).json();
   assert.equal(item.machineId,id); assert.equal(item.content,'# Ship\n'+id);
 }
 const harness = await (await request(0,'toolbox/list?engine=deepseek&machineId='+ids[1])).json();
 assert.deepEqual(harness.items.map(x => x.key), ['local-tools']);
 const harnessTool = await (await request(0,'toolbox/get?engine=deepseek&kind=plugins&key=local-tools&machineId='+ids[1])).json();
 assert.match(harnessTool.content, /test\/tools/);
 assert.doesNotMatch(JSON.stringify([harness,harnessTool]), /private-setting/);
 assert.equal((await request(0,'toolbox/list?machineId=missing')).status,404);
 assert.equal((await request(0,'toolbox/list?machineId='+ids[1]+'&workspaceId=missing')).status,404);
 assert.equal((await request(0,'toolbox/get?engine=codex&kind=config&key=settings')).status,400);
 const issuedRes = await request(leader, 'agent-access/pair', { name: 'Example client', role: 'read' });
 assert.equal(issuedRes.status, 201);
 const { code } = await issuedRes.json();
 const redeemed = await request(receiver, 'agent-access/redeem', { code });
 assert.equal(redeemed.status, 200);
 const { grant, token, endpoints } = await redeemed.json();
 assert.deepEqual(endpoints.members.map(m=>m.id).sort(),ids);
 assert.equal(endpoints.grantId,grant.id);
 assert.deepEqual(grant.machineIds, [ids[receiver]]);
 assert.equal((await request(receiver,'toolbox/list',null,token)).status,403);
 assert.equal((await request(receiver, 'capabilities', null, token)).status, 200);
 assert.equal((await request(leader, 'agent-access/redeem', { code })).status, 401);
 const readGrants = async i => (await (await request(i, 'agent-access?machineId=local')).json()).grants;
 const limit = Date.now() + 8000;
 let rows;
 do {
   rows = await readGrants(leader);
   if (rows.find(g => g.id === 'legacy-agent')?.machineIds?.length) break;
   await sleep(150);
 } while (Date.now() < limit);
 assert.deepEqual(rows.find(g => g.id === 'legacy-agent')?.machineIds, [ids[2]], 'use the receiving panel of the old job, irrespective of its execution node');
 assert.deepEqual(rows.find(g => g.id === grant.id)?.machineIds, [ids[receiver]]);

 // An authenticated request through a second panel adds that location to the original grant.
 assert.equal((await request(leader, 'capabilities', null, token)).status, 200);
 const freshAccess = async () => (await (await request(receiver, 'agent-access?machineId=local&fresh=1')).json()).grants;
 const until = Date.now() + 6000;
 do {
   rows = await freshAccess();
   if (rows.find(g => g.id === grant.id)?.machineIds?.includes(ids[leader])) break;
   await sleep(100);
 } while (Date.now() < until);
 assert.deepEqual(rows.find(g => g.id === grant.id)?.machineIds?.sort(), [ids[receiver], ids[leader]].sort());
 assert.equal((await request(receiver, 'agent-access?fresh=1', null, token)).status, 403);

 // A real CLI profile learns routes on pairing, survives loss of its receiving panel, then returns to it.
 const script = path.join(__dirname,'..','server.js');
 const clientEnv = { ...process.env, MY_AGENTS_CLIENT_DIR:path.join(dir,'client'), MY_AGENTS_TOKEN:'', MY_AGENTS_PANEL_URL:'', MY_AGENTS_PROFILE:'failover' };
 const cli = async (args,input='') => {
   const proc = spawn(process.execPath,[script,'remote',...args],{env:clientEnv,stdio:['pipe','pipe','pipe']});
   let out='',err=''; proc.stdout.on('data',s=>out+=s);proc.stderr.on('data',s=>err+=s);
   proc.stdin.end(input);
   const [code] = await require('node:events').once(proc,'close');
   assert.equal(code,0,err); return JSON.parse(out);
 };
 const primary = 'http://127.0.0.1:'+ports[receiver];
 const newCode = await (await request(leader,'agent-access/pair',{name:'Failover client',role:'read'})).json();
 const connected = await cli(['connect',primary,'--code-stdin'],newCode.code+'\n');
 assert.equal(connected.connected,primary); assert.equal(connected.endpoints.length,3);
 const preferred = await cli(['whoami']);assert.equal(preferred.panel,primary);
 const exiting = require('node:events').once(children[receiver],'exit');
 children[receiver].kill('SIGTERM'); await exiting;
 const fallback = await cli(['whoami']);
 assert.equal(fallback.preferredPanel,primary); assert.notEqual(fallback.panel,primary); assert.equal(fallback.role,'read');
 assert.ok((await cli(['reports','machines'])).machines.length===3);
 const restored = spawn(process.execPath,[script],{env:envs[receiver],stdio:'ignore'}); children[receiver] = restored;
 const readyBy=Date.now()+5000;
 while(Date.now()<readyBy){try{if((await request(receiver,'health')).ok)break;}catch{} await sleep(100);}
 assert.equal((await cli(['whoami'])).panel,primary);

 // Cluster-wide GET /api/tasks fans out across online peers and supports ?localOnly=1
 const monitorOwner = 1;
 fs.appendFileSync(path.join(project, sid+'.jsonl'), [
   {type:'assistant',message:{content:[{type:'tool_use',name:'Monitor',id:'call-1',input:{description:'Review checks'}}]}},
   {type:'user',timestamp:new Date().toISOString(),message:{content:[{type:'tool_result',tool_use_id:'call-1'}]},toolUseResult:{taskId:'monitor-1',timeoutMs:60000}},
 ].map(row=>JSON.stringify(row)).join('\n')+'\n');
 const allTasks = await (await request(receiver, 'tasks')).json();
 assert.deepEqual(allTasks.monitors.map(m=>[m.id,m.machineId,m.panelMachineId,m.state]), [['monitor-1',ids[monitorOwner],ids[monitorOwner],'started']]);
 assert.deepEqual(allTasks.monitorsUnavailable, []);
 const transcript = await request(0, 'sessions/'+sid+'/messages?source=transcript&limit=1');
 assert.equal(transcript.status, 200, 'read the remote transcript after reconnecting ' + ids[receiver]);
 const tinyPage = await transcript.json();
 assert.ok(tinyPage.messages.length <= 1);
 assert.deepEqual(tinyPage.monitors.map(m=>[m.id,m.sessionId,m.state]), [['monitor-1',sid,'started']]);
 assert.ok(Array.isArray(allTasks.items) && Array.isArray(allTasks.preparing) && Array.isArray(allTasks.unavailable));
 assert.equal(allTasks.unavailable.length, 0);
 const localTasks = await (await request(0, 'tasks?localOnly=1')).json();
 assert.ok(Array.isArray(localTasks.items) && Array.isArray(localTasks.unavailable));
 assert.deepEqual(localTasks.monitors, []);

 // A is only the ingress. Hold the CLI open on B, disconnect A, then attach C.
 const post = async (i,route,data) => {
   const res = await request(i, route, data);
   if (!res.ok) assert.fail(`${route}: ${res.status} ${await res.text()}`);
   return res;
 };
 const open = async res => {
   const reader = res.body.getReader(), decoder = new TextDecoder(); let text = '';
   while (!text.includes('event: replay_end')) {
     const packet = await reader.read(); assert.ok(!packet.done, text); text += decoder.decode(packet.value,{stream:true});
   }
   const meta = JSON.parse(text.match(/event: meta\ndata: (.*)/)[1]);
   return {meta, text, reader};
 };
 const launch = await open(await post(0,'chat',{engine:'claude',cwd:project,machineId:ids[1],prompt:'first',messageId:'direct-first'}));
 const {jobId,sessionId} = launch.meta;
 assert.equal(launch.meta.machineId,ids[1]);
 assert.equal(launch.meta.node,'local','B owns the only run');
 assert.equal(launch.meta.nativeAttached,false);
 const chat = 'chat/'+sessionId+'/';
 const local = await open(await post(1,chat+'events'));
 assert.equal(local.meta.jobId,jobId);
 // Replacing the coordinator on B must not close the peer carrying execution.*.
 const components = async () => (await (await request(1,'health')).json()).components;
 // The receiver process above was just restarted. The execution peer may
 // already be ready while the previous coordination lease is still fenced.
 const leaseReadyBy = Date.now()+20000;
 while (!(await (await request(1,'health')).json()).cluster.hasQuorum && Date.now()<leaseReadyBy) await sleep(100);
 const first = await components();
 assert.ok(first.coordination.ready && first.coordination.pid !== children[1].pid);
 const replaced = await post(1, 'health/restart', { component:'coordination', generation:first.coordination.generation });
 assert.notEqual((await replaced.json()).pid,first.coordination.pid);
 assert.equal((await components()).execution.pid,first.execution.pid);
 const codexLaunch=await open(await post(0,'chat',{engine:'codex',model:'gpt-5',cwd:project,machineId:ids[1],prompt:'active',messageId:'codex-active'}));
 const queuePath='chat/'+codexLaunch.meta.sessionId+'/';
 const queueJob=codexLaunch.meta.jobId;
 for(const prompt of ['older','picked']) await post(0,queuePath+'input',{jobId:queueJob,messageId:'codex-'+prompt,mode:'queue',prompt});
 await codexLaunch.reader.cancel();
 await launch.reader.cancel();
 await new Promise(resolve => { children[0].once('exit',resolve); children[0].kill('SIGTERM'); });
 const history = await (await post(2,'sessions/'+sessionId+'/messages?pending=1')).json();
 assert.equal(history.liveReplay,true); assert.equal(history.jobId,jobId);
 const modelState = await (await post(2,'sessions/'+sessionId+'/model-state?view=control')).json();
 assert.equal(modelState.mode,'panel'); assert.equal(modelState.jobId,jobId);
 assert.equal((await request(2,chat+'permission',{id:'invalid',jobId,behavior:'allow'})).status,409);
 const remote = await open(await post(2,chat+'events'));
 assert.equal(remote.meta.jobId,jobId); assert.equal(remote.meta.nativeAttached,false);
 const turn = {jobId, mode:'insert', prompt:'second',messageId:'direct-second'};
 await Promise.all([1,2].map(i=>post(i,chat+'input',turn)));
 const inputs = path.join(dir,ids[1],'fixture-inputs');
 for(let i=0;i<100 && (!fs.existsSync(inputs)||!fs.readFileSync(inputs,'utf8').includes('direct-second'));i++) await sleep(30);
 const lines = fs.readFileSync(inputs,'utf8').trim().split('\n');
 assert.deepEqual(lines.map(line=>line.split(':')[1]),['direct-first','direct-second']);
 assert.equal(new Set(lines.map(line=>line.split(':')[0])).size,1);
 // Simulate a lost HTTP response: C can check both inputs on B, not just the first one.
 const receipt = 'chat/receipt?machineId='+ids[1]+'&sessionId='+sessionId+'&messageId=';
 for (const i of [1,2]) {
   for (const messageId of ['direct-first','direct-second']) {
     const verified = await post(i,receipt+messageId+'&jobId='+jobId);
     assert.equal(verified.headers.get('cache-control'),'no-store');
     assert.deepEqual(await verified.json(),{delivery:'accepted',sessionId,messageId,jobId,machineId:ids[1]});
   }
   assert.deepEqual(await (await post(i,receipt+'direct-second&jobId=stale-id')).json(),{delivery:'unknown'});
   assert.deepEqual(await (await post(i,receipt+'direct-missing')).json(),{delivery:'unknown'});
   assert.equal((await request(i,receipt+'direct-first',null,token)).status,403);
   assert.equal((await request(i,chat+'events?machineId='+ids[1]+'&jobId=stale-id')).status,409);
   assert.equal((await request(i,chat+'events?jobId='+jobId+'&after=other:2')).status,409);
 }
 assert.deepEqual(await (await post(2,receipt.replace(ids[1],ids[2])+'direct-first')).json(),{delivery:'unknown'});
 const resumed = await open(await post(2,chat+'events?machineId='+ids[1]+'&jobId='+jobId+'&after='+jobId+':1'));
 assert.doesNotMatch(resumed.text,/id: [^\n]+:1\n/); assert.match(resumed.text,/direct-second/);
 await resumed.reader.cancel();
 assert.equal((await (await post(2,chat+'stop',{jobId:'old-job'})).json()).stopped,false);
 assert.equal((await (await post(2,chat+'stop',{jobId})).json()).stopped,true);
 for(const {reader} of [local,remote]) {
   let text = ''; for(;;) { const packet = await reader.read(); if(packet.done) break; text+=Buffer.from(packet.value); }
   assert.match(text,/direct-second/); assert.match(text,/event: stopped/);
 }
 // Replacing a stopped job must not redirect old cursors, approvals or inputs.
 const replacement = await open(await post(1,'chat',{sessionId,engine:'claude',cwd:project,prompt:'fresh',messageId:'direct-third'}));
 assert.equal(replacement.meta.sessionId,sessionId);
 assert.notEqual(replacement.meta.jobId,jobId);
 // The adapter can acknowledge before the child process consumes stdin.
 for(let i=0;i<100 && !fs.readFileSync(inputs,'utf8').includes('direct-third');i++) await sleep(30);
 for (const i of [1,2]) {
   const selector = i === 1 ? '' : `?jobId=${jobId}&machineId=${ids[1]}`;
   const replay = await fetch(`http://127.0.0.1:${ports[i]}/api/${chat}events${selector}`,{
     headers:{'last-event-id':jobId+':1'},signal:AbortSignal.timeout(5000)});
   assert.equal(replay.status,200);
   const initial = await open(replay);
   assert.equal(initial.meta.jobId,jobId,'Last-Event-ID must select the original job');
   let text = initial.text;
   for (;;) { const packet = await initial.reader.read(); if (packet.done) break; text += Buffer.from(packet.value); }
   assert.doesNotMatch(text,/id: [^\n]+:1\n|direct-third/);
   assert.match(text,/direct-second/); assert.match(text,/event: stopped/);
   assert.equal((await (await post(i,receipt+'direct-second')).json()).jobId,jobId);
 }
 assert.equal((await (await post(2,chat+'stop',{jobId})).json()).stopped,false);
 assert.equal((await (await post(2,chat+'stop',{jobId:replacement.meta.jobId})).json()).stopped,true);
 await replacement.reader.cancel();
 assert.deepEqual(fs.readFileSync(inputs,'utf8').trim().split('\n').map(line=>line.split(':')[1]),['direct-first','direct-second','direct-third']);

 // Steer a message from C after A has exited. B owns the only queue.
 const command={jobId:queueJob,activeMessageId:'codex-active',messageId:'codex-picked'};
 const steerPath=queuePath+'steer-queued';
 assert.equal((await request(2,steerPath,command,token)).status,403);
 assert.equal((await request(2,steerPath,{...command,activeMessageId:'wrong-turn'})).status,409);
 assert.equal((await request(2,steerPath,{...command,jobId:'wrong-job'})).status,409);
 const replies=await Promise.all([1,2].map(i=>request(i,steerPath,command)));
 assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
 const output=path.join(dir,ids[1],'codex-turns');
 for(let i=0;i<160&&!fs.readFileSync(output,'utf8').includes('older');i++) await sleep(30);
 assert.deepEqual(fs.readFileSync(output,'utf8').trim().split('\n'),['active','interrupt','picked','older']);
 const snapshot=await open(await post(2,queuePath+'events?jobId='+queueJob+'&machineId='+ids[1]));
 assert.match(snapshot.text,/queued_steer/);
 assert.equal((snapshot.text.match(/event: input/g)||[]).length,3);
 await snapshot.reader.cancel();

 // The first ingress is gone. A new launch rejected twice before CLI startup is
 // a definite non-delivery on both the live POST and the original receipt.
 const cloudId='cloud-start-failed';
 const rejectedStart=await request(2,'chat',{engine:'codex',model:'gpt-5',cwd:project,machineId:ids[1],prompt:'cloud-timeout',messageId:cloudId});
 assert.equal(rejectedStart.status,409);
 assert.equal((await rejectedStart.json()).delivery,'not_sent');
 assert.equal(fs.readFileSync(path.join(dir,ids[1],'preflight'),'utf8'),'xx');
 for(const i of [1,2]) {
   const check=await post(i,'chat/receipt?machineId='+ids[1]+'&messageId='+cloudId);
   assert.equal((await check.json()).delivery,'not_sent');
 }
 assert.doesNotMatch(fs.readFileSync(output,'utf8'),/cloud-timeout/);

 // IM allocates an ID before the first turn, even when no native transcript exists.
 const provisional = require('node:crypto').randomUUID();
 const fresh = await open(await post(2,'chat',{sessionId:provisional,engine:'claude',cwd:project,machineId:ids[1],prompt:'hello',messageId:'im-draft-first'}));
 assert.equal(fresh.meta.sessionId,provisional);
 assert.equal(fresh.meta.machineId,ids[1]);
 for(let i=0;i<100 && !fs.readFileSync(inputs,'utf8').includes('im-draft-first');i++) await sleep(30);
 assert.equal(fs.readFileSync(inputs,'utf8').split(':im-draft-first\n').length,2);
 await post(2,'chat/'+provisional+'/stop',{jobId:fresh.meta.jobId});
 await fresh.reader.cancel();
 // C has no local pin. A is offline. B must neither reject the resume nor let
 // C's missing binding clear its own choice. An explicit reset is different.
 const resumeInput = {sessionId:sid,engine:'claude',machineId:ids[1],prompt:'resume'};
 const refused = await request(2,'chat',{...resumeInput,messageId:'pinned-reset-test',accountId:''});
 assert.equal(refused.status,409);
 assert.equal((await refused.json()).delivery,'not_sent');
 const continued = await open(await post(2,'chat',{...resumeInput,messageId:'pinned-resume-test'}));
 assert.equal(continued.meta.machineId,ids[1]);
 assert.equal(continued.meta.sessionId,sid);
 for(let i=0;i<100 && !fs.readFileSync(inputs,'utf8').includes('pinned-resume-test');i++) await sleep(30);
 assert.deepEqual(fs.readFileSync(inputs,'utf8').split('\n').filter(line=>line.includes('pinned-')).map(line=>line.split(':')[1]),['pinned-resume-test']);
 assert.equal((await (await post(1,'proxy/sessions')).json()).routes[sid],'local-test');
 assert.equal((await (await post(2,'proxy/sessions')).json()).routes[sid],undefined);
 await post(2,'chat/'+sid+'/stop',{jobId:continued.meta.jobId});
 await continued.reader.cancel();

 // C reads B's live activity directly, even after A went offline.
 const bg = await open(await post(2,'chat',{engine:'claude',cwd:project,machineId:ids[1],prompt:'demo',messageId:'background-demo'}));
 const bgId = bg.meta.sessionId;
 let source;
 for (let i=0;i<30;i++) {
   const status=await (await post(2,'chat/status?cluster=1')).json();
   source=status.sources.find(s=>s.id===ids[1]);
   if (source?.replies?.some(reply=>reply.sessionId===bgId)) break;
   await sleep(60);
 }
 assert.ok(source.running.includes(bgId));
 assert.ok(source.backgroundOnly?.includes(bgId),'executor must report the surviving background monitor');
 assert.ok(source.backgroundOnly.every(id=>source.running.includes(id)));
 const work=source.backgroundWork?.find(item=>item.sessionId===bgId);
 assert.deepEqual(work,{sessionId:bgId,ids:['fixture-monitor'],joinJobId:bg.meta.jobId});
 assert.equal((await request(2,'chat/status?cluster=1',null,token)).status,403);
 const follow={engine:'claude',machineId:ids[1],sessionId:bgId,joinRunning:true,mode:'insert',
   jobId:work.joinJobId,prompt:'second',messageId:'follow-monitor'};
 const stale=await request(2,'chat',{...follow,jobId:'different-job'});
 assert.equal(stale.status,409);
 const next=await open(await post(2,'chat',follow));
 assert.equal(next.meta.jobId,bg.meta.jobId);
 for(let i=0;i<80&&!fs.readFileSync(inputs,'utf8').includes('follow-monitor');i++) await sleep(30);
 const sub=fs.readFileSync(inputs,'utf8').split('\n').filter(v=>/:(background-demo|follow-monitor)$/.test(v));
 assert.equal(sub.length,2);
 assert.equal(sub[0].split(':')[0],sub[1].split(':')[0],'reuse the running CLI without stopping its monitor');
 await next.reader.cancel();
 assert.deepEqual(Object.keys(await (await post(1,'chat/status')).json()),['running']);
 await post(2,'chat/'+bgId+'/stop',{jobId:bg.meta.jobId});
 await bg.reader.cancel();
 const cron=await open(await post(2,'chat',{engine:'claude',cwd:project,machineId:ids[1],prompt:'start',messageId:'schedule-demo'}));
 const cronId=cron.meta.sessionId;
 await cron.reader.cancel();
 let schedule;
 for(let i=0;i<40;i++){
   const status=await (await post(2,'chat/status?cluster=1')).json();
   const machine=status.sources.find(s=>s.id===ids[1]);
   assert.doesNotMatch(JSON.stringify(machine),/private schedule/);
   if(machine?.backgroundOnly?.includes(cronId)){
     schedule=machine.backgroundWork?.find(s=>s.sessionId===cronId);
     break;
   }
   await sleep(50);
 }
 assert.deepEqual(schedule,{sessionId:cronId,ids:['cron-job1'],joinJobId:cron.meta.jobId,
   schedules:[{id:'cron-job1',schedule:'*/5 * * * *',recurring:true,nextFireAt:2000000000000}]});
 const again=await open(await post(2,'chat',{...follow,sessionId:cronId,jobId:schedule.joinJobId,messageId:'ask-during-cron'}));
 assert.equal(again.meta.jobId,cron.meta.jobId);
 await again.reader.cancel();
 await post(2,'chat/'+cronId+'/stop',{jobId:cron.meta.jobId});

 // C can fork B's completed reply after the original ingress exited.
 // The visible page ignores native compaction and background reports.
 const original=path.join(project,sid+'.jsonl');
 const endTime='2026-12-30T10:00:03.000Z';
 const textRow=(type,text,extra={})=>({type,sessionId:sid,cwd:project,
   message:{role:type,content:[{type:'text',text}]},...extra});
 fs.appendFileSync(original,[
   textRow('assistant','initial result'),
   textRow('user','compact summary',{isCompactSummary:true}),
   textRow('user','<task-notification>progress</task-notification>',{turnOrigin:'task_notification'}),
   textRow('assistant','completed check',{timestamp:endTime}),
   {type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',prompt:'later question'}},
   textRow('assistant','later result'),
 ].map(row=>JSON.stringify(row)).join('\n')+'\n');
 const originalData=fs.readFileSync(original),beforeInputs=fs.readFileSync(inputs,'utf8');
 const readBranch=async key=>(await post(2,'sessions/'+key+'/messages?source=transcript&view=chat&limit=6')).json();
 const forkSource=await readBranch(sid);
 const index=forkSource.messages.findIndex(item=>item.timestamp===endTime);
 assert.equal(index,1);
 const selected=forkSource.messages[index];
 assert.equal(selected.text,'initial result\n\ncompleted check');
 const digest=require('node:crypto').createHash('sha256').update(selected.text).digest('hex');
 const forkAt={index:forkSource.historyBefore+index,timestamp:endTime,digest};
 const forkPath='sessions/'+sid+'/fork';
 assert.equal((await request(2,forkPath,{forkAt},token)).status,403);
 assert.equal((await request(2,forkPath,{forkAt:{...forkAt,digest:'0'.repeat(64)}})).status,409);
 const fork=await (await post(2,forkPath,{forkAt})).json();
 assert.equal(fork.started,false);
 assert.equal(fork.machineId,ids[1]);
 const branch=await readBranch(fork.sessionId);
 assert.equal(branch.messageCount,2);
 assert.equal(branch.messages[1].text,selected.text);
 assert.equal(branch.messages[1].timestamp,endTime);
 assert.equal(fs.readFileSync(inputs,'utf8'),beforeInputs);
 assert.deepEqual(fs.readFileSync(original),originalData);

});
