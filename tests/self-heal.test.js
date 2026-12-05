const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { createIncidents, normalise } = require('../core/self-heal/incidents');
const { createNodeUpdater, bootGuard } = require('../core/self-heal/node-update');
const { createRollout } = require('../core/self-heal/rollout');
const { createFixer, parseTests } = require('../core/self-heal/fixer');

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `selfheal-${name}-`));
function repo() {
  const dir = tmp('repo');
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  sh(dir, 'add', '.'); sh(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  return dir;
}
const commit = (dir, file, body, msg = 'change') => { fs.writeFileSync(path.join(dir, file), body); sh(dir, 'add', '.'); sh(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg); return sh(dir, 'rev-parse', 'HEAD'); };

test('repeated failures fold into one incident and external causes are flagged', () => {
  const ledger = createIncidents();
  const a = ledger.record({ source: 'feishu', message: '原会话正在「mac」面板发起的任务中执行 0fa04532-a85a-45d2-bc4d-da97cb241e10' });
  const b = ledger.record({ source: 'feishu', message: '原会话正在「sgdev」面板发起的任务中执行 8f7ddcfb-7e8f-4990-b41c-e3473c0b46e4' });
  assert.equal(a.id, b.id); assert.equal(b.count, 2); assert.equal(b.external, false);
  assert.equal(ledger.record({ source: 'turn', message: 'API Error: 429 rate limit exceeded' }).external, true);
  assert.equal(ledger.record({ source: 'turn', message: '账号额度已用尽' }).external, true);
  assert.match(normalise('连接 10.5.105.99:4321 超时 3000ms'), /<ip>.*<n>ms/);
  ledger.update(a.id, { status: 'deployed' }); ledger.get(a.id).statusAt = 0;
  assert.equal(ledger.record({ source: 'feishu', message: '原会话正在「mac」面板发起的任务中执行 11111111-2222-3333-4444-555555555555' }).status, 'open');
  assert.equal(ledger.get(a.id).regressions, 1);
});

// Three panels, each its own clone; the coordinator ships bundles, the others never touch a remote.
function cluster({ failOn = '' } = {}) {
  const origin = repo();
  const nodes = {};
  for (const id of ['mac', 'devbox', 'sgdev']) {
    const root = tmp(id); fs.rmSync(root, { recursive: true }); sh(os.tmpdir(), 'clone', '-q', origin, root);
    const dir = tmp(id + '-data');
    const node = nodes[id] = { id, root, dir, restarts: 0 };
    node.updater = createNodeUpdater({ dir, root, busy: () => [], connected: () => true, confirmMs: 30, pollMs: 5,
      restart: async () => {
        node.restarts++;
        // Simulated restart: the boot guard runs, then the new process watches its own boot.
        bootGuard({ dir, root, log: { warn() {} } });
        if (failOn === id) return; // never confirms: crash loop
        node.updater.watchBoot();
      } });
  }
  return { origin, nodes };
}

test('a rollout updates the canary first, then the rest, the coordinator last, and all end on one commit', async () => {
  const { nodes } = cluster();
  const target = commit(nodes.sgdev.root, 'a.js', 'module.exports = 2;\n', 'fix');
  sh(nodes.sgdev.root, 'reset', '-q', '--hard', 'HEAD~1'); // coordinator keeps running old code until its own turn
  const order = [], events = [];
  const call = async (id, method, params) => { order.push(`${id}:${method}`); return { 'selfheal.status': () => nodes[id].updater.status(), 'selfheal.update': () => nodes[id].updater.update(params), 'selfheal.rollback': () => nodes[id].updater.rollback(params) }[method](); };
  const members = () => ['mac', 'devbox', 'sgdev'].map(id => ({ id, label: id, online: true }));
  const rollout = createRollout({ dir: nodes.sgdev.dir, root: nodes.sgdev.root, selfId: 'sgdev', runningCommit: sh(nodes.sgdev.root, 'rev-parse', 'HEAD'), members, call, local: nodes.sgdev.updater, notify: async e => events.push(e), pollMs: 10, waitMs: 5000, push: false });
  rollout.start({ target });
  for (let i = 0; i < 300 && rollout.status().phase !== 'self'; i++) await new Promise(r => setTimeout(r, 10));
  for (let i = 0; i < 300 && nodes.sgdev.restarts === 0; i++) await new Promise(r => setTimeout(r, 10));
  for (const id of ['mac', 'devbox', 'sgdev']) assert.equal(sh(nodes[id].root, 'rev-parse', 'HEAD'), target, id);
  assert.ok(order.indexOf('mac:selfheal.update') < order.indexOf('devbox:selfheal.update'));
  assert.equal(events.filter(e => e.stage === 'node').length, 2);
  assert.match(events[0].text, /灰度/);
});

test('a node that cannot come up healthy stops the rollout and every updated node is rolled back', async () => {
  const { nodes } = cluster({ failOn: 'devbox' });
  const base = sh(nodes.sgdev.root, 'rev-parse', 'HEAD');
  const target = commit(nodes.sgdev.root, 'a.js', 'module.exports = 3;\n', 'bad');
  sh(nodes.sgdev.root, 'reset', '-q', '--hard', base);
  const events = [];
  const call = async (id, method, params) => ({ 'selfheal.status': () => nodes[id].updater.status(), 'selfheal.update': () => nodes[id].updater.update(params), 'selfheal.rollback': () => nodes[id].updater.rollback(params) })[method]();
  const members = () => ['mac', 'devbox', 'sgdev'].map(id => ({ id, label: id, online: true }));
  const rollout = createRollout({ dir: nodes.sgdev.dir, root: nodes.sgdev.root, selfId: 'sgdev', runningCommit: base, members, call, local: nodes.sgdev.updater, notify: async e => events.push(e), pollMs: 10, waitMs: 400, push: false });
  rollout.start({ target });
  for (let i = 0; i < 300 && rollout.status().phase !== 'failed'; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(rollout.status().phase, 'failed');
  assert.equal(sh(nodes.mac.root, 'rev-parse', 'HEAD'), base);
  assert.equal(sh(nodes.devbox.root, 'rev-parse', 'HEAD'), base);
  assert.equal(sh(nodes.sgdev.root, 'rev-parse', 'HEAD'), base);
  assert.match(events.at(-1).text, /上线停止.*devbox/s);
});

test('the boot guard rolls back a version that keeps crashing before it confirms', () => {
  const root = repo(), dir = tmp('boot');
  const previous = sh(root, 'rev-parse', 'HEAD');
  const target = commit(root, 'a.js', 'broken(\n');
  fs.writeFileSync(path.join(dir, 'panel-selfheal-node.json'), JSON.stringify({ phase: 'restarting', previous, target, boots: 0 }));
  for (let i = 0; i < 3; i++) assert.equal(bootGuard({ dir, root, log: {} }).phase, 'booting');
  const state = bootGuard({ dir, root, log: { warn() {} } });
  assert.equal(state.justRolledBack, true);
  assert.equal(sh(root, 'rev-parse', 'HEAD'), previous);
});

test('the fixer drafts a fix in a worktree, re-runs the tests itself, and waits for approval before rolling out', async () => {
  const root = repo(), dir = tmp('fixer');
  fs.mkdirSync(path.join(root, 'tests'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test tests/*.test.js' } }));
  fs.writeFileSync(path.join(root, 'tests', 'a.test.js'), "require('node:test')('a', () => require('node:assert').equal(require('../a.js'), 1));\n");
  sh(root, 'add', '.'); sh(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'tests');
  const ledger = createIncidents();
  const item = ledger.record({ source: 'feishu', message: '原会话正在执行或启动' }); ledger.record({ source: 'feishu', message: '原会话正在执行或启动' });
  const cards = [], rollouts = [];
  let prompt = '';
  const fixer = createFixer({ dir, root, incidents: ledger, config: () => ({ enabled: true, autoFix: true, threshold: 2 }),
    startTask: async input => { prompt = input.prompt; commit(input.cwd, 'b.js', 'module.exports = 1;\n', '修复'); return { sessionId: 'fix-session', jobId: 'j' }; },
    waitTask: async () => ({ ok: true, text: '原因：x\n改动：y\n测试：z\n风险：低' }),
    notify: async ({ card }) => { cards.push(card('ou_owner', 'sgdev')); return { messageId: 'om_1' }; },
    rollout: { start: input => rollouts.push(input) }, log: { warn() {} } });
  const fix = await fixer.fix(item.id);
  assert.match(prompt, /原会话正在执行或启动/); assert.match(prompt, /不要 push/);
  assert.equal(fix.status, 'proposed', fix.error);
  assert.equal(fix.tests.fail, 0); assert.ok(fix.tests.pass >= 1);
  assert.equal(ledger.get(item.id).status, 'proposed');
  assert.equal(rollouts.length, 0);
  const proposal = JSON.stringify(cards.at(-1));
  assert.match(proposal, /批准上线/); assert.match(proposal, /selfheal_review/);
  assert.equal(fixer.isFixerSession('fix-session'), true);
  await fixer.review(fix.id, 'approve');
  assert.equal(rollouts.length, 1); assert.equal(rollouts[0].target, fix.head);
  await fixer.onRollout({ stage: 'done', text: 'ok' }, { fixId: fix.id });
  assert.equal(ledger.get(item.id).status, 'deployed');
  assert.equal(fs.existsSync(fix.worktree), false);
});

test('an agent that decides the failure is external leaves no branch behind', async () => {
  const root = repo(), dir = tmp('fixer2');
  const ledger = createIncidents();
  const item = ledger.record({ source: 'crash', message: 'TypeError: x is undefined' });
  const fixer = createFixer({ dir, root, incidents: ledger, config: () => ({ enabled: true, autoFix: true }),
    startTask: async () => ({ sessionId: 's', jobId: 'j' }), waitTask: async () => ({ ok: true, text: '原因：上游服务故障，不是代码问题' }),
    notify: async () => null, rollout: { start() {} }, log: { warn() {} } });
  const fix = await fixer.fix(item.id);
  assert.equal(fix.status, 'analyzed');
  assert.equal(sh(root, 'branch', '--list', 'selfheal/*'), '');
  assert.deepEqual(parseTests('ℹ tests 5\nℹ pass 4\nℹ fail 1'), { total: 5, pass: 4, fail: 1 });
});
