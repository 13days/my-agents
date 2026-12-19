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
    node.updater = createNodeUpdater({ dir, root, busy: () => [], connected: () => true, log:{}, confirmMs: 30, pollMs: 5,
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

async function waitFor(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.fail('等待更新状态超时');
}

test('a pre-staged target is restart-only, serialized, and checks blockers again after draining', async t => {
  const root = repo(), dir = tmp('staged'), base = sh(root, 'rev-parse', 'HEAD');
  const target = commit(root, 'a.js', 'module.exports = 2;');
  const drains = [];
  let busy = true, restarts = 0;
  const node = createNodeUpdater({ dir, root, commit: base, pollMs: 5, log: {}, busy: () => busy ? ['task'] : [],
    setDraining(value) { drains.push(value); if (drains.length === 1) busy = true; },
    restart() { restarts++; throw Error('restart unavailable'); } });
  t.after(() => node.stop());
  const before = await node.status();
  assert.equal(before.commit, base); assert.equal(before.diskCommit, target);
  const updating = node.update({ target, rolloutId: 'first' });
  await assert.rejects(node.update({ target }), { status: 409 });
  assert.equal((await updating).restartOnly, true);
  await assert.rejects(node.update({ target }), { status: 409 });
  await assert.rejects(node.rollback({ to: base, target, rolloutId: 'first' }), /不符/);
  assert.deepEqual(drains, []);
  busy = false;
  await waitFor(() => drains.length >= 2);
  assert.equal(restarts, 0);
  busy = false;
  await waitFor(async () => (await node.status()).phase === 'restart_failed');
  assert.deepEqual(drains, [true, false, true, false]);
  assert.equal(restarts, 1);
  assert.equal(sh(root, 'rev-parse', 'HEAD'), target);
  const current = createNodeUpdater({ dir, root, commit: target, busy: () => [] });
  assert.equal((await current.update({ target })).already, true);
});

test('cancelling a busy staged update neither restarts the running base nor keeps a stale timer', async t => {
  const root = repo(), dir = tmp('cancel'), previous = sh(root, 'rev-parse', 'HEAD');
  const target = commit(root, 'a.js', 'module.exports = 2;');
  sh(root, 'reset', '--keep', previous);
  let busy = true, restarts = 0;
  const node = createNodeUpdater({ dir, root, commit: previous, busy: () => busy, pollMs: 5, restart: () => restarts++ });
  t.after(() => node.stop());
  await node.update({ target, rolloutId: 'cancel' });
  assert.equal((await node.status()).phase, 'waiting_idle');
  await node.rollback({ target, to: previous, rolloutId: 'cancel' });
  busy = false;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await node.status()).phase, 'rolled_back');
  assert.equal(sh(root, 'rev-parse', 'HEAD'), previous);
  assert.equal(restarts, 0);
});

test('stale rollback requests and a stale boot guard cannot reset a newer checkout', async t => {
  const root = repo(), dir = tmp('stale'), previous = sh(root, 'rev-parse', 'HEAD');
  const target = commit(root, 'a.js', 'module.exports = 2;');
  const file = path.join(dir, 'panel-selfheal-node.json');
  const state = { target, previous, rolloutId: 'new', phase: 'confirmed' };
  fs.writeFileSync(file, JSON.stringify(state));
  const node = createNodeUpdater({ dir, root, commit: target, busy: () => [] });
  t.after(() => node.stop());
  await assert.rejects(node.rollback({ to: previous, target, rolloutId: 'old' }), /不符/);
  await assert.rejects(node.rollback({ to: target, target, rolloutId: 'new' }), /不符/);
  const newer = commit(root, 'a.js', 'module.exports = 3;');
  await assert.rejects(node.rollback({ to: previous, target, rolloutId: 'new' }), /变化/);
  fs.writeFileSync(file, JSON.stringify({ ...state, phase: 'booting', boots: 3 }));
  assert.equal(bootGuard({ dir, root }).phase, 'rollback_failed');
  assert.equal(sh(root, 'rev-parse', 'HEAD'), newer);
});

test('rollout ignores stale confirmation and never rolls back already or restart-only peers', async () => {
  const dir = tmp('coordinator'), target = 'a'.repeat(40), base = 'b'.repeat(40);
  let rolloutId, polls = 0, rollbacks = 0;
  const members = () => ['already', 'staged', 'bad'].map(id => ({ id, online: true, label: id }));
  const call = async (id, method, params) => {
    if (method === 'selfheal.rollback') { rollbacks++; return; }
    if (id === 'bad') throw Error('offline');
    if (method === 'selfheal.update') {
      assert.equal(params.bundle, null);
      if (id === 'already') return { already: true };
      rolloutId = params.rolloutId;
      return { restartOnly: true, previous: base };
    }
    if (id === 'already') return { commit: target, diskCommit: target };
    if (!rolloutId) return { commit: base, diskCommit: target };
    return { commit: target, diskCommit: target, rolloutId: ++polls === 1 ? 'old' : rolloutId, phase: 'confirmed' };
  };
  const rollout = createRollout({ dir, selfId: 'self', members, call, pollMs: 5, waitMs: 500, push: false });
  rollout.start({ target });
  await waitFor(() => !rollout.busy());
  assert.match(rollout.status().error, /offline/);
  assert.equal(polls, 2); assert.equal(rollbacks, 0);
  assert.deepEqual(rollout.status().done, []);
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
  fs.mkdirSync(path.join(root, 'docs'));
  fs.writeFileSync(path.join(root, 'docs/self-heal-runbook.md'), '工作区内的修复指南');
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
  assert.match(prompt, /工作区内的修复指南/);
  assert.ok(prompt.includes(item.id));
  assert.match(prompt, /检索.*docs\/fixes\//);
  assert.match(prompt, /docs\/fixes\/TEMPLATE\.md/);
  assert.match(prompt, /复发.*回归/);
  assert.doesNotMatch(prompt, /self-heal-runbook\.md 末尾追加/);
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

test('self-heal reads actual TAP and spec summaries and ignores nested and colored output', () => {
  const { testsPassed } = require('../core/self-heal/fixer');
  for (const reporter of ['tap','spec']) {
    const output = execFileSync(process.execPath, ['--test','--test-reporter='+reporter,path.join(__dirname,'session-reference.test.js')], { encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:undefined} });
    const counts = parseTests('# pass 999\n'+output);
    assert.ok(counts.total > 0);
    assert.equal(counts.total,counts.pass);
    assert.equal(testsPassed(counts, true), true);
    assert.equal(testsPassed(counts, false), false, 'a nonzero exit must override any summary');
  }
  assert.deepEqual(parseTests('  # tests 9\n# tests 3\r\n# pass 2\r\n# fail 1\r\n'),{total:3,pass:2,fail:1});
  assert.deepEqual(parseTests('\x1b[33mℹ tests 2\x1b[0m\nℹ pass 2\nℹ fail 0'),{total:2,pass:2,fail:0});
  for(const s of ['# tests 1\n# pass 1','# tests 1\n# pass 0\n# fail 0\n# skipped 1',
    '# tests 1\n# pass 1\n# fail 0\n# cancelled 1', '# tests 2\n# pass 1\n# fail 1','no summary']) {
    assert.equal(testsPassed(parseTests(s), true),false,s);
  }
  assert.equal(testsPassed(parseTests('# tests 2\n# pass 1\n# fail 0\n# skipped 1'), true),true);
});
