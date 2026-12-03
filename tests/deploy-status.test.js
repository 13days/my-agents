const test = require('node:test'), assert = require('node:assert/strict');
const { busyTasks } = require('../scripts/deploy');

test('rolling deployment treats failed reads, incomplete health and active proxy sessions as busy', async () => {
  const machine = { label: 'Test' };
  const idle = { ready: true, tasks: { running: 0, preparing: 0, executing: 0 } };
  for (const health of [{ error: 'unavailable' }, { ready: true, tasks: {} }, { ...idle, tasks: { ...idle.tasks, executing: '0' } }]) {
    assert.ok((await busyTasks(machine, async () => health)).length);
  }
  assert.ok((await busyTasks(machine, async () => { throw Error('HTTP 503'); })).length);
  for (const blockers of [[], ['proxy'], ['executorPreparation'], ['wecom']]) {
    assert.deepEqual(await busyTasks(machine, async (_, route) => {
      assert.equal(route, 'health');
      return { ...idle, restartBlockers: blockers };
    }), blockers);
  }
  assert.ok((await busyTasks(machine, async () => ({ ...idle, restartBlockers: null }))).length);
  const withRoutes = items => busyTasks(machine, async (_, route) => route === 'health' ? idle : { items });
  assert.deepEqual(await withRoutes([{ running: true }]), ['proxy']);
  assert.deepEqual(await withRoutes([{ running: false }]), []);
  assert.deepEqual(await withRoutes([]), []);
  assert.ok((await withRoutes(undefined)).length);
  assert.ok((await withRoutes([{}])).length);
  assert.deepEqual(await busyTasks(machine, async () => ({ ...idle, tasks: { ...idle.tasks, preparing: 1 } })), ['preparing']);
});

test('SSH reads preserve the full query string and the configured token directory', t => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const { remoteApi } = require('../scripts/deploy');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-query-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = "panel's settings";
  fs.mkdirSync(path.join(dir, home));
  fs.writeFileSync(path.join(dir, home, 'panel-token'), 'test-token');
  fs.writeFileSync(path.join(dir, 'curl'), `#!/usr/bin/env node
    const args = process.argv.slice(2);
    console.log(JSON.stringify({url:args.at(-1), authenticated:args.includes('authorization: Bearer test-token')}));
  `, { mode: 0o700 });
  const localShell = (_, script) => execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8',
    env: { ...process.env, HOME: dir, PATH: dir + path.delimiter + process.env.PATH } });
  const query = 'toolbox/get?engine=codex&kind=skills&key=a%2Fb';
  const result = remoteApi({ port: 4321, home: '~/' + home }, query, 'GET', null, localShell);
  assert.deepEqual(result, { url: 'http://127.0.0.1:4321/api/' + query, authenticated: true });
});
