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
  // Match the real entrypoint's Git mode, even on filesystems without an execute bit.
  git(remote,'config','core.fileMode','false');
  fs.writeFileSync(path.join(remote,'server.js'),'// original\n');
  git(remote,'add','--chmod=+x','server.js');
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
  assert.equal(await components.canStageWeb(base,moved),false);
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

test('a Web release with fix notes and tests switches during a task, but shared scripts still block',async t=>{
  const {web,base,components,remote,change,installer}=fixture(t);
  await web.start(base);
  fs.mkdirSync(path.join(remote,'docs/fixes'),{recursive:true});
  fs.mkdirSync(path.join(remote,'tests'));
  fs.writeFileSync(path.join(remote,'docs/fixes/example.md'),'notes');
  fs.writeFileSync(path.join(remote,'tests/feature.test.js'),'// fixture');
  const target=change('panel.css','\n/* theme */');
  await installer.github(base,true);
  assert.equal(await components.canSwitch(base,target),'web');
  const shared=change('conversation-state.js','\n');
  await installer.github(base,true);
  assert.equal(await components.canSwitch(base,shared),false);
  assert.equal(await components.canStageWeb(base,shared),false);
});

test('executable entrypoints permit only Web staging, not a component release',async t=>{
  const {remote,git,change,base,components,installer}=fixture(t);
  const server=change('server.js','// changed\n');
  const mixed=change('panel.css','\n');
  fs.mkdirSync(path.join(remote,'macos'));
  fs.writeFileSync(path.join(remote,'macos/build.sh'),'exit 1');
  git(remote,'add','--chmod=+x','macos/build.sh');
  const scripts=change('index.html','\n');
  fs.writeFileSync(path.join(remote,'themes/new.css'),'/* test */');
  git(remote,'add','--chmod=+x','themes/new.css');
  const executableWeb=change('index.html','\n');
  await installer.github(base,true);
  assert.match(git(remote,'diff','--raw',base,server),/^:100755 100755 /);
  assert.match(git(remote,'diff','--raw',mixed,scripts),/:000000 100755 /);
  assert.equal(await components.canStageWeb(base,server),false);
  assert.equal(await components.canSwitch(base,mixed),false);
  assert.equal(await components.classify(mixed,scripts),false);
  assert.equal(await components.canStageWeb(base,executableWeb),false);
  assert.equal(await components.canStageWeb(base,mixed),true);
  assert.equal(await components.canStageWeb(base,scripts),true);
});

test('local tool metadata alone does not block staging, but worker edits still do',async t=>{
  const {root,base,change,components,installer}=fixture(t);
  const webOnly=change('panel.css','\n');
  const target=change('core/job.js','// execution');
  await installer.github(base,true);
  fs.mkdirSync(path.join(root,'.claude'));
  fs.writeFileSync(path.join(root,'.claude/local'),'keep');
  assert.equal(await components.canStageWeb(base,target),true);
  assert.equal(await components.canSwitch(base,webOnly),'web');
  fs.appendFileSync(path.join(root,'http/web-worker.js'),'// local');
  await assert.rejects(components.canStageWeb(base,target),/工作区/);
});

test('mixed Git release serves pinned assets while busy, preserves execution and later restarts once',async t=>{
  const {web,dir,base,components,change,installer,build,remote,git,root}=fixture(t);
  await web.start(base);
  const before=web.processStatus();
  fs.appendFileSync(path.join(remote,'server.js'),'throw Error("must not execute")');
  fs.mkdirSync(path.join(remote,'macos'));
  for (const name of ['build.sh','test.sh']) {
    fs.writeFileSync(path.join(remote,'macos',name),'exit 1');
    git(remote,'add','--chmod=+x','macos/'+name);
  }
  fs.mkdirSync(path.join(root,'.claude'));
  const local=path.join(root,'.claude/local');
  fs.writeFileSync(local,'keep');
  const target=change('index.html','\n<!-- staged fixture -->');
  let busy=true, restarts=0;
  const updates=createPanelUpdates({dir,components,build,installer,busy:()=>busy?['running']:[],
    restart:()=>{restarts++;}});
  t.after(()=>updates.stop());
  await updates.check(true);updates.apply(target);
  for(let n=0;n<300&&web.processStatus().pid===before.pid&&updates.status().job.phase!=='failed';n++)await sleep(30);
  const state=updates.status();
  assert.equal(state.job.phase,'queued',state.job.error);
  assert.equal(state.web.commit,target);
  assert.deepEqual(state.blockers,['running']);
  assert.notEqual(web.processStatus().pid,before.pid);
  assert.notEqual(state.web.id,before.assetId);
  assert.equal(state.current.commit,base);
  assert.equal(components.status().execution.build.gitCommit,base);
  assert.equal(await installer.head(),base);
  assert.equal(restarts,0);
  assert.throws(()=>reserveDeployment(dir),{status:409});
  const server=require('node:http').createServer((req,res)=>web.serve(res,'/page')).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await require('node:events').once(server,'listening');
  const html=await (await fetch('http://127.0.0.1:'+server.address().port)).text();
  assert.ok(html.includes('staged fixture')&&html.includes(state.web.id));
  busy=false;
  for(let n=0;n<300&&!restarts;n++)await sleep(30);
  assert.equal(restarts,1,updates.status().job.error);
  assert.equal(await installer.head(),target);
  assert.equal(fs.readFileSync(local,'utf8'),'keep');
  await web.restart(target);
  assert.equal(web.processStatus().assetId,state.web.id);
});

test('incompatible Web contracts and malformed staged assets keep the live generation',async t=>{
  const {web,base,components,remote,change,installer}=fixture(t);
  await web.start(base);
  const before=web.processStatus(), file=path.join(remote,'index.html'), html=fs.readFileSync(file,'utf8');
  fs.writeFileSync(file,html.replace('name="panel-api" content="1"','name="panel-api" content="2"'));
  const incompatible=change('index.html','\n');
  await installer.github(base,true);
  assert.equal(await components.canSwitch(base,incompatible),false);
  assert.equal(await components.canStageWeb(base,incompatible),false);
  fs.writeFileSync(file,html.replace('id="panelThemes"','id="absent"'));
  const broken=change('server.js','// mixed');
  await installer.github(base,true);
  await assert.rejects(components.stageWeb('git',base,broken),/Web/);
  assert.equal(web.processStatus().pid,before.pid);
  assert.equal(web.processStatus().assetId,before.assetId);
  assert.equal(await installer.head(),base);
});

test('npm UI snapshot uses the installed renderer and requires unchanged shared modules',async t=>{
  const {web,base,components,remote,dir,installer}=fixture(t);
  await web.start(base);
  const prepare=async()=>remote;
  const before=web.processStatus();
  fs.appendFileSync(path.join(remote,'panel.css'),'/* npm */');
  assert.ok(await components.stageWeb('npm','1.1.0','1.2.0',prepare));
  assert.equal(components.webStatus().commit,'1.2.0');
  assert.notEqual(components.webStatus().id,before.assetId);
  fs.appendFileSync(path.join(remote,'feishu-help.js'),'// shared');
  assert.equal(await components.stageWeb('npx','1.1.0','1.3.0',prepare),false);
  assert.equal(components.webStatus().commit,'1.2.0');
  assert.equal(components.release(),base);
  assert.equal(await installer.head(),base);
});
