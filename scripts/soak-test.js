#!/usr/bin/env node
// Standalone stability soak test (not part of default `npm test`).
// Usage: node scripts/soak-test.js --quick   (15s smoke gate)
//        node scripts/soak-test.js --minutes 10
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const minsIdx = args.indexOf('--minutes');
const durationMs = quick ? 15_000 : Math.max(1, Number(args[minsIdx + 1]) || 2) * 60_000;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-soak-'));
  const panelPort = await freePort(), proxyPort = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      MY_AGENTS_HOME: dir,
      CLAUDE_DIR: dir,
      CLAUDE_CONFIG_DIR: dir,
      CODEX_HOME: path.join(dir, 'codex'),
      MY_AGENTS_BIND: '127.0.0.1',
      PORT: String(panelPort),
      PROXY_PORT: String(proxyPort),
      MY_AGENTS_NO_PROXY_SETUP: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', c => { logs += c; });
  child.stderr.on('data', c => { logs += c; });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Startup timeout:\n' + logs)), 15_000);
      child.stdout.on('data', () => { if (logs.includes('已启动')) { clearTimeout(timer); resolve(); } });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Exited early (${code}):\n${logs}`)); });
    });

    const samples = [];
    const endAt = Date.now() + durationMs;
    let requests = 0, errors = 0;
    while (Date.now() < endAt) {
      const batch = [
        fetch(`http://127.0.0.1:${panelPort}/api/health`),
        fetch(`http://127.0.0.1:${panelPort}/api/engines`),
        fetch(`http://127.0.0.1:${panelPort}/api/sessions?cachedPeers=1`),
        fetch(`http://127.0.0.1:${panelPort}/api/nodes`),
      ];
      const results = await Promise.allSettled(batch);
      for (const r of results) {
        requests++;
        if (r.status !== 'fulfilled' || !r.value.ok) errors++;
      }
      if (results[0].status === 'fulfilled' && results[0].value.ok) {
        const health = await results[0].value.json();
        if (health.stability) samples.push({ at: Date.now(), rssMb: health.stability.memory.rssMb, p99Ms: health.stability.eventLoop.p99Ms, level: health.stability.level });
      }
      await new Promise(r => setTimeout(r, 250));
    }

    const maxRss = Math.max(0, ...samples.map(s => s.rssMb));
    const maxP99 = Math.max(0, ...samples.map(s => s.p99Ms));
    console.log(JSON.stringify({ ok: errors === 0 && maxRss < 600 && maxP99 < 500, durationMs, requests, errors, samples: samples.length, maxRssMb: maxRss, maxP99Ms: maxP99 }));
    if (errors > 0 || maxRss >= 600 || maxP99 >= 500) process.exitCode = 1;
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
