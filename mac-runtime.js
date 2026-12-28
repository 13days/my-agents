const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const GATEWAY_LABEL = 'io.my-agents.gateway';
const xml = value => String(value).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
function createMacRuntime({ dir, claudeDir = dir, serverPath, port, proxyPort, platform = process.platform, home = os.homedir(), launch = spawn, claudeInfo = { path: process.env.CLAUDE_CLI || 'claude', version: '' } }) {
  let lidState = false, lidChecked = 0, lidPending = false, awake = null, wanted = false, respawn = null, nativeInboxError = '';
  const nativeInbox = require('./core/native-inbox-policy').createNativeInboxPolicy({ home: process.env.CLAUDE_CONFIG_DIR || claudeDir, stateDir: dir });
  const agent = path.join(home, `Library/LaunchAgents/${GATEWAY_LABEL}.plist`);
  return {
    status() { return { nativeInbox: { ...nativeInbox.status(), ...(nativeInboxError ? { error: nativeInboxError } : {}) }, supported: platform === 'darwin', keepAwake: !!awake, lidSleepDisabled: this?.lidSleepDisabled?.() ?? false, autoStart: fs.existsSync(agent), backgroundService: (process.env.MY_AGENTS_BACKGROUND_SERVICE || process.env.CCP_BACKGROUND_SERVICE) === '1', claudeCli: claudeInfo.path, claudeVersion: claudeInfo.version }; },
    nativeAutoAccept(enabled) { try { nativeInbox.set(enabled); nativeInboxError = ''; } catch (error) { nativeInboxError = error.message; } },
    // Keep the Mac awake for IM: idle and system sleep (-i -s), disk (-m). caffeinate is
    // re-launched if it ever exits while keep-awake is on. Lid-close sleep can only be
    // disabled system-wide with `sudo pmset -a disablesleep 1`; status() reports it.
    keepAwake(enabled) {
      // Config reloads (e.g. every replicated cluster snapshot) call this repeatedly; keep the running caffeinate.
      if (enabled && wanted && awake) return;
      wanted = !!enabled; clearTimeout(respawn);
      if (awake) { const old = awake; awake = null; old.kill('SIGTERM'); }
      if (!wanted || platform !== 'darwin') return;
      const child = awake = launch('/usr/bin/caffeinate', ['-i', '-s', '-m', '-w', String(process.pid)], { stdio: 'ignore' });
      const lost = () => { if (awake !== child) return; awake = null; if (wanted) { respawn = setTimeout(() => this.keepAwake(true), 3000); respawn.unref?.(); } };
      child.on('error', lost); child.on('close', lost);
    },
    // Never block the event loop: pmset runs asynchronously at most once a minute and status() reads the cache.
    lidSleepDisabled() {
      if (platform !== 'darwin') return false;
      if (Date.now() - lidChecked > 60000 && !lidPending) {
        lidPending = true;
        require('child_process').execFile('/usr/bin/pmset', ['-g'], { encoding: 'utf8', timeout: 5000 }, (error, out) => { lidPending = false; lidChecked = Date.now(); if (!error) lidState = /SleepDisabled\s+1/.test(out); });
      }
      return lidState;
    },
    setAutoStart(enabled) {
      if (platform !== 'darwin') throw new Error('登录自动启动仅适用于 macOS');
      if (!enabled) { if (fs.existsSync(agent)) fs.unlinkSync(agent); return; }
      const node = process.execPath;
      const log = path.join(dir, 'panel-service.log');
      const env = { PORT: String(port), PROXY_PORT: String(proxyPort), CLAUDE_DIR: claudeDir, MY_AGENTS_HOME: dir, MY_AGENTS_NO_PROXY_SETUP: '1', MY_AGENTS_BACKGROUND_SERVICE: '1', PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin' };
      Object.assign(env, require('./node/service-cli').claudeProfileEnv(process.env));
      for (const key of ['CLAUDE_CLI', 'CODEX_CLI', 'CODEX_HOME', 'AGENTS_HOME', 'MY_AGENTS_BIND', 'MY_AGENTS_PUBLIC_HOSTS', 'MY_AGENTS_CODEX_CAPTURE', 'MY_AGENTS_CHAT_TIMEOUT_MS', 'CCP_CODEX_CAPTURE', 'CCP_CHAT_TIMEOUT_MS']) if (process.env[key] !== undefined) env[key] = process.env[key];
      const content = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${GATEWAY_LABEL}</string><key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(serverPath)}</string></array><key>WorkingDirectory</key><string>${xml(path.dirname(serverPath))}</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>ProcessType</key><string>Interactive</string><key>EnvironmentVariables</key><dict>${Object.entries(env).map(([key, value]) => `<key>${xml(key)}</key><string>${xml(value)}</string>`).join('')}</dict><key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string></dict></plist>\n`;
      fs.mkdirSync(path.dirname(agent), { recursive: true }); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(agent, content, { mode: 0o600 });
    },
    close() { if (awake) awake.kill('SIGTERM'); awake = null; },
  };
}
module.exports = { createMacRuntime, GATEWAY_LABEL };
