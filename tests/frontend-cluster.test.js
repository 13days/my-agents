const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'panel.css'), 'utf8');
const clusterSource = html.slice(html.indexOf('async function renderClusterPanel('), html.indexOf('// Engine runtime nodes:'));

test('the connections page loads cluster state as an optional capability', () => {
  assert.match(clusterSource, /api\('GET', 'cluster'\)/);
  assert.match(clusterSource, /role="alert"/);
  assert.match(clusterSource, /data\.enabled === false/);
  assert.match(clusterSource, /workspaces/);
  assert.ok(html.indexOf('id="cluster-panel"') < html.indexOf('class="connection-workspace"'));
});

test('machine controls never use a leadership transfer to configure message delivery', () => {
  assert.doesNotMatch(clusterSource, /cluster\/transfer|data-cluster-transfer|改由此机接收消息|接收聊天消息|接收待命|Receives chat messages|Chat message receiver|チャットメッセージを受信/);
});

test('cluster and runtime-node copy stays explicit in Chinese and English', () => {
  for (const text of ['电脑与 AI 账号', 'Computers & AI accounts', '连接电脑', '项目文件夹', 'Project folders', 'AI 账号', 'AI accounts', '集群协调者', 'Cluster coordinator', 'クラスターの調整役', '新任务默认执行机器', 'Default machine for new tasks', '只运行任务', 'Runs tasks only', '添加电脑', 'Add computer', 'SSH 地址', 'SSH address']) assert.ok(html.includes(text), `missing UI copy: ${text}`);
  assert.match(css, /\.machine-grid/);
  assert.match(css, /\.panel-layers/);
  assert.doesNotMatch(html, /data-node-kind/, 'one add-machine flow, no runtime/cluster choice');
  assert.match(html, /nodes\/provision/);
});

test('cluster member helpers normalize voting roles and engine CLI state', () => {
  const helperSource = html.slice(html.indexOf('function clusterMemberKind('), html.indexOf('async function renderClusterPanel('));
  const context = vm.createContext({
    rt: (_zh, en) => en,
    hasEngine: id => id === 'claude',
    engineLabel: id => id === 'claude' ? 'Claude Code' : id,
  });
  vm.runInContext(helperSource, context);
  assert.equal(vm.runInContext("clusterMemberKind({ witness: true })", context), 'witness');
  assert.equal(vm.runInContext("clusterMemberKind({ learner: true })", context), 'learner');
  assert.equal(vm.runInContext("clusterMemberKind({ voter: true })", context), 'voter');
  context.member = { engines: { claude: { version: '1.2.3', installed: true }, codex: false } };
  assert.equal(vm.runInContext('clusterEngineSummary(member)', context), 'Claude Code 1.2.3 · codex not installed');
});

test('cluster response renders health, membership and a read-only coordinator', async () => {
  const section = { hidden: true, isConnected: true, innerHTML: '', querySelectorAll: () => [], remove() { this.removed = true; } };
  const controls = { '#cluster-panel': section, '#cluster-refresh': {}, '#cluster-copy-join': {} };
  const context = vm.createContext({
    state: { type: 'proxy' },
    $: selector => controls[selector] || null,
    api: async (method, route) => route === 'agent-access?machineId=local' ? { grants: [
      { name: 'Mobile reviewer', role: 'read', pairedAt: 10, machineIds: ['linux'] },
      { name: 'Unredeemed code', role: 'manage', machineIds: ['mac'] },
      { id: 'prior', name: 'Historical helper', role: 'read', pairedAt: 4 },
    ] } : route === 'workspaces' ? { machines: [], config: { defaults: {}, projects: [] } } : ({
      enabled: true, clusterId: 'office', nodeId: 'mac', role: 'leader', leader: { id: 'mac', label: 'Mac' },
      nodeHealth: [
        { id: 'linux', stability: { level: 'yellow', memory: { rssMb: 98 }, disk: { freeMb: 2048 }, degradation: { capturesPaused: true } } },
        { id: 'mac', stability: { level: 'green', memory: { rssMb: 45 }, eventLoop: { p99Ms: 0 } } },
      ],
      quorum: 2, voters: 3, online: 2, hasQuorum: true, term: 8,
      leaseUntil: Date.now() + 12000, automaticFailover: true,
      joinCommand: 'my-agents cluster join --token secret',
      members: [
        { id: 'mac', label: 'Mac', liveUrl: 'http://mac.example:4321', platform: 'darwin', version: '0.17.0', voter: true, online: true, role: 'leader', gatewayStatus: 'connected', engines: [{ id: 'claude', cli: { version: '2.0' } }] },
        { id: 'linux', label: 'Linux', liveUrl: 'http://linux.example:4321', platform: 'linux', version: '0.17.0', voter: true, online: true, role: 'follower', gatewayStatus: 'starting', engines: [{ id: 'codex', installed: false }] },
      ],
    }),
    rt: (_zh, en) => en,
    esc: value => String(value).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`),
    hasEngine: id => id === 'claude', engineLabel: id => id === 'claude' ? 'Claude Code' : id,
    navigator: { clipboard: { writeText: async () => {} } }, toast() {}, confirm: () => true,
  });
  const source = html.slice(html.indexOf('function clusterStatusBadge('), html.indexOf('// Engine runtime nodes:'));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'health-ui.js'), 'utf8'), context);
  vm.runInContext(source, context);
  await vm.runInContext('renderClusterPanel()', context);
  assert.equal(section.hidden, false);
  const routing = section.innerHTML.split('class="machine-grid"')[0];
  assert.match(routing, /execution-default/);
  assert.doesNotMatch(routing, /machine-receiver|Chat message receiver|cluster-transfer/i);
  const [, mac, linux] = section.innerHTML.split(/<article class="machine-card[^"]*"/);
  assert.match(mac, /mac\.example:4321/);
  assert.match(mac, /45 MB/);
  assert.match(mac, /0 ms/);
  assert.match(routing, /Cluster diagnostics/);
  assert.match(routing, /data-unassigned-grant="prior">Historical helper<\/button>/);
  assert.doesNotMatch(mac, /Cluster diagnostics|Mobile reviewer/);
  assert.match(linux, /Mobile reviewer/);
  assert.doesNotMatch(section.innerHTML, /Unredeemed code/);
  assert.doesNotMatch(mac, /98 MB/);
  assert.match(linux, /linux\.example:4321/);
  assert.match(linux, /98 MB/);
  assert.match(linux, /2\.0 GB/);
  assert.match(linux, /Under pressure · Automatic protection active/);
  assert.doesNotMatch(linux, /Cluster diagnostics|0 ms/);
  assert.equal(vm.runInContext('machineHealthMarkup({stability:{level:"green"}}, false)', context), '');
  assert.match(vm.runInContext('machineHealthMarkup({stability:null}, true)', context), /Waiting for metrics/);
  assert.match(section.innerHTML, /2 machines online/);
  assert.match(section.innerHTML, /majority/);
  assert.match(mac, /Cluster coordinator/);
  assert.match(linux, /Cluster member/);
  assert.doesNotMatch(section.innerHTML, /data-cluster-transfer/);
  assert.doesNotMatch(section.innerHTML, /data-copy-panel-link/);
  const proxy = html.slice(html.indexOf('async function renderProxyTab('));
  assert.doesNotMatch(proxy, /data-copy-panel-link|data-agent-access/);
  const access = html.slice(html.indexOf('async function renderIMAccess('), html.indexOf('const $ ='));
  assert.match(access, /openAgentAccess\(\{api, rt, container/);
  assert.match(access, /renderDeviceAccess\(container/);
  assert.doesNotMatch(section.innerHTML, /IM ingress|Agent runtime|Panel link/, 'no internal jargon');
});

test('machine ids are derived from the SSH target or host name and never collide', () => {
  const { machineId } = require('../node/provision');
  assert.equal(machineId('me@devbox.corp.net', '', []), 'devbox');
  assert.equal(machineId('me@10.0.0.8', 'n10-000-008', []), 'n10-000-008');
  assert.equal(machineId('me@box', '', ['box', 'box-2']), 'box-3');
  assert.notEqual(machineId('me@local', '', []), 'local');
});

test('concurrent and repeated SSH setup reserves the panel id and connects a host once', async () => {
  const { createMachineProvisioner } = require('../node/provision');
  let installs = 0;
  const rows = [];
  const hub = { list:() => rows, add: node => { rows.push(node); return node; }, ensure:async () => {} };
  const addMachine = createMachineProvisioner({hub, reservedIds:() => ['mac'], provision:async () => {
    installs++; await new Promise(resolve => setImmediate(resolve)); return {hostname:'mac', command:'runner'};
  }});
  const [first, second] = await Promise.all([addMachine('dev@mac',''), addMachine('dev@mac','')]);
  assert.equal(first.node.id,'mac-2'); assert.equal(second.node, first.node);
  assert.equal((await addMachine('dev@mac','')).existing,true);
  assert.equal(installs,1); assert.equal(rows.length,1);
});

test('each registered engine opens just its first supported connection view', () => {
  const enabled = new Set(['claude','codex','deepseek']);
  const context = vm.createContext({rt: (_zh,en) => en, esc: String, engineEmblem: () => '', hasEngine: id => enabled.has(id), can: id => enabled.has(id)});
  vm.runInContext(html.slice(html.indexOf('const POOL_ENGINES'), html.indexOf('// Cluster control plane')), context);
  const views = id => [...context.engineConnectionPanel({id,label:id}).matchAll(/data-connection-content="(\w+)"( hidden)?>/g)].map(match => [match[1], !match[2]]);
  for (const engine of ['claude','codex']) assert.deepEqual(views(engine), [['accounts',true],['terminal',false],['usage',false]]);
  assert.deepEqual(views('deepseek'), [['shared',true],['provider',false]]);
  assert.deepEqual(views('native-cli'), [['native',true]]);
  assert.match(context.cliStatus({cli:{path:'/bin/example'},nodes:[{label:'Linux',remote:true}]}), /Installed on Linux/);
  enabled.delete('claude');
  assert.doesNotMatch(context.engineConnectionPanel({id:'deepseek', label:'Harness'}), /data-shared-accounts/);
  assert.deepEqual(views('claude'), [['native',true]]);
});
