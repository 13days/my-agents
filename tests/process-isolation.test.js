const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const http = require('node:http');
const { setTimeout:sleep } = require('node:timers/promises');
const { allowed, match } = require('../remote/catalog');

async function port() {
  const server = http.createServer().listen(0, '127.0.0.1'); await once(server, 'listening');
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve)); return value;
}
async function wait(read) {
  for (let i=0; i<200; i++) { const value = await read(); if (value) return value; await sleep(30); }
  throw Error('等待真实进程超时');
}
function stream(res) {
  const reader = res.body.getReader(); let text = '';
  return { cancel:() => reader.cancel(), async until(value) {
    while (!text.includes(value)) {
      const { value:chunk, done } = await reader.read(); assert.ok(!done, text);
      text += Buffer.from(chunk);
    }
    return text;
  } };
}

test('owner-only component restart is generation fenced and never represents execution shutdown', () => {
  const op = match('POST','health/restart');
  assert.equal(op.idempotent, false);
  assert.equal(allowed(op,'owner'), true);
  for (const role of ['manage','project','projects','read']) assert.equal(allowed(op,role), false);
  assert.ok(!op.inputSchema.properties.component.enum.includes('execution'));
});

test('Web replacement and crash preserve live CLI, approval, queued input, replay and an in-flight upstream', {timeout:30000}, async t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ma-p-')));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  let requests = 0, pending;
  const upstream = http.createServer((req,res) => {
    if (req.method === 'GET' && req.url.startsWith('/v1/models')) return res.writeHead(200, { 'Content-Type':'application/json' }).end('{"data":[]}');
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/messages');
    requests++; req.resume(); pending = res;
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.write('data: {"type":"message_start"}\n\n');
  }).listen(0,'127.0.0.1');
  await once(upstream,'listening');
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const data = path.join(home,'panel'), fake = path.join(home,'cli.cjs');
  fs.mkdirSync(data);
  const write = (name, obj) => fs.writeFileSync(path.join(data,name),JSON.stringify(obj));
  write('policy-hooks.json',{ hooks:[{event:'PreToolUse',command:process.execPath,args:['-e',`console.log(JSON.stringify({decision:'force_ask'}))`]}] });
  write('panel-proxy.json',{mode:'manual',selected:'a',localToken:'fixture',accounts:[{id:'a',name:'a',authType:'bearer',token:'upstream',modelMap:{},enabled:true,url:`http://127.0.0.1:${upstream.address().port}`}]});
  fs.writeFileSync(fake, `#!${process.execPath}
if(process.argv.includes('--version')) {console.log('fixture');process.exit();}
const out = x=>console.log(JSON.stringify(x));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const msg=JSON.parse(line);
  if (msg.type === 'control_request') return;
  const id=msg.uuid || msg.response.request_id;
  require('node:fs').appendFileSync(__dirname+'/inputs',process.pid+':'+id+'\\n');
  if(id.startsWith('test-first')) out({type:'control_request',request_id:'approval',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'pwd'}}});
  else out({type:'result',subtype:'success',num_turns:1,result:id});
});`,{mode:0o700});
  const env = { HOME:home, TMPDIR:home, PATH:process.env.PATH, MY_AGENTS_HOME:data, MY_AGENTS_NO_PROXY_SETUP:'1', MY_AGENTS_BIND:'127.0.0.1',
    PORT:await port(), PROXY_PORT:await port(), GIT_ALLOW_PROTOCOL:'file', CLAUDE_CLI:fake, CLAUDE_DIR:path.join(home,'claude'),
    CLAUDE_CONFIG_DIR:path.join(home,'claude'), CODEX_HOME:path.join(home,'codex'), CODEX_CLI:'/bin/false', DSH_CLI:'/bin/false', AGY_CLI:'/bin/false' };
  const launch = vars => spawn(process.execPath,[path.resolve(__dirname,'../server.js')],{env:vars,stdio:['ignore','ignore','pipe']});
  let child = launch(env); let errors = '';
  child.stderr.on('data', b => { errors += b; });
  const stop = async (signal='SIGTERM') => { if (child.exitCode === null && !child.signalCode) { const exited=once(child,'exit'); child.kill(signal); await exited; } };
  t.after(()=>stop());
  const base = 'http://127.0.0.1:' + env.PORT;
  const api = (route, data, headers={}) => fetch(base+'/api/'+route, { method:data?'POST':'GET', body:data && JSON.stringify(data), headers:{'Content-Type':'application/json',...headers} });
  const health = async () => (await (await api('health')).json()).components;
  await wait(() => { assert.equal(child.exitCode,null,errors); return health().catch(()=>null); });
  const initial = await health();
  assert.ok(initial.web.ready && initial.web.pid !== child.pid); assert.equal(initial.execution.pid,child.pid);
  assert.equal(initial.im.state,'idle'); assert.equal(initial.proxy.state,'idle');
  const restart = (component, generation, headers) => api('health/restart',{component,generation},headers);
  assert.equal((await restart('web',initial.web.generation,{Origin:'https://invalid.example'})).status,403);
  assert.equal((await restart('web',initial.web.generation,{authorization:'Bearer invalid'})).status,403);
  assert.equal((await restart('execution',1)).status,400);
  const sse = stream(await api('chat',{prompt:'first',messageId:'test-first',engine:'claude',cwd:home}));
  const text = await sse.until('event: permission\n');
  const {jobId,sessionId} = JSON.parse(text.match(/event: meta\ndata: (.*)/)[1]);
  const chat = `chat/${sessionId}/`;
  assert.equal((await api(chat+'input',{jobId,messageId:'test-queued',prompt:'queued',mode:'queue'})).status,202);
  const lines = () => fs.readFileSync(path.join(home,'inputs'),'utf8').trim().split('\n');
  const pid = lines()[0].split(':')[0];
  const streamResponse = await fetch(`http://127.0.0.1:${env.PROXY_PORT}/v1/messages`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer fixture'},body:JSON.stringify({model:'claude-sonnet',messages:[],stream:true})});
  if (!streamResponse.ok) assert.fail(await streamResponse.text());
  const model = streamResponse.text(); model.catch(()=>{});
  const proxy = (await health()).proxy;
  assert.ok(proxy.ready); assert.equal((await restart('proxy',proxy.generation)).status,409);
  const duplicate = launch({...env, PORT:await port(), PROXY_PORT:await port()});
  t.after(()=>{ if (duplicate.exitCode === null) duplicate.kill(); });
  assert.notEqual((await once(duplicate,'exit'))[0],0);
  const replacement = await restart('web',initial.web.generation);
  assert.equal(replacement.status,200,await replacement.text());
  const second = await health(); assert.notEqual(second.web.pid,initial.web.pid);
  assert.equal((await restart('web',initial.web.generation)).status,409);
  await sse.cancel();
  process.kill(second.web.pid,'SIGKILL');
  const third = await wait(async()=>{const s=await health();return s.web.ready && s.web.generation > second.web.generation && s;});
  assert.equal(third.execution.pid,child.pid); assert.equal(third.proxy.pid,proxy.pid);
  const page = await (await fetch(base)).text();
  assert.deepEqual(JSON.parse(page.match(/id="panelThemes">([^<]+)</)[1]),(await (await api('themes')).json()).themes);
  assert.equal((await fetch(base+'/server.js')).status,404);
  const resumed = stream(await api(chat+'events?after='+jobId+':1'));
  const replay = await resumed.until('event: replay_end');
  assert.match(replay,/approval/); assert.match(replay,/test-queued/); assert.ok(replay.includes(jobId));
  assert.doesNotMatch(replay,/id: [^\n]+:1\n/);
  assert.deepEqual(lines(),[pid+':test-first']);
  assert.equal((await api(chat+'permission',{jobId:'old-job',id:'approval',behavior:'allow'})).status,409);
  assert.equal((await api(chat+'permission',{jobId,id:'approval',behavior:'allow'})).status,200);
  await wait(()=>lines().length>=3);
  assert.deepEqual(lines(),[pid+':test-first',pid+':approval',pid+':test-queued']);
  pending.end('data: {"type":"message_stop"}\n\n');
  assert.match(await model,/message_start[\s\S]*message_stop/); assert.equal(requests,1);
  await wait(async()=>!(await health()).proxy.active);
  assert.equal((await restart('proxy',proxy.generation)).status,200);
  assert.equal((await api(chat+'stop',{jobId})).status,200); await resumed.cancel();
  const lost = stream(await api('chat',{prompt:'hold',messageId:'test-first-lost',engine:'claude',cwd:home}));
  const lostMeta = JSON.parse((await lost.until('event: permission\n')).match(/event: meta\ndata: (.*)/)[1]);
  await lost.cancel();
  const sent = lines();
  const old = await health(); await stop('SIGKILL');
  child = launch(env); child.stderr.on('data', b=>{ errors+=b; });
  await wait(()=>{assert.equal(child.exitCode,null,errors);return health().catch(()=>null);});
  const recovered = (await (await api('tasks?localOnly=1')).json()).items.find(r=>r.id===lostMeta.jobId);
  assert.equal(recovered.state,'unknown');
  assert.equal((await restart('web',old.web.generation)).status,409);
  assert.equal((await api('chat/'+lostMeta.sessionId+'/permission',{jobId:lostMeta.jobId,id:'approval',behavior:'allow'})).status,409);
  assert.deepEqual(lines(),sent);
  const final = await health(); await stop();
  for (const proc of [final.web,old.proxy,old.web]) assert.throws(()=>process.kill(proc.pid,0),{code:'ESRCH'});
  assert.deepEqual(fs.readdirSync(home).filter(f=>f.startsWith('ma-w-')),[]);
});
