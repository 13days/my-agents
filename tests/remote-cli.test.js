const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const { createAgentAccess } = require('../remote/access');
const { operations, match } = require('../remote/catalog');

test('pairing codes expire, are single use, and revocation survives reopening the store', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'my-agents-access-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let now=1000;const store=createAgentAccess(dir,()=>now);
  const issue=()=>store.issue({name:'test agent',role:'read'});
  const expired=issue();now+=600000;assert.throws(()=>store.redeem(expired.code));
  const fresh=issue(), {token}=store.redeem(fresh.code);
  assert.throws(()=>store.redeem(fresh.code));
  const disk=fs.readFileSync(path.join(dir,'panel-external-agents.json'),'utf8');
  assert.ok(!disk.includes(token) && !disk.includes(fresh.code));
  const restarted=createAgentAccess(dir,()=>now);assert.equal(restarted.authenticate(token).id,fresh.id);
  restarted.revoke(fresh.id);assert.throws(()=>createAgentAccess(dir).authenticate(token));
});

test('catalog covers panel route families and statically addressed web actions', () => {
  const root=path.resolve(__dirname,'..'),source=fs.readFileSync(path.join(root,'server.js'),'utf8');
  const handler=source.slice(source.indexOf('const server = http.createServer'),source.indexOf('if (!TYPES[type])'));
  assert.match(match('GET','schedules').summary, /localOnly、canRun/);
  assert.equal(match('POST','schedules/example/run').access, 'manage');
  assert.match(match('POST','chat/example/stop').summary, /关闭回执/);
  const { allowed, validateInput } = require('../remote/catalog');
  assert.doesNotMatch(match('POST','chat').input, /progressUpdates/);
  const queued = match('POST','chat/example/steer-queued');
  assert.equal(queued.name,'chat.steer-queued');
  assert.equal(allowed(queued,'manage'),true);
  assert.equal(allowed(queued,'manage',{operationGroups:['jobs']}),false);
  for (const role of ['read','project','projects']) assert.equal(allowed(queued,role),false);
  assert.equal(validateInput(queued,{jobId:'job',messageId:'pending'}).valid,false);
  assert.equal(validateInput(queued,{jobId:'job',messageId:'pending',activeMessageId:'active'}).valid,true);
  const receipt = match('GET','chat/receipt'), watch = match('GET','chat/example/events');
  assert.equal(receipt.name,'chat.receipt');
  assert.equal(validateInput(receipt,{},new URLSearchParams()).valid,false);
  for (const op of [receipt,watch]) {
    assert.equal(allowed(op,'manage'),true);
    for (const role of ['read','project','projects']) assert.equal(allowed(op,role),false);
    for (const grant of [{operationGroups:['jobs']},{canReadTranscript:false},{canReadToolOutput:false}]) assert.equal(allowed(op,'manage',grant),false);
  }
  assert.match(match('GET','selfheal').summary, /runningCommit.*diskCommit/);
  const families=new Set(operations.map(op=>op.path.split('/')[0]));
  for(const [,family] of handler.matchAll(/(?:type|parts\[1\]) === '([\w-]+)'/g))assert.ok(families.has(family),'missing family '+family);
  assert.equal(new Set(operations.map(op=>op.name)).size,operations.length);
  for(const op of operations)assert.equal(match(op.method,op.path.replace(/:\w+/g,'example')).name,op.name);
  for(const file of ['index.html', ...fs.readdirSync(path.join(root, 'panel')).map(file => 'panel/' + file), 'feishu-ui.js','wecom-ui.js','heartflow-ui.js','health-ui.js','schedules-ui.js']){
    const ui=fs.readFileSync(path.join(root,file),'utf8');
    for(const [,method,raw] of ui.matchAll(/\bapi\(\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*['"]([\w/.-]+)(?:\?[^'"]*)?['"]\s*[,)]/g)){
      assert.ok(match(method,raw) || raw==='capabilities',method+' '+raw+' in '+file);
    }
  }
});

async function freePort() {
  const listener=net.createServer().listen(0,'127.0.0.1');await once(listener,'listening');
  const number=listener.address().port;await new Promise(resolve=>listener.close(resolve));return number;
}
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
test('installed client pairs, submits once, resumes a journal and loses access after revocation', {timeout:60000}, async t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'my-agents-remote-'))), script=path.resolve(__dirname,'../server.js');
  const home=path.join(dir,'panel'), repo=path.join(dir,'project'), client=path.join(dir,'client');
  fs.mkdirSync(home);fs.mkdirSync(repo);
  const fake=path.join(dir,'fake-claude');
  fs.writeFileSync(fake,"#!/usr/bin/env node\nif(process.argv.includes('--version')){console.log('test-cli');process.exit()}\nrequire('node:readline').createInterface({input:process.stdin}).on('line',()=>console.log(JSON.stringify({type:'result',subtype:'success',num_turns:1,result:'fixture reply'})));\n",{mode:0o755});
  const port=await freePort(); let proxyPort=await freePort();while(proxyPort===port)proxyPort=await freePort();
  const base='http://127.0.0.1:'+port;
  const env={...process.env,HOME:dir,MY_AGENTS_HOME:home,CLAUDE_CLI:fake,CLAUDE_DIR:path.join(dir,'claude'),CLAUDE_CONFIG_DIR:path.join(dir,'claude'),CODEX_HOME:path.join(dir,'codex'),AGENTS_HOME:path.join(dir,'agents'),MY_AGENTS_NO_PROXY_SETUP:'1',MY_AGENTS_BIND:'127.0.0.1',PORT:String(port),PROXY_PORT:String(proxyPort),MY_AGENTS_CLIENT_DIR:client,MY_AGENTS_PANEL_URL:base,MY_AGENTS_TOKEN:''};
  const child=spawn(process.execPath,[script],{env,stdio:'ignore'});
  t.after(async()=>{if(child.exitCode===null && !child.signalCode){const exited=once(child,'exit');child.kill();const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await exited;clearTimeout(timer);}fs.rmSync(dir,{recursive:true,force:true});});
  const call=async(method,route,data,token)=>{
    const r=await fetch(base+'/api/'+route,{method,headers:{'content-type':'application/json',...(token&&{authorization:'Bearer '+token})},body:data&&JSON.stringify(data)});
    return {status:r.status,data:await r.json()};
  };
  let ready=false;for(let i=0;i<120&&!ready;i++){try{ready=(await call('GET','health')).data.ready;}catch{}if(!ready)await sleep(100);}
  assert.ok(ready,'isolated panel started');
  const cli=async(...args)=>JSON.parse((await exec(process.execPath,[script,'remote',...args],{env,timeout:15000})).stdout);
  assert.equal((await cli('whoami')).role,'owner');
  await t.test('panel preferences validate per-model Claude windows before saving', async () => {
    const op = await cli('describe','panel.configure');
    assert.equal(op.access,'manage');
    assert.match(op.input,/claudeContextWindows/);
    const windows = { 'custom-model': 300000 };
    assert.equal((await cli('panel','configure','--data',JSON.stringify({claudeContextWindows:windows}))).ok,true);
    for (const invalid of [null, [], {'*':300000}, {opus:300000}, {'custom[1m]':300000}, {'custom-model':'300000'}, {m:1}, {m:1e9}, {m:200000.5}]) {
      assert.equal((await call('PUT','panel-config',{claudeContextWindows:invalid})).status,400);
    }
    assert.deepEqual((await cli('panel','settings')).claudeContextWindows,windows);
    assert.equal((await call('PUT','panel-config',{claudeContextWindows:{}})).status,200);
  });
  await t.test('proxy preferences expose effort independently of model discovery', async () => {
    const op = await cli('describe','proxy.account-model');
    assert.equal(op.access,'manage');
    assert.deepEqual(op.inputSchema.properties.effort.enum, ['', 'low', 'medium', 'high', 'xhigh']);
    const saved = await cli('proxy','default','--engine','codex','--effort','xhigh');
    assert.equal(saved.efforts.codex,'xhigh');
    assert.equal((await call('PUT','proxy/default-models',{engine:'codex',model:''})).status,200);
    assert.equal((await call('PUT','proxy/default-models',{engine:'codex',effort:'bogus'})).status,400);
    assert.equal((await cli('proxy','defaults')).efforts.codex,'xhigh');
    assert.equal((await call('PUT','proxy/default-models',{engine:'codex',effort:''})).data.efforts.codex,'');
  });
  const workspaces=await call('PUT','workspaces',{projects:[{id:'demo',name:'Demo',paths:{local:repo}}]});
  assert.equal(workspaces.status,200);
  const issued=await cli('access','pair','--role','project','--workspace-id','demo','--name','fixture');
  const connect=spawn(process.execPath,[script,'remote','connect',base,'--code-stdin'],{env,stdio:['pipe','pipe','pipe']});
  const exited=once(connect,'exit');connect.stdin.end(issued.code);assert.equal((await exited)[0],0);
  const {token}=JSON.parse(fs.readFileSync(path.join(client,'remote.json')));
  assert.equal((await cli('whoami')).workspaceId,'demo');
  assert.equal((await call('POST','agent-access/redeem',{code:issued.code})).status,401);
  assert.equal((await call('GET','nodes',null,token)).status,403);
  assert.equal((await call('GET','sessions',null,token)).status,403);
  assert.equal((await call('POST','agent-jobs',{cwd:os.tmpdir(),prompt:'test',messageId:'outside-0001'},token)).status,403);
  assert.deepEqual((await call('GET','sessions')).data.items, [], 'warm the empty directory cache');
  const args=['jobs','submit','--prompt','hello','--engine','claude','--message-id','same-request-0001','--worktree','true'];
  const [first,again]=await Promise.all([cli(...args),cli(...args)]);
  assert.equal(first.jobId,again.jobId);
  const final=await cli('wait',first.jobId,'--timeout','12');
  assert.equal(final.state,'completed');assert.ok(final.sessionPath);
  assert.ok((await call('GET','sessions')).data.items.some(item => item.key === final.sessionId),
    'a short first turn must not restore the empty directory snapshot after completion');
  const answer=await cli('jobs','result',first.jobId);assert.equal(answer.text,'fixture reply');assert.equal(answer.finished,true);
  const page=await cli('jobs','events',first.jobId,'--limit','1');
  const rest=await cli('jobs','events',first.jobId,'--after',String(page.next));
  assert.ok(rest.items.every(row=>row.seq>page.next));
  assert.ok(rest.items.some(row=>row.event==='text'&&row.data.text==='fixture reply'));
  assert.equal((await call('GET','tasks')).data.items.length,1);
  assert.equal((await call('POST','agent-jobs',{prompt:'different',messageId:'same-request-0001'},token)).status,409);

  await t.test('agents can opt into an isolated worktree per job, with local changes visible by default', async () => {
    const submit = await cli('describe','jobs.submit');
    assert.equal(submit.inputSchema.properties.worktree.default, false);
    const git = async (...args) => (await exec('git', ['-C', repo, ...args], { env })).stdout;
    await git('init','-q');
    fs.writeFileSync(path.join(repo,'file.txt'),'committed');
    await git('add','--','file.txt');
    await git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','initial');
    fs.writeFileSync(path.join(repo,'file.txt'),'local edit');
    for (const mode of ['false','true','omitted']) {
      const before = await git('worktree','list','--porcelain');
      const flags = mode === 'omitted' ? [] : ['--worktree',mode];
      const job = await cli('jobs','submit','--workspace-id','demo','--machine-id','local','--engine','claude',
        '--prompt','Explain this project','--message-id','consult-'+mode,...flags);
      const done = await cli('wait',job.jobId,'--timeout','12');
      assert.equal(done.state,'completed',done.error);
      const {data} = await call('GET','sessions/'+done.sessionId+'/messages');
      assert.equal(fs.readFileSync(path.join(data.project,'file.txt'),'utf8'), mode === 'true' ? 'committed' : 'local edit');
      const worktrees = await git('worktree','list','--porcelain');
      if (mode === 'true') {
        assert.equal(data.worktree.repository,repo);
        assert.equal(data.project,data.worktree.cwd);
        assert.ok(worktrees.includes('branch refs/heads/'+data.worktree.branch+'\n'));
        assert.equal(worktrees.match(/^worktree /gm).length,2);
      } else {
        assert.equal(data.worktree,null);
        assert.equal(data.project,repo);
        assert.equal(worktrees,before,'an explicit or implicit original-directory job must not create a worktree');
      }
    }
  });

  await t.test('ACP stdio uses project credentials, and only the owner can fork native history', async () => {
    const { createHttpAcpBackend } = require('../core/acp-server');
    const project = createHttpAcpBackend({base,token}), owner = createHttpAcpBackend({base});
    const proc=spawn(process.execPath,[script,'acp','--url',base],{env:{...env,MY_AGENTS_TOKEN:token}});
    let output='',errors='';
    proc.stdout.on('data',part=>output+=part);
    proc.stderr.on('data',part=>errors+=part);
    const closed=once(proc,'close');
    const timer=setTimeout(()=>proc.kill(),15000);
    const messageId='acp-paired-0001';
    proc.stdin.end(JSON.stringify({id:1,jsonrpc:'2.0',method:'session/prompt',params:{prompt:'check',engine:'claude',messageId}})+'\n');
    const [code]=await closed;
    clearTimeout(timer);
    assert.equal(code,0,errors);
    const frames=output.trim().split('\n').map(line=>JSON.parse(line));
    const reply=frames.find(f=>f.id===1);
    assert.ok(reply?.result,JSON.stringify(reply));
    const {sessionId,jobId}=reply.result;
    assert.equal(reply.result.response,'fixture reply');
    assert.equal(reply.result.finished,true);
    assert.equal(reply.result.status,'SUCCESS');
    assert.equal(reply.result.turnStatus,'SUCCESS');
    assert.ok(frames.some(f=>f.method==='session/update'));
    assert.equal((await project.getSession(sessionId)).id,sessionId);
    assert.equal((await call('GET','agent-jobs/'+jobId,null,token)).data.messageId,messageId);
    const dirName=path.join(env.CLAUDE_DIR,'projects',repo.replace(/[^a-zA-Z0-9]/g,'-'));
    fs.mkdirSync(dirName,{recursive:true});
    const rows=['user','assistant','user','assistant'].map((type,i)=>({
      type,sessionId,uuid:require('node:crypto').randomUUID(),cwd:repo,timestamp:new Date(1700000000000+i*1000).toISOString(),
      message:{role:type,content:[{type:'text',text:'fixture '+i}],...(type==='assistant'&&{stop_reason:'end_turn'})},
    }));
    fs.writeFileSync(path.join(dirName,sessionId+'.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
    const params={forkAt:{index:1,timestamp:rows[1].timestamp},title:'Native fork'};
    await assert.rejects(project.forkSession(sessionId,params),{status:403});
    await assert.rejects(owner.forkSession(sessionId,{forkAt:{index:0}}),{status:409});
    const fork=await owner.forkSession(sessionId,params);
    assert.equal(fork.started,false);
    assert.equal((await owner.getSession(fork.sessionId)).id,fork.sessionId);
    const page=await call('GET','sessions/'+fork.sessionId+'/messages');
    assert.deepEqual(page.data.messages.map(m=>m.text),['fixture 0','fixture 1']);
    // A completed CLI is intentionally retained for a short idle window.
    // It cannot block a fork at the last settled reply.
    const latest=await owner.forkSession(sessionId,{forkAt:{index:3,timestamp:rows[3].timestamp}});
    assert.equal(latest.started,false);
    const fresh=await call('GET','sessions/'+latest.sessionId+'/messages?source=transcript&view=chat');
    assert.deepEqual(fresh.data.messages.map(m=>m.text),['fixture 0','fixture 1','fixture 2','fixture 3']);
  });

  assert.equal((await call('DELETE','agent-access/'+issued.id)).status,200);
  assert.equal((await call('GET','capabilities',null,token)).status,401);
  const installed=await exec(process.execPath,[script,'skill','install','--dir',path.join(dir,'skills')],{env});
  assert.ok(fs.existsSync(path.join(JSON.parse(installed.stdout).installed[0],'SKILL.md')));
});

test('remote catalog defaults to compact group summary, sessions.find includes updatedAt, and jobs.submit rejects wrong session/engine', {timeout:60000}, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-remote-opt-'))), script = path.resolve(__dirname, '../server.js');
  const home = path.join(dir, 'panel'), repo = path.join(dir, 'project'), sub = path.join(repo, 'packages', 'sub'), sibling = path.join(dir, 'project-other');
  fs.mkdirSync(home); fs.mkdirSync(sub, { recursive: true }); fs.mkdirSync(sibling);
  const fake = path.join(dir, 'fake-claude');
  fs.writeFileSync(fake, "#!/usr/bin/env node\nif(process.argv.includes('--version')){console.log('test-cli');process.exit()}\nrequire('node:readline').createInterface({input:process.stdin}).on('line',()=>console.log(JSON.stringify({type:'result',subtype:'success',num_turns:1,result:'final summary reply'})));\n", { mode: 0o755 });
  const port = await freePort(); let proxyPort = await freePort(); while (proxyPort === port) proxyPort = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const env = { ...process.env, HOME: dir, MY_AGENTS_HOME: home, CLAUDE_CLI: fake, CLAUDE_DIR: path.join(dir, 'claude'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'), AGENTS_HOME: path.join(dir, 'agents'), MY_AGENTS_NO_PROXY_SETUP: '1', MY_AGENTS_BIND: '127.0.0.1', PORT: String(port), PROXY_PORT: String(proxyPort), MY_AGENTS_CLIENT_DIR: path.join(dir, 'client'), MY_AGENTS_PANEL_URL: base, MY_AGENTS_TOKEN: '' };
  const child = spawn(process.execPath, [script], { env, stdio: 'ignore' });
  t.after(async () => { if (child.exitCode === null && !child.signalCode) { const exited = once(child, 'exit'); child.kill(); const timer = setTimeout(() => child.kill('SIGKILL'), 3000); await exited; clearTimeout(timer); } fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, route, data, token) => {
    const r = await fetch(base + '/api/' + route, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }, body: data && JSON.stringify(data) });
    return { status: r.status, data: await r.json() };
  };
  let ready = false; for (let i = 0; i < 120 && !ready; i++) { try { ready = (await call('GET', 'health')).data.ready; } catch {} if (!ready) await sleep(100); }
  assert.ok(ready);
  const cli = async (...args) => JSON.parse((await exec(process.execPath, [script, 'remote', ...args], { env, timeout: 15000 })).stdout);

  // Default catalog is compact grouped summary; --all returns full list.
  const summary = await cli('catalog');
  assert.ok(summary.total > 50 && Array.isArray(summary.groups));
  assert.ok(JSON.stringify(summary).length < 6000);
  const sessionsGroup = await cli('catalog', 'sessions');
  assert.ok(Array.isArray(sessionsGroup) && sessionsGroup.every(op => op.name.startsWith('sessions.')));
  const allOps = await cli('catalog', '--all');
  assert.equal(allOps.length, summary.total);
  const saveWorkspace = allOps.find(op => op.name === 'workspaces.save');
  assert.equal(saveWorkspace.access,'manage');
  assert.match(saveWorkspace.input,/removeProject/);

  // Non-existent sessionId is rejected with 404 instead of silently creating a new session.
  assert.equal((await call('POST', 'agent-jobs', { sessionId: '11111111-1111-4111-8111-111111111111', prompt: 'hi', messageId: 'miss-0001' })).status, 404);

  // Project grant allows subdirectory cwd but rejects sibling prefix (/project-other).
  assert.equal((await call('PUT', 'workspaces', { projects: [{ id: 'demo', name: 'Demo', paths: { local: repo } }] })).status, 200);
  const issued = await cli('access', 'pair', '--role', 'project', '--workspace-id', 'demo', '--name', 'subcheck');
  const { token } = (await call('POST', 'agent-access/redeem', { code: issued.code })).data;
  assert.equal((await call('POST', 'agent-jobs', { cwd: sibling, prompt: 'escape', messageId: 'sib-00001' }, token)).status, 403);

  // Start a session in authorized project, then verify wrong engine is rejected with 409.
  const subRes = await call('POST', 'agent-jobs', { prompt: 'hello', engine: 'claude', messageId: 'ok-000001' }, token);
  assert.equal(subRes.status, 202);
  const done = await cli('wait', subRes.data.jobId, '--timeout', '12');
  assert.equal(done.state, 'completed');
  assert.equal(done.progress.phase, '已完成');
  assert.equal(done.progress.textPreview, 'final summary reply');
  assert.ok(done.progress.lastEventSeq >= 1);
  const receipt = await cli('chat','receipt','--machine-id','local','--message-id','ok-000001','--job-id',done.jobId,'--session-id',done.sessionId);
  assert.deepEqual(receipt,{delivery:'accepted',messageId:'ok-000001',jobId:done.jobId,sessionId:done.sessionId,machineId:'local'});
  const lookup = 'chat/receipt?messageId=ok-000001';
  assert.equal((await call('GET',lookup,null,token)).status,403);
  for (const limits of [{allowedEngines:['codex']},{allowedMachines:['another-worker']}]) {
    const issued = await call('POST','agent-access/pair',{name:'limited',role:'manage',...limits});
    const {data} = await call('POST','agent-access/redeem',{code:issued.data.code});
    assert.equal((await call('GET',lookup,null,data.token)).status,403);
    assert.equal((await call('GET','chat/'+done.sessionId+'/events?jobId='+done.jobId,null,data.token)).status,403);
  }
  // Persist a native transcript file for fake-claude so standalone session ownership resolves deterministically.
  const projDir = path.join(dir, 'claude', 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, done.sessionId + '.jsonl'), JSON.stringify({ type: 'user', cwd: repo, timestamp: new Date().toISOString(), message: { content: 'hello' } }) + '\n');
  assert.equal((await call('POST', 'agent-jobs', { sessionId: done.sessionId, engine: 'codex', prompt: 'wrong engine', messageId: 'eng-00001' }, token)).status, 409);

  const pair = (role, workspaceId) => call('POST', 'agent-access/pair', { name: 'Project helper', role, workspaceId });
  assert.ok((await pair('project')).status >= 400);
  assert.equal((await pair('projects', 'demo')).status, 400);
  const all = await pair('projects');
  assert.equal(all.status, 201);
  const credentials = await call('POST', 'agent-access/redeem', { code: all.data.code });
  const allToken = credentials.data.token;
  assert.equal(credentials.data.grant.role, 'projects');
  const configured = [{ id: 'demo', name: 'Demo', paths: { local: repo } }, { id: 'other', name: 'Other', paths: { local: sibling } }];
  const configure = projects => call('PUT', 'workspaces', { projects });
  assert.equal((await configure(configured)).status, 200);
  const caps = (await call('GET', 'capabilities', null, allToken)).data;
  assert.deepEqual(caps.projects, configured.map(({ id, name }) => ({ id, name })));
  assert.deepEqual(caps.operations.map(op => op.name), operations.filter(op => op.access === 'project').map(op => op.name));
  assert.equal((await call('GET', 'nodes', null, allToken)).status, 403);
  const submit = (data, auth = allToken) => call('POST', 'agent-jobs', { engine: 'claude', prompt: 'continue', ...data }, auth);
  assert.equal((await submit({ messageId: 'no-target' })).status, 400);
  assert.equal((await submit({ messageId: 'unknown-project', workspaceId: 'missing' })).status, 403);
  assert.equal((await submit({ messageId: 'invalid-directory', workspaceId: 'demo', cwd: sibling })).status, 403);
  const resumed = await submit({ messageId: 'resume-demo', sessionId: done.sessionId });
  assert.equal(resumed.status, 202);
  assert.equal((await cli('wait', resumed.data.jobId, '--timeout', '12')).state, 'completed');
  const newJob = { messageId: 'run-in-other', workspaceId: 'other' };
  const other = await submit(newJob);
  assert.equal(other.status, 202);
  assert.equal((await cli('wait', other.data.jobId, '--timeout', '12')).state, 'completed');
  const resultPath = 'agent-jobs/' + other.data.jobId + '/result';
  assert.equal((await call('GET', resultPath, null, allToken)).data.text, 'final summary reply');
  assert.equal((await call('GET', resultPath, null, token)).status, 404);
  assert.equal((await submit(newJob)).data.jobId, other.data.jobId);
  const removal = { removeProject: configured[1] };
  assert.equal((await call('PUT','workspaces',removal,allToken)).status,403);
  assert.equal((await call('PUT','workspaces',removal,token)).status,403);
  const removed = await cli('workspaces','save','--data',JSON.stringify(removal));
  assert.deepEqual(removed.config.projects,[configured[0]]);
  assert.equal((await call('GET',resultPath,null,allToken)).status,404);
  assert.equal((await submit(newJob)).status,403);
  assert.ok(fs.statSync(sibling).isDirectory());
  assert.equal((await configure([])).status, 200);
  assert.deepEqual((await call('GET', 'agent-sessions', null, allToken)).data.items, []);
  assert.equal((await call('GET', 'sessions/' + done.sessionId + '/messages', null, allToken)).status, 403);
  assert.equal((await call('GET', resultPath, null, allToken)).status, 404);
  assert.equal((await submit(newJob)).status, 403);
  assert.equal((await submit({ messageId: 'no-projects' })).status, 403);

  // Access store live-reloads external file updates (e.g. cluster snapshot replication).
  const accessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-access-sync-'));
  t.after(() => fs.rmSync(accessDir, { recursive: true, force: true }));
  const a = createAgentAccess(accessDir), b = createAgentAccess(accessDir);
  const p2 = a.issue({ name: 'replicated', role: 'read' });
  const r2 = a.redeem(p2.code);
  assert.equal(b.authenticate(r2.token).id, p2.id);
});
