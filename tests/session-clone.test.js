const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const {
  encodeClaudeProject,
  cloneClaudeTranscriptText,
  cloneClaudeTranscriptFile,
  importClaudeTranscriptText,
  cloneCodexRolloutText,
  cloneCodexRolloutFile,
  forkCodexViaAppServer,
  cloneCodexSession,
} = require('../core/session-clone');

test('cloneClaudeTranscriptFile rewrites sessionId, drops transient records, and preserves conversation chain', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-clone-claude-'));
  try {
    const projectsDir = path.join(dir, 'projects');
    const srcCwd = '/tmp/demo-project';
    const srcDir = path.join(projectsDir, encodeClaudeProject(srcCwd));
    fs.mkdirSync(srcDir, { recursive: true });
    const srcId = '11111111-1111-4111-8111-111111111111';
    const newId = '22222222-2222-4222-8222-222222222222';
    const srcPath = path.join(srcDir, `${srcId}.jsonl`);
    const rows = [
      { type: 'queue-operation', operation: 'enqueue', sessionId: srcId },
      { type: 'custom-title', customTitle: 'Old Name', sessionId: srcId },
      { type: 'user', uuid: 'u1', parentUuid: null, sessionId: srcId, cwd: srcCwd, message: { role: 'user', content: 'hello' } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: srcId, cwd: srcCwd, message: { role: 'assistant', content: [{ type: 'text', text: 'world' }] } },
      { type: 'last-prompt', lastPrompt: 'hello', sessionId: srcId },
    ];
    fs.writeFileSync(srcPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

    const res = await cloneClaudeTranscriptFile({ sourcePath: srcPath, projectsDir, sourceId: srcId, newId });
    assert.equal(res.ok, true);
    assert.equal(res.engine, 'claude');
    assert.equal(res.method, 'native-jsonl');
    assert.equal(res.native, true);
    assert.equal(res.sessionId, newId);
    assert.equal(res.lineCount, 2);
    assert.equal(res.droppedCount, 3);
    assert.equal(res.path, path.join(srcDir, `${newId}.jsonl`));

    const clonedRows = fs.readFileSync(res.path, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(clonedRows.length, 2);
    assert.equal(clonedRows[0].sessionId, newId);
    assert.equal(clonedRows[0].uuid, 'u1');
    assert.equal(clonedRows[1].sessionId, newId);
    assert.equal(clonedRows[1].parentUuid, 'u1');

    // Original file untouched
    assert.equal(fs.readFileSync(srcPath, 'utf8').trim().split('\n').length, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('importClaudeTranscriptText supports cross-machine clone with optional targetCwd', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-import-claude-'));
  try {
    const projectsDir = path.join(dir, 'projects');
    const srcId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const newId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const raw = [
      JSON.stringify({ type: 'user', uuid: 'u1', sessionId: srcId, cwd: '/old/repo', message: { role: 'user', content: 'hi' } }),
      JSON.stringify({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: srcId, cwd: '/old/repo', message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] } }),
    ].join('\n');

    const res = importClaudeTranscriptText({ rawText: raw, projectsDir, sourceId: srcId, newId, targetCwd: '/new/repo' });
    assert.equal(res.cwd, '/new/repo');
    assert.equal(res.path, path.join(projectsDir, encodeClaudeProject('/new/repo'), `${newId}.jsonl`));
    const parsed = fs.readFileSync(res.path, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(parsed[0].cwd, '/new/repo');
    assert.equal(parsed[0].sessionId, newId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloneCodexRolloutFile rewrites session_meta id and forked_from_id while preserving provider and turns', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-clone-codex-'));
  try {
    const sessionsDir = path.join(dir, 'sessions');
    const srcId = '01a217fc-dd0e-7f20-9e32-36de8878970c';
    const newId = '01a29999-dd0e-7f20-9e32-36de8878970c';
    const srcPath = path.join(dir, `rollout-2026-12-10T10-00-00-${srcId}.jsonl`);
    const rows = [
      { type: 'session_meta', timestamp: '2026-12-10T10:00:00.000Z', payload: { id: srcId, session_id: srcId, cwd: '/repo/a', model_provider: 'panel' } },
      { type: 'response_item', timestamp: '2026-12-10T10:00:01.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'check bug' }] } },
      { type: 'response_item', timestamp: '2026-12-10T10:00:02.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'found it' }] } },
    ];
    fs.writeFileSync(srcPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

    const res = await cloneCodexRolloutFile({ sourcePath: srcPath, sessionsDir, sourceId: srcId, newId });
    assert.equal(res.ok, true);
    assert.equal(res.engine, 'codex');
    assert.equal(res.method, 'native-codex-rollout');
    assert.equal(res.sessionId, newId);
    assert.equal(res.modelProvider, 'panel');
    assert.ok(fs.existsSync(res.path));

    const cloned = fs.readFileSync(res.path, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(cloned.length, 3);
    assert.equal(cloned[0].payload.id, newId);
    assert.equal(cloned[0].payload.session_id, newId);
    assert.equal(cloned[0].payload.forked_from_id, srcId);
    assert.equal(cloned[0].payload.model_provider, 'panel');
    assert.equal(cloned[2].payload.content[0].text, 'found it');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('forkCodexViaAppServer speaks initialize -> initialized -> thread/fork and returns new thread', async () => {
  const sent = [];
  let spawnArgs = null;
  const fakeSpawn = (cli, args) => {
    spawnArgs = args;
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    let buf = '';
    child.stdin.on('data', chunk => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        sent.push(msg);
        if (msg.id === 1 && msg.method === 'initialize') {
          child.stdout.write(JSON.stringify({ id: 1, result: { userAgent: 'codex/test' } }) + '\n');
        } else if (msg.id === 2 && msg.method === 'thread/fork') {
          child.stdout.write(JSON.stringify({
            id: 2,
            result: {
              thread: {
                id: '01a27777-0000-7000-8000-000000000001',
                modelProvider: 'panel',
                environments: [{ cwd: '/repo/a' }],
              },
            },
          }) + '\n');
        }
      }
    });
    return child;
  };

  const res = await forkCodexViaAppServer({
    cli: 'codex',
    sourceId: '01a217fc-dd0e-7f20-9e32-36de8878970c',
    provider: 'panel',
    config: ['model_providers.panel.wire_api="responses"'],
    spawnImpl: fakeSpawn,
  });

  assert.equal(res.method, 'native-codex-fork');
  assert.equal(res.sessionId, '01a27777-0000-7000-8000-000000000001');
  assert.equal(res.modelProvider, 'panel');
  assert.equal(res.cwd, '/repo/a');
  assert.ok(spawnArgs.includes('app-server'));
  assert.ok(spawnArgs.some(a => a.includes('model_provider="panel"')));
  assert.deepEqual(sent.map(m => m.method), ['initialize', 'initialized', 'thread/fork']);
});

test('cloneCodexSession falls back to rollout file clone when app-server fork fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-clone-codex-fb-'));
  try {
    const sessionsDir = path.join(dir, 'sessions');
    const srcId = '01a217fc-dd0e-7f20-9e32-36de8878970c';
    const srcPath = path.join(dir, `rollout-2026-12-10T10-00-00-${srcId}.jsonl`);
    fs.writeFileSync(srcPath, JSON.stringify({ type: 'session_meta', timestamp: '2026-12-10T10:00:00.000Z', payload: { id: srcId, cwd: '/repo/b', model_provider: 'openai' } }) + '\n');

    const failingSpawn = () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      setImmediate(() => child.emit('exit', 1, null));
      return child;
    };

    const res = await cloneCodexSession({
      sourceId: srcId,
      sourcePath: srcPath,
      sessionsDir,
      cli: 'codex',
      provider: 'openai',
      spawnImpl: failingSpawn,
    });
    assert.equal(res.method, 'native-codex-rollout');
    assert.notEqual(res.sessionId, srcId);
    assert.ok(fs.existsSync(res.path));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloneClaudeTranscriptText throws on empty input', () => {
  assert.throws(() => cloneClaudeTranscriptText(''), /为空/);
});

test('native copies stream transcripts above the raw transfer limit and retain the final UTF-8 record', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'large-clone-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const sourcePath = path.join(dir,'source.jsonl');
  const row = JSON.stringify({type:'user',sessionId:'old',cwd:'/project',message:{content:'中'.repeat(90000)}})+'\n';
  fs.writeFileSync(sourcePath, JSON.stringify({type:'session_meta',payload:{id:'old',model_provider:'panel'}})+'\n');
  for (let i=0;i<128;i++) fs.appendFileSync(sourcePath,row);
  fs.appendFileSync(sourcePath, JSON.stringify({type:'assistant',sessionId:'old',message:{content:[{type:'text',text:'结束'}]}}));
  const size = fs.statSync(sourcePath).size;
  assert.ok(size > 32*1024*1024);
  for (const clone of [cloneClaudeTranscriptFile,cloneCodexRolloutFile]) {
    const result = await clone({sourcePath,sessionsDir:dir,sourceId:'old',newId:'new'});
    assert.equal(result.lineCount,130);
    assert.equal(fs.statSync(result.path).mode & 0o777,0o600);
    const fd=fs.openSync(result.path,'r'), tail=Buffer.alloc(128);
    try { fs.readSync(fd,tail,0,128,fs.fstatSync(fd).size-128); } finally { fs.closeSync(fd); }
    assert.match(tail.toString(),/结束/);
    assert.equal(fs.statSync(sourcePath).size,size);
  }
  const fork = await cloneClaudeTranscriptFile({sourcePath,newId:'fork',forkAt:{text:'结束'}});
  assert.equal(fork.lineCount,130);
});

test('interrupted or malformed native copies never publish partial files or overwrite the source', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-failure-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const sourcePath = path.join(dir,'source.jsonl');
  const clone = newId => cloneClaudeTranscriptFile({sourcePath,newId});
  const row = JSON.stringify({type:'user',sessionId:'source',message:{content:'x'.repeat(300000)}});
  fs.writeFileSync(sourcePath,row+'\n{"incomplete":');
  await assert.rejects(clone('bad'), {status:409});
  assert.deepEqual(fs.readdirSync(dir),['source.jsonl']);
  fs.writeFileSync(sourcePath,row+'\n');
  await assert.rejects(clone('source'), {status:409});
  const open = fs.promises.open;
  t.mock.method(fs.promises,'open', async (...args) => {
    const handle = await open(...args);
    if (args[1] === 'wx') fs.appendFileSync(sourcePath,row+'\n');
    return handle;
  });
  await assert.rejects(clone('changed'), {status:409});
  assert.deepEqual(fs.readdirSync(dir),['source.jsonl']);
  assert.equal(fs.statSync(sourcePath).size,2*(row.length+1));
});
