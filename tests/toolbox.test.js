const test = require('node:test');
const assert = require('node:assert/strict');
const { createToolbox, readToolbox, toolboxCapabilities } = require('../core/toolbox');

test('machine defaults, project scope and readers work for a newly registered engine', async () => {
  const engine = {
    id: 'example', meta: { label: 'Example' },
    capabilities: toolboxCapabilities({ project: ['recipes'], global: ['profiles'], managed: false }),
    toolbox: {
      list: (kind, scope) => [{ name: kind, description: scope || 'global', content: 'detail only' }],
      get: (kind, key, scope) => ({ name: key, content: kind + ' in ' + scope }),
    },
  };
  const remote = { remote: true, info: { toolbox: true }, engines: new Map([[engine.id, engine]]),
    peer: { call(method, input) { assert.equal(method, 'toolbox.read'); return readToolbox(engine, input); } } };
  const query = createToolbox({
    registry: { node: () => remote, defaultId: () => 'absent-engine' },
    selfId: () => 'panel', machines: () => [{ id: 'remote', label: 'Workstation' }],
    projects: () => [{ id: 'demo', name: 'Demo', paths: { remote: '/mapped' } }],
    readLocal: () => assert.fail('must read on selected machine'),
  });
  const { machines: [machine] } = await query('machines');
  assert.equal(machine.defaultEngine, engine.id);
  assert.deepEqual(machine.engines[0].projectKinds, ['recipes']);
  assert.deepEqual(machine.engines[0].manageable, []);
  const request = (op, options) => query(op, new URLSearchParams({ machineId: 'remote', workspaceId: 'demo', ...options }));
  const list = await request('list');
  assert.deepEqual(list.kinds, ['recipes']);
  assert.equal(list.engine, engine.id);
  assert.equal(list.items[0].description, '/mapped');
  assert.equal(list.items[0].content, undefined);
  assert.equal((await request('get', { kind: 'recipes', key: 'one' })).content, 'recipes in /mapped');
  await assert.rejects(request('list', { engine: 'unregistered' }), { status: 400 });
  await assert.rejects(request('list', { kind: 'profiles' }), { status: 400 });
  assert.throws(() => readToolbox(engine, { kind: 'profiles', scope: '/mapped', kinds: ['profiles'] }), { status: 400 });
  assert.throws(() => readToolbox({ ...engine, toolbox: null }, { kind: 'recipes' }), { status: 400 });
});

test('first-generation toolbox peers keep their kinds and the original RPC request format', async () => {
  const capabilities = { resources: ['skills', 'plugins', 'config'] };
  let sent;
  const node = { remote: true, info: { toolbox: true },
    engines: new Map([['old', { id: 'old', meta: { label: 'Old engine' }, capabilities }]]),
    peer: { call(method, input) { sent = { method, input }; return { status: 200, data: { kinds: input.kinds, items: [] } }; } } };
  const query = createToolbox({ registry: { node: () => node, defaultId: () => 'old' },
    machines: () => [{ id: 'peer', label: 'Peer' }], selfId: () => 'panel', projects: () => [] });
  const { machines: [machine] } = await query('machines');
  assert.deepEqual(machine.engines[0].kinds, ['skills', 'plugins']);
  assert.deepEqual(machine.engines[0].projectKinds, ['skills']);
  await query('list', new URLSearchParams({ machineId: 'peer' }), 'en');
  assert.deepEqual(sent, { method: 'toolbox.read', input: { engine: 'old', kinds: ['skills','plugins'], kind: '', key: '', scope: '', lang: 'en' } });
  node.info.toolbox = false;
  await assert.rejects(query('list', new URLSearchParams({ machineId: 'peer' })), { status: 409 });
});
