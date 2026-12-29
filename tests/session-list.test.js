const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('external transcript updates move existing sessions ahead of stale CLI history', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = source.indexOf('function listSessions() {');
  const end = source.indexOf('function transcriptPathFor(', start);
  const context = vm.createContext({ machineId: () => 'mac', conversations: { read: () => ({}) }, manualTitleOf: require('../conversation-state').manualTitleOf,
    codexSessions: { list: () => [], pathFor: () => '', messages: () => null }, isCodexPath: () => false, isCodexSession: () => false,
    path,
    require: name => { assert.equal(name, './core/transcript-labels'); return { transcriptLabels: file => file.includes('new-cli') ? { sessionName: 'project-plugin-recommendations', gitBranch: 'worktree-isolated-task', cwd: '/project/.claude/worktrees/isolated-task' } : {} }; },
    accountRouter: { sessions: () => ({ items: [] }) },
    sessionStore: { read: () => ({ older: { title: 'Renamed older session' }, removed: { deleted: true } }) },
    transcriptFiles: () => ({ sessionFiles: ['/sessions/older.jsonl', '/sessions/recent.jsonl', '/sessions/new-cli.jsonl', '/sessions/removed.jsonl'] }),
    readHistory: () => [{ sessionId: 'older', display: 'Old title', timestamp: 100 }, { sessionId: 'recent', display: 'Recent', timestamp: 200 }],
    fs: { statSync: file => ({ mtimeMs: file.includes('older') ? 500 : file.includes('new-cli') ? 300 : 200 }) },
    transcriptHead: () => ({ title: 'CLI print session', cwd: '/project' }),
    latestTranscriptPrompt: () => ({ title: '', at: 0 }),
    ...require('../session-store'),
    manager: { busy: () => false },
    executionRuntime: { running: options => options.sessionIds ? ['new-cli'] : ['executor-handle'] },
  });
  vm.runInContext(source.slice(start, end), context);
  const sessions = vm.runInContext('listSessions()', context);
  assert.deepEqual(Array.from(sessions, item => item.id), ['older', 'new-cli', 'recent']);
  assert.equal(sessions[1].title, 'project-plugin-recommendations');
  assert.equal(sessions[1].gitBranch, 'worktree-isolated-task');
  assert.equal(sessions[1].project, '/project/.claude/worktrees/isolated-task');
  assert.equal(sessions[1].native, true);
  assert.equal(sessions[1].running, true);
  assert.equal(sessions[0].running, false);
  assert.equal(sessions[0].last, 500);
  assert.equal(sessions[0].title, 'Renamed older session');

  const delivery = '[my-agents 飞书发送上下文，本轮有效]\n' + 'routing metadata '.repeat(8) + '[/my-agents 飞书发送上下文]\n';
  const clipped = delivery.replace(/\s+/g, ' ').slice(0, 80);
  context.sessionStore.read = () => ({ older:{title:clipped, autoTitle:clipped, titleSource:'auto', autoTitleAt:999, initialPrompt:delivery + '查一下目录权限'} });
  context.latestTranscriptPrompt = () => ({ title:'继续', at:600 });
  const restored = context.listSessions().find(item => item.id === 'older');
  assert.equal(restored.title, '查一下目录权限');
  assert.equal(restored.latestPrompt, '继续');
  context.sessionStore.read = () => ({});
  context.latestTranscriptPrompt = () => ({ title:'A totally different request', at:700 });
  const continued = context.listSessions().find(item => item.id === 'older');
  assert.equal(continued.title, 'Old title');
  assert.equal(continued.latestPrompt, 'A totally different request');
});

test('only upstream inference failures reach the active turn, model discovery stays in diagnostics', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const warnings = [];
  const turnStart = Date.parse('2026-01-01T12:00:00Z');
  const context = vm.createContext({ manager: { busy: () => true, current: () => ({ engine: 'claude', session: { currentId: 'turn' }, job: { turnStartedAt: () => turnStart } }), warn: (...args) => warnings.push(args) } });
  context.isContextOverflow = require('../core/route-policy').isContextOverflow;
  vm.runInContext(source.slice(source.indexOf('function warnUpstream('), source.indexOf('function recordExchange(')), context);
  const failed = { status: 502, sessionId: 'active', responseBody: '{"error":"上游连接失败或超时"}' };
  context.warnUpstream({ ...failed, path: '/codex-subscription/v1/models' });
  context.warnUpstream({ ...failed, path: '/v1/messages', observation: { purpose: 'title' } });
  context.warnUpstream({ ...failed, path: '/v1/messages', startedAt: new Date(turnStart - 1000).toISOString() });
  context.warnUpstream({ ...failed, path: '/v1/messages', status: 400, responseBody: JSON.stringify({ error: { type: 'invalid_request_error', code: 'context_length_exceeded' } }) });
  context.warnUpstream({ ...failed, path: '/v1/messages?beta=true' });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][1], /连接失败或超时（HTTP 502）/);
  assert.equal(warnings[0][2], 'upstream_retry');
  assert.equal(warnings[0][3], 502);
});

test('directory titles consume only new prompts, keep chronological boundaries and never mutate a previous result',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
  const context=vm.createContext({taskTitle:text=>text,accountRouter:{},registry:{}});
  vm.runInContext(source.slice(source.indexOf('function listSessions() {'),source.indexOf('function collectSessionRows(')),context);
  let visited=0;
  const history=[{sessionId:'a',get display(){visited++;return 'first'},timestamp:5}];
  const files=new Map([['a','file']]);
  const first=context.promptSummaries(history,files).get('a');
  const initial=visited;
  first.last=10000;
  history.push({sessionId:'a',display:'earlier',timestamp:3},{sessionId:'b',display:'other',timestamp:7});
  const next=context.promptSummaries(history,files);
  assert.equal(visited,initial);
  assert.equal(next.get('a').last,5);
  assert.equal(next.get('a').firstTitle,'earlier');
  assert.equal(next.get('a').count,2);
  assert.equal(next.has('b'),false);
  assert.equal(context.promptSummaries([],files).size,0);
});
