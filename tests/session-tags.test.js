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

test('Feishu origins stay distinct across equal prefixes and respect manual edits during name lookup', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-origin-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const tags = createSessionTags(dir);
  const orig = { appId:'bot', chatId:'group-1', chatType:'group', sessionId:'session-one' };
  tags.attachFeishu(orig);
  const fallback = tags.read().tags[0];
  assert.equal(fallback.name,'飞书 · 群聊');
  tags.apply({ action:'detach', id:fallback.id, sessions:[orig.sessionId] });
  tags.attachFeishu({ ...orig, chatName:'新的产品需求对齐讨论群里的设计师', resolveNameOnly:true });
  const resolved = tags.read().tags[0];
  assert.equal(resolved.name,'飞书 · 新的产品需求对齐讨论群里…');
  assert.deepEqual(resolved.sessions,[]);
  const fresh = { ...orig, chatId:'group-2', sessionId:'session-two', chatName:'新的产品需求对齐讨论群里的产品组' };
  tags.attachFeishu(fresh);
  assert.notEqual(tags.read().tags[1].name,resolved.name);
  tags.apply({ action:'rename', id:resolved.id, name:'自定来源' });
  tags.attachFeishu({ ...orig, sessionId:'session-new', chatName:'群名已改' });
  assert.equal(tags.read().tags[0].name,'自定来源');
  tags.apply({ action:'delete', id:resolved.id });
  tags.attachFeishu({ ...orig, chatName:'迟到的群名', resolveNameOnly:true });
  assert.equal(tags.read().tags.length,1);
});

test('mergeMachineTags automatically derives read-only machine tags without colliding with manual tags', () => {
  const { mergeMachineTags } = require('../core/session-tags');
  const catalog = { revision: 3, tags: [{ id: 't1', name: 'Mac', sessions: ['s1'] }] };
  const merged = mergeMachineTags(catalog, [
    { key: 's1', machineId: 'mac' },
    { key: 's2', machineId: 'devbox' },
    { key: 's3', machineId: 'devbox' },
    { key: 's4', machineId: 'sgdev' },
  ], { mac: 'Mac', devbox: '开发机', sgdev: 'sgdev' });
  assert.equal(merged.revision, 3);
  assert.equal(catalog.tags.length, 1); // original catalog untouched
  const byId = Object.fromEntries(merged.tags.map(t => [t.id, t]));
  assert.equal(byId['machine:devbox'].name, '开发机');
  assert.equal(byId['machine:devbox'].auto, true);
  assert.deepEqual(byId['machine:devbox'].sessions.sort(), ['s2', 's3']);
  assert.equal(byId['machine:sgdev'].name, 'sgdev');
  assert.equal(byId['machine:mac'].name, '机器 · Mac'); // avoided collision with manual 'Mac'
});
