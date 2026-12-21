const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evaluatePolicy, splitCompoundCommand, stripWrappers, validatePolicyRules } = require('../core/permission-policy');
const { createAgentAccess } = require('../remote/access');
const { allowed, operations, validateInput } = require('../remote/catalog');

test('permission-policy enforces Deny > Ask > Allow, implicit read/write, compound commands and wrapper stripping', () => {
  const rules = {
    allow: ['command(git status)', 'command(npm test)', 'write_file(/repo/src)', 'read_url(*.example.com)'],
    ask: ['command(git push)'],
    deny: ['command(rm -rf)', 'read_file(/repo/src/.env)'],
  };
  assert.equal(validatePolicyRules(rules).valid, true);

  // Wrapper stripping & compound commands
  assert.deepEqual(stripWrappers(['FOO=1', 'sudo', '-n', 'timeout', '30s', 'git', 'status']), ['git', 'status']);
  assert.deepEqual(splitCompoundCommand('git status && npm test | head -n 5'), ['git status', 'npm test', 'head -n 5']);

  assert.equal(evaluatePolicy(rules, { action: 'command', target: 'env FOO=1 git status && npm test' }).decision, 'allow');
  assert.equal(evaluatePolicy(rules, { action: 'command', target: 'git status && rm -rf /tmp/x' }).decision, 'deny');
  assert.equal(evaluatePolicy(rules, { action: 'command', target: 'git push origin main' }).decision, 'ask');

  // Dynamic shell constructs force fallback to ask even if command prefix is allowed
  const dynamicRes = evaluatePolicy(rules, { action: 'command', target: 'git status $(whoami)' });
  assert.equal(dynamicRes.decision, 'ask');
  assert.equal(dynamicRes.persistable, false);

  // Implicit rules: allow write_file -> allow read_file; deny read_file -> deny write_file
  assert.equal(evaluatePolicy(rules, { action: 'read_file', target: '/repo/src/app.js' }).decision, 'allow');
  assert.equal(evaluatePolicy(rules, { action: 'write_file', target: '/repo/src/.env' }).decision, 'deny');
  assert.equal(evaluatePolicy(rules, { action: 'read_url', target: 'https://docs.example.com/guide' }).decision, 'allow');
});

test('agent access supports fine-grained scopes, token expiration, and catalog validation', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 1_700_000_000_000;
  const access = createAgentAccess(dir, () => clock);

  const issued = access.issue({
    name: 'ci-bot',
    role: 'manage',
    tokenTtlSeconds: 120,
    operationGroups: ['jobs', 'sessions'],
    allowedMachines: ['devbox'],
    allowedEngines: ['claude'],
    maxConcurrentJobs: 2,
    canReadTranscript: false,
    canReadToolOutput: false,
    canSendIM: false,
    rules: { allow: ['command(npm test)'], deny: ['command(rm -rf)'] },
  });
  const { grant, token } = access.redeem(issued.code, 'mac');
  assert.equal(grant.maxConcurrentJobs, 2);
  assert.deepEqual(grant.operationGroups, ['jobs', 'sessions']);
  assert.equal(grant.canReadTranscript, false);

  const jobsSubmit = operations.find(o => o.name === 'jobs.submit');
  const feishuReply = operations.find(o => o.name === 'feishu.reply');
  const sessMsgs = operations.find(o => o.name === 'sessions.messages');
  assert.equal(allowed(jobsSubmit, grant.role, grant), true);
  assert.equal(allowed(feishuReply, grant.role, grant), false);
  assert.equal(allowed(sessMsgs, grant.role, grant), false);

  // Schema validation
  assert.equal(validateInput(jobsSubmit, { prompt: 'hi' }).valid, false);
  assert.equal(validateInput(jobsSubmit, { prompt: 'hi', messageId: 'msg-12345678' }).valid, true);

  // Token expiration
  assert.equal(access.authenticate(token).id, grant.id);
  clock += 121 * 1000;
  assert.throws(() => access.authenticate(token), /已过期/);
});

test('limited grants keep task status without raw worker reports in history or replay',()=>{
  const {historyForGrant}=require('../remote/panel');
  const grant={canReadToolOutput:false};
  const task={id:'shell:3',kind:'background',name:'private name',commandTitle:'private title',state:'completed',detail:'private report'};
  const history={messages:[{role:'assistant',text:'answer',tools:[{id:'a',name:'exec_command',state:'done',input:{cmd:'private command'},output:'private output',task}],subtasks:[task]}]};
  const view=historyForGrant(history,grant);
  assert.equal(view.messages[0].text,'answer');
  assert.equal(view.messages[0].tools[0].task.state,'completed');
  assert.equal(view.messages[0].subtasks[0].state,'completed');
  assert.doesNotMatch(JSON.stringify(view),/private/);
  assert.equal(historyForGrant(history,null),history);
  assert.equal(history.messages[0].tools[0].task.detail,'private report');
  assert.equal(allowed(operations.find(op=>op.name==='sessions.replay'),'owner',grant),false);
  assert.equal(allowed(operations.find(op=>op.name==='sessions.messages'),'read',grant),true);
});
