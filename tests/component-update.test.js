const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
const { createComponents } = require('../core/components');
const { createWebProcess } = require('../http/web-process');
const { createNodeUpdater, reserveDeployment } = require('../core/self-heal/node-update');
const { createPanelUpdates, createInstaller } = require('../core/panel-updates');
const { claimExecution } = require('../core/execution-owner');

function fixture(t, overrides = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ma-release-')));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  const remote = path.join(tmp,'source'), root = path.join(tmp,'checkout'), dir = path.join(tmp,'data');
  fs.mkdirSync(remote); fs.mkdirSync(dir);
  const git = (cwd,...args) => execFileSync('git',['-c','user.name=test','-c','user.email=t@example.invalid','-C',cwd,...args],{encoding:'utf8',stdio:'pipe'}).trim();
  git(remote,'init','-b','main');
  for (const file of ['package.json','index.html','core/build-info.js','core/pair-ui.js','http/web-worker.js','http/web-assets.js','http/panel-themes.js','http/panel-access.html','themes',...require('../http/web-assets').files]) {
    fs.cpSync(path.join(__dirname,'..',file),path.join(remote,file),{recursive:true});
  }
  const change = (name, body) => {
    fs.appendFileSync(path.join(remote,name),body);
    git(remote,'add','--all'); git(remote,'commit','-qm','fixture'); return git(remote,'rev-parse','HEAD');
  };
  const base = change('index.html','\n');
  git(tmp,'clone',remote,root);
  const pkg = require('../package.json');
  git(root,'remote','set-url','origin',pkg.repository.url);
  const installer = createInstaller({root,run:async (cmd,args)=>{
    assert.equal(cmd,'git'); return git(root,...args.map(a=>a===pkg.repository.url ? remote : a));
  },fetchJson:async()=>({version:pkg.version})});
  const web = createWebProcess({worker:path.join(root,'http/web-worker.js')});
  t.after(()=>web.stop());
  const build = {gitCommit:base,version:pkg.version,protocolVersion:2};
  const idle = {processStatus:()=>({state:'idle',active:0,pending:0})};
  const components = createComponents({root,dir,web,build,im:idle,proxy:idle,coordination:{},stopping:()=>false,...overrides});
  return {dir,root,base,change,web,components,build,installer,git,remote};
}

test('two compatible Git Web releases during execution; shared JS waits, rejected candidate preserves old process', async t => {
  const {dir,base,components,change,web,build,installer} = fixture(t);
  await web.start(base);
  const events = [];
  const updates = createPanelUpdates({dir,components,build,installer,busy:()=>true,restart:()=>events.push('restart'),setDraining:v=>events.push(v)});
  t.after(()=>updates.stop());
  for (const file of ['index.html','panel.css']) {
    const prior = web.processStatus(), target = change(file,'\n');
    assert.equal((await updates.check(true)).target,target);
    updates.apply(target);
    assert.throws(()=>reserveDeployment(dir),{status:409});
    for(let i=0;i<200 && !['done','failed'].includes(updates.status().job.phase);i++) await sleep(20);
    const {job,current} = updates.status();
    assert.equal(job.phase,'done',job.error); assert.equal(current.commit,target);
    assert.notEqual(web.processStatus().pid,prior.pid);
    assert.equal(web.processStatus().build.gitCommit,target);
    assert.equal(components.status().execution.build.gitCommit,base);
    reserveDeployment(dir)();
  }
  const prior = web.processStatus();
  await assert.rejects(web.restart(base),/构建/);
  assert.equal(web.processStatus().pid,prior.pid);
  const shared = change('conversation-state.js','\n');
  await updates.check(true); updates.apply(shared);
  for(let i=0;i<200 && updates.status().job.phase==='preparing';i++) await sleep(20);
  assert.equal(updates.status().job.phase,'queued');
  assert.equal(await installer.head(),prior.build.gitCommit);
  assert.deepEqual(events,[]);
});

test('rolling Web update and explicit rollback verify the replacement build, not the daemon SHA', async t => {
  const {dir,root,base,components,change,web,installer} = fixture(t);
  await web.start(base);
  const updater = createNodeUpdater({dir,root,components,busy:()=>['task'],commit:base});
  t.after(()=>updater.stop());
  const target = change('chat-actions.js','\n'); await installer.github(base,true);
  const rolloutId = 'web';
  const result = await updater.update({target,rolloutId}); assert.equal(result.confirmed,true);
  const status = await updater.status();
  assert.equal(status.runningCommit,base); assert.equal(status.releaseCommit,target);
  assert.equal(status.components.web.build.gitCommit,status.diskCommit);
  assert.equal((await updater.update({target})).already,true);
  await updater.rollback({target,to:base,rolloutId});
  assert.equal(components.release(),base); assert.equal(web.processStatus().build.gitCommit,base);
  assert.equal((await updater.status()).phase,'rolled_back');
});

test('web classifier rejects shared modules, renames, links and local edits', async t => {
  const {root,base,web,components,installer,remote,git,change} = fixture(t);
  await web.start(base);
  const safe = change('panel.css','\n'); await installer.github(base,true);
  fs.writeFileSync(path.join(root,'extra'),'untracked');
  await assert.rejects(components.canSwitch(base,safe),/工作区/); fs.unlinkSync(path.join(root,'extra'));
  for (const file of ['conversation-state.js','feishu-help.js','server.js','core/cluster.js','http/web-assets.js','package.json']) assert.equal(require('../http/web-assets').webChange(file),false);
  git(remote,'mv','conversation-state.js','themes/a.css');
  const moved = change('panel.css','\n'); await installer.github(base,true);
  assert.equal(await components.canSwitch(base,moved),false);
  if (process.platform !== 'win32') {
    fs.symlinkSync('dark.css',path.join(remote,'themes','b.css'));
    const link = change('panel.css','\n'); await installer.github(base,true);
    assert.equal(await components.classify(moved,link),false);
  }
});

test('execution directory rejects live and ambiguous owners, reclaims a proven dead one', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'execution-owner-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const release = claimExecution(dir); assert.throws(()=>claimExecution(dir),{code:'EBUSY'}); release();
  const lock = path.join(dir,'.execution-owner'); fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock,'unknown'),''); assert.throws(()=>claimExecution(dir),{code:'EBUSY'});
  fs.renameSync(path.join(lock,'unknown'),path.join(lock,'2000000000-'+'a'.repeat(24)));
  const next = claimExecution(dir); release(); assert.throws(()=>claimExecution(dir),{code:'EBUSY'}); next();
});


test('rolling runtime update keeps checkout unchanged while busy or unknown and rechecks after drain', async t => {
  const {dir,root,base,components,change,web,installer} = fixture(t);
  await web.start(base);
  let busy, restart = 0;
  const drains = [];
  const node = createNodeUpdater({dir,root,components,commit:base,busy:()=>busy,pollMs:10,log:{},
    restart:()=>restart++, setDraining:value=>{drains.push(value);if (drains.length===1) busy=['racing'];} });
  t.after(()=>node.stop());
  const target=change('conversation-state.js','\n'); await installer.github(base,true);
  assert.equal((await node.update({target,rolloutId:'one'})).deferred,true);
  assert.equal(await installer.head(),base);
  await node.rollback({target,to:base,rolloutId:'one'});
  assert.equal((await node.status()).phase,'rolled_back');
  busy=['task']; await node.update({target,rolloutId:'two'});
  assert.equal(await installer.head(),base); busy=[];
  for (let i=0;i<100 && !drains.length;i++) await sleep(20);
  assert.deepEqual(drains,[true,false]); assert.equal(await installer.head(),base);
  busy=[];
  for (let i=0;i<150 && !restart;i++) await sleep(20);
  assert.equal(restart,1); assert.equal(await installer.head(),target);
});

test('a dedicated proxy release waits only for its stream, then checks the loaded generation', async t => {
  let active=1, generation=3, current;
  const proxy={processStatus:()=>({active,ready:true,pid:32,generation,build:{gitCommit:current}}),
    restart:async ({expected})=>{assert.equal(active,0);generation++;current=expected;}};
  const {root,dir,base,components,change,installer}=fixture(t,{proxy,proxyBusy:()=>!!active});
  current=base;
  const node=createNodeUpdater({dir,root,components,commit:base,busy:()=>['task'],pollMs:10});
  t.after(()=>node.stop());
  const target=change('core/proxy-process-worker.js','// isolated\n'); await installer.github(base,true);
  const result=await node.update({target,rolloutId:'outbound'});
  assert.equal(result.component,'proxy');assert.equal(result.deferred,true);
  assert.equal(await installer.head(),base); active=0;
  for (let i=0;i<150 && generation===3;i++) await sleep(20);
  assert.equal((await node.status()).phase,'confirmed');assert.equal(current,target);assert.equal(generation,4);
});

test('full restart verification requires all active children, not just the daemon Git version', () => {
  const {componentsLoaded} = require('../scripts/deploy');
  const commit='1'.repeat(40), build={gitCommit:commit,protocolVersion:2};
  const live={build,ready:true,pid:10}, idle={state:'idle',pid:null,ready:false};
  const health={build,ready:true,components:{web:live,execution:live,coordination:live,im:idle,proxy:idle}};
  assert.ok(componentsLoaded(health,commit));
  health.components.web={...live,build:{...build,gitCommit:'2'.repeat(40)}};
  assert.equal(componentsLoaded(health,commit),false);
  delete health.components.web;
  assert.equal(componentsLoaded(health,commit),false);
});
