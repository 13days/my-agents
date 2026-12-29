// Exercise the actual worker with generated history only. Run the same file
// against a second checkout by passing its path. Use --http to start a temporary local panel. No model is used.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv.slice(2).find(a=>a!=='--http') || path.join(__dirname,'..'));
const home = fs.mkdtempSync(path.join(os.tmpdir(),'session-open-'));
const project = path.join(home,'projects','sample');
const codex = path.join(home,'codex');
const rollouts = path.join(codex,'sessions','2026','01','02');
const worker = require(path.join(root,'history-worker')).createHistoryWorker(path.join(root,'server.js'), {
  env:{PATH:process.env.PATH,HOME:home,MY_AGENTS_HOME:home,CLAUDE_DIR:home,CODEX_HOME:codex,MY_AGENTS_NO_PROXY_SETUP:'1'}
});
const id = i => '11111111-1111-4111-8111-'+String(i).padStart(12,'0');
const file = i => path.join(project,id(i)+'.jsonl');
const line = obj => JSON.stringify(obj)+'\n';
const user = i => line({type:'user',cwd:'/sample',message:{content:'question '+i}});
const answer = i => line({type:'assistant',message:{id:'r'+i,content:[{type:'text',text:'answer '+i}]}});
function fixtures() {
  fs.mkdirSync(project,{recursive:true}); fs.mkdirSync(rollouts,{recursive:true});
  const payload = 'x'.repeat(65536);
  const hidden = line({type:'api-request-blob',data:payload});
  for(let i=0;i<240;i++){
    let chunk='';
    const turns=i<4?240:1;
    for(let j=0;j<turns;j++) {
      const call = {type:'tool_use',name:'Read',id:'t'+j,input:{}};
      const result = {type:'tool_result',tool_use_id:call.id,content:payload.slice(0,8000)};
      chunk+=user(j)+hidden+line({type:'assistant',message:{content:[call]}})+line({type:'user',message:{content:[result]}})+answer(j);
    }
    fs.writeFileSync(file(i),chunk);
  }
  fs.writeFileSync(path.join(home,'history.jsonl'),Array.from({length:20000},(_,i)=>
    line({sessionId:id(i%240),project:'/sample',timestamp:1000000000000+i,display:'question '+i})).join(''));
  for(let i=240;i<290;i++) {
    let data=line({type:'session_meta',payload:{cwd:'/sample',id:id(i)}});
    for(let j=0;j<(i===240?24:1);j++){
      const content=[{type:'input_text',text:'request '+j}];
      if(i===240)content.push({type:'input_image',image_url:'data:image/png;base64,'+payload.repeat(8)});
      data+=line({type:'response_item',payload:{type:'message',role:'user',content}});
      data+=line({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'result'}]}});
    }
    fs.writeFileSync(path.join(rollouts,'rollout-sample-'+id(i)+'.jsonl'),data);
  }
}
async function measure(name,n,fn) {
  const samples=[];
  for(let i=0;i<n;i++){const t=performance.now(); await fn(i); samples.push(performance.now()-t);}
  samples.sort((a,b)=>a-b);
  console.log(name,n,'median_ms',samples[Math.floor(n/2)].toFixed(2),'p95_ms',samples[Math.ceil(n*0.95)-1].toFixed(2));
}
const call=(type,input)=>worker.read(type,input,{cache:false});
const page=(i,extra={})=>call('messages',{id:id(i),page:{limit:6,chatView:'chat',...extra}});

async function httpRun() {
  const {spawn}=require('node:child_process'), {once}=require('node:events'), net=require('node:net');
  const listen = [net.createServer(), net.createServer()];
  const host='127.0.0.1';
  const [port,proxyPort] = await Promise.all(listen.map(async server=>{
    await once(server.listen(0,host),'listening');
    return String(server.address().port);
  })).finally(()=>listen.forEach(server=>server.close()));
  const offline=path.join(home,'offline.cjs');
  fs.writeFileSync(offline, [
    "const get=globalThis.fetch;",
    "globalThis.fetch=async (u,...args)=>{",
    "if(!['127.0.0.1','localhost'].includes(new URL(u.url || u).hostname)) throw Error('Offline test');",
    "return get(u,...args)};"
  ].join('\n'));
  const env={ HOME:home,TMPDIR:home,MY_AGENTS_HOME:path.join(home,'data'),PATH:'/usr/bin:/bin',
    CLAUDE_DIR:home,CLAUDE_CONFIG_DIR:home,CODEX_HOME:codex,MY_AGENTS_NO_PROXY_SETUP:'1',
    CLAUDE_CLI:'/usr/bin/false',CODEX_CLI:'/usr/bin/false',DSH_CLI:'/usr/bin/false',AGY_CLI:'/usr/bin/false',
    PORT:port,PROXY_PORT:proxyPort,MY_AGENTS_BIND:host,MY_AGENTS_BACKGROUND_SERVICE:'0',
    NODE_OPTIONS:'--require='+JSON.stringify(offline),GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_NOSYSTEM:'1',npm_config_offline:'true' };
  const launch=performance.now();
  const child=spawn(process.execPath,[path.join(root,'server.js')],{env,cwd:home,stdio:['ignore','pipe','pipe']});
  child.stderr.resume();
  const get=async route=>{
    const r=await fetch('http://'+host+':'+port+'/api/'+route,{signal:AbortSignal.timeout(25000)});
    assert.equal(r.status,200);
    return r.json();
  };
  try {
    await new Promise((resolve,reject)=>{
      let output='';
      const timer=setTimeout(()=>reject(Error('Panel did not start')),15000);
      child.on('exit',()=>{ clearTimeout(timer); reject(Error('Panel exited')); });
      child.stdout.on('data',data=>{
        output=(output+data).slice(-4096);
        if (output.includes('已启动')) {clearTimeout(timer);resolve();}
      });
    });
    const directory=()=>get('sessions?cachedPeers=1');
    const read=(i,extra='')=>get('sessions/'+id(i)+'/messages?source=transcript&view=chat&limit=6'+extra);
    assert.equal((await directory()).items.length,290);
    console.log('http-launch-directory_ms',(performance.now()-launch).toFixed(2));
    await measure('http-first-open',4,async i=>assert.equal((await read(i)).messages.length,6));
    await measure('http-rotating-four',20,async i=>assert.equal((await read(i%4)).messages.length,6));
    await measure('http-append',14,async i=>{
      fs.appendFileSync(file(0),user(i)+answer(i));
      assert.equal((await read(0)).messages.at(-1).text,'answer '+i);
    });
    const rev=encodeURIComponent((await read(0)).revision);
    await measure('http-unchanged',16,async()=>assert.ok((await read(0,'&since='+rev)).unchanged));
    await measure('http-directory',12,async()=>assert.equal((await directory()).items.length,290));
    await measure('http-codex-inputs',10,async()=>{
      const s=await get('sessions/'+id(240)+'/messages?view=inputs&limit=160');
      assert.equal(s.inputs.length,24);
    });
  } finally {
    if(child.exitCode===null && !child.signalCode) {
      const ended=once(child,'exit');
      child.kill('SIGTERM');
      await ended;
    }
  }
}


async function run(){
  fixtures();
  if (process.argv.includes("--http")) return httpRun();
  await call('sessionList',{running:[],proxyRuns:[]}).then(rows=>assert.equal(rows.length,290));
  await measure('directory',10,async()=>assert.equal((await call('sessionList',{running:[],proxyRuns:[]})).length,290));
  await measure('first-open',4,async i=>assert.equal((await page(i)).messageCount,480));
  await measure('rotating-four',12,async i=>assert.equal((await page(i%4)).messages.length,6));
  await page(0);
  await measure('append',12,async i=>{
    fs.appendFileSync(file(0),user(i)+answer(i));
    assert.equal((await page(0)).messages.at(-1).text,'answer '+i);
  });
  await measure('same-tail',24,async()=>assert.equal((await page(0)).messages.length,6));
  const c=await page(240);
  assert.equal(c.messageCount,48);
  assert.ok(c.messages[0].images?.[0]?.deferred);
  await measure('codex-images',12,async()=>assert.equal((await page(240)).messages.length,6));
  await measure('codex-inputs',10,async()=>assert.equal((await page(240,{chatView:undefined,inputsOnly:true,limit:160})).messages.length,48));
  await measure('unchanged',20,async()=>assert.ok((await page(240,{since:c.revision})).unchanged));
}
run().finally(async()=>{await worker.close();fs.rmSync(home,{recursive:true,force:true});}).catch(error=>{console.error(error);process.exitCode=1});
