const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, createExecutorProxy } = require('../core/executor-proxy');

function fixture() {
  const calls = [];
  const sessionId = 'existing-thread';
  const routes = { [sessionId]: 'worker-pin' };
  const accounts = [{id:'worker-pin', enabled:true}, {id:'global', enabled:true}];
  const env = {ANTHROPIC_BASE_URL:'http://localhost:1234'};
  const router = {
    status:()=>({mode:'manual',selected:'global',accounts}),
    sessions:()=>({routes}), clientEnv:()=>env,
  };
  const ingress = pinned => ({
    sessions:()=>({routes:pinned ? {[sessionId]:pinned} : {},mode:'manual',selected:'cluster:worker:global'}),
    status:()=>({accounts:[]}), clientEnv:()=>env,
  });
  const resolve = createExecutorProxy({router,self:()=> 'worker', pool:()=>({refresh:async()=>{}}),
    routing:{engines:{claude:async opts=>{calls.push(opts);return env;}}}});
  return {sessionId,accounts,routes,calls,resolve,ingress,env};
}

test('resuming a known thread uses its enabled executor pin without writing an ingress route',async()=>{
  const {sessionId,resolve,ingress,calls,env,routes}=fixture();
  const request=plan('claude',{sessionId},ingress(),'mac');
  assert.deepEqual(await resolve('claude',{sessionId,resume:true},request),env);
  assert.equal(calls[0].accountId,undefined,'do not write or clear the executor pin');
  assert.equal(routes[sessionId],'worker-pin');
});

test('a disabled pin, new session, explicit reset or mismatched global policy does not silently choose another account',async()=>{
  const {sessionId,resolve,ingress,calls,accounts}=fixture();
  const request=plan('claude',{sessionId},ingress(),'mac');
  const options={sessionId,resume:true};
  await assert.rejects(resolve('claude',{sessionId,resume:false},request));
  await assert.rejects(resolve('claude',options,plan('claude',{sessionId,accountId:''},ingress(),'mac')));
  await assert.rejects(resolve('claude',options,{...request,selected:'wrong'}));
  accounts[0].enabled=false;
  await assert.rejects(resolve('claude',options,request),/不可用|禁用/);
  assert.equal(calls.length,0);
});

test('a stale cached pin from an ingress cannot overwrite a resumed executor session', async () => {
  const {sessionId,resolve,ingress,calls,routes,env}=fixture();
  const request=plan('claude',{sessionId},ingress('cluster:worker:global'),'mac');
  assert.deepEqual(await resolve('claude',{sessionId,resume:true},request),env);
  assert.equal(calls[0].accountId,undefined);
  assert.equal(routes[sessionId],'worker-pin');
  delete routes[sessionId];
  await resolve('claude',{sessionId,resume:true},request);
  assert.equal(calls[1].accountId,undefined,'do not resurrect a cleared pin');
  await resolve('claude',{sessionId,resume:false},plan('claude',{sessionId,accountId:'cluster:worker:global'},ingress(),'mac'));
  assert.equal(calls[2].accountId,'global','explicit route selection is unchanged');
});
