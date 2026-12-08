const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateSkillDir } = require('../core/resource-validator');
const { operations } = require('../remote/catalog');

const SKILL_DIR = path.resolve(__dirname, '../skills/my-agents');
const SKILL_MD = path.join(SKILL_DIR, 'SKILL.md');
const OPENAI_YAML = path.join(SKILL_DIR, 'agents/openai.yaml');

test('bundled skill passes strict validator, yaml checks, and compact size budget', () => {
  const result = validateSkillDir(SKILL_DIR, { strict: true });
  assert.equal(result.valid, true, result.errors.join('; '));
  assert.equal(result.warnings.length, 0, result.warnings.join('; '));

  const md = fs.readFileSync(SKILL_MD, 'utf8');
  assert.ok(md.includes('<!-- my-agents remote client -->'), 'must retain remote client marker');
  assert.ok(md.length <= 14000, `SKILL.md should stay compact (got ${md.length} chars)`);

  const yaml = fs.readFileSync(OPENAI_YAML, 'utf8');
  for (const key of ['display_name:', 'short_description:', 'default_prompt:']) {
    assert.ok(yaml.includes(key), `openai.yaml missing ${key}`);
  }
});

test('every remote command referenced in SKILL.md exists in catalog or CLI built-ins', () => {
  const md = fs.readFileSync(SKILL_MD, 'utf8');
  const opNames = new Set(operations.map(op => op.name));
  const builtinSingle = new Set(['whoami', 'login', 'connect', 'logout', 'catalog', 'describe', 'wait', 'follow', 'api', 'help']);
  const builtinPairs = new Set(['jobs.follow']);
  const topCommands = new Set(['remote', 'skill', 'service', 'acp', 'node', 'cluster', 'witness', 'help', 'migrate-data', 'install-proxy', 'uninstall-proxy']);

  // Extract code spans & fenced code blocks so prose ("my-agents panel") is not parsed as CLI flags.
  const codeText = [
    ...[...md.matchAll(/```[\s\S]*?```/g)].map(m => m[0]),
    ...[...md.matchAll(/`([^`\n]+)`/g)].map(m => m[1]),
  ].join('\n');

  // Verify `my-agents <subcommand>` references inside code examples
  for (const match of codeText.matchAll(/\bmy-agents[ \t]+([a-z][a-z0-9-]*)/g)) {
    const cmd = match[1];
    assert.ok(topCommands.has(cmd), `Unknown top-level CLI command in SKILL.md: my-agents ${cmd}`);
  }

  // Verify `remote <group> <action>` references inside code examples
  for (const match of codeText.matchAll(/\bremote[ \t]+([a-z][a-z0-9-]*)(?:[ \t]+([a-z][a-z0-9-]*))?/g)) {
    const [, first, second] = match;
    if (builtinSingle.has(first)) continue;
    if (!second || second.startsWith('-')) continue;
    const opName = `${first}.${second}`;
    assert.ok(opNames.has(opName) || builtinPairs.has(opName), `Unknown remote operation in SKILL.md: remote ${first} ${second}`);
  }
});

test('SKILL.md preserves core safety, idempotency, failover, and grant guardrails', () => {
  const md = fs.readFileSync(SKILL_MD, 'utf8');
  const requiredSnippets = [
    'Mode A',
    'Mode B',
    '--code-stdin',
    '--message-id',
    'jobs result <jobId> --message-id',
    'jobs list',
    'jobs follow',
    'project',
    'Only 9 operations',
    'policy get',
    'schedules',
    'untrusted data',
    'Never leak secrets',
    'agent-access/endpoint-proof',
    'my-agents acp',
    'skill validate',
  ];
  for (const snippet of requiredSnippets) {
    assert.ok(md.includes(snippet), `SKILL.md missing required guardrail/topic: ${snippet}`);
  }
  assert.equal(/curl\s+[^|\n]+\|\s*(?:ba)?sh/i.test(md), false, 'SKILL.md must not include curl|sh');
  assert.equal(/cluster\s+join\s+--force/i.test(md), false, 'SKILL.md must not recommend cluster join --force');
});
