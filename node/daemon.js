const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPeer } = require('./rpc');
const { wsTransport, streamTransport } = require('./transports');
const { serveNode } = require('./agent');
const { createLocalHost } = require('../hosts/local');

// `my-agents node`: runs this machine's engine CLIs for a remote hub.
//   my-agents node --hub ws://hub:4321 --token <panel token> [--id name]
//   my-agents node --stdio            (launched by the hub over SSH)
// Logs go to stderr: in --stdio mode stdout carries the protocol.
const USAGE = `用法：
  my-agents node --hub ws://<hub>:4321 --token <令牌> [--id 名称] [--label 显示名]
  my-agents node --stdio [--id 名称]     由 Hub 通过 SSH 启动
令牌见 Hub 启动日志中的远程访问链接，或 Hub 数据目录下的 panel-token。`;

function parseArgs(argv) {
  const args = { stdio: false };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--stdio') args.stdio = true;
    else if (['--hub', '--token', '--id', '--label'].includes(key)) args[key.slice(2)] = argv[++i];
    else if (key === '-h' || key === '--help') args.help = true;
    else throw new Error(`未知参数：${key}`);
  }
  args.token ||= process.env.MY_AGENTS_TOKEN || '';
  args.hub ||= process.env.MY_AGENTS_HUB || '';
  return args;
}

// Engines on a node use the machine's own CLI logins; history replay and
// account routing stay on the hub.
function localEngines(env = process.env) {
  const { createClaudeEngine } = require('../engines/claude');
  const { createCodexEngine } = require('../engines/codex');
  const { createCodexSessions } = require('../engines/codex/sessions');
  const claudeDir = env.CLAUDE_CONFIG_DIR || env.CLAUDE_DIR || path.join(os.homedir(), '.claude');
  const transcriptPath = id => {
    const root = path.join(claudeDir, 'projects');
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch {}
    for (const dir of dirs) { const file = path.join(root, dir, id + '.jsonl'); if (fs.existsSync(file)) return file; }
    return '';
  };
  const dataDir = require('../core/data-dir').resolveDataDir({ claudeDir }).dir;
  const policyHooks = require('../core/policy-hooks').createPolicyHooks({ dataDir });
  const list = [
    createClaudeEngine({ transcripts: { path: transcriptPath, messages: () => null }, nativeSessions: require('../core/claude-native-session').createClaudeNativeSessions({ home: claudeDir, transcriptPath }), policyHooks, env }),
    require('../engines/deepseek').createDeepseekEngine({ env, dir: dataDir }),
    createCodexEngine({ sessions: createCodexSessions({ home: env.CODEX_HOME || path.join(os.homedir(), '.codex') }), env }),
  ];
  const agy = require('../engines/antigravity').createAntigravityEngine({ env, dir: dataDir });
  if (agy.detect() || env.AGY_CLI) list.push(agy);
  return list;
}

function run(argv, { engines = localEngines(), toolbox = null, reports = null, history = null, stderr = process.stderr } = {}) {
  const args = parseArgs(argv);
  const log = message => stderr.write(`[my-agents node] ${message}\n`);
  if (args.help || (!args.stdio && !args.hub)) { stderr.write(USAGE + '\n'); return null; }
  const host = createLocalHost();
  const id = args.id || os.hostname().split('.')[0], label = args.label || id;

  const {createClaudeLogins,createCodexLogins}=require('../core/login-profiles');
  const claudeLogin=createClaudeLogins({dir:process.env.CLAUDE_CONFIG_DIR || process.env.CLAUDE_DIR || path.join(os.homedir(),'.claude')});
  const codexHome=process.env.CODEX_HOME || path.join(os.homedir(),'.codex');
  const codexLogin=createCodexLogins({home:codexHome,readDefault:()=>{try{return JSON.parse(fs.readFileSync(path.join(codexHome,'auth.json'),'utf8'));}catch{return null;}}});
  const nativeLogins=()=>({claude:claudeLogin.readAll(),codex:codexLogin.readAll()});

  if (args.stdio) {
    const peer = createPeer(streamTransport(process.stdin, process.stdout));
    serveNode({ peer, host, engines, id, label, nativeLogins, reports, history, toolbox });
    peer.onClose(() => process.exit(0));
    log(`已通过 stdio 就绪（${id}）`);
    return peer;
  }

  const executionRuntime = require('./execution-runtime').createExecutionRuntime({ dir: path.join(require('../core/data-dir').resolveDataDir({ claudeDir: process.env.CLAUDE_DIR }).dir, 'executor') });
  const WebSocket = require('ws');
  const url = new URL('/api/nodes/connect', args.hub.replace(/^http/, 'ws')).toString();
  let delay = 1000, currentSocket = null, reconnectTimer = null, shuttingDown = false;
  const connect = () => {
    if (shuttingDown) return;
    const socket = currentSocket = new WebSocket(url, { headers: { authorization: `Bearer ${args.token}` } });
    let missed = 0, pingTimer = null;
    socket.on('pong', () => { missed = 0; });
    socket.on('open', () => {
      delay = 1000; missed = 0;
      log(`已连接 Hub：${args.hub}（节点 ${id}）`);
      pingTimer = setInterval(() => {
        if (socket.readyState !== 1) return clearInterval(pingTimer);
        if (++missed >= 3) { clearInterval(pingTimer); try { socket.terminate(); } catch {} return; }
        try { socket.ping(); } catch {}
      }, 15000);
      pingTimer.unref?.();
      const peer = createPeer(wsTransport(socket));
      serveNode({ peer, host, engines, id, label, nativeLogins, reports, history, toolbox, runtime: executionRuntime, ownerId: args.hub });
    });
    socket.on('unexpected-response', (_, res) => { log(`Hub 拒绝连接：HTTP ${res.statusCode}${res.statusCode === 401 ? '（令牌无效）' : ''}`); });
    socket.on('error', e => log(`连接失败：${e.message}`));
    socket.on('close', () => {
      clearInterval(pingTimer);
      if (shuttingDown) return;
      log(`连接已断开，${Math.round(delay / 1000)} 秒后重连`);
      reconnectTimer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30000);
    });
  };
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearTimeout(reconnectTimer);
    try { currentSocket?.close(); } catch {}
    executionRuntime.shutdown();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  connect();
  return null;
}
module.exports = { run, parseArgs, localEngines };
