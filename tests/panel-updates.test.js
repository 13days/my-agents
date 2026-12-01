const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createInstaller, createPanelUpdates, newerRelease } = require('../core/panel-updates');
const { createUpdateNotices } = require('../core/update-notices');
const pkg = require('../package.json');
const day = 86400000;
function temp(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'panel-updates-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('stable npm versions sort numerically, including an installed prerelease', () => {
  assert.ok(newerRelease('1.10.0','1.9.9'));
  assert.ok(newerRelease('1.2.0','1.2.0-rc.2'));
  assert.ok(!newerRelease('1.2.0','1.2.0+build'));
  assert.ok(!newerRelease('1.2.8','1.11.0'));
  assert.throws(() => newerRelease('other','1.1.0'));
});
test('version checks coalesce and cache, a failed secondary source does not hide the npm update', async t => {
  let checks = 0, restarts = 0, installs = 0, busy = true, finish;
  const dir = temp(t), build = { version:'1.0.0', gitCommit:'' };
  const installer = { source:async () => 'npm', github:async () => { throw Error('offline'); },
    npm:async () => { checks++; return { value:'1.1.0', newer:true }; },
    install: async () => { installs++; await new Promise(resolve => { finish = resolve; }); } };
  const updates = createPanelUpdates({ dir, build, installer, busy:() => busy, restart:() => { restarts++; } });
  const [a,b] = await Promise.all([updates.check(),updates.check(true)]);
  assert.equal(a.target,b.target); assert.equal(a.github.error,'offline');
  await updates.check(true); assert.equal(checks,1);
  assert.throws(() => updates.apply('1.2.0'),/检查/);
  assert.throws(() => updates.apply(a.target),/任务/);
  busy = false; assert.equal(updates.apply(a.target).job.phase,'installing');
  assert.throws(() => updates.apply(a.target),/进行/);
  await new Promise(setImmediate); assert.equal(installs,1);
  finish(); await new Promise(setImmediate);
  assert.equal(restarts,1); assert.equal(updates.status().job.phase,'restarting');
  assert.equal(createPanelUpdates({ dir, build }).status().job.phase,'failed');
  assert.equal(createPanelUpdates({ dir, build:{...build, version:a.target} }).status().job.phase,'done');
});
test('GitHub installation fast-forwards the reviewed main commit and keeps unrelated edits', async t => {
  const dir = temp(t), remote = path.join(dir,'origin'), root = path.join(dir,'panel');
  fs.mkdirSync(remote);
  const git = (cwd,...args) => execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-C',cwd,...args], {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git(remote,'init','-b','main'); fs.writeFileSync(path.join(remote,'a'),'original'); fs.writeFileSync(path.join(remote,'b'),'base');
  git(remote,'add','.');git(remote,'commit','-m','old');
  git(dir,'clone',remote,root);
  const base = git(root,'rev-parse','HEAD');
  git(root,'remote','set-url','origin',pkg.repository.url);
  fs.writeFileSync(path.join(remote,'b'),'new');
  git(remote,'commit','-am','new'); const target = git(remote,'rev-parse','HEAD');
  const installer = createInstaller({root, run: async (cmd,args) => {
    assert.equal(cmd,'git');
    return git(root,...args.map(value => value === pkg.repository.url ? remote : value));
  }});
  assert.equal(await installer.source(),'git');
  assert.deepEqual(await installer.github(base,true),{value:target,newer:true});
  assert.equal(git(root,'rev-parse','HEAD'),base);
  fs.writeFileSync(path.join(root,'a'),'local');
  fs.writeFileSync(path.join(root,'b'),'conflict');
  await assert.rejects(installer.install('git',target,{gitCommit:base}));
  assert.equal(fs.readFileSync(path.join(root,'b'),'utf8'),'conflict');
  fs.writeFileSync(path.join(root,'b'),'base');
  await installer.install('git',target,{gitCommit:base});
  assert.equal(git(root,'rev-parse','HEAD'),target); assert.equal(fs.readFileSync(path.join(root,'a'),'utf8'),'local');
});
test('npm and npx update their own installation and verify the installed package', async t => {
  const dir = temp(t), pack = require('../package.json').name;
  for (const kind of ['npm','npx']) {
    const prefix = path.join(dir, kind === 'npx' ? '_npx/hash' : 'global');
    const modules = path.join(prefix, 'node_modules'), root = path.join(modules,pack);
    fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(prefix,'package.json'),'{}');
    let calls = 0;
    const installer = createInstaller({root,run: async (cmd,args) => {
      assert.equal(cmd,'npm');
      if (args[0] === 'root') return modules;
      assert.equal(args[0],'install');assert.equal(args.at(-1),pack + '@1.1.0');
      if (kind === 'npx') assert.ok(args.includes(prefix)); else assert.ok(args.includes('--global'));
      fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({version: ++calls === 1 ? '1.0.0' : '1.1.0'}));
    }});
    assert.equal(await installer.source(),kind);
    await assert.rejects(installer.install(kind,'1.1.0',{version:'1.0.0'}),/版本/);
    await installer.install(kind,'1.1.0',{version:'1.0.0'});
  }
});
test('one rolling daily allowance survives a restart, a channel change and a lost acknowledgment', async t => {
  const dir = temp(t); let time = 10, deliveries = 0, connected = false, fail = false;
  const options = {dir,cluster:{canStart:()=>true,status:()=>({})},now:()=>time,
    recipient:()=> connected ? async () => {deliveries++; if(fail) throw Error('timeout');} : null};
  let send = createUpdateNotices(options);
  const msg = target => ({source:'npm',target});
  await send(msg('1.1.0'));assert.equal(deliveries,0);
  connected = true;await Promise.all([send(msg('1.1.0')),send(msg('1.1.0'))]);assert.equal(deliveries,1);
  send = createUpdateNotices(options);time += day - 1;await send(msg('1.2.0'));assert.equal(deliveries,1);
  time++;await send(msg('1.1.0'));await send(msg('1.3.0'));assert.equal(deliveries,2);
  time += day;await send(msg('1.3.0'));assert.equal(deliveries,2);
  fail=true;await assert.rejects(send(msg('1.4.0')),/timeout/);assert.equal(deliveries,3);
  send=createUpdateNotices(options);await send(msg('1.5.0'));assert.equal(deliveries,3);
});
test('an IM leader change cannot spend the same daily allowance on a different release', async t => {
  const ids = ['a','b','c'], handlers = new Map(), offline = new Set(['c']);
  let leader='a', count=0, time=123;
  const sends = ids.map(id => createUpdateNotices({dir:temp(t),now:()=>time,
    cluster:{canStart:()=>leader===id,status:()=>({nodeId:id,leader,members:ids.map(id=>({id}))})},
    network:{handle:(k,f)=>handlers.set(id,f),call:async (to,k,data)=>{if(offline.has(to))throw Error();return handlers.get(to)(id,data);}},
    recipient:()=>async()=>{count++;}}));
  await sends[0]({source:'git',target:'one'});assert.equal(count,1);
  offline.clear();offline.add('a');leader='c';
  await sends[2]({source:'git',target:'two'}); assert.equal(count,1);
  await sends[0]({source:'git',target:'three'});assert.equal(count,1);
  time+=day+60001;await sends[2]({source:'git',target:'two'});assert.equal(count,2);
});
