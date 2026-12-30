'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

const sid = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const accounts = [{id:'example-a',name:'Demo One'}, {id:'example-b',name:'Demo Two'}];
const record = (id, response, which, extra = {}) => ({
  id, sessionId:sid, ts:new Date().toISOString(), purpose:'model_request', path:'/v1/messages',
  status:200, respMsgId:response, upstreamName:accounts[which].name, upstreamId:accounts[which].id,
  responseModel:'sample', streamOutcome:'success', ...extra,
});
function folder(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'reply-routing-')));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('only the matched outer Claude response identifies the reply proxy after rotation and restart', t => {
  const { createReplyProxies } = require('../core/reply-proxies');
  const dir = folder(t);
  const open = () => createReplyProxies(dir, {limit:8});
  let index = open();
  index.record(record(1,'response-first',0));
  index.record(record(2,'response-second',1));
  index.record(record(3,'response-first',1,{observation:{hop:1}}));
  index.record(record(4,'response-first',1,{sessionId:other}));
  for (const fields of [{status:500},{incomplete:true},{purpose:'title'},{engine:'codex'},
    {streamOutcome:'error'},{purpose:'compaction'},{streamOutcome:'unknown'},{routing:{auxiliary:true}}]) {
    index.record(record(5,'invalid',0,fields));
  }
  const file = path.join(dir,'panel-reply-proxies.index');
  const content = fs.readFileSync(file,'utf8');
  assert.doesNotMatch(content,/response-first|sample|Demo|example-a|11111111-/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077,0);
  index = open();
  const read = (session,id,labels=accounts) => index.lookup(session,id,labels);
  assert.equal(read(sid,'response-first'),'Demo One');
  assert.equal(read(sid,'response-second'),'Demo Two');
  assert.equal(read(other,'response-first'),'Demo Two');
  assert.equal(read(other,'response-second'),'');
  assert.equal(read(sid,'invalid'),'');
  assert.equal(read(sid,'response-first',[accounts[1]]),'');
  for(let i=0;i<22;i++) index.record(record(i+10,'later-'+i,1));
  index = open();
  assert.equal(read(sid,'response-first'),'');
  assert.equal(read(sid,'later-21'),'Demo Two');
  assert.ok(fs.statSync(file).size <= 8*100);
  index.clear();
  assert.equal(read(sid,'later-21'),'');
  index = open();
  assert.equal(read(sid,'later-21'),'');
});

async function port(){
  const s = net.createServer().listen(0,'127.0.0.1');
  await once(s,'listening');
  const p=s.address().port;
  await new Promise(r=>s.close(r));
  return String(p);
}

test('owner chat and detail use each Claude answer ID, never the current pin, a subagent or a read grant', {timeout:30000}, async t=>{
  const home=folder(t), dir=path.join(home,'panel'), project=path.join(home,'claude','projects','demo');
  fs.mkdirSync(dir);fs.mkdirSync(project,{recursive:true});
  const input=text=>({type:'user',sessionId:sid,cwd:home,message:{content:text}});
  const output=(id,fields={})=>({type:'assistant',sessionId:sid,cwd:home,message:{
    id,model:'sample',content:[{type:'text',text:'answer'}],usage:{input_tokens:2,output_tokens:3}},...fields});
  const rows=[input('first'),output('resp-a'),output('resp-b',{isSidechain:true}),
    input('second'),output('resp-b'),input('third'),output('missing')];
  const lines = a=>a.map(x=>JSON.stringify(x)).join('\n')+'\n';
  fs.writeFileSync(path.join(project,sid+'.jsonl'),lines(rows));
  fs.writeFileSync(path.join(dir,'panel-captures.jsonl'),lines([record(1,'resp-a',0),record(2,'resp-b',1),
    record(3,'missing',0,{sessionId:other}),record(4,'unrelated',1)]));
  const env={HOME:home,TMPDIR:home,PATH:process.env.PATH,MY_AGENTS_HOME:dir,MY_AGENTS_NO_PROXY_SETUP:'1',
    CLAUDE_DIR:path.join(home,'claude'),CODEX_HOME:path.join(home,'codex'),MY_AGENTS_BIND:'127.0.0.1',
    PORT:await port(),PROXY_PORT:await port(),CLAUDE_CLI:'/bin/false',CODEX_CLI:'/bin/false',DSH_CLI:'/bin/false'};
  const child=spawn(process.execPath,[path.resolve(__dirname,'../server.js')],{env,stdio:'ignore'});
  t.after(async()=>{if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done;}});
  async function api(route,body,token) {
    const res=await fetch('http://127.0.0.1:'+env.PORT+'/api/'+route,{headers:{
      'content-type':'application/json',...(token&&{authorization:'Bearer '+token})},
      method:body?'POST':'GET',body:body&&JSON.stringify(body)});
    assert.ok(res.ok,route+' returned '+res.status);
    return res.json();
  }
  for(let i=0;i<120;i++){
    const health=await api('health').catch(()=>null);
    if(health?.ready&&!health.captureIndex?.loading) break;
    await delay(80);
  }
  const base='sessions/'+sid+'/messages?source=transcript&view=';
  const page=await api(base+'chat&replyProxies=1');
  assert.deepEqual(page.messages.map(m=>m.proxyName),[undefined,'Demo One',undefined,'Demo Two',undefined,undefined]);
  assert.equal(page.messages[1].claudeUsage.input,2);
  assert.doesNotMatch(JSON.stringify(page),/resp-a|resp-b|replyIds|example-a/);
  const detail=await api(base+'chat-detail&replyProxies=1&before=2&limit=1');
  assert.equal(detail.messages[0].proxyName,'Demo One');
  assert.equal((await api(base+'chat&replyProxies=1&since='+encodeURIComponent(page.revision))).unchanged,true);
  const issued=await api('agent-access/pair',{name:'reader',role:'read'});
  const {token}=await api('agent-access/redeem',{code:issued.code});
  assert.ok(token);
  for(const result of [await api(base+'chat'),await api(base+'inputs&replyProxies=1'),
      await api(base+'chat&replyProxies=1',null,token)]) {
    assert.doesNotMatch(JSON.stringify(result),/Demo One|Demo Two|proxyName|resp-a|resp-b|replyIds/);
  }
});
