#!/usr/bin/env node
// Linux, Node >= 18. Run this same driver against both roots (each needs node_modules):
//   base=$(mktemp -d); git archive 42fb801 | tar -x -C "$base"; ln -s "$PWD/node_modules" "$base/node_modules"
//   node scripts/bench-processes.js --root "$base" --label 42fb801
//   node scripts/bench-processes.js --root .
// One isolated panel per invocation. Compare medians of repeated runs on the same host.
// No model delay. One outstanding turn per session, until BOTH HTTP 202 and SSE done.
// All p95s start at POST /input. firstEvent includes the input echo; firstText
// requires output from the CLI. The initial POST /chat is part of warmup only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const workload = { sessions: 4, warmupPerSession: 5, turnsPerSession: 100, settleMs: 1500, idleMs: 1000, sampleMs: 25 };
const host = '127.0.0.1';
const round = n => +n.toFixed(2);
const percentile = (values, p) => round(values.sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]);

// Traverse only our own tree, including children spawned by non-main threads. Count
// VmRSS once per process (shared pages count in each process), never per thread.
function procStart(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]; // field 22: starttime
}
function vanished(error) { return ['ESRCH', 'ENOENT'].includes(error.code); }
function snapshot(root, previous) {
  const processes = new Map();
  function visit(pid, expectedStart) {
    if (processes.has(pid)) return;
    try {
      const start = procStart(pid);
      if (expectedStart && expectedStart !== start) return;
      const rss = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+) kB/m);
      if (!rss) return; // already exiting
      processes.set(pid, { pid, start, kib: Number(rss[1]) });
      const tasks = `/proc/${pid}/task`;
      for (const tid of fs.readdirSync(tasks)) {
        try {
          const children = fs.readFileSync(`${tasks}/${tid}/children`, 'utf8');
          for (const id of children.match(/\d+/g) || []) visit(Number(id));
        } catch (e) { if (!vanished(e)) throw e; }
      }
    } catch (e) { if (!vanished(e)) throw e; }
  }
  visit(root);
  // Keep counting observed descendants even if their immediate parent has exited.
  for (const row of previous) visit(row.pid, row.start);
  return [...processes.values()];
}
if (!isMainThread) {
  let processes = [];
  setInterval(() => {
    processes = snapshot(workerData, processes);
    parentPort.postMessage({ at: performance.now(), processes });
  }, workload.sampleMs);
  return;
}

function memory(samples, from, to, cliPids = new Set()) {
  const window = samples.filter(s => s.at >= from && s.at < to);
  assert.ok(window.length, 'No RSS samples in measurement window');
  const totals = window.map(({ processes }) => {
    assert.ok(processes.length > cliPids.size && processes.filter(p => cliPids.has(p.pid)).length === cliPids.size,
      'Incomplete server process tree (check /proc access and CLI lifetime)');
    return processes.reduce((sum, p) => sum + p.kib, 0) / 1024;
  });
  return {
    samples: window.length, maxProcesses: Math.max(...window.map(s => s.processes.length)),
    treeRssMedianMiB: percentile(totals, 0.5), treeRssP95MiB: percentile(totals, 0.95), treeRssPeakMiB: round(Math.max(...totals)),
  };
}

async function ports() {
  const pair = [net.createServer(), net.createServer()];
  try {
    await Promise.all(pair.map(s => once(s.listen(0, host), 'listening')));
    return pair.map(s => String(s.address().port));
  } finally { for (const s of pair) s.close(); }
}

function fixture(home, port, proxyPort) {
  const fake = path.join(home, 'fake-claude');
  fs.symlinkSync(process.execPath, path.join(home, 'node'));
  fs.writeFileSync(fake, `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('test-cli'); process.exit(); }
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  if (msg.type !== 'user') return;
  require('node:fs').appendFileSync(__dirname + '/inputs', process.pid + ':' + msg.uuid + '\\n');
  const delta = { type: 'text_delta', text: msg.uuid };
  console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta } }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, result: msg.uuid }));
});
`, { mode: 0o700 });
  // The panel checks GitHub (git) and npm (fetch) after 10s, even with an empty HOME.
  const offline = path.join(home, 'offline.cjs');
  fs.writeFileSync(offline, `const original = globalThis.fetch;
globalThis.fetch = async (url, ...args) => {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url.url || url).hostname)) throw Error('offline benchmark');
  return original(url, ...args);
};\n`);
  // Deliberately do not inherit credentials, node flags, CLI profiles or proxy settings.
  return {
    HOME: home, TMPDIR: home, PATH: `${home}:/usr/bin:/bin`, NODE_OPTIONS: `--require=${JSON.stringify(offline)}`,
    GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1', npm_config_offline: 'true',
    MY_AGENTS_HOME: path.join(home, 'panel'), MY_AGENTS_NO_PROXY_SETUP: '1', MY_AGENTS_BACKGROUND_SERVICE: '0',
    MY_AGENTS_BIND: host, PORT: port, PROXY_PORT: proxyPort,
    CLAUDE_CLI: fake, CLAUDE_DIR: path.join(home, 'claude'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
    CODEX_HOME: path.join(home, 'codex'), CODEX_CLI: '/bin/false', DSH_CLI: '/bin/false', AGY_CLI: '/bin/false',
  };
}

async function* stream(response) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let at;
    while ((at = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      const event = frame.match(/^event: (.+)$/m)?.[1];
      if (event) yield { event, data: JSON.parse(frame.match(/^data: (.+)$/m)[1]) };
    }
  }
}

async function readTurn(session, messageId, start) {
  let firstEventMs, firstTextMs;
  for (;;) {
    const { value, done } = await session.events.next();
    assert.ok(!done, `SSE ended before ${messageId}`);
    const { event, data } = value;
    if (event === 'meta') { session.meta = data; continue; }
    if (['error', 'end', 'stopped'].includes(event)) throw Error(`${messageId}: ${event} ${data.error || ''}`);
    if (!['input', 'turn', 'text', 'done'].includes(event)) continue;
    assert.equal(data.messageId || data.id, messageId, event);
    const elapsed = performance.now() - start;
    firstEventMs ??= elapsed;
    if (event === 'text') {
      assert.equal(data.text, messageId);
      firstTextMs ??= elapsed;
    }
    if (event === 'done') {
      assert.ok(firstTextMs !== undefined && !data.isError && !data.interrupted, `Incomplete turn ${messageId}`);
      return { firstEventMs, firstTextMs };
    }
  }
}

async function run(api, home, samples, signal) {
  const cwd = path.join(home, 'project');
  fs.mkdirSync(cwd);
  const expected = new Set();
  const sessions = Array.from({ length: workload.sessions }, (_, index) => ({ index }));
  async function turn(session, n) {
    const messageId = `bench-${session.index}-${String(n).padStart(4, '0')}`;
    expected.add(messageId);
    const input = { prompt: messageId, messageId };
    const start = performance.now();
    if (!n) {
      session.events = stream(await api('chat', { ...input, engine: 'claude', cwd }));
      await readTurn(session, messageId, start);
      assert.ok(session.meta?.jobId && session.meta.sessionId && !session.meta.nativeAttached);
      return;
    }
    const { jobId, sessionId } = session.meta;
    // Start reading before waiting for the receipt: SSE may arrive first.
    const receipt = async () => {
      const response = await api(`chat/${sessionId}/input`, { ...input, jobId, mode: 'insert' });
      const ack = await response.json();
      assert.equal(response.status, 202);
      assert.ok(ack.ok && ack.messageId === messageId);
      return performance.now() - start;
    };
    const [ackMs, timings] = await Promise.all([receipt(), readTurn(session, messageId, start)]);
    return { ackMs, ...timings };
  }
  const health = await (await api('health')).json();
  assert.equal(health.ready, true);
  await sleep(workload.settleMs, null, { signal });
  const idleStart = performance.now();
  await sleep(workload.idleMs, null, { signal });
  const idleEnd = performance.now();
  await Promise.all(sessions.map(async session => {
    for (let i = 0; i < workload.warmupPerSession; i++) await turn(session, i);
  }));
  const timings = [];
  const start = performance.now();
  await Promise.all(sessions.map(async session => {
    for (let i = 0; i < workload.turnsPerSession; i++) timings.push(await turn(session, workload.warmupPerSession + i));
  }));
  const end = performance.now();
  await Promise.all(sessions.map(async ({ meta: { sessionId, jobId }, events }) => {
    const stop = await (await api(`chat/${sessionId}/stop`, { jobId })).json();
    assert.equal(stop.stopped, true);
    await events.return();
  }));
  const rows = fs.readFileSync(path.join(home, 'inputs'), 'utf8').trim().split('\n').map(line => line.split(':'));
  const cliPids = new Set(rows.map(([pid]) => Number(pid)));
  assert.equal(cliPids.size, sessions.length, 'Expected one long-lived CLI per session');
  for (const [, id] of rows) assert.ok(expected.delete(id), `Duplicate or unexpected CLI input: ${id}`);
  assert.equal(expected.size, 0, `Missing CLI inputs: ${[...expected].join(', ')}`);
  const warmupInputs = sessions.length * workload.warmupPerSession;
  assert.equal(timings.length, sessions.length * workload.turnsPerSession);
  assert.equal(rows.length, warmupInputs + timings.length);
  const p95 = key => percentile(timings.map(t => t[key]), 0.95);
  return {
    node: process.version, build: health.build, workload,
    idle: memory(samples, idleStart, idleEnd), concurrent: memory(samples, start, end, cliPids),
    ackP95Ms: p95('ackMs'), firstEventP95Ms: p95('firstEventMs'), firstTextP95Ms: p95('firstTextMs'),
    elapsedMs: round(end - start), turnsPerSecond: round(timings.length * 1000 / (end - start)),
    completed: timings.length, measuredInputs: rows.length - warmupInputs, warmupInputs, cliInputs: rows.length,
  };
}

async function shutdown(child, processes) {
  if (!child.pid) return;
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
    child.kill('SIGTERM');
    try { await exited; } finally { clearTimeout(timer); }
  }
  // Also clean up a failed launch or a daemon surviving the panel. Never kill by name.
  try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (!vanished(e)) throw e; }
  for (const { pid, start } of processes) {
    try { if (procStart(pid) === start) process.kill(pid, 'SIGKILL'); } catch (e) { if (!vanished(e)) throw e; }
  }
}

async function benchmark(root, home) {
  const [port, proxyPort] = await ports();
  const controller = new AbortController(), { signal } = controller;
  const abort = error => controller.abort(error);
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: home, env: fixture(home, port, proxyPort), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const samples = [];
  let logs = '', sampler;
  child.stderr.on('data', chunk => { logs = (logs + chunk).slice(-2000); });
  child.once('error', abort);
  child.once('exit', (code, sig) => abort(Error(`Server exited (${sig || code}): ${logs}`)));
  const interrupt = () => abort(Error('Benchmark interrupted'));
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  const timeout = setTimeout(() => abort(Error(`Benchmark timed out: ${logs}`)), 60000);
  try {
    // Do not send requests to a port until this child has actually bound it.
    let output = '';
    do { output += (await once(child.stdout, 'data', { signal }))[0]; } while (!output.includes(`http://localhost:${port}`));
    child.stdout.resume();
    sampler = new Worker(__filename, { workerData: child.pid });
    sampler.on('message', s => samples.push(s));
    sampler.on('error', abort);
    const api = async (route, body) => {
      const response = await fetch(`http://${host}:${port}/api/${route}`, {
        method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
        body: body && JSON.stringify(body), signal, redirect: 'error',
      });
      if (!response.ok) throw Error(`${route}: ${response.status} ${await response.text()}`);
      return response;
    };
    return await run(api, home, samples, signal);
  } catch (e) { throw signal.reason || e; }
  finally {
    clearTimeout(timeout);
    controller.abort();
    await sampler?.terminate();
    await shutdown(child, samples.at(-1)?.processes || []);
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
  }
}

async function main() {
  const { values, positionals } = require('node:util').parseArgs({
    options: { root: { type: 'string' }, label: { type: 'string' }, help: { type: 'boolean' } }, allowPositionals: true,
  });
  const usage = 'Usage: node scripts/bench-processes.js [--root DIR] [--label NAME]';
  if (values.help) return console.log(usage);
  assert.ok(positionals.length + Number(values.root !== undefined) <= 1, usage);
  const root = fs.realpathSync(values.root ?? positionals[0] ?? path.resolve(__dirname, '..'));
  fs.accessSync(path.join(root, 'server.js'));
  fs.accessSync(`/proc/self/task/${process.pid}/children`, fs.constants.R_OK);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-bench-'));
  try { console.log(JSON.stringify({ label: values.label, ...await benchmark(root, home) }, null, 2)); }
  finally { fs.rmSync(home, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
