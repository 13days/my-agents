const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENGINE_SDK_VERSION, defineEngine, validateAdapter, verifyAdapterConformance } = require('../core/engine-sdk');
const { createAntigravityEngine } = require('../engines/antigravity');
const { createDeepseekEngine } = require('../engines/deepseek');
const { createLocalHost } = require('../hosts/local');

test('engine SDK validates adapters and passes conformance across built-in engines', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-sdk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(ENGINE_SDK_VERSION, 1);
  assert.equal(validateAdapter({}).valid, false);

  const agy = createAntigravityEngine({ dir, env: { PATH: '' } });
  const dsh = createDeepseekEngine({ dir, env: { PATH: '' } });
  await verifyAdapterConformance(agy, assert);
  await verifyAdapterConformance(dsh, assert);

  const custom = defineEngine({
    id: 'echo-test',
    meta: { label: 'Echo Test', short: 'ECHO' },
    open: async () => ({}),
    owns: () => false,
    validModel: m => /^[\w-]+$/.test(m),
  });
  await verifyAdapterConformance(custom, assert);
});

test('antigravity engine streams init / step_update / result and persists conversation_id', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-agy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fakeBin = path.join(dir, 'agy');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('agy 1.5.23'); process.exit(0); }
const conv = process.argv.includes('--conversation-id') ? process.argv[process.argv.indexOf('--conversation-id') + 1] : 'conv-abc-123';
console.log(JSON.stringify({ event: 'init', conversation_id: conv }));
console.log(JSON.stringify({ event: 'step_update', step_index: 1, state: 'ACTIVE', tool_info: { id: 'tc1', name: 'Read', parameters: { path: 'a.js' } } }));
console.log(JSON.stringify({ event: 'step_update', step_index: 1, state: 'DONE', tool_info: { id: 'tc1', name: 'Read', output: 'ok' } }));
console.log(JSON.stringify({ event: 'result', conversation_id: conv, status: 'SUCCESS', response: 'Done from agy', num_turns: 1 }));
`, { mode: 0o755 });

  const agy = createAntigravityEngine({ dir, env: { ...process.env, AGY_CLI: fakeBin } });
  const detected = agy.detect();
  assert.equal(detected.version, '1.5.23');

  const sessionId = '11111111-1111-4111-8111-111111111111';
  const events = [];
  let idleResolve;
  const idle = new Promise(r => { idleResolve = r; });

  const session = await agy.open({
    host: createLocalHost(),
    cwd: dir,
    sessionId,
    resume: false,
    emit: (event, data) => events.push({ event, data }),
    onIdle: () => idleResolve(),
    onClosed: () => {},
  });
  session.submit('msg-1', { prompt: 'hello' }, false, () => {});
  assert.equal(await session.ready, sessionId);
  await idle;
  session.close();

  assert.equal(agy.owns(sessionId), true);
  assert.ok(events.some(e => e.event === 'tool' && e.data.name === 'Read'));
  assert.ok(events.some(e => e.event === 'tool_result' && e.data.output === 'ok'));
  assert.ok(events.some(e => e.event === 'done' && e.data.finalText === 'Done from agy'));
});
