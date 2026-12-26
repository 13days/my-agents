const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createCodexProxy } = require('../engines/codex/proxy');

const image = n => ({type:'input_image',image_url:'data:image/png;base64,'+'A'.repeat(n)});
const tool = (n, id) => ({type:'function_call_output',call_id:id,output:[{type:'input_text',text:'keep'},image(n)]});
const user = {type:'message',role:'user',content:[image(40),{type:'input_text',text:'continue'}]};
const MiB = 1024 ** 2;

async function setup(t, status=200) {
  const sent=[];
  async function listen(handler) {
    const s=http.createServer(handler);
    await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
    t.after(()=>{s.close();s.closeAllConnections()});
    return 'http://127.0.0.1:'+s.address().port;
  }
  const upstream=await listen(async(req,res)=>{
    let bytes=0;
    const chunks=[];
    for await(const chunk of req) { bytes+=chunk.length; if(typeof status==='function')chunks.push(chunk); }
    sent.push([bytes,Number(req.headers['content-length'])]);
    res.writeHead(typeof status==='function'?status(JSON.parse(Buffer.concat(chunks)),sent.length):status);res.end('{}');
  });
  const proxy=createCodexProxy({relay:{token:'test',resolve:async()=>({accountId:'one',headers:{authorization:'Bearer mock'},upstream})}});
  const url=await listen(proxy.handle);
  return {sent,post:input=>fetch(url+'/backend-api/codex/responses',{method:'POST',headers:{authorization:'Bearer test'},body:JSON.stringify({model:'test',input})})};
}

test('managed Codex large tool history fits existing relay with one delivery',async t=>{
  const {sent,post}=await setup(t);
  const r=await post([tool(10*MiB,'a'),tool(11*MiB,'b'),tool(12*MiB,'c'),user]);
  assert.equal(r.status,200);
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],sent[0][1]);
  assert.ok(sent[0][0]<32*MiB);
});

test('oversized user input is never silently stripped or retried',async t=>{
  const {sent,post}=await setup(t);
  const r=await post([{role:'user',content:[image(33*MiB)]}]);
  assert.equal(r.status,400);
  assert.equal((await r.json()).error.code,'request_too_large');
  assert.deepEqual(sent,[]);
});

test('upstream 413 is terminal and does not exhaust the account pool',async t=>{
  const {sent,post}=await setup(t,413);
  const r=await post([user]);
  assert.equal(r.status,400);
  assert.equal((await r.json()).error.code,'request_too_large');
  assert.equal(sent.length,1);
});

test('only old inline tool images are elided and reduction is stable across relays',()=>{
  const {fitToolHistory}=require('../engines/codex/payload');
  const input=[user,tool(4096,'a'),tool(2048,'b'),tool(2048,'c'),user];
  const before=structuredClone(input);
  assert.equal(fitToolHistory({input},8192,8192),0);
  assert.deepEqual(input,before);
  assert.equal(fitToolHistory({input},8192,5000),1);
  assert.equal(input[1].output[1].type,'input_text');
  assert.equal(input[1].call_id,'a');
  assert.deepEqual(input[1].output[0],before[1].output[0]);
  assert.deepEqual(input.slice(2),before.slice(2));
  assert.deepEqual(input[0],before[0]);
  assert.equal(fitToolHistory({input},8192,5000),0);
});

test('Codex serialized 400 errors display actionable text without a raw JSON wrapper',()=>{
  const {explainCodexError}=require('../engines/codex/runner');
  const message='请求超过代理大小限制，未发送到模型。';
  assert.equal(explainCodexError(JSON.stringify({error:{code:'request_too_large',message}})),message);
});

function screenshot(){
  return {type:'input_image',image_url:'data:image/png;base64,'+require('fs').readFileSync(require.resolve('../docs/10-wrapped-card.png')).toString('base64')};
}
test('over 64 MiB of real PNG inputs are streamed into a single smaller request, retaining every image',async t=>{
  const png=screenshot();
  const input=Array.from({length:24},()=>({type:'message',role:'user',content:[png,{type:'input_text',text:'中文'}]}));
  let forwarded;
  const {post,sent}=await setup(t,p=>{forwarded=p;return 200});
  assert.ok(png.image_url.length*24>64*MiB);
  assert.equal((await post(input)).status,200);
  assert.equal(sent.length,1);
  assert.ok(sent[0][0]<16*MiB);
  assert.equal(sent[0][0],sent[0][1]);
  assert.equal(forwarded.input.length,24);
  for(const {content} of forwarded.input){
    assert.match(content[0].image_url,/^data:image\/(webp|jpeg);base64,/);
    assert.equal(content[1].text,'中文');
  }
});

test('a confirmed 413 allows one smaller image request and preserves call IDs',async t=>{
  const input=[{type:'function_call_output',call_id:'view',output:[screenshot()]},user];
  let second;
  const {post,sent}=await setup(t,(p,n)=>{if(n===1)return 413;second=p;return 200});
  assert.equal((await post(input)).status,200);
  assert.equal(sent.length,2);
  assert.ok(sent[1][0]<sent[0][0]);
  assert.equal(second.input[0].call_id,'view');
  assert.equal(second.input[0].output[0].type,'input_image');
  assert.deepEqual(second.input[1],user);
});

test('a second size rejection stops after a single smaller delivery',async t=>{
  const {post,sent}=await setup(t,413);
  const r=await post([{role:'user',content:[screenshot()]}]);
  assert.equal(r.status,400);
  assert.equal(sent.length,2);
  assert.ok(sent[1][0]<sent[0][0]);
});

test('large textual tool results keep both ends without truncating the user request',async t=>{
  let forwarded;
  const {post}=await setup(t,p=>{forwarded=p;return 200});
  const result='start'+'x'.repeat(17*MiB)+'end';
  const r=await post([{type:'function_call_output',call_id:'cmd',output:result},user]);
  assert.equal(r.status,200);
  assert.ok(forwarded.input[0].output.length<MiB);
  assert.match(forwarded.input[0].output,/^start.*omitted.*end$/s);
  assert.deepEqual(forwarded.input[1],user);
});

test('one message with many images shrinks before the retained JSON limit, even with role last',async t=>{
  const png=screenshot();
  let count;
  const {post}=await setup(t,p=>{count=p.input[0].content.length;return 200});
  const r=await post([{content:Array(24).fill(png),role:'user'}]);
  assert.equal(r.status,200);
  assert.equal(count,24);
});
