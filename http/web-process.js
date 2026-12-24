const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { fork } = require('node:child_process');
const { pipeline } = require('node:stream');
const { buildInfo } = require('../core/build-info');

// The public socket, authentication and API/SSE stay with the execution daemon.
// Only explicit read-only render requests cross the private socket. Never proxy
// browser headers, cookies, URLs with queries or arbitrary HTTP verbs into it.
function createWebProcess({ worker = path.join(__dirname, 'web-worker.js') } = {}) {
  let live, starting, retry, stopped = false, generation = 0, failures = 0;
  const children = new Set();
  function retire(slot) {
    if (slot.retiring) return;
    slot.retiring = true;
    slot.deadline = setTimeout(() => slot.child.kill('SIGKILL'), 10000);
    slot.deadline.unref();
    if (!slot.active) slot.child.kill();
  }
  function recover() {
    if (stopped || live || starting || retry) return;
    retry = setTimeout(() => {
      retry = null;
      start().catch(e => console.warn('Web 恢复失败：' + e.message));
    }, Math.min(30000, 200 * 2 ** Math.min(failures++, 8)));
    retry.unref();
  }
  function launch(expected, assets) {
    const secret = crypto.randomBytes(32).toString('hex');
    const win = process.platform === 'win32';
    // Keep below macOS' sockaddr_un limit even with a long per-user TMPDIR.
    const temp = !win && Buffer.byteLength(os.tmpdir()) > 86 ? '/tmp' : os.tmpdir();
    const dir = !win && fs.mkdtempSync(path.join(temp, 'ma-w-'));
    const socketPath = win ? '\\\\.\\pipe\\ma-' + secret.slice(0, 20) : path.join(dir, 'w');
    function cleanup() {
      if (!dir) return;
      try { fs.unlinkSync(socketPath); } catch {}
      try { fs.rmdirSync(dir); } catch {}
    }
    if (!win && Buffer.byteLength(socketPath) >= 104) { cleanup(); throw Error('Web 临时目录路径过长'); }
    let child;
    try {
      child = fork(worker, assets ? [assets.directory] : [], { execArgv:[], stdio:['ignore','ignore','inherit','ipc'],
        env:{ MY_AGENTS_WEB_CANDIDATE:live ? '1' : '0', PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, MY_AGENTS_BUILD_COMMIT:process.env.MY_AGENTS_BUILD_COMMIT } });
    } catch (error) { cleanup(); throw error; }
    const slot = { child, socketPath, secret, generation:++generation, active:0 };
    children.add(slot);
    slot.closed = new Promise(resolve => child.once('close', resolve));
    return new Promise((resolve, reject) => {
      function fail(error) {
        clearTimeout(timeout);
        reject(error);
        if (live === slot) live = null;
        if (children.has(slot)) retire(slot);
      }
      const timeout = setTimeout(() => fail(Error('Web 启动超时')), 10000);
      child.on('error', fail);
      child.once('disconnect', () => fail(Error('Web 进程已断开')));
      child.once('close', () => {
        children.delete(slot);
        clearTimeout(slot.deadline);
        cleanup();
        fail(Error('Web 进程已退出'));
        recover();
      });
      child.once('message', msg => {
        if (stopped || slot.retiring || !child.connected || msg?.protocol !== 1 || msg.pid !== child.pid || !msg.ready ||
            msg.build?.protocolVersion !== buildInfo.protocolVersion || expected && msg.build.gitCommit !== expected ||
            assets && (!msg.staged || !msg.assetId)) {
          return fail(Error('Web 构建或协议不匹配，未切换'));
        }
        clearTimeout(timeout);
        const old = live;
        slot.build = msg.build;
        slot.assetId = msg.assetId;
        slot.assetCommit = assets ? assets.target : msg.build.gitCommit || msg.build.version;
        live = slot;
        if (old) retire(old);
        setTimeout(() => { if (slot === live) failures = 0; }, 30000).unref();
        resolve();
      });
      child.send({ socketPath, secret, protocol:1, build:buildInfo }, error => { if (error) fail(error); });
    });
  }
  function start(expected, assets) {
    if (stopped || starting) return Promise.reject(Error('Web 服务正在切换或已停止'));
    clearTimeout(retry); retry = null;
    starting = Promise.resolve().then(() => { if (stopped) throw Error('Web 已停止'); return launch(expected, assets); }).finally(() => { starting = null; recover(); });
    return starting;
  }
  function serve(res, route, data) {
    const slot = live;
    const unavailable = () => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(503, { 'Cache-Control':'no-store', 'Retry-After':'1' }).end('Web unavailable');
    };
    if (!slot || slot.active >= 256 || res.destroyed) return unavailable();
    const body = data ? JSON.stringify(data) : undefined;
    const request = http.request({ socketPath:slot.socketPath, path:route, method:body ? 'POST' : 'GET', agent:false,
      headers:{ authorization:'Bearer ' + slot.secret }, timeout:30000 }, response => {
      const headers = { 'Content-Type':response.headers['content-type'] || 'text/plain',
        'Cache-Control':res.getHeader('Cache-Control') || (response.statusCode === 200 ? 'no-cache' : 'no-store') };
      if (response.headers['content-length']) headers['Content-Length'] = response.headers['content-length'];
      res.writeHead(response.statusCode, headers);
      pipeline(response, res, () => {});
    });
    slot.active++;
    request.on('error', unavailable);
    request.once('timeout', () => request.destroy(Error('Web timeout')));
    request.once('close', () => { if (--slot.active === 0 && slot.retiring) slot.child.kill(); });
    res.once('close', () => request.destroy());
    request.end(body);
  }
  return {
    start, restart:start, serve,
    stage: (target, directory) => start(undefined, {target,directory}),
    processStatus: () => ({ generation:live?.generation ?? generation, pid:live?.child.pid || null, ready:!!live,
      build:live?.build || null, assetId:live?.assetId, assetCommit:live?.assetCommit, active:live?.active || 0, state:stopped ? 'stopped' : starting ? 'starting' : live ? 'ready' : 'failed' }),
    async stop() {
      stopped = true; clearTimeout(retry); live = null;
      await Promise.all([...children].map(slot => { retire(slot); return slot.closed; }));
    },
  };
}
module.exports = { createWebProcess };
