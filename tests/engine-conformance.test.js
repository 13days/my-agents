const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENGINE_SDK_VERSION, defineEngine, validateAdapter, verifyAdapterConformance } = require('../core/engine-sdk');
const { createAntigravityEngine } = require('../engines/antigravity');
const { createDeepseekEngine } = require('../engines/deepseek');
const { createLocalHost } = require('../hosts/local');

test('engine SDK validates adapters and passes conformance across built-in engines', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-sdk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(ENGINE_SDK_VERSION, 1);
  assert.equal(validateAdapter({}).valid, false);

  const agy = createAntigravityEngine({ dir, env: { PATH: '' } });
  const dsh = createDeepseekEngine({ dir, env: { PATH: '' } });
  await verifyAdapterConformance(agy, assert);
  await verifyAdapterConformance(dsh, assert);

  const custom = defineEngine({
    id: 'echo-test',
    meta: { label: 'Echo Test', short: 'ECHO' },
    open: async () => ({}),
    owns: () => false,
    validModel: m => /^[\w-]+$/.test(m),
  });
  await verifyAdapterConformance(custom, assert);
});

test('antigravity engine streams init / step_update / result and persists conversation_id', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-agy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fakeBin = path.join(dir, 'agy');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('agy 1.5.23'); process.exit(0); }
const conv = process.argv.includes('--conversation-id') ? process.argv[process.argv.indexOf('--conversation-id') + 1] : 'conv-abc-123';
console.log(JSON.stringify({ event: 'init', conversation_id: conv }));
console.log(JSON.stringify({ event: 'step_update', step_index: 1, state: 'ACTIVE', tool_info: { id: 'tc1', name: 'Read', parameters: { path: 'a.js' } } }));
console.log(JSON.stringify({ event: 'step_update', step_index: 1, state: 'DONE', tool_info: { id: 'tc1', name: 'Read', output: 'ok' } }));
console.log(JSON.stringify({ event: 'result', conversation_id: conv, status: 'SUCCESS', response: 'Done from agy', num_turns: 1 }));
`, { mode: 0o755 });

  const agy = createAntigravityEngine({ dir, env: { ...process.env, AGY_CLI: fakeBin } });
  const detected = agy.detect();
  assert.equal(detected.version, '1.5.23');

  const sessionId = '11111111-1111-4111-8111-111111111111';
  const events = [];
  let idleResolve;
  const idle = new Promise(r => { idleResolve = r; });

  const session = await agy.open({
    host: createLocalHost(),
    cwd: dir,
    sessionId,
    resume: false,
    emit: (event, data) => events.push({ event, data }),
    onIdle: () => idleResolve(),
    onClosed: () => {},
  });
  session.submit('msg-1', { prompt: 'hello' }, false, () => {});
  assert.equal(await session.ready, sessionId);
  await idle;
  session.close();

  assert.equal(agy.owns(sessionId), true);
  assert.ok(events.some(e => e.event === 'tool' && e.data.name === 'Read'));
  assert.ok(events.some(e => e.event === 'tool_result' && e.data.output === 'ok'));
  assert.ok(events.some(e => e.event === 'done' && e.data.finalText === 'Done from agy'));
});

const streams = require('./fixtures/engines/stream-v1.json');
const recordings = require('./fixtures/engines/loopback-2026-12.json');
const {createClaudeEngine} = require('../engines/claude');
const {createCodexEngine} = require('../engines/codex');
const adapters = {
  claude: opts => createClaudeEngine({...opts,transcripts:{path:()=>null,messages:()=>[]}}),
  codex: opts => createCodexEngine({...opts,sessions:{pathFor:()=>null,provider:()=>'openai'}}),
  deepseek: createDeepseekEngine,
};

// Replay both captured and synthetic events through the same child process
// contract. No installed CLI, account, or network is required.
for (const [name,build] of Object.entries(adapters)) {
  replay(name, build, streams[name], false);
  replay(name, build, recordings[name], true);
}

function replay(name, build, fixture, recorded) {
  const label = recorded ? fixture.version+' recorded start and resume' : 'stream v1: start, reopen, and fail the same session';
  test(name+' '+label, {timeout:15000}, async t => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'engine-replay-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const cli=path.join(dir,'fixture-cli'), log=path.join(dir,'args.json');
    const env={PATH:process.env.PATH, HOME:dir, CLAUDE_CLI:cli, CODEX_CLI:cli, DSH_CLI:cli};
    const start = recorded ? fixture.start[0] : fixture.start;
    const sessionId = name === 'codex' ? start.thread_id : '11111111-1111-4111-8111-111111111111';
    fs.writeFileSync(cli,`#!/usr/bin/env node
const fs = require('node:fs');
if(process.argv.includes('--version')) { console.log('1.0.0');process.exit(0); }
process.stdin.once('data', chunk => {
  fs.writeFileSync('args.json',JSON.stringify({args:process.argv.slice(2),input:String(chunk)}));
  process.stdout.write(fs.readFileSync('stream.jsonl'),()=>process.exit(0));
});
`,{mode:0o755});
    await verifyAdapterConformance(build({dir,env}),assert);
    for (const which of recorded ? ['start','resume'] : ['start','resume','failure']) {
      const resume=which!=='start';
      const events=[], rows=recorded ? fixture[which] : fixture[which==='failure'?'failure':'success'].slice();
      if(!recorded && fixture.start) rows.unshift(fixture.start);
      fs.writeFileSync(path.join(dir,'stream.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
      let finish;
      const idle=new Promise(resolve=>{finish=resolve});
      const engine=build({dir,env});
      const session=await engine.open({
        host:createLocalHost(),cwd:dir,sessionId:!resume && name==='codex'?undefined:sessionId,resume,
        emit:(event,data)=>events.push({event,data}),onIdle:finish,onClosed:finish,
      });
      try {
        session.submit('message-'+which,{prompt:'fixture question'},false,()=>{});
        assert.equal(await session.ready,sessionId);
        await idle;
        const {args,input}=JSON.parse(fs.readFileSync(log));
        assert.match(input,/fixture question/);
        const flag={claude:'--resume',codex:'resume',deepseek:'--session-id'}[name];
        assert.equal(args.includes(flag),resume);
        if (resume) assert.ok(args.includes(name==='deepseek'?start.sessionId:sessionId));
        if (!resume && name==='claude') assert.equal(args[args.indexOf('--session-id')+1],sessionId);
        if (resume && name==='codex') assert.ok(args.includes('model_provider="openai"'));
        const of=event=>events.filter(e=>e.event===event).map(e=>e.data);
        const successes=of('done').filter(d=>!d.isError && !d.interrupted);
        if(which==='failure') {
          assert.equal(successes.length,0);
          assert.match([...of('error'),...of('done')].map(d=>d.error).join(' '),/fixture failure/);
        } else if (recorded) {
          assert.equal(successes.length,1);
          assert.equal(of('text').map(d=>d.text).join(''), 'sample-reply-'+(resume ? 2 : 1));
          assert.equal(of('error').length,0);
        } else {
          assert.equal(successes.length,1);
          assert.equal(of('tool').length,1);
          assert.equal(of('tool_result').length,1);
          assert.equal(of('tool_result')[0].id,of('tool')[0].id);
          assert.equal(of('text').map(d=>d.text).join(''),'fixture answer');
          assert.equal(of('error').length,0);
        }
      } finally { session.close(); }
    }
  });
}
