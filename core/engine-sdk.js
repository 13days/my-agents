// Versioned Engine Adapter SDK for my-agents.
// Formalizes the adapter contract, standard event vocabulary, error codes,
// and provides a reusable conformance test runner for built-in and third-party engines.

const ENGINE_SDK_VERSION = 1;

const REQUIRED_ADAPTER_KEYS = Object.freeze(['id', 'meta', 'capabilities', 'open', 'owns', 'validModel']);

const STANDARD_EVENTS = Object.freeze([
  'input', 'turn', 'text', 'reasoning', 'tool', 'tool_input', 'tool_result',
  'subtask_started', 'subtask_finished', 'status', 'warning', 'diagnostic',
  'permission', 'permission_resolved', 'error', 'stopped', 'idle', 'done', 'end',
]);

const ERROR_CODES = Object.freeze({
  CLI_NOT_FOUND: 'ENGINE_CLI_NOT_FOUND',
  INVALID_MODEL: 'ENGINE_INVALID_MODEL',
  SESSION_NOT_FOUND: 'ENGINE_SESSION_NOT_FOUND',
  PERMISSION_UNSUPPORTED: 'ENGINE_PERMISSION_UNSUPPORTED',
  AUTH_REQUIRED: 'ENGINE_AUTH_REQUIRED',
  EXECUTION_FAILED: 'ENGINE_EXECUTION_FAILED',
});

function validateAdapter(adapter) {
  const errors = [];
  if (!adapter || typeof adapter !== 'object') return { valid: false, errors: ['适配器必须为对象'] };
  for (const key of REQUIRED_ADAPTER_KEYS) {
    if (!adapter[key]) errors.push(`引擎适配器缺少 ${key}`);
  }
  if (adapter.id && (typeof adapter.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(adapter.id))) {
    errors.push(`引擎 id 格式不合法：${adapter.id}`);
  }
  if (adapter.meta && (typeof adapter.meta.label !== 'string' || !adapter.meta.label.trim())) {
    errors.push('引擎 meta.label 必须为非空字符串');
  }
  if (adapter.open && typeof adapter.open !== 'function') errors.push('open 必须为函数');
  if (adapter.owns && typeof adapter.owns !== 'function') errors.push('owns 必须为函数');
  if (adapter.validModel && typeof adapter.validModel !== 'function') errors.push('validModel 必须为函数');
  if (adapter.capabilities && typeof adapter.capabilities !== 'object') errors.push('capabilities 必须为对象');
  if (adapter.apiVersion !== undefined && adapter.apiVersion !== ENGINE_SDK_VERSION) {
    errors.push(`不支持的 Engine SDK 版本：${adapter.apiVersion}（当前支持 ${ENGINE_SDK_VERSION}）`);
  }
  return { valid: errors.length === 0, errors };
}

function defineEngine(spec) {
  const adapter = {
    apiVersion: ENGINE_SDK_VERSION,
    ...spec,
    capabilities: {
      sessionId: 'assigned',
      steer: 'queue',
      streamingText: false,
      permissions: 'none',
      images: false,
      ...(spec.capabilities || {}),
    },
  };
  const check = validateAdapter(adapter);
  if (!check.valid) throw new Error(check.errors.join('; '));
  return adapter;
}

// Reusable contract conformance verifier (callable from node:test suites).
async function verifyAdapterConformance(adapter, assert) {
  const check = validateAdapter(adapter);
  assert.equal(check.valid, true, check.errors.join('; '));
  assert.equal(typeof adapter.id, 'string');
  assert.equal(typeof adapter.meta.label, 'string');
  assert.equal(typeof adapter.validModel('valid-model-1'), 'boolean');
  assert.equal(adapter.validModel('bad model with spaces\n'), false);
  const ownsMissing = await adapter.owns('00000000-0000-4000-8000-000000000000');
  assert.equal(typeof ownsMissing, 'boolean');
  if (adapter.detect) {
    const detected = adapter.detect();
    assert.ok(detected === null || (typeof detected === 'object' && typeof detected.path === 'string'));
  }
}

module.exports = {
  ENGINE_SDK_VERSION,
  REQUIRED_ADAPTER_KEYS,
  STANDARD_EVENTS,
  ERROR_CODES,
  validateAdapter,
  defineEngine,
  verifyAdapterConformance,
};
