const fs = require('fs');
const path = require('path');
const { isLoopback } = require('./auth');
const { connectionHint } = require('../node/connection-hint');

const configPath = dir => path.join(dir, 'panel-network.json');
// A separate, owner-only preference: generic panel preferences must not expose the listener.
function resolveBindHost(dir, env = process.env) {
  try {
    if (JSON.parse(fs.readFileSync(configPath(dir), 'utf8')).lanEnabled === true) {
      const explicit = env.MY_AGENTS_BIND;
      return explicit && !isLoopback(explicit) ? explicit : '0.0.0.0';
    }
  } catch {}
  return env.MY_AGENTS_BIND || '127.0.0.1';
}

function createPanelNetwork({ dir, bindHost, port, busy, restart, delayMs = 1000 }) {
  let timer = null, restartPending = false, restartError = '';
  const status = () => {
    const { loopback, lanOrigin } = connectionHint({ port, bindHost });
    return { bindHost, port, loopback, lanOrigin, canEnable: loopback && !!restart,
      restartPending, restartError, busy: busy() };
  };
  const schedule = () => {
    timer = setTimeout(async () => {
      timer = null;
      // A task may have started after the HTTP response; never interrupt it.
      if (busy().length) return schedule();
      try { await restart(); }
      catch (error) { restartPending = false; restartError = error.message; }
    }, delayMs);
    timer.unref?.();
  };
  return {
    status,
    enable(input) {
      if (input?.enabled !== true) throw Object.assign(new Error('需要明确确认 enabled: true 才能开启局域网访问'), { status: 400 });
      if (!isLoopback(bindHost) || restartPending) return status();
      if (!restart) throw Object.assign(new Error('当前启动方式不支持自动重启。请停止面板后运行 MY_AGENTS_BIND=0.0.0.0 my-agents；Mac 后台服务可运行 my-agents service install --bind 0.0.0.0'), { status: 409 });
      if (busy().length) throw Object.assign(new Error('当前有任务正在运行，请等任务结束后再开启局域网访问，不会中断当前任务。'), { status: 409 });
      fs.mkdirSync(dir, { recursive: true });
      const file = configPath(dir), tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ lanEnabled: true }) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
      restartError = '';
      restartPending = true;
      schedule();
      return status();
    },
    stop() { clearTimeout(timer); },
  };
}
module.exports = { resolveBindHost, createPanelNetwork };
