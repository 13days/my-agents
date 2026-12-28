const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { resolveDataDir } = require('../core/data-dir');

const SERVICE = 'my-agents-panel.service';
const NODE_SERVICE = 'my-agents-node.service';
const MAC_LABEL = 'io.my-agents.gateway';
const MAC_NODE_LABEL = 'io.my-agents.node';
const value = (argv, name, fallback = '') => { const i = argv.indexOf(name); return i < 0 ? fallback : argv[i + 1]; };
const systemdQuote = input => `"${String(input).replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const systemdPath = input => String(input).replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/ /g, '\\x20');
const xml = input => String(input).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

// Shells can inherit a temporary Claude profile. Persist it only with the explicit panel opt-in.
function claudeProfileEnv(env, mode = 'panel') {
  if (mode !== 'panel' || env.MY_AGENTS_CLAUDE_NATIVE_CONFIG !== '1') return {};
  return {
    MY_AGENTS_CLAUDE_NATIVE_CONFIG: '1',
    ...(env.CLAUDE_CONFIG_DIR && { CLAUDE_CONFIG_DIR: path.resolve(env.CLAUDE_CONFIG_DIR) }),
  };
}

function linuxUnit({ serverPath, nodePath, workDir, dataDir, claudeDir, bind, port, proxyPort, env = process.env, mode = 'panel', nodeArgs = [] }) {
  const values = {
    PORT: port,
    PROXY_PORT: proxyPort,
    MY_AGENTS_BIND: bind,
    MY_AGENTS_HOME: dataDir,
    CLAUDE_DIR: claudeDir,
    ...claudeProfileEnv(env, mode),
    MY_AGENTS_NO_PROXY_SETUP: '1',
    MY_AGENTS_BACKGROUND_SERVICE: '1',
    PATH: env.PATH || '/usr/local/bin:/usr/bin:/bin',
  };
  for (const key of ['CLAUDE_CLI', 'CODEX_CLI', 'CODEX_HOME', 'AGENTS_HOME', 'AGY_CLI']) if (env[key]) values[key] = env[key];
  const execArgs = mode === 'node'
    ? [systemdQuote(nodePath), systemdQuote(serverPath), 'node', ...nodeArgs.map(systemdQuote)].join(' ')
    : `${systemdQuote(nodePath)} ${systemdQuote(serverPath)}`;
  const desc = mode === 'node' ? 'my-agents execution node daemon' : 'my-agents panel cluster node';
  return `[Unit]\nDescription=${desc}\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nWorkingDirectory=${systemdPath(workDir)}\nExecStart=${execArgs}\nRestart=always\nRestartSec=5\nTimeoutStopSec=15\nKillSignal=SIGTERM\nUMask=0077\n${Object.entries(values).map(([key, item]) => `Environment=${systemdQuote(`${key}=${item}`)}`).join('\n')}\n\n[Install]\nWantedBy=default.target\n`;
}

function macPlist({ label, serverPath, nodePath, workDir, dataDir, claudeDir, bind, port, proxyPort, env = process.env, mode = 'panel', nodeArgs = [] }) {
  const log = path.join(dataDir, mode === 'node' ? 'node-service.log' : 'panel-service.log');
  const values = {
    PORT: String(port),
    PROXY_PORT: String(proxyPort),
    MY_AGENTS_BIND: bind,
    MY_AGENTS_HOME: dataDir,
    CLAUDE_DIR: claudeDir,
    ...claudeProfileEnv(env, mode),
    MY_AGENTS_NO_PROXY_SETUP: '1',
    MY_AGENTS_BACKGROUND_SERVICE: '1',
    PATH: env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  };
  for (const key of ['CLAUDE_CLI', 'CODEX_CLI', 'CODEX_HOME', 'AGENTS_HOME', 'AGY_CLI']) if (env[key]) values[key] = env[key];
  const programArgs = mode === 'node' ? [nodePath, serverPath, 'node', ...nodeArgs] : [nodePath, serverPath];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${xml(label)}</string><key>ProgramArguments</key><array>${programArgs.map(a => `<string>${xml(a)}</string>`).join('')}</array><key>WorkingDirectory</key><string>${xml(workDir)}</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>ProcessType</key><string>Interactive</string><key>EnvironmentVariables</key><dict>${Object.entries(values).map(([key, item]) => `<key>${xml(key)}</key><string>${xml(item)}</string>`).join('')}</dict><key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string></dict></plist>\n`;
}

function runCommand(command, args, exec = spawnSync) {
  const result = exec(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `${command} 执行失败`).trim());
  return (result.stdout || '').trim();
}

function isNoSystemdError(error) {
  const msg = String(error?.message || error || '');
  return /ENOENT|Failed to connect to bus|System has not been booted with systemd|No such file/i.test(msg);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function runFallbackProcess(command, { dataDir, claudeDir, bind, port, proxyPort, serverPath, nodePath, mode, nodeArgs, env, out, launch = spawn }) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const pidFile = path.join(dataDir, mode === 'node' ? 'node-service.pid' : 'panel-service.pid');
  const logFile = path.join(dataDir, mode === 'node' ? 'node-service.log' : 'panel-service.log');
  const readPid = () => {
    try { const n = Number(fs.readFileSync(pidFile, 'utf8').trim()); return Number.isInteger(n) ? n : 0; }
    catch { return 0; }
  };
  if (command === 'status') {
    const pid = readPid();
    const alive = pidAlive(pid);
    out.log(alive ? `my-agents 后台进程运行中 (PID ${pid}，无 systemd 降级模式)` : 'my-agents 后台进程未运行（无 systemd 降级模式）');
    return { running: alive, pid: alive ? pid : null, fallback: true };
  }
  if (command === 'stop' || command === 'uninstall') {
    const pid = readPid();
    if (pidAlive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    fs.rmSync(pidFile, { force: true });
    out.log('my-agents 后台进程已停止（无 systemd 降级模式）');
    return { stopped: true, fallback: true };
  }
  if (command === 'install' || command === 'start' || command === 'restart') {
    const oldPid = readPid();
    if (pidAlive(oldPid)) { try { process.kill(oldPid, 'SIGTERM'); } catch {} }
    const logFd = fs.openSync(logFile, 'a', 0o600);
    const args = mode === 'node' ? [serverPath, 'node', ...nodeArgs] : [serverPath];
    const child = launch(nodePath, args, {
      cwd: path.dirname(serverPath),
      env: {
        ...env,
        PORT: String(port),
        PROXY_PORT: String(proxyPort),
        MY_AGENTS_BIND: bind,
        MY_AGENTS_HOME: dataDir,
        CLAUDE_DIR: claudeDir,
        MY_AGENTS_NO_PROXY_SETUP: '1',
        MY_AGENTS_BACKGROUND_SERVICE: '1',
      },
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
    fs.closeSync(logFd);
    child.unref?.();
    fs.writeFileSync(pidFile, String(child.pid) + '\n', { mode: 0o600 });
    out.log(`警告：当前环境不可用 systemd，已降级为普通后台进程启动 (PID ${child.pid})，日志：${logFile}`);
    return { pid: child.pid, pidFile, logFile, fallback: true };
  }
  throw new Error('用法：my-agents service install|start|stop|restart|status|uninstall');
}

function run(argv, { out = console, platform = process.platform, home = os.homedir(), exec = spawnSync, launch = spawn, serverPath = path.resolve(__dirname, '..', 'server.js'), env = process.env } = {}) {
  const command = argv[0];
  const mode = value(argv, '--mode', 'panel') === 'node' ? 'node' : 'panel';
  const claudeDir = path.resolve(value(argv, '--claude-dir', env.CLAUDE_DIR || path.join(home, '.claude')));
  const dataDir = path.resolve(value(argv, '--home', resolveDataDir({ env, home, claudeDir }).dir));
  const bind = value(argv, '--bind', env.MY_AGENTS_BIND || '127.0.0.1');
  const port = String(value(argv, '--port', env.PORT || '4321'));
  const proxyPort = String(value(argv, '--proxy-port', env.PROXY_PORT || '4322'));
  const nodeArgs = [];
  if (mode === 'node') {
    const hub = value(argv, '--hub', '');
    const token = value(argv, '--token', '');
    const name = value(argv, '--name', '');
    if (hub) nodeArgs.push('--hub', hub);
    if (token) nodeArgs.push('--token', token);
    if (name) nodeArgs.push('--name', name);
  }

  if (platform === 'darwin') {
    const label = mode === 'node' ? MAC_NODE_LABEL : MAC_LABEL;
    const plistDir = path.join(home, 'Library', 'LaunchAgents');
    const plistFile = path.join(plistDir, `${label}.plist`);
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const domain = `gui/${uid}`;
    if (command === 'install') {
      const content = macPlist({ label, serverPath, nodePath: process.execPath, workDir: path.dirname(serverPath), dataDir, claudeDir, bind, port, proxyPort, env, mode, nodeArgs });
      fs.mkdirSync(plistDir, { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      // Clean up any existing service before re-bootstrapping.
      exec('launchctl', ['bootout', domain, plistFile], { encoding: 'utf8' });
      fs.writeFileSync(plistFile, content, { mode: 0o600 });
      runCommand('launchctl', ['bootstrap', domain, plistFile], exec);
      out.log(`my-agents macOS 服务已安装并启动：${label}`);
      return { plistFile, label, dataDir };
    }
    if (command === 'start') {
      runCommand('launchctl', ['kickstart', '-k', `${domain}/${label}`], exec);
      out.log(`my-agents macOS 服务已启动：${label}`);
      return { label };
    }
    if (command === 'restart') {
      runCommand('launchctl', ['kickstart', '-k', `${domain}/${label}`], exec);
      out.log(`my-agents macOS 服务已重启：${label}`);
      return { label };
    }
    if (command === 'stop') {
      exec('launchctl', ['bootout', domain, plistFile], { encoding: 'utf8' });
      out.log(`my-agents macOS 服务已停止：${label}`);
      return { label };
    }
    if (command === 'status') {
      out.log(runCommand('launchctl', ['print', `${domain}/${label}`], exec));
      return { label };
    }
    if (command === 'uninstall') {
      exec('launchctl', ['bootout', domain, plistFile], { encoding: 'utf8' });
      fs.rmSync(plistFile, { force: true });
      out.log(`my-agents macOS 服务已卸载：${label}`);
      return { label };
    }
    throw new Error('用法：my-agents service install|start|stop|restart|status|uninstall [--mode panel|node] [--bind 0.0.0.0] [--home 目录]');
  }

  if (platform !== 'linux') {
    throw new Error(`service 命令当前支持 Linux 与 macOS，不支持平台：${platform}`);
  }

  const serviceName = mode === 'node' ? NODE_SERVICE : SERVICE;
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  const unitFile = path.join(unitDir, serviceName);
  try {
    if (command === 'install') {
      const content = linuxUnit({ serverPath, nodePath: process.execPath, workDir: path.dirname(serverPath), dataDir, claudeDir, bind, port, proxyPort, env, mode, nodeArgs });
      fs.mkdirSync(unitDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(unitFile, content, { mode: 0o600 });
      runCommand('systemctl', ['--user', 'daemon-reload'], exec);
      runCommand('systemctl', ['--user', 'enable', '--now', serviceName], exec);
      out.log(`my-agents Linux 服务已安装并启动：${serviceName}`);
      return { unitFile, dataDir, serviceName };
    }
    if (command === 'start') { runCommand('systemctl', ['--user', 'start', serviceName], exec); out.log(`my-agents Linux 服务已启动：${serviceName}`); return; }
    if (command === 'stop') { runCommand('systemctl', ['--user', 'stop', serviceName], exec); out.log(`my-agents Linux 服务已停止：${serviceName}`); return; }
    if (command === 'restart') { runCommand('systemctl', ['--user', 'restart', serviceName], exec); out.log(`my-agents Linux 服务已重启：${serviceName}`); return; }
    if (command === 'status') { out.log(runCommand('systemctl', ['--user', 'status', serviceName, '--no-pager'], exec)); return; }
    if (command === 'uninstall') {
      const result = exec('systemctl', ['--user', 'disable', '--now', serviceName], { encoding: 'utf8' });
      if (result.status !== 0 && !/not loaded|does not exist|not found/i.test((result.stderr || '') + (result.stdout || ''))) throw new Error((result.stderr || result.stdout).trim());
      fs.rmSync(unitFile, { force: true }); runCommand('systemctl', ['--user', 'daemon-reload'], exec); out.log(`my-agents Linux 服务已卸载：${serviceName}`); return;
    }
  } catch (error) {
    if (isNoSystemdError(error)) {
      return runFallbackProcess(command, { dataDir, claudeDir, bind, port, proxyPort, serverPath, nodePath: process.execPath, mode, nodeArgs, env, out, launch });
    }
    throw error;
  }
  throw new Error('用法：my-agents service install|start|stop|restart|status|uninstall [--mode panel|node] [--bind 0.0.0.0] [--home 目录]');
}

module.exports = { run, linuxUnit, macPlist, claudeProfileEnv, SERVICE, NODE_SERVICE, MAC_LABEL, MAC_NODE_LABEL };
