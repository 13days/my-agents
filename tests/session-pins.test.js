const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createSessionPins } = require('../core/session-pins');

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

test('folder assignments and favorites are independent across handoffs, deletes and reloads', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-folders-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const store = createSessionPins(dir, 'favorite');
  const sessions = ['old-stage','next-stage'];
  const created = store.edit({action:'create', name:'产品需求', sessions:['next-stage']});
  const id = created.folders[0].id;
  assert.deepEqual(created.marks, {});
  assert.deepEqual(created.locations, {'next-stage':id});
  const moved = store.edit({action:'move', id, sessions});
  assert.deepEqual(moved.locations, {'old-stage':id});
  assert.equal(store.edit({action:'move', id, sessions}).revision, moved.revision);
  const saved = store.set({id:'next-stage',favorite:true});
  assert.ok(saved.favoriteAt > 0);
  store.edit({action:'favorite', sessions});
  assert.deepEqual(store.read(), {'old-stage':saved.favoriteAt});
  store.set({id:'old-stage',favorite:false});
  assert.deepEqual(store.snapshot().locations, moved.locations);
  store.edit({action:'rename', id, name:'需求'});
  assert.throws(() => store.edit({action:'move', id:'absent', sessions}));
  store.edit({action:'unfile', sessions});
  assert.deepEqual(store.snapshot().locations, {});
  store.edit({action:'move', id, sessions});
  store.edit({action:'favorite', sessions});
  store.edit({action:'move', id, sessions:['folder-only']});
  assert.deepEqual(createSessionPins(dir,'favorite').snapshot(), store.snapshot());
  store.edit({action:'delete', id});
  assert.deepEqual(store.snapshot().locations, {});
  assert.deepEqual(Object.keys(store.read()), ['old-stage']);
  const legacyMove = store.edit({action:'move', id:'', sessions:['folder-only']});
  assert.ok(legacyMove.marks['folder-only']);
});

test('upgrading nested folders preserves saved conversations, favorites and only current placements', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'older-folders-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const folders = [{id:'folder-a', name:'项目'}];
  const marks = {'old-stage':10, 'next-stage':20, 'root-else':30};
  fs.writeFileSync(path.join(dir, 'panel-session-favorites.json'), JSON.stringify({...marks, '@folders':{
    revision:3, folders, placements:{'old-stage':{folder:'folder-a',at:10}, 'root-else':{folder:'folder-a',at:1}}
  }}));
  const store = createSessionPins(dir,'favorite');
  assert.deepEqual(store.snapshot(), {revision:3, folders, marks, locations:{'old-stage':'folder-a'}});
  store.edit({action:'remove', sessions:['old-stage','next-stage']});
  assert.deepEqual(createSessionPins(dir,'favorite').snapshot(), {
    revision:4, folders, marks:{'root-else':30}, locations:{'old-stage':'folder-a'}
  });
});
