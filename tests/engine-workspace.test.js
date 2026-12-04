const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
function context(values = {}) {
  const data = new Map(Object.entries(values));
  return vm.createContext({ localStorage: { getItem: key => data.has(key) ? data.get(key) : null } });
}
test('model preferences stay with their engine, including explicit defaults and legacy Claude settings', () => {
  const source = html.match(/function modelPreference\(engine\) \{[^\n]+/)[0];
  const ctx = context({ 'panel-chat-model': 'legacy-sonnet' });
  vm.runInContext(source, ctx);
  assert.equal(vm.runInContext("modelPreference('claude')", ctx), 'legacy-sonnet');
  assert.equal(vm.runInContext("modelPreference('codex')", ctx), '');
  const separate = context({ 'panel-chat-model': 'legacy-sonnet', 'panel-chat-model-claude': '', 'panel-chat-model-codex': 'gpt-example' });
  vm.runInContext(source, separate);
  assert.equal(vm.runInContext("modelPreference('claude')", separate), '');
  assert.equal(vm.runInContext("modelPreference('codex')", separate), 'gpt-example');
});
test('session engine filtering includes legacy Claude sessions and rejects stale filter values', () => {
  const source = html.slice(html.indexOf('let sessionEngine ='), html.indexOf('function renderSessionEngines()'));
  for (const [saved, expected] of [['all', [true, true]], ['claude', [true, false]], ['codex', [false, true]], ['removed-engine', [true, true]]]) {
    const ctx = context({ 'panel-session-engine': saved }); ctx.hasEngine = id => ['claude', 'codex'].includes(id); vm.runInContext(source, ctx);
    assert.deepEqual(Array.from(vm.runInContext("[matchesSessionEngine({}), matchesSessionEngine({engine: 'codex'})]", ctx)), expected);
  }
});

test('report request filters combine engine, session, purpose, status and keyword', () => {
  const script = fs.readFileSync(require('node:path').join(__dirname,'..','reports-ui.js'), 'utf8');
  const ctx = vm.createContext({});
  vm.runInContext(script, ctx);
  const items = [
    { key: 'a', engine: 'codex', sessionId: 'one', purpose: 'models', status: 503, model: 'example' },
    { key: 'b', engine: 'codex', sessionId: 'one', purpose: 'models', status: 200, model: 'example' },
    { key: 'c', engine: 'claude', sessionId: 'two', purpose: 'title', status: 200, description: 'Title' },
  ];
  const matching = filters => Array.from(ctx.filterReportRequests(items, filters), row => row.key);
  assert.deepEqual(matching({}), ['a','b','c']);
  assert.deepEqual(matching({engine:'codex',session:'one',purpose:'models',status:'failed',search:'EXAM'}), ['a']);
  for (const filter of [{session:'two'}, {engine:'claude'}, {purpose:'title'}, {search:'title'}]) assert.deepEqual(matching(filter), ['c']);
});

test('legacy capture lists identify Codex by proxy provenance, without inferring from GPT model names', () => {
  const source = html.slice(html.indexOf('function captureEngine(item)'), html.indexOf('function capturePurposeLabel'));
  const ctx = vm.createContext({}); vm.runInContext(source, ctx);
  const engine = item => { ctx.item = item; return vm.runInContext('captureEngine(item)', ctx); };
  assert.equal(engine({ description: 'Codex 订阅 · 10:00:00 · 1 msgs' }), 'codex');
  assert.equal(engine({ description: 'Codex API Key · 10:00:00' }), 'codex');
  assert.equal(engine({ upstreamId: 'codex-chatgpt' }), 'codex');
  assert.equal(engine({ name: 'gpt-example · 200', description: 'Claude gateway' }), 'claude');
  assert.equal(engine({ engine: 'claude', description: 'Codex 订阅 · 10:00:00' }), 'claude');
});
