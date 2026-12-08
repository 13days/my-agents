// Zero-IP cold-start onboarding: `my-agents up --pair ABCD-1234 --relay <url>`.
// Ensures the local my-agents panel is running, issues a single-use grant locally,
// encrypts the reachable panel URLs + token to the waiting external agent's
// ephemeral X25519 public key, and posts the sealed envelope back to the relay.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { sealPayload, formatUserCode } = require('./pair-rendezvous');
const { resolveDataDir } = require('./data-dir');
const { createAgentAccess } = require('../remote/access');
const { lanOrigin } = require('../node/lan-origin');

async function isPanelReady(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch { return false; }
}

async function ensureLocalPanel(port, serverFile) {
  if (await isPanelReady(port)) return false;
  const child = spawn(process.execPath, [serverFile], {
    detached: true, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), MY_AGENTS_BIND: process.env.MY_AGENTS_BIND || '0.0.0.0' },
  });
  child.unref();
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await isPanelReady(port)) return true;
    await new Promise(r => setTimeout(r, 400));
  }
  throw new Error('启动本机 my-agents 面板超时，请检查端口 ' + port + ' 是否被占用');
}

function collectReachableUrls(dir, port) {
  const urls = [];
  try {
    const cluster = JSON.parse(fs.readFileSync(path.join(dir, 'panel-cluster.json'), 'utf8'));
    for (const m of cluster.members || []) {
      if (!m.witness && m.url) urls.push(String(m.url).replace(/\/$/, ''));
    }
  } catch {}
  const lan = lanOrigin(port);
  if (lan) urls.push(lan);
  urls.push(`http://127.0.0.1:${port}`);
  return [...new Set(urls)];
}

async function runUpPair(argv, { serverFile = path.resolve(__dirname, '../server.js') } = {}) {
  let pairCode = '', relay = process.env.MY_AGENTS_PAIR_RELAY || '', role = 'read', port = Number(process.env.PORT || 4321);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--pair') pairCode = argv[++i] || '';
    else if (arg === '--relay') relay = argv[++i] || '';
    else if (arg === '--role') role = argv[++i] || 'read';
    else if (arg === '--port') port = Number(argv[++i] || port);
    else if (arg === '-h' || arg === '--help') {
      console.log('用法: my-agents up --pair <核对码> --relay <配对服务地址> [--role read|manage] [--port 4321]');
      return;
    }
  }
  const code = formatUserCode(pairCode);
  if (!code) throw new Error('请提供有效的 8 位配对核对码，例如 --pair ABCD-1234');
  if (!relay) throw new Error('请提供配对服务地址（--relay <url> 或环境变量 MY_AGENTS_PAIR_RELAY）');
  if (!['read', 'manage'].includes(role)) throw new Error('角色仅支持 read 或 manage');
  const relayBase = new URL(relay).origin;

  const inspectRes = await fetch(`${relayBase}/api/agent-auth/inspect/${encodeURIComponent(code)}`, { signal: AbortSignal.timeout(10000) });
  const info = await inspectRes.json().catch(() => ({}));
  if (!inspectRes.ok) throw new Error(info.error || '配对码无效或已过期');
  if (!info.hasPublicKey || !info.publicKey) throw new Error('此配对请求不包含端到端加密公钥，请直接点开授权链接批准');

  const started = await ensureLocalPanel(port, serverFile);
  const { dir } = resolveDataDir({ claudeDir: process.env.CLAUDE_DIR || path.join(os.homedir(), '.claude') });
  const access = createAgentAccess({ dir });
  const issued = access.issue({ name: info.name || '外部 Agent', role });
  const redeemed = access.redeem(issued.code, 'local');
  const urls = collectReachableUrls(dir, port);
  const sealed = sealPayload(info.publicKey, { urls, token: redeemed.token, grant: redeemed.grant, host: os.hostname() });

  const fulfillRes = await fetch(`${relayBase}/api/agent-auth/fulfill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userCode: code, sealed }),
    signal: AbortSignal.timeout(10000),
  });
  const fulfillData = await fulfillRes.json().catch(() => ({}));
  if (!fulfillRes.ok) throw new Error(fulfillData.error || '回传配对信息失败');

  console.log(JSON.stringify({
    ok: true,
    paired: info.name,
    userCode: code,
    role,
    panelStarted: started,
    endpoints: urls,
  }, null, 2));
}

module.exports = { runUpPair, collectReachableUrls };
