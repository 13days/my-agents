const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createWorkspaces } = require('../core/workspaces');
function fixture(t, self = 'mac') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-workspaces-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const resolved = [];
  const hosts = { mac: { homeDir: () => '/Users/test', resolveDir: async value => { resolved.push(['mac', value]); if (!value.startsWith('/Users/')) throw Error('missing'); return value; } }, linux: { homeDir: () => '/home/test', resolveDir: async value => { resolved.push(['linux', value]); if (!value.startsWith('/home/')) throw Error('missing'); return value; } } };
  const store = createWorkspaces({ dir, selfId: () => self, machines: () => Object.keys(hosts).map(id => ({ id, label: id, online: true })), hostFor: id => hosts[id] });
  return { dir, store, hosts, resolved };
}
test('project mappings validate paths on their own machine and resolve after a leader move', async t => {
  const f = fixture(t, 'linux');
  await f.store.save({ defaults: { mac: '/Users/test/work', linux: '/home/test/work' }, projects: [{ id: 'app', name: 'App', paths: { mac: '/Users/test/app', linux: '/home/test/app' } }] });
  assert.deepEqual(f.resolved, [['mac','/Users/test/work'],['linux','/home/test/work'],['mac','/Users/test/app'],['linux','/home/test/app']]);
  assert.deepEqual(f.store.resolve({ machineId: 'mac', workspaceId: 'app' }), { machineId: 'mac', node: 'mac', cwd: '/Users/test/app', workspaceId: 'app' });
  assert.deepEqual(f.store.resolve({ machineId: 'linux', workspaceId: 'app' }), { machineId: 'linux', node: 'local', cwd: '/home/test/app', workspaceId: 'app' });
  assert.deepEqual(f.store.resolve({ machineId: 'linux' }, { machineId: 'mac', project: '/Users/test/app' }), { machineId: 'mac', node: 'mac', cwd: '/Users/test/app' });
});
test('foreign paths fail without rewriting or creating directories', async t => {
  const f = fixture(t);
  await assert.rejects(f.store.save({ defaults: { linux: '/Users/test/app' }, projects: [] }), /linux.*missing/);
  assert.deepEqual(f.store.read(), { defaults: {}, projects: [] });
});
test('an unchanged path can be retained while its machine is offline', async t => {
  const f = fixture(t);
  await f.store.save({ defaults: { linux: '/home/test' }, projects: [] });
  f.hosts.linux = null;
  await f.store.save({ defaults: { linux: '/home/test' }, projects: [] });
  await assert.rejects(f.store.save({ defaults: { linux: '/home/other' }, projects: [] }), /未连接/);
});

test('offline execution follows the valid leader using project mappings; manual selection remains explicit', async t => {
  const f = fixture(t, 'linux');
  await f.store.save({ defaults: {}, projects: [{ id:'app',name:'App',paths:{mac:'/Users/test/app',linux:'/home/test/app'} }] });
  const store=createWorkspaces({dir:f.dir,selfId:()=> 'linux',machines:()=>[{id:'mac',online:false},{id:'linux',online:true}],hostFor:id=>f.hosts[id],leaderId:()=> 'linux'});
  const owner={machineId:'mac',project:'/Users/test/app'};
  const target=store.resolve({sessionId:'saved-session',machineId:'mac'},owner);
  assert.equal(target.machineId,'linux');assert.equal(target.cwd,'/home/test/app');assert.equal(target.handoff.reason,'offline');
  assert.throws(()=>store.resolve({machineId:'mac',allowFailover:false},owner),/离线/);
  assert.throws(()=>store.resolve({machineId:'mac'}, {...owner,worktree:{repository:'/Users/test/app',branch:'task'}}),/独立工作区/);
  assert.equal(store.resolve({switchMachine:true,machineId:'linux',workspaceId:'app'},owner).handoff.reason,'manual');
  assert.throws(()=>store.resolve({machineId:'mac'}, {...owner,project:'/Users/test/missing'}),/项目文件夹.*linux.*路径/);
});

test('new tasks share a stable default machine, explicit selections and existing conversations take precedence', async t => {
  const { dir, store, hosts } = fixture(t);
  const app = { id: 'app', name: 'App', paths: { mac: '/Users/test/app', linux: '/home/test/app' } };
  await store.save({ projects: [app], defaults: {} });
  await store.save({ defaultMachine: 'linux' });
  assert.equal(store.resolve({ workspaceId: 'app' }).cwd, '/home/test/app');
  assert.equal(store.resolve({ cwd: '/Users/test/app' }).cwd, '/home/test/app');
  assert.throws(() => store.resolve({ cwd: '/Users/test/unmapped' }), /明确指定执行机器/);
  assert.equal(store.resolve({ node: 'local' }).machineId, 'mac');
  assert.equal(store.resolve({}, { machineId: 'mac', project: '/Users/test/app' }).cwd, '/Users/test/app');
  await assert.rejects(store.save({ defaultMachine: 'missing' }), /执行机器/);
  await Promise.all([store.save({ projects: [app], previousProjects: [app] }), store.save({ directory: { machineId: 'linux', path: '/home/test/work' } })]);
  assert.deepEqual(store.read(), { projects: [app], defaults: { linux: '/home/test/work' }, defaultMachine: 'linux' });
  await assert.rejects(store.save({ projects: [], previousProjects: [] }), { status: 409 });
  assert.equal(createWorkspaces({ dir, selfId: () => 'mac', machines: () => [{ id: 'linux', online: true }], hostFor: id => hosts[id] }).resolve().cwd, '/home/test/work');
  await store.save({ defaultMachine: '' });
  assert.equal(store.resolve().machineId, 'mac');
});

test('removeProject compares the mapped project, keeps other settings and remembers every removed root offline', async t => {
  const {store,hosts,resolved} = fixture(t);
  const app = {id:'app',name:'App',paths:{mac:'/Users/test/app/',linux:'/home/test/app'}};
  const other = {id:'other',name:'Other',paths:{mac:'/Users/other/app'}};
  const defaults = {mac:'/Users/test/app/'};
  await store.save({projects:[app,other],defaults});
  await store.save({defaultMachine:'mac'});
  hosts.linux = null;
  resolved.length = 0;
  for (const snapshot of [{...app,paths:{mac:app.paths.mac}},{...app,name:'Old'}]) {
    await assert.rejects(store.save({removeProject:snapshot}), {status:409});
  }
  await assert.rejects(store.save({removeProject:{machineId:'mac',path:'/Users/test/app'}}), {status:409});
  assert.deepEqual(store.read().projects,[app,other]);
  await store.save({removeProject:app});
  assert.deepEqual(store.read(),{projects:[other],defaults,defaultMachine:'mac',removedDirectories:[
    {machineId:'mac',path:'/Users/test/app'},{machineId:'linux',path:'/home/test/app'}
  ]});
  assert.deepEqual(resolved,[]);
  assert.throws(()=>store.resolve({workspaceId:'app'}),/不存在/);
  assert.equal(store.resolve({}, {machineId:'mac',project:'/Users/test/app'}).cwd,'/Users/test/app');
  await assert.rejects(store.save({projects:[app,other],previousProjects:[app,other]}),{status:409});
  await store.save({projects:[other,{...app,id:'new',paths:{mac:'/Users/test/app'}}],previousProjects:[other]});
  assert.deepEqual(store.read().removedDirectories,[{machineId:'linux',path:'/home/test/app'}]);
});

test('removeProject scopes inferred entries to an exact machine and path and refuses ambiguous writes', async t => {
  const {store,resolved} = fixture(t);
  const root = {machineId:'mac',path:'/Users/test/app'};
  for (const removeProject of [null,{}, {id:'app'}, {...root,path:''}, {...root,path:'\n'}, {...root,machineId:'local'}]) {
    await assert.rejects(store.save({removeProject}),{status:400});
  }
  await assert.rejects(store.save({removeProject:root,projects:[]}),{status:400});
  await store.save({removeProject:root});
  await store.save({removeProject:{...root,path:root.path+'//'}});
  assert.deepEqual(store.view().config.removedDirectories,[root]);
  assert.deepEqual(resolved,[]);
  await store.save({projects:[{id:'app',name:'App',paths:{mac:root.path}}]});
  assert.deepEqual(store.read().removedDirectories || [],[]);
});

test('a concurrent directory check cannot resurrect a deleted mapping or suppress a shared root', async t => {
  const {store,hosts}=fixture(t);
  const app={id:'app',name:'App',paths:{mac:'/Users/test/app'}};
  const shared={...app,id:'shared',name:'Shared'};
  await store.save({projects:[app,shared]});
  let finish;
  hosts.mac.resolveDir = value => new Promise(resolve=>{finish=()=>resolve(value);});
  const pending=store.save({projects:[{...app,paths:{mac:'/Users/test/new'}},shared],previousProjects:[app,shared]});
  await store.save({removeProject:app});
  finish();
  await assert.rejects(pending,{status:409});
  assert.deepEqual(store.read(),{defaults:{},projects:[shared]});
});

test('a legacy runner verifies manual paths on the selected node and preserves real lookup errors', async () => {
  const { browseHost } = require('../hosts/directories');
  const host = { listDirectories: async () => { throw Error('未知方法：host.listDirectories'); }, resolveDir: async p => p === '~' ? '/home/dev' : Promise.reject(Error('目录不存在')) };
  assert.deepEqual(await browseHost(host, { dir:'~', offset:0 }, () => ''), { cwd:'/home/dev', manual:true });
  await assert.rejects(browseHost(host, { dir:'/missing', offset:0 }, () => ''), /目录不存在/);
  await assert.rejects(browseHost(host, { dir:'relative', offset:0 }, () => ''), /绝对目录/);
  host.listDirectories = async () => { throw Error('EACCES'); };
  await assert.rejects(browseHost(host, { dir:'~', offset:0 }, () => assert.fail()), /EACCES/);
});
