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

test('folders keep legacy favorites and move all stages of a handoff atomically', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'session-folders-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'panel-session-favorites.json');
  fs.writeFileSync(file,JSON.stringify({'old-stage':10,'next-stage':20,'root-else':30}));
  const favorites = createSessionPins(dir,'favorite');
  const created = favorites.edit({action:'create',name:'产品需求',sessions:['old-stage','next-stage']});
  const id = created.folders[0].id;
  assert.deepEqual(created.locations,{'old-stage':id});
  assert.deepEqual(created.marks,{'old-stage':20,'root-else':30});
  assert.equal(favorites.edit({action:'create',name:'产品需求',sessions:['old-stage','next-stage']}).revision,created.revision);
  assert.throws(()=>favorites.edit({action:'move',id:'absent',sessions:['old-stage']}));
  assert.deepEqual(createSessionPins(dir,'favorite').snapshot(),created);
  favorites.edit({action:'rename',id,name:'需求'});
  favorites.set({id:'old-stage',favorite:true});
  assert.equal(favorites.snapshot().locations['old-stage'],id);
  favorites.edit({action:'delete',id});
  assert.deepEqual(favorites.read(),created.marks);
  assert.deepEqual(favorites.snapshot().locations,{});
  favorites.edit({action:'remove',sessions:['old-stage','next-stage']});
  assert.deepEqual(favorites.read(),{'root-else':30});
});
