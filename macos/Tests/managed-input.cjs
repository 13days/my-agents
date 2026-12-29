// Optional, local integration test. The manager, CLI and native history are
// real. An isolated loopback model delays the first reply until the next input.
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const http=require('node:http'), {once}=require('node:events');
const {engines,model,reply}=require('../../scripts/check-engines');
const {createLocalHost}=require('../../hosts/local');
const {RELAY_TOKEN_ENV}=require('../../engines/codex/proxy');
const {createSessionManager}=require('../../core/session-manager');
const {createRegistry}=require('../../core/registry');
const {spawn}=require('node:child_process');
async function live(mode){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'chat-integration-')));
 const name=mode==='insert'?'claude':'codex';
 let first,manager,history,modelSeen,inputs=0,starts=0,delivered=0,historyCount=0;
 const modelReady=new Promise(r=>{modelSeen=r});
 const trace=[];
 const httpServer=http.createServer(async (req,res)=>{
  const ok=data=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
  const p=new URL(req.url,'http://localhost').pathname;
  let raw='';for await(const chunk of req)raw+=chunk;
  try{
    if(p==='/api/wait-model'){await modelReady;return ok({})}
    if(p==='/api/release-model'){
      if(first&&!first.destroyed && (mode==='insert'||mode==='queue')) reply(first,name==='codex','answer-primary');
      return ok({});
    }
    if(p==='/api/chat'){
      const body=JSON.parse(raw); starts++;
      assert.equal(starts,1);
      assert.equal(body.engine,name);
      assert.equal(body.prompt,'test-primary');
      const {run}=await manager.start({engine:name,prompt:'test-primary',messageId:body.messageId,cwd:dir,model:name==='claude'?model:'gpt-5'});
      run.job.listen((event,data)=>{ if(['turn','input','done','error','text','idle'].includes(event))
        trace.push(event+(data.interrupted?'-interrupted':'')+(data.continued?'-continued':'')) });
      run.job.subscribe(res);return;
    }
    if(p.startsWith('/api/chat/')){
      const id=p.split('/')[3],body=JSON.parse(raw||'{}');
      if(p.endsWith('/input')){
        inputs++;
        assert.equal(body.prompt,'test-followup');
        assert.equal(body.mode, mode==='promote'?'queue':mode);
        return ok({ok:true,...await manager.continueInput(id,body)});
      }
      if(p.endsWith('/steer-queued'))return ok(await manager.steerQueued(id,body));
    }
    if(p.startsWith('/api/sessions/') && p.endsWith('/messages')){
     const id=p.split('/')[3];const data=await history.read('messages',{id,page:{limit:6,chatView:'chat'}},{cache:false});
     historyCount = data?.messages?.length || 0;
     return ok(data||{id,historyBefore:0,messages:[]});
   }
   if(p.startsWith('/api/'))return ok({});
    if(!/\/(messages|responses)$/.test(p)|| !raw.includes('test-'))return res.writeHead(404).end();
    if(!first){ first=res;modelSeen();return; }
    if(!raw.includes('test-followup'))return res.writeHead(400).end();
    delivered++;return reply(res,name==='codex','answer-followup');
  } catch(e) {console.log('handler failure',p.split('/').pop(),e.status||e.name);return res.writeHead(409).end('{"delivery":"not_sent","error":"failed"}');}
 });
 try{
   await once(httpServer.listen(0,'127.0.0.1'),'listening');
   const port=httpServer.address().port, base='http://127.0.0.1:'+port;
   const env={HOME:dir,TMPDIR:dir,PATH:process.env.PATH,CODEX_HOME:path.join(dir,'codex'),CLAUDE_CONFIG_DIR:path.join(dir,'claude'),CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_TELEMETRY:'1',DISABLE_AUTOUPDATER:'1',NO_PROXY:'localhost,127.0.0.1'};
   fs.mkdirSync(env.CODEX_HOME);
   env[name==='claude'?'CLAUDE_CLI':'CODEX_CLI']=engines[name](process.env,dir).detect().path;
   history=require('../../history-worker').createHistoryWorker(require.resolve('../../server.js'),{env:{...env,MY_AGENTS_HOME:dir,CLAUDE_DIR:env.CLAUDE_CONFIG_DIR,MY_AGENTS_NO_PROXY_SETUP:'1'}});
   const engine=engines[name](env,dir);
   const routeEnv=name==='claude'?{ANTHROPIC_BASE_URL:base,ANTHROPIC_AUTH_TOKEN:'fixture',NO_PROXY:env.NO_PROXY}:
        {MY_AGENTS_CODEX_BASE:base,[RELAY_TOKEN_ENV]:'fixture',NO_PROXY:env.NO_PROXY};
   const registry=createRegistry({defaultEngine:name});
   registry.addNode({id:'local',host:createLocalHost()});
   registry.register({...engine,open:options=>engine.open({...options,routeEnv})});
   manager=createSessionManager({registry,history:{ownerOf:()=>null,messages:()=>({messages:[]}),touch(){}}});
   const exe=path.resolve(__dirname,'..','.build','live-input-checks');
   const proc=spawn(exe,[String(port),dir,mode],{env,cwd:dir,stdio:['ignore','inherit','ignore'],timeout:48000});
   const [code]=await once(proc,'exit');
   assert.equal(code,0);
   assert.equal(starts,1);
   assert.equal(inputs,1);
   assert.equal(delivered,1);
   assert.ok(historyCount>=3);
   assert.equal(trace.includes('done-interrupted'),mode==='promote'||mode==='steer');
   console.log(name,mode,'one initial call and one additional input, history and live events OK');
 } finally {
   manager?.shutdown();await history?.close();httpServer.close();httpServer.closeAllConnections();
   await new Promise(r=>setTimeout(r,350));fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
 }
}
(async()=>{
  for(const mode of ['insert','queue','steer','promote']) {
    try { await live(mode); }
    catch(error) {
      console.error(mode,'failed',error.code || error.name);
      process.exitCode=1;
    }
  }
})();
