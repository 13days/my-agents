const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
const { createRouter } = require('../proxy-router');
const { createAccountPool } = require('../core/account-pool');

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}
async function node(t, id) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'harness');
  fs.mkdirSync(home);
  const calls = [], peers = [], env = {};
  const state = { status: 200 };
  const origin = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    calls.push({ url: req.url, headers: req.headers, body });
    if (state.drop) return res.destroy();
    if (state.truncated) {
      res.writeHead(401,{'content-length':100}); res.write('invalid');
      return setImmediate(()=>res.destroy());
    }
    if (state.status !== 200) {
      res.writeHead(state.status, {location: '/untrusted', 'set-cookie':'secret=private'});
      return res.end(state.body ?? 'sensitive-error');
    }
    if (req.method === 'GET') return res.end(JSON.stringify({ data: [{ id:'alpha' }, { id:'beta' }] }));
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      return setImmediate(() => res.end('data: last\n\n'));
    }
    res.end(JSON.stringify({type: req.url.endsWith('/messages') ? 'message' : undefined, object: 'response', model: body.model}));
  });
  let pool;
  const proxy = await listen(t, (req, res) => pool.harness.handle(req, res));
  const options = {dir, accounts: createRouter({dir, port:new URL(proxy).port}), secret: 'cluster-test',
    identity: () => ({ id, label: id }), codex: { read: () => null, catalog: () => ({}) },
    peers: () => peers, relayClient: peer => ({ url: () => peer.proxy }),
    harness: {port:new URL(proxy).port, home, env, claudeDir:dir, codexHome:dir} };
  pool = createAccountPool(options);
  const config = path.join(home, 'cordis.patch.yml'), creds = path.join(home, '.credentials.yaml');
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value), {mode: 0o600});
  const provider = { displayName:'Local model', api:'openai-completions', baseURL:origin+'/v1', apiKeyEnv:'LOCAL_TEST_KEY', models:[{id:'alpha'},{id:'beta'}] };
  function configure(providers = {'private-provider':provider}) {
    write(config, [{id:'llm-pi-ai',config:{providers}}, {id:'agent-default-model',config:{provider:'private-provider',model:'beta'}}]);
  }
  function login(value) { write(creds, {refs:{LOCAL_TEST_KEY:value}}); }
  const connect = other => peers.push({ id:other.id, peer: { proxy:other.proxy, call:async (op, data) =>
    op === 'accounts.key' ? other.pool.exchangeKey() : other.pool.exchangeWire(data) } });
  const settings=path.join(dir,'settings.json'), toml=path.join(dir,'config.toml');
  const claude=(env, extra={})=>write(settings,{env,...extra});
  const codex=text=>fs.writeFileSync(toml,text,{mode:0o600});
  return {id, pool, dir, env, peers, connect, proxy, configure, provider, login, options, config, creds, state, calls,
    settings, toml, claude, codex, origin};
}
async function enable(n, engine='codex') {
  await n.pool.refresh();
  const account = n.pool[engine+'Status']().accounts.find(a => a.harness);
  assert.ok(account, 'configured provider appears before activation');
  await n.pool.configureHarness(engine,account.id,{enabled:true});
  n.calls.length=0;
  return account.id;
}
function post(route, data={model:'alpha'}, tail='/responses') {
  return fetch(route.upstream+tail, {method:'POST', body:JSON.stringify(data), headers:{...route.headers, 'x-api-key':'client-secret', cookie:'unsafe=1'}});
}

test('configuration-only discovery ignores self, network URLs, unsafe references and executable YAML', async t => {
  const n = await node(t,'a'), p = n.provider;
  n.configure({ 'private-provider':p, 'my-agents':p, loop:{...p,baseURL:n.proxy+'/v1'},
    cloud:{...p,baseURL:'https://example.test/v1'}, query:{...p,baseURL:p.baseURL+'?url=evil'},
    bad:{...p,apiKeyEnv:'__proto__'}, unsupported:{...p,api:'custom'} });
  n.login('native-test-value');
  await n.pool.refresh();
  const accounts = n.pool.claudeStatus().accounts;
  assert.equal(accounts.length,1);
  assert.equal(accounts[0].enabled,false);
  assert.equal(accounts[0].name,'Local model');
  assert.equal(n.pool.codexRoute('chatgpt'),null);
  assert.deepEqual(n.pool.exchange().capability.harness,[]);
  assert.deepEqual(n.calls,[]);
  assert.doesNotMatch(JSON.stringify(accounts),/private-provider|native-test-value|LOCAL_TEST_KEY/);
  fs.writeFileSync(n.config,'- id: llm-pi-ai\n  config: !!js process.exit(8)');
  await n.pool.refresh();
  assert.equal(n.pool.claudeStatus().accounts.length,0);
});

test('activation is per protocol, binds endpoint and reference, follows key rotation and never replicates the credential', async t => {
  const n=await node(t,'a');
  n.configure(); n.login('native-test-value');
  const id=await enable(n);
  const route=n.pool.codexRoute('chatgpt','',[],id);
  assert.equal(route.preferredModel,'beta');
  assert.equal(n.pool.codexRoute('chatgpt','',[],id,{subscriptionOnly:true}),null);
  assert.equal(n.pool.claudeStatus().accounts[0].enabled,false);
  assert.doesNotMatch(JSON.stringify([n.pool.exchange(),n.pool.codexStatus(),route]),/native-test-value|private-provider|LOCAL_TEST_KEY/);
  assert.equal((await post(route)).status,200);
  assert.equal(n.calls[0].headers.authorization,'Bearer native-test-value');
  assert.equal(n.calls[0].headers['x-api-key'],undefined);
  assert.equal(n.calls[0].headers.cookie,undefined);
  n.login('rotated-secret');
  assert.equal((await post(route)).status,200);
  assert.equal(n.calls[1].headers.authorization,'Bearer rotated-secret');
  n.env.LOCAL_TEST_KEY='from-env';
  assert.equal((await post(route)).status,200);
  assert.equal(n.calls[2].headers.authorization,'Bearer from-env');
  assert.equal(createAccountPool(n.options).codexStatus().accounts[0].enabled,true);
  await assert.rejects(n.pool.configureHarness('codex',id,{enabled:true,url:n.proxy}),/启用|停用/);
  n.configure({'private-provider':{...n.provider,baseURL:n.provider.baseURL.replace('/v1','/other/v1')}});
  assert.equal((await post(route)).ok,false);
  assert.equal(n.calls.length,3);
  assert.equal(n.pool.codexStatus().accounts[0].enabled,false);
});

test('direct sources aggregate by provider, prefer local, fail over only before delivery or on rejection, and revoke immediately',async t=>{
  const a=await node(t,'a'), b=await node(t,'b'), c=await node(t,'c');
  for(const n of [a,b]) {n.configure(); n.login(n.id+'-secret');}
  const id=await enable(a);
  assert.equal(await enable(b),id);
  a.connect(b); c.connect(a);
  await a.pool.refresh(); await c.pool.refresh();
  assert.equal(a.pool.codexStatus().accounts.length,1);
  assert.equal(c.pool.codexStatus().accounts[0].sourceNode,'a');
  assert.deepEqual(c.pool.exchange().capability.harness,[]);
  const route=a.pool.codexRoute('chatgpt','',[],id);
  const remote=c.pool.codexRoute('chatgpt','',[],id);
  assert.equal((await post(remote)).status,200);
  assert.equal(a.calls[0].headers.authorization,'Bearer a-secret');
  assert.equal((await post(route)).status,200);
  assert.equal(b.calls.length,0);
  a.state.drop=true;
  assert.equal((await post(route)).status,422);
  a.state.drop=false; a.state.status=502;
  assert.equal((await post(route)).status,422);
  assert.equal(b.calls.length,0);
  a.state.truncated=true;
  assert.equal((await post(route)).status,422);
  assert.equal(b.calls.length,0);
  a.state.truncated=false;
  a.state.status=401;
  const sse=await post(route,{stream:true});
  assert.match(await sse.text(),/first[\s\S]+last/);
  assert.equal(b.calls[0].headers.authorization,'Bearer b-secret');
  assert.equal((await post(remote)).status,401,'source cannot delegate again');
  assert.equal(b.calls.length,1);
  await a.pool.configureHarness('codex',id,{enabled:false});
  assert.equal((await post(remote)).ok,false);
  assert.equal((await post(route)).status,200);
  a.peers[0].peer.closed=true;
  assert.equal((await post(route)).ok,false);
});

test('unsupported protocols, missing or insecure credentials, redirects, wrong proofs and out-of-scope paths fail closed',async t=>{
  const n=await node(t,'a');
  n.configure(); n.login('first-secret');
  fs.chmodSync(n.creds,0o644);
  await assert.rejects(enable(n),/凭证/);
  assert.equal(n.calls.length,0);
  fs.chmodSync(n.creds,0o600);
  n.state.status=404;
  await assert.rejects(enable(n,'claude'),/404/);
  n.state.status=200;
  const id=await enable(n);
  const route=n.pool.codexRoute('chatgpt','',[],id);
  assert.equal((await post({...route,headers:{authorization:'Bearer wrong'}})).status,401);
  for(const path of ['/messages','/files','/responses/extra','/responses%3Ftarget']) assert.equal((await post(route,{},path)).ok,false);
  assert.equal(n.calls.length,0);
  n.state.status=307;
  const result=await post(route);
  assert.equal(result.ok,false);
  assert.doesNotMatch(await result.text(),/sensitive-error/);
  assert.equal(n.calls.length,1);
  fs.unlinkSync(n.config);
  assert.equal((await post(route)).ok,false);
  assert.equal(n.calls.length,1);
});

test('Claude, DeepSeek and Codex use the authenticated direct relay, keep existing defaults and respect session pins',async t=>{
  const {createPeer} = require('../node/rpc');
  const {pairTransports} = require('../node/transports');
  const {serveRelay,createRelayClient} = require('../node/relay');
  const {createCodexProxy} = require('../engines/codex/proxy');
  const [a,b]=pairTransports(), owner=createPeer(a), client=createPeer(b);
  t.after(()=>{a.close();b.close();});
  const n=await node(t,'source'), worker=await node(t,'worker');
  n.configure(); n.login('native-only');
  const id=await enable(n);
  await enable(n,'claude');
  owner.handle('accounts.key',()=>n.pool.exchangeKey());
  owner.handle('accounts.exchange',data=>n.pool.exchangeWire(data));
  serveRelay({peer:owner,target:n.proxy});
  const accounts=worker.options.accounts;
  const direct = await listen(t,(req,res)=>access.harness.handle(req,res));
  worker.options.harness.port=new URL(direct).port;
  const access=createAccountPool({...worker.options,relayClient:createRelayClient,peers:()=>[{id:'source',peer:client}]});
  await access.refresh();
  assert.equal(access.accountModel('codex',{id}),'beta');
  assert.equal(access.claudeStatus().accounts.length,1);
  assert.equal(access.claudeStatus().accounts[0].url,undefined);
  assert.equal(access.exchange().capability.harness.length,0);
  assert.equal(n.pool.catalog().harness,undefined,'no capability over legacy catalog');
  assert.equal(accounts.exportAccounts().length,0);
  const session='12345678-0000-0000-0000-123456789012';
  access.setAccountModel('codex',id,'alpha');
  access.pinCodex(session,id);
  const codex=createCodexProxy({record:()=>{},relay:{token:'local',resolve:(...args)=>access.resolveCodex(...args)}});
  const codexURL=await listen(t,codex.handle), claudeURL=await listen(t,accounts.handle);
  const response=await fetch(codexURL+'/backend-api/codex/responses',{method:'POST',headers:{authorization:'Bearer local','session-id':session,'x-my-agents-default-model':'*'},body:JSON.stringify({model:'old',stream:true})});
  assert.equal(response.status,200);
  assert.match(await response.text(),/last/);
  assert.equal(n.calls.at(-1).body.model,'alpha');
  access.setClaudeRouting({mode:'manual',selected:id});
  accounts.setSessionRoute(session,id);
  assert.equal((await accounts.models({accountId:id})).models.length,2);
  const send = deepseek=>fetch(claudeURL+'/v1/messages?beta=true',{method:'POST',headers:{authorization:'Bearer '+accounts.clientEnv().ANTHROPIC_AUTH_TOKEN,
    ...(deepseek?{'x-my-agents-session':session}:{})},body:JSON.stringify({model:'beta',stream:true})});
  for(const dsh of [false,true]) {
    const result=await send(dsh);
    assert.equal(result.status,200);
    assert.match(await result.text(),/last/);
    assert.equal(n.calls.at(-1).url,'/v1/messages');
    assert.equal(n.calls.at(-1).headers.authorization,'Bearer native-only');
  }
  a.close(); b.close();
  await access.refresh();
  assert.equal((await send(true)).status,503);
  assert.equal(access.codexRoute('chatgpt',session),null);
});

test('pool UI distinguishes local discovery, active source and peer-only access',()=>{
  const vm=require('node:vm'), html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const context=vm.createContext({rt:zh=>zh,esc:String,icon:()=>''});
  vm.runInContext(html.slice(html.indexOf('function poolAccountName('),html.indexOf('function accountPoolMarkup(')),context);
  const row=props=>context.poolAccountRow({id:'one',name:'Example',harness:true,...props},0,{accounts:[]},'claude');
  const discovered=row({localProvider:true});
  assert.match(discovered,/验证并接入/);
  assert.match(row({configSource:'claude'}),/来自 Claude Code/);
  assert.match(row({configSource:'codex'}),/来自 Codex/);
  assert.match(row({configSource:'deepseek'}),/来自 DeepSeek Harness/);
  assert.doesNotMatch(discovered,/data-engine-action="(edit|login|models|remove|rename)"/);
  assert.match(row({localProvider:true,enabled:true,localEnabled:true}),/停用本机来源/);
  const peer=row({enabled:true,sourceLabels:['Laptop','Desktop']});
  assert.match(peer,/Laptop、Desktop/);
  assert.doesNotMatch(peer,/data-engine-action="toggle"/);
});

test('temporary source proof expires, cannot switch engines and cannot survive revocation',async t=>{
  const n=await node(t,'source');
  n.configure(); n.login('origin');
  let now=1000;
  const pool=createAccountPool({...n.options,harness:{...n.options.harness,now:()=>now}});
  const url=await listen(t,pool.harness.handle);
  const id=pool.codexStatus().accounts[0].id;
  await pool.configureHarness('codex',id,{enabled:true});
  const grant=()=>pool.exchange().capability.harness[0].token;
  const call=(proof,engine='codex')=>fetch(url+'/harness/source/'+engine+'/'+id+'/v1/models',{headers:{authorization:'Bearer '+proof}});
  const first=grant();
  assert.equal((await call(first,'claude')).status,401);
  now+=31000;
  const second=grant();
  assert.notEqual(first,second);
  assert.equal((await call(first)).status,200);
  now+=30000;
  assert.equal((await call(first)).status,401);
  assert.equal((await call(second)).status,200);
  await pool.configureHarness('codex',id,{enabled:false});
  await pool.configureHarness('codex',id,{enabled:true});
  assert.equal((await call(second)).status,401);
  assert.equal((await call(grant())).status,200);
});

test('explicitly ordered Codex backups remain selectable after the preferred Harness is rejected',async t=>{
  const n=await node(t,'local'); n.configure(); n.login('origin');
  n.pool.importCodex({OPENAI_API_KEY:'backup'});
  const backup=n.pool.codexRoute('chatgpt').accountId, id=await enable(n);
  n.pool.setRouting({mode:'failover',selected:id,order:[id,backup]});
  const first=n.pool.codexRoute('chatgpt','thread'); assert.equal(first.accountId,id);
  assert.equal(n.pool.codexRoute('chatgpt','thread',[first.id])?.accountId,backup);
  n.pool.pinCodex('fixed',id); assert.equal(n.pool.codexRoute('chatgpt','fixed',[first.id]),null);
  n.pool.setRouting({mode:'manual',selected:id}); assert.equal(n.pool.codexRoute('chatgpt','thread',[first.id]),null);
});

test('follow-global can reach an ordered Harness behind a normal account without opting in unrelated routes',async t=>{
  const n=await node(t,'local'); n.configure(); n.login('origin');
  n.pool.importCodex({OPENAI_API_KEY:'primary'});
  const primary=n.pool.codexRoute('chatgpt').accountId, backup=await enable(n);
  n.pool.setRouting({mode:'failover',selected:primary,order:[primary]});
  n.pool.pinCodex('thread','');
  const first=n.pool.codexRoute('chatgpt','thread');
  const next=()=>n.pool.codexRoute('chatgpt','thread',[first.id]);
  assert.equal(next(),null);
  n.pool.setRouting({order:[primary,backup]});
  assert.equal(next()?.accountId,backup);
  assert.equal(n.pool.codexRoute('chatgpt','thread',[],'',{subscriptionOnly:true}),null);
  n.pool.setRouting({mode:'round-robin'});assert.equal(next(),null);
  n.pool.setRouting({mode:'manual'});assert.equal(next(),null);
});

const encryptedInput = [{type:'reasoning',id:'rs_example',encrypted_content:'opaque-fixture'},
  {type:'function_call',call_id:'paired',name:'example',arguments:'{}'},
  {type:'function_call_output',call_id:'paired',output:'ok'}, {type:'message',role:'user',content:'next'}];
const gatewayRejection = {type:'gateway_error',code:'upstream_http_400',status:400,reason:'invalid_request',upstream_code:'-4003'};

test('encrypted follow-global turns start on the last successful eligible route without rewriting history',async t=>{
  const {createCodexProxy}=require('../engines/codex/proxy');
  const n=await node(t,'local');n.configure();n.login('origin');
  let hits=0;
  const origin=await listen(t,(req,res)=>{req.resume();hits++;res.end('{}');});
  n.pool.importCodex({OPENAI_API_KEY:'primary',base_url:origin});
  const primary=n.pool.codexRoute('chatgpt').accountId, backup=await enable(n);
  n.pool.setRouting({mode:'failover',selected:primary,order:[primary,backup]});n.pool.pinCodex('thread','');
  const proxy=createCodexProxy({relay:{token:'test',resolve:n.pool.resolveCodex,lastCodexAccount:id=>id==='thread'?backup:undefined}});
  const url=await listen(t,proxy.handle);
  const send=(input=encryptedInput,extra={})=>post({upstream:url+'/backend-api/codex',headers:{authorization:'Bearer test','session-id':'thread','x-my-agents-default-model':'*',...extra}},{model:'other',input});
  assert.equal((await send()).status,200);assert.equal(hits,0);
  assert.deepEqual(n.calls[0].body,{model:'beta',input:encryptedInput});
  // A live CLI can still carry its old startup account after the user unpins it.
  await send(encryptedInput,{'x-my-agents-codex-account':primary});
  assert.equal(hits,0,'follow-global overrides stale startup account');
  assert.equal(n.calls.length,2);
  await send('no history');await send(encryptedInput,{'x-openai-subagent':'review'});
  await send(encryptedInput,{'thread-id':'different'});
  n.pool.pinCodex('thread',primary);await send();
  n.pool.pinCodex('thread','');n.pool.setRouting({mode:'manual'});await send();
  n.pool.setRouting({mode:'failover',order:[primary]});await send();
  n.pool.setRouting({order:[primary,backup]});n.pool.rejected({accountId:backup},429,'120');await send();
  assert.equal(hits,7);assert.equal(n.calls.length,2);
});

test('a remote provider preserves the refusal category, not its body, for the executor to switch once',async t=>{
  const {createCodexProxy}=require('../engines/codex/proxy');
  const source=await node(t,'source'), worker=await node(t,'worker');
  source.configure();source.login('fixture');
  const primary=await enable(source);
  worker.connect(source);await worker.pool.refresh();
  const calls=[];
  const backup=await listen(t,async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));res.end('{}');
  });
  worker.pool.importCodex({OPENAI_API_KEY:'backup',base_url:backup});
  const second=worker.pool.codexRoute('chatgpt').accountId;
  worker.pool.setRouting({mode:'failover',selected:primary,order:[primary,second]});
  const proxy=createCodexProxy({relay:{token:'pool',resolve:worker.pool.resolveCodex}});
  const url=await listen(t,proxy.handle);
  const send=()=>post({upstream:url+'/backend-api/codex',headers:{authorization:'Bearer pool','session-id':'remote-test'}},{model:'beta',input:encryptedInput});
  source.state.status=400;
  for(const error of [{code:'invalid_encrypted_content'},gatewayRejection]) {
    source.state.body=JSON.stringify({error:{...error,message:'private-detail'}});
    assert.equal((await send()).status,200);
  }
  assert.deepEqual(calls,Array(2).fill({model:'beta',input:encryptedInput}));
  worker.pool.pinCodex('remote-test',primary);
  const refused=await send();assert.equal(refused.status,400);
  assert.doesNotMatch(await refused.text(),/private-detail/);
  assert.equal(source.calls.length,3);assert.equal(calls.length,2);
});

test('complete encrypted and gateway refusals advance once per eligible account without changing the payload or cooling accounts',async t=>{
  const {createCodexProxy}=require('../engines/codex/proxy');
  const calls=[], cooled=[]; let failure={code:'invalid_encrypted_content'};
  const origin=await listen(t,async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const id=req.url.split('/')[1];calls.push({id,body:JSON.parse(Buffer.concat(chunks))});
    if(id==='c')return res.end('{}');
    res.writeHead(400);res.end(JSON.stringify({error:{...(id==='a'?failure:gatewayRejection),message:'private-detail'}}));
  });
  const routes=['a','b','c'].map(id=>({id,accountId:id,mode:'failover',headers:{},preferredModel:id,upstream:origin+'/'+id}));
  const proxy=createCodexProxy({relay:{token:'test',resolve:async(mode,sid,excluded)=>routes.find(r=>!excluded.includes(r.id)),rejected:r=>cooled.push(r.id)}});
  const url=await listen(t,proxy.handle);
  const send=(input=encryptedInput,extra={})=>post({upstream:url+'/backend-api/codex',headers:{authorization:'Bearer test','session-id':'thread',...extra}},{model:'requested',input});
  assert.equal((await send()).status,200);
  assert.deepEqual(calls.map(c=>c.id),['a','b','c']);
  for(const c of calls)assert.deepEqual(c.body,{model:'requested',input:encryptedInput});
  calls.length=0;
  assert.equal((await send(encryptedInput,{'x-my-agents-default-model':'*'})).status,200);
  assert.deepEqual(calls.map(c=>c.body.model),['a','b','c']);assert.deepEqual(cooled,[]);
  calls.length=0;
  const imageTurn={type:'message',role:'user',content:[{type:'input_image',image_url:'data:image/png;base64,AA=='}]};
  const followUp={type:'message',role:'user',content:[{type:'input_text',text:'continue'}]};
  failure=gatewayRejection;
  for(const input of [[imageTurn],[imageTurn,followUp],[followUp],'continue',[{role:'user',content:'continue'}]]){
    assert.equal((await send(input)).status,200);
    assert.deepEqual(calls.map(c=>c.id),['a','b','c']);
    for(const c of calls)assert.deepEqual(c.body,{model:'requested',input});
    calls.length=0;
  }
  assert.equal((await send([followUp],{'x-my-agents-default-model':'*'})).status,200);
  assert.deepEqual(calls.map(c=>c.body.model),['a','b','c']);
  calls.length=0;
  for(const input of [' ',[{role:'user',content:[]}],[{role:'developer',content:'instructions'}],[{type:'function_call_output',output:'done'}]]){
    assert.equal((await send(input)).status,400);
  }
  assert.equal((await send([followUp],{'x-openai-subagent':'review'})).status,400);
  assert.equal((await send([imageTurn],{'x-openai-subagent':'review'})).status,400);
  routes[0].explicit=true;
  assert.equal((await send([imageTurn])).status,400);
  assert.equal((await send([followUp])).status,400);
  assert.deepEqual(calls.map(c=>c.id),Array(8).fill('a'));
  calls.length=0;
  routes[0].explicit=false;
  for(const code of ['invalid_image','invalid_request_error','invalid_encrypted_content']){
    failure={code};assert.equal((await send([imageTurn])).status,400);
    assert.equal((await send([followUp])).status,400);
  }
  assert.deepEqual(calls.map(c=>c.id),Array(6).fill('a'));
  assert.deepEqual(cooled,[]);
  calls.length=0;
  for(const error of [{code:'invalid_request_error'},{...gatewayRejection,upstream_code:'other'}, {code:'invalid_image'}, {code:'context_length_exceeded'}]) {
    failure=error;assert.equal((await send()).status,400);
  }
  failure={code:'invalid_encrypted_content'};
  assert.equal((await send('plain')).status,400);
  routes[0].explicit=true;assert.equal((await send()).status,400);
  assert.deepEqual(calls.map(c=>c.id),Array(6).fill('a'));
});

test('Codex recovers from a complete model rejection, but never replays invalid input or a fixed route', async t => {
  const {createCodexProxy} = require('../engines/codex/proxy');
  const n = await node(t,'local'); n.configure(); n.login('origin');
  const calls = [];
  const backup = await listen(t,async (req,res)=>{
    const chunks=[]; for await(const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks))); res.end('{"object":"response"}');
  });
  n.pool.importCodex({OPENAI_API_KEY:'backup',base_url:backup});
  const second=n.pool.codexRoute('chatgpt').accountId, first=await enable(n);
  n.pool.setRouting({mode:'failover',selected:first,order:[first,second]});
  const proxy=createCodexProxy({relay:{token:'test',resolve:n.pool.resolveCodex, fallbackModel:async ()=>'alternate'}});
  const endpoint=await listen(t,proxy.handle);
  const send=(id,auto=true)=>post({upstream:endpoint+'/backend-api/codex',headers:{authorization:'Bearer test','session-id':id,
    ...(auto && {'x-my-agents-default-model':'beta'})}},{model:'beta',input:'one'});
  n.state.status=400;
  for(const code of ['context_length_exceeded','invalid_request_error','invalid_image']) {
    n.state.body=JSON.stringify({error:{code,message:'sensitive-error: unsupported parameter for model'}});
    const response=await send('thread'); assert.equal(response.status,400);
    const text=await response.text(); assert.doesNotMatch(text,/sensitive-error/);
    if(code==='context_length_exceeded')assert.match(text,/context_length_exceeded/);
    assert.equal(calls.length,0);
  }
  n.state.body=JSON.stringify({error:{code:'model_not_found',message:'sensitive-error'}});
  n.pool.pinCodex('fixed',first);
  const fixed=await send('fixed');assert.equal(fixed.status,400);assert.doesNotMatch(await fixed.text(),/sensitive-error/);
  assert.equal(calls.length,0);
  assert.equal((await send('thread')).status,200);
  assert.equal((await send('explicit-model',false)).status,200);
  assert.deepEqual(calls,[{model:'alternate',input:'one'},{model:'beta',input:'one'}]);
});

test('Codex route without a model uses account defaults and never delivers an empty model', async t => {
  const {createCodexProxy}=require('../engines/codex/proxy');
  const received=[];
  const upstream=await listen(t,async(req,res)=>{
    const chunks=[]; for await(const chunk of req)chunks.push(chunk);
    received.push([req.url, JSON.parse(Buffer.concat(chunks)).model]);res.end('{}');
  });
  const routes=['first','second'].map(id=>({id,accountId:id,mode:'failover',upstream:upstream+'/'+id,headers:{}}));
  let available=true;
  const proxy=createCodexProxy({relay:{token:'test',resolve:async (mode,sid,excluded)=>routes.find(r=>!excluded.includes(r.id)),
    fallbackModel:async id=>{ if(id==='first')throw Error('catalog unavailable');return available?'default-b':''; }}});
  const url=await listen(t,proxy.handle);
  const send=()=>post({upstream:url+'/backend-api/codex',headers:{authorization:'Bearer test','session-id':'thread','x-my-agents-default-model':'*'}},{input:'one'});
  assert.equal((await send()).status,200);
  assert.deepEqual(received,[['/second/responses','default-b']]);
  available=false;
  const result=await send(); assert.equal(result.status,400);
  assert.equal((await result.json()).error.code,'no_available_model');
  assert.equal(received.length,1);
});

test('existing default accounts do not rotate into an activated proxy, and pins never fall through after disconnect',async t=>{
  const n=await node(t,'local');
  n.configure(); n.login('origin');
  n.pool.importCodex({OPENAI_API_KEY:'unrelated'});
  const saved=n.pool.codexRoute('chatgpt').accountId;
  const id=await enable(n);
  for(const thread of ['a','b','c'])assert.equal(n.pool.codexRoute('chatgpt',thread).accountId,saved);
  n.pool.setRouting({mode:'failover',selected:id});
  assert.equal(n.pool.codexRoute('chatgpt').accountId,id);
  n.pool.pinCodex('pinned',id);
  fs.unlinkSync(n.creds);
  await n.pool.refresh();
  assert.equal(n.pool.codexRoute('chatgpt'),null);
  n.pool.setRouting({mode:'manual',selected:saved});
  assert.equal(n.pool.codexRoute('chatgpt','pinned'),null);
  assert.equal(n.pool.codexRoute('chatgpt','new').accountId,saved);
});

test('an available Harness route affects only the selected Claude session, even after owner disconnect',async t=>{
  const n=await node(t,'source');
  n.configure(); n.login('origin');
  const id=await enable(n,'claude'), router=n.options.accounts;
  const session='12345678-0000-0000-0000-123456789012';
  assert.equal(router.clientEnv('unrelated'),null);
  router.setSessionRoute(session,id);
  assert.ok(router.clientEnv(session)?.ANTHROPIC_BASE_URL);
  assert.equal(router.clientEnv('unrelated'),null);
  fs.unlinkSync(n.creds);
  await n.pool.refresh();
  assert.ok(router.clientEnv(session)?.ANTHROPIC_BASE_URL);
  assert.equal(router.clientEnv('unrelated'),null);
});

test('Claude settings are read-only, distinguish auth schemes and never leak client credentials or inherit an unrelated environment',async t=>{
  const n=await node(t,'a');
  n.env.ANTHROPIC_AUTH_TOKEN='unrelated';
  const config={ANTHROPIC_BASE_URL:n.origin+'/tenant/',ANTHROPIC_DEFAULT_OPUS_MODEL:'alpha',ANTHROPIC_API_KEY:'local-key'};
  n.claude(config,{model:'opus'});
  const original=fs.readFileSync(n.settings,'utf8');
  await n.pool.refresh();
  const [found]=n.pool.claudeStatus().accounts;
  assert.equal(found?.configSource,'claude');
  assert.equal(found.enabled,false);
  assert.equal(found.providerModel,'alpha');
  assert.deepEqual(n.calls,[]);
  await n.pool.configureHarness('claude',found.id,{enabled:true});
  assert.equal(n.calls[0].url,'/tenant/v1/messages');
  assert.equal(n.calls[0].headers['x-api-key'],'local-key');
  assert.equal(n.calls[0].headers.authorization,undefined);
  assert.equal(n.calls[0].body.model,'alpha');
  assert.equal(fs.readFileSync(n.settings,'utf8'),original);
  assert.equal(n.pool.codexStatus().accounts[0].enabled,false);
  assert.doesNotMatch(JSON.stringify([n.pool.claudeStatus(),n.pool.exchange()]),/local-key|unrelated/);
  n.claude({...config,ANTHROPIC_BASE_URL:n.origin+'/tenant/v1',ANTHROPIC_AUTH_TOKEN:'new-token',ANTHROPIC_MODEL:'beta'});
  await n.pool.refresh();
  assert.equal(n.pool.claudeStatus().accounts[0].enabled,false);
  await n.pool.configureHarness('claude',found.id,{enabled:true});
  assert.equal(n.calls.at(-1).url,'/tenant/v1/messages');
  assert.equal(n.calls.at(-1).headers.authorization,'Bearer new-token');
  assert.equal(n.calls.at(-1).headers['x-api-key'],undefined);
  assert.equal(n.calls.at(-1).body.model,'beta');
  assert.doesNotMatch(fs.readFileSync(path.join(n.dir,'panel-harness-providers.json'),'utf8'),/new-token|local-key/);
});

test('Codex TOML profiles, provider tables and inline provider names survive discovery, credential rotation and cross-node routing',async t=>{
  const n=await node(t,'origin'),worker=await node(t,'worker');
  const config=(ref='GATEWAY_KEY')=>`profile = "daily"
model = "alpha"
model_providers."other.id" = {name="Other",base_url="${n.origin}/second/v1",experimental_bearer_token='inline-secret'}
[profiles.daily]
model_provider = "gateway"
model = "beta"
[model_providers.gateway]
name = "Custom #1" # not a comment in string
base_url = "${n.origin}/v1/"
wire_api = "responses"
env_key = "${ref}"
requires_openai_auth = false`;
  n.codex(config());
  n.env.GATEWAY_KEY='first';
  await n.pool.refresh();
  const accounts=n.pool.codexStatus().accounts;
  assert.deepEqual(accounts.map(a=>a.name).sort(),['Custom #1','Other']);
  assert.ok(accounts.every(a=>a.configSource==='codex'&&!a.enabled));
  assert.equal(n.calls.length,0);
  const {id,providerModel}=accounts.find(a=>a.name==='Custom #1');
  assert.equal(providerModel,'beta');
  await n.pool.configureHarness('codex',id,{enabled:true});
  assert.equal(n.calls[0].url,'/v1/responses');
  assert.equal(n.calls[0].headers.authorization,'Bearer first');
  assert.equal(fs.readFileSync(n.toml,'utf8'),config());
  worker.connect(n);
  await worker.pool.refresh();
  const [remote]=worker.pool.codexStatus().accounts;
  assert.equal(remote.configSource,'codex');
  assert.equal(remote.localProvider,false);
  assert.equal(remote.localEndpoint,undefined);
  n.env.GATEWAY_KEY='rotated';
  const route=worker.pool.codexRoute('chatgpt','',[],id);
  assert.equal((await post(route)).status,200);
  assert.equal(n.calls.at(-1).headers.authorization,'Bearer rotated');
  assert.doesNotMatch(JSON.stringify([n.pool.exchange(),accounts,remote,route]),/inline-secret|GATEWAY_KEY|rotated/);
  n.env.ALTERNATE='alternate';
  n.codex(config('ALTERNATE'));
  assert.equal((await post(route)).ok,false);
  assert.equal(n.calls.length,2);
  assert.equal(n.pool.codexStatus().accounts.find(a=>a.id===id).enabled,false);
  await n.pool.configureHarness('claude',accounts.find(a=>a.name==='Other').id,{enabled:true});
  assert.equal(n.calls.at(-1).url,'/second/v1/messages');
  assert.equal(n.calls.at(-1).headers.authorization,'Bearer inline-secret');
});

test('missing native model is resolved only at activation and retained for that exact grant',async t=>{
  const n=await node(t,'a');
  const config={ANTHROPIC_BASE_URL:n.origin,ANTHROPIC_AUTH_TOKEN:'a-key'};
  n.claude(config);
  const [row]=n.pool.codexStatus().accounts;
  assert.ok(row);
  assert.equal(n.calls.length,0);
  await n.pool.configureHarness('codex',row.id,{enabled:true});
  assert.deepEqual(n.calls.map(c=>c.url),['/v1/models','/v1/responses']);
  assert.equal(n.calls[1].body.model,'alpha');
  assert.equal(createAccountPool(n.options).codexStatus().accounts[0].providerModel,'alpha');
  n.claude({...config,ANTHROPIC_MODEL:'beta'});
  assert.equal(n.pool.codexStatus().accounts[0].providerModel,'beta');
  fs.writeFileSync(n.settings,'{');
  assert.equal(n.pool.codexStatus().accounts.length,0);
  assert.equal(n.pool.exchange().capability.harness.length,0);
});

test('malformed native config, self routes, OAuth, unsafe files and untrusted helpers cannot become providers',async t=>{
  const n=await node(t,'a');
  const text=base=>`model = "alpha"
[model_providers.test]
name="Example"
base_url="${base}"
env_key="EXAMPLE_KEY"`;
  n.env.EXAMPLE_KEY='synthetic';
  n.claude({ANTHROPIC_BASE_URL:n.proxy,ANTHROPIC_AUTH_TOKEN:'self'});
  for(const invalid of [text(n.proxy),text('http://untrusted.test/v1'),text(n.origin+'/?query=unsafe'),
    text(n.origin).replace('Example','my-agents'),text(n.origin)+'\nrequires_openai_auth=true',
    text(n.origin)+'\nwire_api="chat"',text(n.origin)+'\nenv_key="duplicate"',
    text(n.origin)+'\nauth={command="ignored"}',"description = '''"+text(n.origin)+"'''"]) {
    n.codex(invalid);
    assert.deepEqual(n.pool.codexStatus().accounts,[]);
  }
  n.codex(text(n.origin));
  assert.equal(n.pool.codexStatus().accounts.length,1);
  fs.chmodSync(n.toml,0o666);
  n.claude({ANTHROPIC_BASE_URL:n.origin},{apiKeyHelper:'ignored'});
  assert.deepEqual(n.pool.codexStatus().accounts,[]);
  fs.unlinkSync(n.toml);
  fs.symlinkSync(n.settings,n.toml);
  n.claude({ANTHROPIC_BASE_URL:'https://api.anthropic.com',ANTHROPIC_API_KEY:'official'});
  assert.deepEqual(n.pool.codexStatus().accounts,[]);
  assert.deepEqual(n.calls,[]);
});

test('all three config sources coexist and explicit HTTPS endpoints exclude first-party defaults and URLs containing credentials',async t=>{
  const n=await node(t,'a');
  n.configure();n.login('test');
  n.claude({ANTHROPIC_BASE_URL:'https://gateway.example.test/tenant',ANTHROPIC_AUTH_TOKEN:'private',ANTHROPIC_MODEL:'alpha'});
  n.codex(`model = 'alpha'
[model_providers.custom]
base_url = 'https://gateway.example.test/v1'
env_key = 'CUSTOM_KEY'
[model_providers.official]
base_url = 'https://api.openai.com/v1'
env_key = 'OPENAI_API_KEY'
[model_providers.unsafe]
base_url = 'https://user:pwd@example.test/v1'
env_key = 'BAD'`);
  const rows=n.pool.codexStatus().accounts;
  assert.deepEqual(rows.map(r=>r.configSource).sort(),['claude','codex','deepseek']);
  assert.equal(rows.find(r=>r.configSource==='codex').name,'custom');
  assert.equal(rows.find(r=>r.configSource==='claude').name,'gateway.example.test');
  assert.deepEqual(n.calls,[]);
  assert.doesNotMatch(JSON.stringify(rows),/tenant|private|pwd/);
});

test('Claude status never shows an old active route alongside a changed credential source',async t=>{
  const n=await node(t,'a');
  n.claude({ANTHROPIC_BASE_URL:n.origin,ANTHROPIC_AUTH_TOKEN:'first',ANTHROPIC_MODEL:'alpha'});
  await enable(n,'claude');
  n.claude({ANTHROPIC_BASE_URL:n.origin,ANTHROPIC_API_KEY:'second',ANTHROPIC_MODEL:'beta'});
  assert.deepEqual(n.pool.claudeStatus().accounts.map(a=>[a.enabled,a.providerModel]),[[false,'beta']]);
  fs.unlinkSync(n.settings);
  assert.equal(n.pool.claudeStatus().accounts.length,0);
});

test('only recognized Codex headers reach an explicit destination, and unauthenticated loopback never receives a panel key',async t=>{
  const n=await node(t,'a');
  n.env.CUSTOM_AUTH='Bearer custom-auth';
  const config=auth=>`model="alpha"
[model_providers.local]
base_url = "${n.origin}/v1"
requires_openai_auth=false
${auth}`;
  for(const [auth,header,value] of [
    ['env_http_headers={Authorization="CUSTOM_AUTH"}','authorization','Bearer custom-auth'],
    ['http_headers={"X-Api-Key"="static-auth"}','x-api-key','static-auth'],
    ['','authorization',undefined]]) {
    n.codex(config(auth));
    const [row]=n.pool.codexStatus().accounts;
    assert.ok(row&&!row.enabled);
    await n.pool.configureHarness('codex',row.id,{enabled:true});
    const route=n.pool.codexRoute('chatgpt','',[],row.id);
    assert.equal((await post(route)).status,200);
    assert.equal(n.calls.at(-1).headers[header],value);
    if(!value) assert.equal(n.calls.at(-1).headers['x-api-key'],undefined);
  }
  for(const auth of ['http_headers={Cookie="private"}','env_key="MY_AGENTS_CODEX_TOKEN"',
    'env_key="CUSTOM_KEY"\nexperimental_bearer_token="ambiguous"']) {
    n.codex(config(auth));
    assert.equal(n.pool.codexStatus().accounts.length,0);
  }
});

test('Codex sources with the same provider use their own credentials and prefer the execution machine',async t=>{
  const a=await node(t,'a'),b=await node(t,'b');
  for(const n of [a,b]) {
    n.codex(`model='alpha'
[model_providers.service]
name='Gateway'
base_url='${n.origin}/v1'
env_key='SERVICE_KEY'`);
    n.env.SERVICE_KEY=n.id+'-token';
  }
  const id=await enable(a);
  assert.equal(await enable(b),id);
  a.connect(b);await a.pool.refresh();
  const route=a.pool.codexRoute('chatgpt','',[],id);
  assert.equal((await post(route)).status,200);
  assert.equal(a.calls[0].headers.authorization,'Bearer a-token');
  assert.equal(b.calls.length,0);
  delete a.env.SERVICE_KEY;
  assert.equal((await post(route)).status,200);
  assert.equal(b.calls[0].headers.authorization,'Bearer b-token');
  assert.equal(a.pool.codexStatus().accounts.length,1);
  assert.equal(a.pool.codexStatus().accounts[0].sourceNode,'b');
  b.codex('not valid');
  assert.equal((await post(route)).ok,false);
  assert.equal(b.calls.length,1);
});

test('explicit Codex OpenAI base override requires a matching environment pair and never borrows an unbound login',async t=>{
  const n=await node(t,'a');
  n.env.OPENAI_API_KEY='unrelated';
  n.codex(`model='alpha'
openai_base_url='${n.origin}/v1'`);
  assert.deepEqual(n.pool.codexStatus().accounts,[]);
  n.env.OPENAI_BASE_URL=n.origin+'/other';
  assert.deepEqual(n.pool.codexStatus().accounts,[]);
  n.env.OPENAI_BASE_URL=n.origin+'/v1/';
  n.env.OPENAI_API_KEY='paired';
  const id=await enable(n);
  assert.equal((await post(n.pool.codexRoute('chatgpt','',[],id))).status,200);
  assert.equal(n.calls[0].headers.authorization,'Bearer paired');
  delete n.env.OPENAI_BASE_URL;
  assert.equal(n.pool.codexStatus().accounts.length,0);
});

test('native credentials reload without rewriting grants and validation never follows a changed destination',async t=>{
  const n=await node(t,'a');
  const url=await listen(t,(req,res)=>{
    n.claude({ANTHROPIC_BASE_URL:n.origin,ANTHROPIC_AUTH_TOKEN:'changed'});
    res.end(JSON.stringify({data:[{id:'alpha'}]}));
  });
  n.claude({ANTHROPIC_BASE_URL:url,ANTHROPIC_AUTH_TOKEN:'static'});
  await assert.rejects(enable(n),/配置已变化/);
  assert.equal(n.calls.length,0);
  assert.deepEqual(n.pool.exchange().capability.harness,[]);
  const id=await enable(n);
  const route=n.pool.codexRoute('chatgpt','',[],id);
  n.claude({ANTHROPIC_BASE_URL:n.origin,ANTHROPIC_AUTH_TOKEN:'rotated'});
  assert.equal((await post(route)).status,200);
  assert.equal(n.calls[0].headers.authorization,'Bearer rotated');
  n.env.ANTHROPIC_BASE_URL=n.origin;
  assert.equal(n.pool.codexStatus().accounts.length,0);
  n.env.ANTHROPIC_AUTH_TOKEN='process-token';
  assert.equal(n.pool.codexStatus().accounts[0].enabled,false);
  assert.equal(await enable(n),id);
  assert.equal((await post(route)).status,200);
  assert.equal(n.calls[0].headers.authorization,'Bearer process-token');
});
