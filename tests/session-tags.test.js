const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createSessionTags } = require('../core/session-tags');

test('labels persist across sessions, stages and independent writers', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-tags-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const a = createSessionTags(dir), b = createSessionTags(dir);
  const root = 'old-session', stage = 'new-session', other = 'other-session';
  const tag = a.apply({ action:'create', name:' 产品需求 ', sessions:[stage] }).tags[0];
  const second = b.apply({ action:'create', name:'Review', sessions:[root] }).tags[1];
  assert.equal(a.apply({ action:'create', name:'Ｒｅｖｉｅｗ', sessions:[root] }).revision, 2);
  a.apply({ action:'attach', id:tag.id, sessions:[other] });
  const merged = b.apply({ action:'attach', id:tag.id, sessions:[root,stage] });
  assert.deepEqual(merged.tags[0].sessions,[other,root]);
  assert.equal(a.apply({ action:'attach', id:tag.id, sessions:[root,stage] }).revision, merged.revision);
  assert.throws(() => a.apply({ action:'rename', id:tag.id, name:'review' }), /同名/);
  assert.throws(() => a.apply({ action:'create', name:' ' }));
  assert.throws(() => a.apply({ action:'detach', id:tag.id, sessions:['../bad'] }));
  assert.throws(() => a.apply({ action:'rename', id:tag.id, name:'x'.repeat(49) }));
  const renamed = a.apply({ action:'rename', id:tag.id, name:'产品规划' });
  assert.deepEqual(renamed.tags[0],{ ...tag, name:'产品规划', sessions:[other,root] });
  assert.deepEqual(b.apply({ action:'detach', id:tag.id, sessions:[root,stage] }).tags[0].sessions,[other]);
  assert.deepEqual(a.apply({ action:'delete', id:tag.id }).tags,[second]);
  assert.deepEqual(createSessionTags(dir).read(),b.read());
});
