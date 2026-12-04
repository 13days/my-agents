const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createSessionPins } = require('../core/session-pins');
const { createSessionFolders } = require('../core/session-folders');

test('pin preferences survive reload, apply to remote sessions and accept repeated updates', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-pins-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pins = createSessionPins(dir), id = 'remote-session';
  const first = pins.set({ id, pinned: true });
  assert.ok(first.pinnedAt > 0);
  assert.deepEqual(pins.set({ id, pinned: true }), first);
  assert.equal(createSessionPins(dir).read()[id], first.pinnedAt);
  const favorites = createSessionPins(dir, 'favorite');
  const saved = favorites.set({ id, favorite: true });
  assert.ok(saved.favoriteAt > 0);
  assert.equal(createSessionPins(dir, 'favorite').read()[id], saved.favoriteAt);
  assert.deepEqual(pins.set({ id, pinned: false }), { pinnedAt: 0 });
  assert.deepEqual(favorites.set({ id, favorite: true }), saved);
  assert.deepEqual(favorites.set({ id, favorite: false }), { favoriteAt: 0 });
  assert.deepEqual(pins.set({ id, pinned: false }), { pinnedAt: 0 });
  assert.deepEqual(pins.read(), {});
  assert.throws(() => pins.set({ id, pinned: 'false' }));
  assert.throws(() => pins.set({ id: '../unsafe', pinned: true }));
  assert.ok(!fs.existsSync(path.join(dir, 'panel-sessions.json')));
});

function fixture(t, persisted) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'session-folders-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  if (persisted) fs.writeFileSync(path.join(dir,'panel-session-favorites.json'),JSON.stringify(persisted));
  return { store:createSessionFolders(dir), reload:()=>createSessionFolders(dir).snapshot() };
}

test('the permanent favorites folder supports moves and handoffs and survives an empty reload', t => {
  const {store,reload} = fixture(t);
  const {folders:[initial], defaultFolderId} = store.snapshot();
  assert.equal(initial.name,'收藏');
  assert.equal(initial.id,defaultFolderId);
  const {folders} = store.edit({action:'create',name:'交付'});
  const other = folders.find(row=>row.name==='交付');
  const sessions = ['old-stage','next-stage'];
  const saved = store.favorites.set({id:sessions[1],favorite:true});
  assert.ok(saved.favoriteAt > 0);
  const grouped = store.edit({action:'move',id:defaultFolderId,sessions});
  assert.deepEqual(grouped.locations,{'old-stage':defaultFolderId});
  assert.deepEqual(grouped.marks,{'old-stage':saved.favoriteAt});
  assert.equal(store.edit({action:'move',id:defaultFolderId,sessions}).revision,grouped.revision);
  const moved = store.edit({action:'move',id:other.id,sessions});
  assert.deepEqual(moved.locations,{'old-stage':other.id});
  assert.deepEqual(moved.marks,{});
  assert.deepEqual(store.edit({action:'remove',sessions}),moved);
  assert.throws(()=>store.edit({action:'move',id:'absent',sessions}));
  assert.throws(()=>store.edit({action:'rename',id:initial.id,name:'待读'}),/默认文件夹/);
  assert.throws(()=>store.edit({action:'delete',id:initial.id}),/默认文件夹/);
  store.edit({action:'rename',id:other.id,name:'已交付'});
  assert.equal(reload().folders[1].name,'已交付');
  const returned = store.edit({action:'move',id:'',sessions});
  assert.deepEqual(returned.locations,{'old-stage':defaultFolderId});
  assert.deepEqual(store.edit({action:'unfile',sessions}).marks,{});
  store.edit({action:'delete',id:other.id});
  assert.deepEqual(reload().folders,[initial]);
});

for (const [version, previous] of [
  ['nested',{placements:{'old-stage':{folder:'folder-a',at:10},'root-else':{folder:'folder-a',at:1}}}],
  ['independent',{locations:{'old-stage':'folder-a','only-folder':'folder-a'}}],
]) {
  test('migrates '+version+' favorites, keeping explicit folders ahead of favorite marks', t => {
    const marks = {'old-stage':10,'next-stage':20,'root-else':30};
    const {store,reload} = fixture(t,{...marks,'@folders':{revision:3,folders:[{id:'folder-a',name:'项目'}],...previous}});
    const state = store.snapshot();
    assert.equal(state.folders.length,2);
    assert.equal(state.locations['old-stage'],'folder-a');
    assert.deepEqual(state.marks,{'next-stage':20,'root-else':30});
    assert.equal(state.locations['next-stage'],state.defaultFolderId);
    assert.equal(state.locations['root-else'],state.defaultFolderId);
    if (version==='independent') assert.equal(state.locations['only-folder'],'folder-a');
    const changed = store.edit({action:'remove',sessions:['old-stage','next-stage']});
    assert.equal(changed.locations['old-stage'],'folder-a');
    assert.deepEqual(changed.marks,{'root-else':30});
    assert.deepEqual(reload(),changed);
  });
}

test('reuses an existing same-name folder without duplicating it or its sessions', t => {
  const folder = {id:'folder-a',name:'收藏'};
  const {store,reload} = fixture(t,{'star-only':42,'@folders':{folders:[folder],locations:{'folder-only':folder.id}}});
  const initial = store.snapshot();
  assert.deepEqual(initial.folders.map(({id,name})=>({id,name})),[folder]);
  assert.equal(initial.defaultFolderId,folder.id);
  assert.equal(initial.marks['star-only'],42);
  assert.ok(initial.marks['folder-only'] > 0);
  assert.deepEqual(reload(),initial);
  assert.throws(()=>store.edit({action:'delete',id:folder.id}),/默认文件夹/);
  assert.deepEqual(store.edit({action:'create',name:'收藏'}).folders,initial.folders);
});

test('old empty folder lists restore all legacy favorites in storage and in the browser catalog', t => {
  const marks = Object.fromEntries(Array.from({length:9},(_,i)=>['session-'+i,i+1]));
  const old = {revision:0, folders:[], locations:{}};
  const {store} = fixture(t,{...marks,'@folders':old});
  const next = store.snapshot();
  assert.deepEqual(next,require('../conversation-state').sessionFolderCatalog({...old,marks}));
  assert.deepEqual(next.locations,Object.fromEntries(Object.keys(marks).map(id=>[id,next.defaultFolderId])));
  assert.equal(next.folders[0].name,'收藏');
});

test('a previously renamed or deleted default keeps custom membership and seeds visible Favorites', t => {
  for (const folders of [[],[{id:'favorites',name:'稍后看'}]]) {
    const previous = folders[0];
    const {store} = fixture(t,{'old-stage':7,'@folders':{folders, defaultFolderId:previous?.id || null, locations:previous ? {'old-stage':previous.id} : {}}});
    const next = store.snapshot();
    assert.equal(next.folders[0].name,'收藏');
    assert.equal(next.locations['old-stage'],previous?.id || next.defaultFolderId);
    if (previous) assert.deepEqual(next.folders[1],previous);
  }
});
