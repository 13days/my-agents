require('./fixtures/local-pricing.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PassThrough } = require('node:stream');

const { EventEmitter } = require('node:events');
const { openClaudeSession } = require('../engines/claude/session');

// A fake Claude CLI process driven through the real session adapter.
function fakeHost() {
  const spawned = [];
  return {
    spawned,
    spawn(cmd, args, options) {
      const child = new EventEmitter();
      child.env = options.env;
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.writes = [];
      child.stdin = { destroyed: false, writableEnded: false, on() {}, write: data => child.writes.push(JSON.parse(data)), end() { this.writableEnded = true; } };
      child.kills = []; child.kill = signal => child.kills.push(signal);
      child.args = args;
      spawned.push(child);
      return child;
    },
  };
}

test('routed Claude sessions can use the native profile without switching the service login', async () => {
  const { createClaudeEngine } = require('../engines/claude');
  const home = path.resolve('test-home'), login = path.join(home, 'separate-login');
  const env = Object.freeze({ HOME: home, CLAUDE_CLI: '/bin/claude', CLAUDE_CONFIG_DIR: login, CLAUDE_CODE_OAUTH_TOKEN: 'login-only' });
  const route = Object.freeze({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:4322', ANTHROPIC_AUTH_TOKEN: 'proxy', ANTHROPIC_API_KEY: '' });
  const accounts = { clientEnv: () => route, modelEnvForSession: async () => ({}) };
  const transcripts = { path: () => null, messages: () => [] };
  async function launch(routedConfigDir, { resume = false, routeEnv, proxy = true } = {}) {
    const host = fakeHost();
    host.homeDir = () => home;
    const adapter = createClaudeEngine({ env, accounts: proxy ? accounts : null, transcripts, routedConfigDir });
    await adapter.open({ host, sessionId: 'session', cwd: home, model: 'custom-id', resume, routeEnv, emit() {}, onIdle() {}, onClosed() {} });
    const [child] = host.spawned;
    child.emit('close', 0);
    return child;
  }
  const native = path.join(home, '.claude');
  for (const resume of [false, true]) {
    const child = await launch(native, { resume, routeEnv: resume ? route : undefined });
    assert.equal(child.env.CLAUDE_CONFIG_DIR, undefined, 'default profile must also find ~/.claude.json');
    assert.equal(child.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(child.args[child.args.indexOf('--model') + 1], 'custom-id');
    assert.ok(child.args.includes(resume ? '--resume' : '--session-id'));
    const settings = JSON.parse(child.args[child.args.indexOf('--settings') + 1]);
    assert.deepEqual(Object.keys(settings), ['env']);
    assert.equal(settings.env.ANTHROPIC_BASE_URL, route.ANTHROPIC_BASE_URL);
    assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, 'proxy');
    assert.equal(settings.env.ANTHROPIC_API_KEY, '');
    assert.equal(settings.env.CLAUDE_CODE_OAUTH_TOKEN, '');
    assert.equal(settings.env.CLAUDE_CODE_USE_BEDROCK, '');
    assert.match(settings.env.ANTHROPIC_CUSTOM_HEADERS, /x-my-agents-effort/);
  }
  const custom = path.join(home, 'custom-profile');
  assert.equal((await launch(custom)).env.CLAUDE_CONFIG_DIR, custom);
  assert.equal((await launch()).env.CLAUDE_CONFIG_DIR, login, 'disabled by default');
  const direct = await launch(native, { proxy: false });
  assert.equal(direct.env.CLAUDE_CONFIG_DIR, login);
  assert.equal(direct.env.CLAUDE_CODE_OAUTH_TOKEN, 'login-only');
  assert.equal(direct.args.includes('--settings'), false);
  assert.equal(env.CLAUDE_CONFIG_DIR, login);
});

test('Claude context window follows only a matching routed CLI launch, not the next model', async () => {
  const { createClaudeEngine } = require('../engines/claude');
  const key = 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', model = 'custom-large';
  const env = { CLAUDE_CLI: '/bin/claude' }, route = { ANTHROPIC_BASE_URL: 'http://localhost:1234' };
  let windows = { [model]: 300000 }, target = { preferredModel: model, model: 'wildcard-target' };
  const accounts = {
    clientEnv: () => route, modelEnvForSession: async () => ({}),
    configuredTarget: (id, requested) => target || { model: requested },
  };
  const transcripts = { path: () => null, messages: () => [] };
  const engine = createClaudeEngine({ env, accounts, transcripts, contextWindows: () => windows });
  async function launch(options = {}, adapter = engine) {
    const host = fakeHost();
    await adapter.open({ host, cwd: '/tmp', sessionId: 'session', model, emit() {}, onIdle() {}, onClosed() {}, ...options });
    const [child] = host.spawned;
    child.emit('close', 0);
    return child;
  }
  const automatic = await launch({ useAccountModel: true });
  assert.equal(automatic.env[key], '300000');
  assert.equal(automatic.args[automatic.args.indexOf('--model') + 1], model);
  const settings = JSON.parse(automatic.args[automatic.args.indexOf('--settings') + 1]);
  assert.equal(settings.env.ANTHROPIC_BASE_URL, route.ANTHROPIC_BASE_URL);
  assert.equal(settings.env[key], undefined, 'do not override user/managed settings with --settings');
  assert.equal((await launch()).env[key], undefined, 'explicit ID is remapped by the account');
  target = { preferredModel: 'smaller', model };
  assert.equal((await launch({ useAccountModel: true })).env[key], undefined);
  assert.equal((await launch({ routeEnv: route, resume: true })).env[key], '300000');
  target = null;
  const unknown = createClaudeEngine({ env, transcripts, contextWindows: () => windows });
  assert.equal((await launch({ routeEnv: route }, unknown)).env[key], undefined, 'no known target');
  for (const other of ['', 'custom-large-v2', 'other', 'opus']) assert.equal((await launch({ model: other })).env[key], undefined);
  assert.equal((await launch({}, unknown)).env[key], undefined);
  assert.equal(env[key], undefined);
  assert.equal(route[key], undefined);
  windows = { [model]: 250000 };
  assert.equal((await launch()).env[key], '250000');
  assert.equal(automatic.env[key], '300000');
  assert.equal((await launch({ routeEnv: { ...route, [key]: '220000' } })).env[key], '220000');
  env[key] = '210000';
  assert.equal((await launch()).env[key], '210000');
  delete env[key];
  for (const bad of [undefined, {}, { [model]: '300000' }, { [model]: -1 }, { [model]: 1e10 }]) {
    windows = bad;
    assert.equal((await launch()).env[key], undefined);
  }
});

// Exercise the actual CLI stdout handler without starting the panel or a paid request.
function streamHarness(history = null, options = {}) {
  const host = fakeHost();
  const frames = [];
  let idle = 0;
  const session = openClaudeSession({
    host, cli: 'claude', env: {}, cwd: '/tmp', sessionId: 'test-session',
    emit: (event, data) => frames.push({ type: event, data }), onIdle: () => idle++, onClosed() {},
    transcript: () => history?.messages || [], ...options,
  });
  const child = host.spawned[0];
  const events = () => frames.map(({ type, data }) => ({ type, data: JSON.parse(JSON.stringify(data)) }));
  const send = msg => child.stdout.write(JSON.stringify(msg) + '\n');
  const partial = event => send({ type: 'stream_event', event });
  return { child, session, events, send, partial, get idle() { return idle; } };
}

test('first text delta is emitted before the assistant message or result exists', () => {
  const h = streamHarness();
  h.partial({ type: 'message_start' });
  h.partial({ type: 'content_block_delta', delta: { type: 'text_delta', text: '你' } });
  assert.deepEqual(h.events().filter(e => e.type === 'text').map(e => e.data.text), ['你']);
  assert.equal(h.events().some(e => e.type === 'done'), false);
  h.partial({ type: 'content_block_delta', delta: { type: 'text_delta', text: '好' } });
  h.send({ type: 'assistant', message: { content: [{ type: 'text', text: '你好' }] } });
  assert.deepEqual(h.events().filter(e => e.type === 'text').map(e => e.data.text), ['你', '好']);
});

test('only the main assistant response supplies the model for the current turn', () => {
  const h = streamHarness();
  h.session.submit('first', { prompt: 'hi' });
  for (const [model, extra] of [['sub-model',{parent_tool_use_id:'tool'}], ['<synthetic>',{}], ['wrong',{error:'api_error'}], ['gpt-6.2',{}]]) {
    h.send({type:'assistant', message:{model,content:[]}, ...extra});
  }
  const reports = h.events().filter(e => e.type === 'status' && e.data.kind === 'response_model');
  assert.deepEqual(reports.map(e => [e.data.messageId, e.data.model]), [['first', 'gpt-6.2']]);
});

test('raw streaming IDs and final CLI IDs reconcile into one tool call', () => {
  const h = streamHarness();
  h.partial({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'raw-1', name: 'Bash', input: {} } });
  h.send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'final-1', name: 'Bash', input: { command: 'ls' } }] } });
  h.send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'final-1', content: 'file.txt' }] } });
  assert.deepEqual(h.events().filter(e => e.type === 'tool').map(e => e.data.id), ['raw-1', 'raw-1']);
  assert.deepEqual(h.events().find(e => e.type === 'tool_result').data, { id: 'raw-1', output: 'file.txt', isError: false });
});

test('tool results are recovered from the transcript when the CLI omits them', () => {
  const h = streamHarness({ messages: [{ tools: [{ id: 'final-2', output: 'Recovered output', state: 'done' }] }] });
  h.partial({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'raw-2', name: 'Read', input: {} } });
  h.send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'final-2', name: 'Read', input: { file_path: 'a' } }] } });
  h.send({ type: 'result', result: 'Done' });
  assert.equal(h.events().find(e => e.type === 'tool_result').data.output, 'Recovered output');
  assert.equal(h.events().find(e => e.type === 'tool_result').data.id, 'raw-2');
});

test('tool input deltas and results retain their call IDs including failures', () => {
  const h = streamHarness();
  h.partial({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call-1', name: 'Read', input: {} } });
  h.partial({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.txt"}' } });
  h.send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'call-1', name: 'Read', input: { file_path: 'a.txt' } }] } });
  h.send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'File missing', is_error: true }] } });
  const events = h.events();
  assert.equal(events.find(e => e.type === 'tool_input').data.id, 'call-1');
  assert.deepEqual(events.filter(e => e.type === 'tool').at(-1).data.input, { file_path: 'a.txt' });
  assert.deepEqual(events.find(e => e.type === 'tool_result').data, { id: 'call-1', output: 'File missing', isError: true });
});

test('split UTF-8 chunks preserve the first token and incomplete JSON is held', () => {
  const h = streamHarness();
  const bytes = Buffer.from(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '你好' } } }) + '\n');
  const split = bytes.indexOf(Buffer.from('你')) + 1;
  h.child.stdout.write(bytes.subarray(0, split));
  assert.equal(h.events().some(e => e.type === 'text'), false);
  h.child.stdout.write(bytes.subarray(split));
  assert.equal(h.events().find(e => e.type === 'text').data.text, '你好');
});

test('CLI errors[] are surfaced as failures even when result text is empty', () => {
  const h = streamHarness();
  h.send({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Tool execution failed'], result: '' });
  assert.equal(h.events().find(event => event.type === 'error').data.error, 'Tool execution failed');
  assert.equal(h.events().find(event => event.type === 'done').data.isError, true);
  assert.equal(h.events().some(event => event.type === 'text'), false);
});

test('internal interrupt notices do not appear as user prompts in saved sessions', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = source.indexOf('function transcriptUserText(');
  const end = source.indexOf('function sessionMessages(', start);
  const context = vm.createContext({ visiblePromptText: require('../conversation-state').visiblePromptText }); vm.runInContext(source.slice(start, end), context);
  assert.equal(vm.runInContext('transcriptUserText("[Request interrupted by user]")', context), '');
  assert.equal(vm.runInContext('transcriptUserText([{type:"text",text:"[Request interrupted by user for tool use]"}])', context), '');
  assert.equal(vm.runInContext('transcriptUserText("这个目录下有什么")', context), '这个目录下有什么');
});

test('steering writes a real interrupt; a refused interrupt keeps the reply and warns', async () => {
  const h = streamHarness();
  h.session.submit('first', { prompt: 'first' }, false);
  h.session.submit('steer', { prompt: 'new direction' }, true);
  const interrupt = h.child.writes.find(w => w.request?.subtype === 'interrupt');
  assert.ok(interrupt);
  h.send({ type: 'control_response', response: { request_id: interrupt.request_id, subtype: 'error' } });
  assert.equal(h.events().filter(e => e.type === 'warning').length, 1);
  h.send({ type: 'result', result: 'ok' });
  assert.equal(h.events().find(e => e.type === 'done').data.interrupted, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.session.currentId, 'steer');
  assert.equal(h.child.writes.at(-1).message.content[0].text ?? h.child.writes.at(-1).message.content, 'new direction');
});

test('thinking deltas surface as reasoning events', () => {
  const h = streamHarness();
  h.partial({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
  h.partial({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } });
  h.partial({ type: 'content_block_stop', index: 0 });
  assert.equal(h.events().find(e => e.type === 'reasoning').data.text, 'plan');
});

test('a resumed Claude process drains its zero-turn recovery result before the new stdin prompt', async () => {
  const h = streamHarness(null, { resume: true });
  assert.ok(h.child.args.includes('--replay-user-messages'));
  h.session.submit('new-turn', { prompt: '改完了吗' });
  h.session.submit('follow-up', { prompt: 'second' });
  h.send({ type: 'user', uuid: 'old-turn', isReplay: true });
  h.send({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } });
  h.send({ type: 'result', subtype: 'success', num_turns: 0, result: '' });
  assert.equal(h.session.currentId, 'new-turn');
  assert.equal(h.events().some(e => ['text', 'done', 'idle'].includes(e.type)), false);
  h.send({ type: 'user', uuid: 'new-turn', isReplay: true });
  h.send({ type: 'assistant', message: { model: 'normal-model', content: [{ type: 'text', text: 'No response requested.' }] } });
  h.send({ type: 'result', subtype: 'success', num_turns: 1, result: 'No response requested.' });
  assert.equal(h.events().find(e => e.type === 'text').data.messageId, 'new-turn');
  assert.equal(h.events().find(e => e.type === 'done').data.messageId, 'new-turn');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.session.currentId, 'follow-up');
  h.send({ type: 'user', uuid: 'follow-up', isReplay: true });
  h.send({ type: 'result', subtype: 'success', num_turns: 0, result: '' });
  assert.equal(h.session.currentId, '');
});

test('a failed Claude resume before acknowledgement still reports the error', () => {
  const h = streamHarness(null, { resume: true });
  h.session.submit('failed-input', { prompt: 'try' });
  h.send({ type: 'result', subtype: 'error_during_execution', num_turns: 0, errors: ['session missing'], is_error: true });
  assert.equal(h.events().find(e => e.type === 'error').data.messageId, 'failed-input');
  assert.equal(h.events().find(e => e.type === 'done').data.isError, true);
});

test('Claude receives supplements while its first tool is active and one combined result settles each UUID', async () => {
  const h = streamHarness();
  h.session.submit('main', { prompt: 'start' });
  h.partial({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'reading', name: 'Read', input: {} } });
  for (const id of ['additional', 'last']) h.session.submit(id, { prompt: id, mode: 'insert' });
  assert.deepEqual(h.child.writes.filter(row => row.type === 'user').map(row => row.uuid), ['main','additional','last']);
  assert.ok(!h.child.writes.some(row => row.request?.subtype === 'interrupt'));
  h.session.submit('queued', { prompt: 'queue' }, false);
  for (const uuid of ['main','additional','last']) h.send({ type: 'user', isReplay: true, uuid });
  assert.equal(h.session.currentId, 'last');
  h.send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'reading', content: 'file' }] } });
  h.partial({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'combined' } });
  h.send({ type: 'result', subtype: 'success', num_turns: 2, total_cost_usd: 1, result: 'combined' });
  const events = h.events();
  assert.equal(events.find(e => e.type === 'tool_result').data.messageId, 'main');
  assert.equal(events.find(e => e.type === 'text').data.messageId, 'last');
  assert.deepEqual(events.filter(e => e.type === 'done').map(e => [e.data.messageId, !!e.data.continued]), [['main',true], ['additional',true], ['last',false]]);
  assert.equal(events.filter(e => e.type === 'done' && e.data.cost).length, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.session.currentId,'queued');
});

test('a written supplement acknowledged after a result starts the next turn without a second write', async () => {
  const h = streamHarness();
  h.session.submit('first', { prompt: 'question' });
  h.session.submit('second', { prompt: 'supplement', mode: 'insert' });
  h.send({ type: 'result', subtype: 'success', num_turns: 1, result: 'first answer' });
  h.send({ type: 'user', uuid: 'second', isReplay: true });
  h.send({ type: 'result', subtype: 'success', num_turns: 1, result: 'second answer' });
  assert.equal(h.child.writes.filter(row => row.uuid === 'second').length, 1);
  assert.deepEqual(h.events().filter(e => e.type === 'text').map(e => e.data.messageId), ['first','second']);
});

function cronTool(h, name, receipt, { input = {}, error = false, id = name } = {}) {
  h.send({type:'assistant',message:{content:[{type:'tool_use',id,name,input}]}});
  h.send({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content:'fixture',is_error:error}]},tool_use_result:receipt});
}
function stopSnapshot(h, list, extra = {}) {
  const init=h.child.writes.find(e=>e.request?.subtype==='initialize');
  const key=init.request.hooks.Stop?.[0]?.hookCallbackIds?.[0];
  assert.ok(key, 'The SDK stop hook should observe session_crons without modifying the result');
  const request_id='callback-'+h.child.writes.length;
  h.send({type:'control_request',request_id,request:{subtype:'hook_callback',callback_id:key,input:{
    hook_event_name:'Stop',session_id:'test-session',session_crons:list,...extra }}});
  assert.deepEqual(h.child.writes.at(-1),{type:'control_response',response:{subtype:'success',request_id,response:{}}});
}

test('a confirmed session cron keeps a settled CLI usable until the last delete, independently of other background tasks',async t=>{
  const h=streamHarness();
  t.after(()=>h.child.emit('close',0));
  h.session.submit('foreground',{prompt:'start'});
  const input={cron:'*/5 * * * *',prompt:'not in activity',recurring:true};
  const next=Date.now()+300000;
  cronTool(h,'CronCreate',{id:'first',recurring:true,durable:false,nextFireAt:next+0.75,maxAgeMs:2592000000},{input});
  h.send({type:'result',subtype:'success',result:'started'});
  await Promise.resolve();
  assert.equal(h.events().filter(e=>e.type==='done').length,1);
  assert.equal(h.session.currentId,'');
  assert.equal(h.session.busy,true);
  assert.equal(h.session.backgroundOnly,true);
  assert.deepEqual(h.session.backgroundTaskIds,['cron-first']);
  assert.deepEqual(h.session.schedules,[{id:'cron-first',schedule:input.cron,recurring:true,nextFireAt:next}]);
  h.session.submit('next-input',{prompt:'still here'});
  assert.equal(h.session.currentId,'next-input');
  assert.equal(h.session.backgroundOnly,false);
  cronTool(h,'CronDelete',{id:'first'},{error:true});
  cronTool(h,'CronList',{jobs:[{id:'first',...input},{id:'second',cron:'0 7 * * *',recurring:false}]});
  assert.deepEqual(h.session.backgroundTaskIds,['cron-first','cron-second']);
  cronTool(h,'CronDelete',{id:'first'},{id:'remove-1'});
  h.send({type:'system',subtype:'task_started',task_id:'monitor'});
  h.send({type:'result',subtype:'success'});
  assert.deepEqual(h.session.backgroundTaskIds,['monitor','cron-second']);
  h.session.submit('last-turn',{prompt:'cancel'});
  cronTool(h,'CronDelete',{id:'second'},{id:'remove-2'});
  h.send({type:'result',subtype:'success'});
  assert.deepEqual(h.session.backgroundTaskIds,['monitor']);
  h.send({type:'system',subtype:'task_notification',task_id:'monitor',status:'completed'});
  assert.equal(h.session.busy,false);
});

test('Stop snapshots restore and retire schedules, skip malformed or foreign hook data and never echo private prompts',async t=>{
  const h=streamHarness(null,{resume:true});
  t.after(()=>h.child.emit('close',0));
  h.session.submit('resume',{prompt:'continue'});
  const next=Date.now()+60000;
  const cron={id:'one',schedule:'5 * * * *',recurring:false,next_fire_at:next,prompt:'sensitive-task'};
  stopSnapshot(h,[cron]);
  stopSnapshot(h,[],{session_id:'different'});
  stopSnapshot(h,[],{agent_id:'nested'});
  stopSnapshot(h,undefined);
  stopSnapshot(h,[null]);
  h.send({type:'result',subtype:'success',result:'restored',num_turns:1});
  await Promise.resolve();
  assert.equal(h.session.backgroundOnly,true);
  assert.deepEqual(h.session.schedules,[{id:'cron-one',schedule:cron.schedule,recurring:false,nextFireAt:next}]);
  assert.doesNotMatch(JSON.stringify([h.session.schedules,h.child.writes,h.events()]),/sensitive-task/);
  h.send({type:'system',subtype:'init',session_id:'test-session'});
  stopSnapshot(h,[]);
  assert.equal(h.session.busy,true,'retain the CLI through the wakeup result');
  h.send({type:'result',subtype:'success',result:'wakeup complete'});
  await Promise.resolve();
  assert.equal(h.session.busy,false);
  assert.equal(h.session.backgroundOnly,false);
  assert.equal(h.events().filter(e=>e.type==='done').at(-1).data.autonomous,true);
});

test('failed calls, replayed or nested receipts and a textual promise are never a timer',t=>{
  const h=streamHarness();
  t.after(()=>h.child.emit('close',0));
  h.session.submit('initial-question',{prompt:'check'});
  cronTool(h,'CronCreate',{id:'ghost',recurring:true},{error:true});
  cronTool(h,'OtherTool',{id:'ghost',recurring:true});
  h.send({type:'assistant',message:{content:[{type:'tool_use',name:'CronCreate',id:'partial',input:{}}]}});
  for(const flags of [{isReplay:true},{parent_tool_use_id:'parent'},{isSidechain:true}]) {
    h.send({type:'user',...flags,message:{content:[{type:'tool_result',tool_use_id:'partial',content:'ok'}]},tool_use_result:{id:'ghost',recurring:true}});
  }
  h.send({type:'result',subtype:'success',result:'Scheduled recurring job ghost'});
  assert.equal(h.session.busy,false);
  assert.deepEqual(h.session.backgroundTaskIds,[]);
});

test('legacy one-shot wakeup is consumed without waiting for JSONL, and typed text cannot consume it',async t=>{
  const h=streamHarness();
  t.after(()=>h.child.emit('close',0));
  const prompt='one-time example';
  const submit=()=>{
    const key=h.child.writes[0].request.hooks.UserPromptSubmit?.[0].hookCallbackIds[0];
    assert.ok(key);
    h.send({type:'control_request',request_id:'submit-hook',request:{subtype:'hook_callback',callback_id:key,
      input:{hook_event_name:'UserPromptSubmit',prompt,session_id:'test-session'}}});
    assert.deepEqual(h.child.writes.at(-1).response.response,{});
  };
  h.session.submit('first-question',{prompt:'create'});
  cronTool(h,'CronCreate',{id:'once',recurring:false,durable:false},{input:{cron:'0 7 * * *',prompt}});
  h.send({type:'result',subtype:'success',result:'created'});
  await Promise.resolve();
  h.session.submit('regular-input',{prompt});
  submit();
  h.send({type:'result',subtype:'success',result:'regular answer'});
  await Promise.resolve();
  assert.equal(h.session.backgroundOnly,true);
  submit();
  assert.equal(h.session.busy,true);
  assert.equal(h.session.backgroundOnly,true,'a one-shot is still a background run until its answer arrives');
  assert.equal(h.session.schedules[0].firing,true);
  h.send({type:'result',subtype:'success',result:'alarm'});
  await Promise.resolve();
  assert.equal(h.session.busy,false);
  assert.equal(h.events().filter(e=>e.type==='done').at(-1).data.scheduled,true);
});

test('matching prompts cannot retire an arbitrary one-shot when the CLI supplies no fired task ID',()=>{
  const s=require('../engines/claude/schedules').createSessionSchedules(()=>{});
  const entries=['early','late'].map(id=>({id,recurring:false,prompt:'same text'}));
  s.replace(entries);
  assert.equal(s.fired('same text'),true);
  assert.ok(s.rows.every(r=>!r.firing),'do not guess which one fired');
  s.finish();
  assert.deepEqual(s.ids,['cron-early','cron-late']);
  s.replace(entries.slice(1));
  assert.deepEqual(s.ids,['cron-late']);
  s.close();
});

test('a confirmed native lifetime releases the idle guard and stop cancels pending expiry callbacks',async t=>{
  const h=streamHarness();
  t.after(()=>h.child.emit('close',0));
  h.session.submit('short-session',{prompt:'start'});
  cronTool(h,'CronCreate',{id:'temporary',recurring:true,maxAgeMs:20});
  h.send({type:'result',subtype:'success'});
  await Promise.resolve();
  assert.ok(h.session.busy);
  const idle = h.idle;
  await new Promise(resolve=>setTimeout(resolve,45));
  assert.equal(h.session.busy,false);
  assert.equal(h.idle,idle+1);
  h.session.submit('next-question',{prompt:'another'});
  cronTool(h,'CronCreate',{id:'long',recurring:true,maxAgeMs:2592000000});
  h.send({type:'result',subtype:'success'});
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(h.session.busy,'a 30 day timer must not overflow to 1 ms');
  h.session.stop();
  assert.deepEqual(h.session.backgroundTaskIds,[]);
  assert.deepEqual(h.session.schedules,[]);
});

test('a new query during a scheduled check cannot take the autonomous result',async t=>{
  const h=streamHarness();
  t.after(()=>h.child.emit('close',0));
  h.session.submit('first-request',{prompt:'start'});
  cronTool(h,'CronCreate',{id:'cycle',recurring:true,durable:false});
  h.send({type:'result',subtype:'success',result:'ready'});
  await Promise.resolve();
  h.send({type:'system',subtype:'init',session_id:'test-session'});
  h.session.submit('next-request',{prompt:'another'},false,undefined,true);
  assert.equal(h.session.pendingCount,1);
  assert.equal(h.child.writes.filter(v=>v.type==='user').length,1);
  h.send({type:'assistant',message:{content:[{type:'text',text:'scheduled result'}]}});
  h.send({type:'result',subtype:'success',result:'scheduled result'});
  await Promise.resolve();
  const auto=h.events().filter(e=>e.type==='done').at(-1).data;
  assert.equal(auto.autonomous,true);
  assert.equal(auto.messageId,undefined);
  assert.equal(h.session.currentId,'next-request');
  assert.deepEqual(h.child.writes.filter(v=>v.type==='user').map(v=>v.uuid),['first-request','next-request']);
  cronTool(h,'CronList',{jobs:[]});
  h.send({type:'result',subtype:'success',result:'my answer'});
  assert.equal(h.events().filter(e=>e.type==='done').at(-1).data.messageId,'next-request');
  assert.equal(h.session.busy,false);
});

test('manager idle cleanup leaves a confirmed cron alive and closes the original CLI after the last wakeup',async t=>{
  const { createRegistry }=require('../core/registry');
  const { createSessionManager }=require('../core/session-manager');
  const registry=createRegistry({defaultEngine:'claude'});
  registry.addNode({id:'local',host:require('../hosts/local').createLocalHost()});
  let h,opens=0;
  registry.register({
    id:'claude',meta:{label:'Claude'},capabilities:{sessionId:'assigned',liveInput:true},
    owns:()=>false, validModel:()=>true,
    open(options) {
      opens++;
      const {sessionId,emit,onClosed,onIdle}=options;
      h=streamHarness(null,{sessionId,emit,onClosed,onIdle});
      return h.session;
    },
  });
  const manager=createSessionManager({registry,idleMs:25,history:{ownerOf:()=>null,messages:()=>null,touch(){}}});
  t.after(()=>{h?.child.emit('close',0);manager.shutdown()});
  const {sessionId,run}=await manager.start({messageId:'original-input',prompt:'first',cwd:require('node:os').tmpdir()});
  cronTool(h,'CronCreate',{id:'tick',recurring:true,nextFireAt:Date.now()+300000},{input:{cron:'*/5 * * * *'}});
  h.send({type:'result',subtype:'success',result:'ready'});
  await new Promise(resolve=>setTimeout(resolve,60));
  assert.equal(h.child.stdin.writableEnded,false);
  assert.ok(manager.running({sessionIds:true}).includes(sessionId));
  assert.deepEqual(run.job.openTurns(),[]);
  const resumed=await manager.joinRunning({sessionId,jobId:run.job.meta.jobId,messageId:'followup-input',prompt:'next'});
  assert.equal(resumed,run);
  assert.equal(opens,1);
  h.send({type:'result',subtype:'success',result:'next answer'});
  await Promise.resolve();
  h.partial({type:'message_start'});
  cronTool(h,'CronDelete',{id:'tick'});
  h.send({type:'result',subtype:'success',result:'final report'});
  await new Promise(resolve=>setTimeout(resolve,60));
  assert.equal(h.child.stdin.writableEnded,true);
  assert.equal(h.child.kills.length,0);
  assert.equal(manager.busy(sessionId),false);
  assert.deepEqual(run.job.events.filter(e=>e.event==='done').map(e=>e.data.messageId),['original-input','followup-input',undefined]);
});

test('only a settled foreground with outstanding Claude tasks is background-only', async () => {
  const h = streamHarness();
  h.session.submit('first-message', { prompt:'work' });
  h.send({type:'system',subtype:'task_started',task_id:'watch'});
  h.send({type:'system',subtype:'task_started',task_id:'shell'});
  assert.equal(h.session.backgroundOnly,false);
  h.session.submit('second-message',{prompt:'next'});
  h.send({type:'result',subtype:'success',result:'ready'});
  assert.equal(h.session.backgroundOnly,false, 'queued input takes precedence between turns');
  await Promise.resolve();
  assert.equal(h.session.currentId,'second-message');
  assert.equal(h.session.backgroundOnly,false);
  h.send({type:'result',subtype:'success',result:'done'});
  await Promise.resolve();
  assert.equal(h.session.busy,true);
  assert.equal(h.session.backgroundOnly,true);
  assert.deepEqual(h.session.backgroundTaskIds,['watch','shell']);
  h.send({type:'system',subtype:'task_notification',status:'completed',task_id:'shell'});
  assert.deepEqual(h.session.backgroundTaskIds,['watch']);
  h.partial({type:'message_start'});
  assert.equal(h.session.backgroundOnly,true, 'autonomous work on a monitor is not a new user turn');
  h.send({type:'result',subtype:'success',result:'update'});
  h.session.submit('third-message',{prompt:'follow up'});
  assert.equal(h.session.backgroundOnly,false);
  h.send({type:'result',subtype:'success',result:'done'});
  assert.equal(h.session.backgroundOnly,true);
  h.send({type:'system',subtype:'task_notification',status:'stopped',task_id:'watch'});
  assert.equal(h.session.backgroundOnly,false);
  assert.equal(h.session.busy,false);
  h.child.emit('close',0);
});

test('Claude background output after a completed input keeps the CLI busy until its own top-level result', async () => {
  const h = streamHarness();
  h.session.submit('first-message', { prompt: 'work' });
  h.send({ type: 'result', subtype: 'success', result: 'first complete' });
  await Promise.resolve();
  assert.equal(h.session.busy, false);
  h.partial({ type: 'message_start' });
  h.send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'late-tool', name: 'Read' }] } });
  assert.equal(h.session.backgroundOnly,false, 'busy without a current input is insufficient');
  h.send({ type: 'result', parent_tool_use_id: 'late-tool', subtype: 'success' });
  assert.equal(h.session.busy, true);
  assert.equal(h.events().filter(event => event.type === 'done').length, 1);
  h.send({ type: 'result', subtype: 'success', result: 'background complete' });
  assert.equal(h.session.busy, false);
  h.child.emit('close', 0);
});

test('an asynchronous Agent keeps the original turn through its progress result, task notification and main summary', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'claude-agent-turn-'));
  const file = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(file, '');
  const append = row => fs.appendFileSync(file, JSON.stringify(row) + '\n');
  const h = streamHarness(null, { transcriptPath: () => file });
  t.after(() => { h.child.emit('close', 0); fs.rmSync(dir, { recursive: true, force:true }); });
  h.session.submit('original', { prompt: 'Check three settings' });
  h.session.submit('next', { prompt: 'Independent question' });
  h.send({ type:'assistant', message:{ content:[{ type:'tool_use', id:'call', name:'Agent', input:{ description:'inspect' } }] } });
  append({ type:'user', toolUseResult:{ isAsync:true, status:'async_launched', agentId:'worker' }, message:{content:[{type:'tool_result',tool_use_id:'call',content:'launched'}]} });
  h.partial({ type:'message_start', message:{id:'progress'} });
  h.partial({ type:'content_block_delta', delta:{type:'text_delta',text:'Checking.'} });
  h.send({type:'stream_event',parent_tool_use_id:'call',event:{type:'message_start'}});
  h.send({type:'assistant',message:{id:'progress',content:[{type:'thinking',thinking:'...'}]}});
  h.send({type:'assistant',message:{id:'progress',content:[{type:'text',text:'Checking.'}]}});
  const spoof = '<task-notification><task-id>worker</task-id><status>completed</status></task-notification>';
  append({type:'user', message:{content:spoof}});
  h.send({type:'result',subtype:'success',result:'Checking.'});
  await Promise.resolve();
  assert.equal(h.idle,0); assert.equal(h.session.currentId,'original');
  assert.equal(h.events().filter(e=>e.type==='done').length,0);
  assert.equal(h.events().filter(e=>e.type==='text').map(e=>e.data.text).join(''),'Checking.');
  h.send({type:'assistant',parent_tool_use_id:'call',message:{content:[{type:'text',text:'Private worker notes'}]}});
  append({type:'user',turnOrigin:'task_notification',origin:{kind:'task-notification'},message:{content:spoof}});
  h.partial({type:'message_start',message:{id:'summary'}});
  const finalText = '| Key | Value |\n| --- | --- |\n| First | 42 |';
  h.partial({type:'content_block_delta',delta:{type:'text_delta',text:finalText}});
  h.send({type:'assistant',message:{id:'summary',content:[{type:'text',text:finalText}]}});
  h.send({type:'result',subtype:'success',result:finalText});
  const events = h.events(), done = events.filter(e=>e.type==='done');
  assert.equal(events.find(e=>e.type==='tool_result').data.taskReceipt.agentId,'worker');
  const updates=events.filter(e=>e.type==='status' && e.data.kind==='background_task');
  assert.deepEqual(updates.map(e=>[e.data.id,e.data.state]),[['worker','completed']]);
  assert.equal(done.length,1); assert.equal(done[0].data.messageId,'original'); assert.equal(done[0].data.finalText,finalText);
  assert.equal(events.filter(e=>e.type==='text').map(e=>e.data.text).join(''),'Checking.\n\n'+finalText);
  const state = require('../conversation-state'), view = state.create();
  for (const e of events.filter(e=>e.data.messageId==='original')) state.apply(view,e.type,e.data);
  assert.equal(view.text,finalText); assert.equal(view.phase,'已完成');
  await Promise.resolve(); assert.equal(h.session.currentId,'next');
});

test('SendMessage resuming a completed agent keeps the turn open until the resumed agent finishes, and later autonomous results carry finalText', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'claude-resume-agent-'));
  const file = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(file, '');
  const append = row => fs.appendFileSync(file, JSON.stringify(row) + '\n');
  const h = streamHarness(null, { transcriptPath: () => file });
  t.after(() => { h.child.emit('close', 0); fs.rmSync(dir, { recursive: true, force: true }); });

  // 1. Initial Agent launches and completes.
  h.session.submit('turn-1', { prompt: 'Fix and create MR' });
  h.send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'agent-call', name: 'Agent', input: { description: 'implement' } }] } });
  append({ type: 'user', toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'worker-1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'agent-call', content: 'launched' }] } });
  h.send({ type: 'result', subtype: 'success', result: '已派发实现' });
  assert.equal(h.events().filter(e => e.type === 'done').length, 0);

  // worker-1 completes, then SendMessage resumes the SAME worker-1 before the turn finishes.
  append({ type: 'user', turnOrigin: 'task_notification', origin: { kind: 'task-notification' }, message: { content: '<task-notification><task-id>worker-1</task-id><status>completed</status></task-notification>' } });
  h.send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'resume-call', name: 'SendMessage', input: { to: 'worker-1', content: 'add boundary test' } }] } });
  h.send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'resume-call', content: JSON.stringify({ success: true, message: 'Resuming agent worker-1', resumedAgentId: 'worker-1' }) }] } });
  h.send({ type: 'result', subtype: 'success', result: '还在补最后一条边界回归，合并请求尚未创建。' });
  // Turn must STILL stay open because worker-1 was resumed.
  assert.equal(h.events().filter(e => e.type === 'done').length, 0);
  assert.equal(h.session.currentId, 'turn-1');

  // Resumed worker-1 finishes and main produces final MR reply.
  append({ type: 'user', turnOrigin: 'task_notification', origin: { kind: 'task-notification' }, message: { content: '<task-notification><task-id>worker-1</task-id><status>completed</status></task-notification>' } });
  h.partial({ type: 'message_start', message: { id: 'mr-final' } });
  const mrReply = '已改并提交合并请求：!13689';
  h.partial({ type: 'content_block_delta', delta: { type: 'text_delta', text: mrReply } });
  h.send({ type: 'assistant', message: { id: 'mr-final', content: [{ type: 'text', text: mrReply }] } });
  h.send({ type: 'result', subtype: 'success', result: mrReply });
  const doneEvents = h.events().filter(e => e.type === 'done');
  assert.equal(doneEvents.length, 1);
  assert.equal(doneEvents[0].data.messageId, 'turn-1');
  assert.equal(doneEvents[0].data.finalText, mrReply);
  assert.equal(doneEvents[0].data.autonomous, undefined);

  // 2. Later, an autonomous background notification (e.g. CI watcher) wakes Claude after done.
  h.partial({ type: 'message_start', message: { id: 'ci-followup' } });
  h.send({ type: 'result', subtype: 'success', result: '远端 CI 已全部通过。' });
  const allDone = h.events().filter(e => e.type === 'done');
  assert.equal(allDone.length, 2);
  assert.equal(allDone[1].data.autonomous, true);
  assert.equal(allDone[1].data.finalText, '远端 CI 已全部通过。');
  assert.equal(allDone[1].data.messageId, undefined);
});

test('a completion notice racing the progress result waits for a subsequent main response; duplicate notices do not rearm it', () => {
  const h = streamHarness();
  h.session.submit('turn', {prompt:'Work'});
  h.send({type:'assistant', message:{id:'first',content:[{type:'tool_use',name:'Agent',id:'tool',input:{run_in_background:true}}]}});
  h.send({type:'system',subtype:'task_started',task_id:'worker',tool_use_id:'tool'});
  const finish = {type:'system',subtype:'task_notification',task_id:'worker',status:'completed'};
  h.send(finish);
  h.send({type:'result',subtype:'success',result:'Waiting.'});
  assert.equal(h.events().some(e=>e.type==='done'),false);
  h.partial({type:'message_start',message:{id:'next'}});
  h.send(finish);
  h.send({type:'result',subtype:'success',result:'Final summary.'});
  assert.equal(h.events().filter(e=>e.type==='done').length,1);
  assert.equal(h.events().at(-1).data.finalText,'Final summary.');
  h.child.emit('close',0);
});

test('a synchronous Agent tool can complete its turn without a background completion notice', () => {
  const h = streamHarness();
  h.session.submit('sync', {prompt:'Work'});
  h.send({type:'assistant',message:{content:[{type:'tool_use',id:'agent',name:'Agent',input:{}}]}});
  h.send({type:'system',subtype:'task_started',task_id:'sync-worker',tool_use_id:'agent'});
  h.send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'agent',content:'Synchronous report'}]}});
  h.send({type:'result',subtype:'success',result:'Final'});
  assert.equal(h.events().filter(e=>e.type==='done').length,1);
  h.child.emit('close',0);
});

test('tool snapshots retain the emitting response model across retries, nested streams and missing metadata', () => {
  const h = streamHarness();
  h.session.submit('turn', {prompt:'check'});
  for (const [id, model] of [['a','first'],['b','second'],['c',undefined]]) {
    h.partial({type:'message_start', message:{id,model}});
    h.send({type:'stream_event',parent_tool_use_id:'parent',event:{type:'message_start',message:{id:'nested',model:'child'}}});
    const block = {type:'tool_use',id:'tool-'+id,name:'Read',input:{}};
    h.partial({type:'content_block_start',index:0,content_block:block});
    h.send({type:'assistant',message:{id,content:[block]}});
  }
  assert.deepEqual(h.events().filter(e=>e.type==='tool').map(e=>e.data.model),['first','first','second','second',undefined,undefined]);
});

test('Claude reports cumulative output usage for each main response only', () => {
  const h = streamHarness();
  h.session.submit('first', {prompt:'hi'});
  h.partial({type:'message_start',message:{id:'a'}});
  const delta = output_tokens => ({type:'message_delta',usage:{output_tokens}});
  h.partial(delta(12));
  h.send({type:'stream_event',parent_tool_use_id:'child',event:delta(999)});
  h.partial(delta(12));
  h.partial(delta(-1));
  h.partial({type:'message_start',message:{id:'b'}});
  h.partial(delta(5));
  assert.deepEqual(h.events().filter(e=>e.data.kind==='output_usage')
    .map(({data:d})=>[d.messageId,d.responseId,d.outputTokens]), [['first','a',12],['first','b',5]]);
});

test('Claude compaction is scoped to the active main turn and ends at the real boundary', () => {
  const h = streamHarness();
  const compact = { type:'system', subtype:'status', status:'compacting' };
  const boundary = { type:'system', subtype:'compact_boundary', compact_metadata:{ pre_tokens:30000 } };
  const progress = () => h.events().filter(e=>e.data.kind==='model_progress').map(e=>e.data);
  h.send(compact);
  h.session.submit('first', {prompt:'hi'});
  h.send({...compact,parent_tool_use_id:'child'});
  assert.deepEqual(progress(), []);
  h.send(compact);
  const token = h.session.compaction;
  assert.ok(token);
  h.send(compact);
  h.send({...boundary,parent_tool_use_id:'child'});
  assert.equal(h.session.compaction, token);
  h.send({...compact,status:null});
  h.send(boundary);
  h.send(boundary);
  assert.ok(!h.session.compaction);
  assert.deepEqual(progress(), ['compacting','compacted'].map(phase=>({messageId:'first',kind:'model_progress',phase,characters:0})));
  h.send(compact);
  assert.notEqual(h.session.compaction,token);
  h.send({type:'result',subtype:'success',result:'done'});
  h.send(boundary);
  assert.ok(!h.session.compaction);
  assert.equal(progress().length,3);
});

test('a new Claude request without a boundary never announces successful compaction', () => {
  const h = streamHarness();
  h.session.submit('first', {prompt:'hi'});
  const status = value => h.send({type:'system',subtype:'status',status:value});
  status('requesting');
  status('compacting');
  status(null);
  status('requesting');
  assert.ok(!h.session.compaction);
  assert.deepEqual(h.events().filter(e=>e.data.kind==='model_progress').map(e=>e.data.phase), ['compacting','requesting']);
});

test('Claude usage combines raw deltas and snapshots without charging repeated blocks or a previous turn',()=>{
  const h=streamHarness();
  h.session.submit('first',{prompt:'one'});
  const message={id:'one',model:'claude-sonnet-4-6',usage:{input_tokens:100,cache_read_input_tokens:800,
    cache_creation_input_tokens:200,cache_creation:{ephemeral_1h_input_tokens:100},output_tokens:1}};
  h.partial({type:'message_start',message});
  h.partial({type:'message_delta',usage:{output_tokens:12}});
  h.send({type:'assistant',message:{...message,content:[{type:'thinking'}]}});
  h.send({type:'assistant',message:{...message,content:[{type:'text',text:'answer'}]}});
  h.send({type:'assistant',parent_tool_use_id:'child',message:{...message,id:'other',content:[]}});
  h.send({type:'result',subtype:'success',total_cost_usd:99,usage:{input_tokens:123456},result:'answer'});
  const done=()=>h.events().filter(e=>e.type==='done').at(-1).data.claudeUsage;
  assert.equal(done()?.model,message.model);
  assert.equal(done().input,1100);assert.equal(done().cached,800);assert.equal(done().cacheWrite,200);
  assert.equal(done().output,12);assert.ok(Math.abs(done().estimateUsd-0.001695)<1e-12);
  h.session.submit('second',{prompt:'two'});
  h.send({type:'assistant',message:{id:'second',model:'unpriced',content:[{type:'text',text:'ok'}]}});
  h.send({type:'result',subtype:'success',result:'ok'});
  assert.deepEqual(done(),{model:'unpriced',reported:true});
});

test('Claude footer prices aliased input, cache and output once without renaming the response',()=>{
  const h=streamHarness();
  h.session.submit('test',{prompt:'one'});
  const model='gemini-4-neon-example-lab';
  const message={id:'r',model,usage:{input_tokens:120,cache_read_input_tokens:1500,output_tokens:8}};
  h.partial({type:'message_start',message});
  h.send({type:'assistant',message:{...message,content:[{type:'text',text:'answer'}]}});
  h.send({type:'result',subtype:'success',result:'answer'});
  const usage=h.events().find(e=>e.type==='done').data.claudeUsage;
  assert.equal(usage.model,model);
  assert.equal(usage.input,1620);
  assert.equal(usage.estimateUsd,(120*3+1500*.15+8*15)/1e6);
});

test('Claude footer totals mix models without quoting a partial cost or storing raw blocks',()=>{
  const meter=require('../engines/claude/turn-usage').createClaudeTurnUsage();
  const usage={input_tokens:50,output_tokens:8};
  const message={model:'claude-sonnet-4-6',usage,content:[{type:'text',text:'private answer'}]};
  meter.add(message,0,'first');
  meter.add(message,1,'first');
  meter.add({...message,model:'private-rate'},2,'second');
  assert.deepEqual(meter.snapshot(),{model:'multiple',reported:true,input:100,cached:0,cacheWrite:0,output:16});
  meter.reset();
  meter.add({...message,usage:{...usage,cache_read_input_tokens:-1}});
  assert.deepEqual(meter.snapshot(),{model:message.model,reported:true});
  meter.reset();
  meter.add({...message,model:'<synthetic>'});
  assert.equal(meter.snapshot(),undefined);
});

test('Claude marks only the first delta of a subsequent model message',()=>{
  const h=streamHarness();
  h.session.submit('first',{prompt:'one'});
  const delta=text=>h.partial({type:'content_block_delta',delta:{type:'text_delta',text}});
  h.partial({type:'message_start',message:{id:'a'}});delta('progress');
  h.send({type:'assistant',message:{id:'a',content:[{type:'text',text:'progress'}]}});
  h.partial({type:'message_start',message:{id:'b'}});delta('answer');delta('\n\nsecond paragraph');
  assert.deepEqual(h.events().filter(e=>e.type==='text').map(e=>!!e.data.claudeMessageStart),[false,true,false]);
});

test('Claude separates two indexed text blocks of one response without splitting a paragraph delta',()=>{
  const h=streamHarness();
  h.session.submit('first',{prompt:'one'});
  h.partial({type:'message_start',message:{id:'same'}});
  for (const [index,text] of [[0,'update'],[1,'answer'],[1,'\n\nsecond paragraph']])
    h.partial({type:'content_block_delta',index,delta:{type:'text_delta',text}});
  assert.deepEqual(h.events().filter(e=>e.type==='text').map(e=>!!e.data.claudeMessageStart),[false,true,false]);
});

test('managed Claude gives new and resumed sessions a workspace directory for file delivery', () => {
  for (const resume of [false,true]) {
    const h = streamHarness(null,{resume});
    const at = h.child.args.indexOf('--append-system-prompt');
    assert.ok(at >= 0);
    assert.ok(h.child.args[at+1].includes('./artifacts/test-session/'));
    h.child.emit('close',0);
  }
});

test('legacy progress options leave Claude delivery instructions and user input unchanged', async () => {
  const { createClaudeEngine } = require('../engines/claude');
  for (const progressUpdates of [true, false, 'arbitrary text', undefined]) {
    const host = fakeHost();
    const adapter = createClaudeEngine({env:{CLAUDE_CLI:'/bin/claude'},transcripts:{messages:()=>[]}});
    const session = await adapter.open({host,sessionId:'test-session',resume:true,cwd:'/tmp',progressUpdates,
      emit(){}, onIdle(){}, onClosed(){}});
    const [child] = host.spawned;
    const at = child.args.indexOf('--append-system-prompt');
    assert.equal(child.args.filter(x => x === '--append-system-prompt').length,1);
    const instructions = child.args[at + 1];
    assert.match(instructions,/artifacts\/test-session/);
    assert.doesNotMatch(instructions,/进度|阶段汇报|第一组工具/);
    assert.ok(!child.args.includes('--system-prompt-snapshot'));
    assert.doesNotMatch(instructions,/arbitrary text/);
    session.submit('task',{prompt:'test'});
    assert.deepEqual(child.writes.find(m => m.type === "user").message.content,[{type:'text',text:'test'}]);
    child.emit('close',0);
  }
});
