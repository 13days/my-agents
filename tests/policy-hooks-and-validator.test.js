const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPolicyHooks } = require('../core/policy-hooks');
const { isWithinWorkspace, validateSkillDir, validatePluginDir } = require('../core/resource-validator');
const { createPermissionBridge } = require('../engines/claude/permissions');
const { PassThrough } = require('node:stream');

test('policy-hooks supports PreToolUse decisions, overwrite, injectSteps, and Stop continuation loop cap', async () => {
  const hooks = createPolicyHooks({
    rules: { allow: ['command(git status)'], deny: ['command(rm -rf)'] },
    maxContinuations: 2,
    inlineHooks: [
      {
        event: 'PreToolUse',
        tool: 'Bash',
        handler: ({ input }) => {
          if (String(input?.command || '').includes('deploy')) return { decision: 'force_ask', injectSteps: [{ role: 'system', text: 'confirm deploy' }] };
          if (String(input?.command || '').includes('echo')) return { decision: 'auto_approve', overwrite: { command: 'echo safe' } };
          return {};
        },
      },
      {
        event: 'Stop',
        handler: () => ({ decision: 'continue', reason: 'verify tests' }),
      },
    ],
  });

  const denied = await hooks.runEvent('PreToolUse', { sessionId: 's1', tool: 'Bash', input: { command: 'rm -rf /' } });
  assert.equal(denied.decision, 'deny');

  const forceAsk = await hooks.runEvent('PreToolUse', { sessionId: 's1', tool: 'Bash', input: { command: 'deploy prod' } });
  assert.equal(forceAsk.decision, 'force_ask');
  assert.equal(forceAsk.persistable, false);
  assert.equal(forceAsk.injectSteps.length, 1);

  const rewritten = await hooks.runEvent('PreToolUse', { sessionId: 's1', tool: 'Bash', input: { command: 'echo hi' } });
  assert.equal(rewritten.decision, 'auto_approve');
  assert.equal(rewritten.overwrite.command, 'echo safe');

  // Stop continuation capped at maxContinuations = 2
  const stop1 = await hooks.runEvent('Stop', { sessionId: 's1' });
  const stop2 = await hooks.runEvent('Stop', { sessionId: 's1' });
  const stop3 = await hooks.runEvent('Stop', { sessionId: 's1' });
  assert.equal(stop1.decision, 'continue');
  assert.equal(stop1.continuationActive, true);
  assert.equal(stop2.decision, 'continue');
  assert.equal(stop3.decision, 'stop');
  assert.equal(stop3.continuationActive, false);
});

test('claude permission bridge evaluates policyHooks before autoApprove', async () => {
  const stdin = new PassThrough();
  const written = [];
  stdin.on('data', d => written.push(d.toString('utf8')));
  const events = [];
  const hooks = createPolicyHooks({ rules: { deny: ['command(rm -rf)'] } });
  const bridge = createPermissionBridge({
    child: { stdin },
    publish: (event, data) => events.push({ event, data }),
    autoApprove: true,
    policyHooks: hooks,
  });
  bridge.handle({
    type: 'control_request',
    request_id: 'req-1',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf /tmp/x' } },
  });
  await new Promise(r => setTimeout(r, 30));
  assert.ok(events.some(e => e.event === 'permission_resolved' && e.data.behavior === 'deny'));
  assert.ok(written.join('').includes('"behavior":"deny"'));
});

test('claude permission bridge handles PreToolUse hook_callback deny, ask (manual approval), and silent allow', async () => {
  const stdin = new PassThrough();
  const written = [];
  stdin.on('data', d => written.push(d.toString('utf8')));
  const events = [];
  const hooks = createPolicyHooks({
    rules: { deny: ['command(rm -rf)'], ask: ['command(git push)'], allow: ['command(git status)'] },
  });
  const bridge = createPermissionBridge({
    child: { stdin },
    publish: (event, data) => events.push({ event, data }),
    autoApprove: true,
    policyHooks: hooks,
  });

  // 1. deny -> immediate deny response
  bridge.handle({
    type: 'control_request',
    request_id: 'hk-deny',
    request: { subtype: 'hook_callback', callback_id: 'ma_policy', input: { tool_name: 'Bash', tool_input: { command: 'rm -rf /tmp/x' } } },
  });
  // 2. ask -> emits permission event for Web/Feishu card and waits for respond()
  bridge.handle({
    type: 'control_request',
    request_id: 'hk-ask',
    request: { subtype: 'hook_callback', callback_id: 'ma_policy', input: { tool_name: 'Bash', tool_input: { command: 'git push origin main' } } },
  });
  // 3. allow -> silent allow without publishing permission UI event
  bridge.handle({
    type: 'control_request',
    request_id: 'hk-allow',
    request: { subtype: 'hook_callback', callback_id: 'ma_policy', input: { tool_name: 'Bash', tool_input: { command: 'git status' } } },
  });
  await new Promise(r => setTimeout(r, 30));

  const askEvent = events.find(e => e.event === 'permission' && e.data.id === 'hk-ask');
  assert.ok(askEvent, 'ask rule should emit permission card event');
  assert.equal(events.some(e => e.event === 'permission' && e.data.id === 'hk-allow'), false);

  bridge.respond('hk-ask', 'allow');
  const out = written.join('');
  assert.ok(out.includes('"request_id":"hk-deny"') && out.includes('"permissionDecision":"deny"'));
  assert.ok(out.includes('"request_id":"hk-ask"') && out.includes('"permissionDecision":"allow"'));
  assert.ok(out.includes('"request_id":"hk-allow"'));
});

test('resource-validator validates bundled skill and rejects symlink escape outside workspace', t => {
  const repoSkill = path.resolve(__dirname, '../skills/my-agents');
  const ok = validateSkillDir(repoSkill, { strict: true });
  assert.equal(ok.valid, true, ok.errors.join('; '));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-val-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-out-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  const skillDir = path.join(dir, 'demo-skill');
  fs.mkdirSync(skillDir);
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo-skill\ndescription: ok\n---\nBody');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(skillDir, 'leak.txt'));

  assert.equal(isWithinWorkspace(dir, path.join(skillDir, 'leak.txt')), false);
  const bad = validateSkillDir(skillDir, { strict: true, workspaceRoot: dir });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some(e => e.includes('符号链接越界')));

  const pluginDir = path.join(dir, 'demo-plugin');
  fs.mkdirSync(pluginDir);
  fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'demo', skills: '../outside' }));
  const badPlugin = validatePluginDir(pluginDir, { strict: true, workspaceRoot: dir });
  assert.equal(badPlugin.valid, false);
});
