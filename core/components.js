const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { buildInfo } = require('./build-info');
const { git, reserveDeployment } = require('./self-heal/node-update');
const { webChange } = require('../http/web-assets');

const conflict = message => Object.assign(Error(message), { status:409 });
const sha = /^[a-f0-9]{40}$/;

// One instance per execution daemon, shared by both update paths. A compatible
// release is NOT the commit loaded by the daemon. Never rewrite buildInfo.
function createComponents({ root, dir, web, proxy, im, coordination, imBusy, proxyBusy, stopping, build = buildInfo }) {
  let release = build.gitCommit, changing = false;
  const services = { web, proxy, im, coordination };
  // Generation counters inside helpers restart at one after execve. Scope the
  // externally visible CAS token to this daemon lifetime, even if PID is reused.
  const epoch = randomInt(1, 2 ** 32) * 2 ** 20;
  function external(s) {
    return Number.isSafeInteger(s.generation) ? { ...s, generation:epoch+s.generation } : s;
  }
  const run = (...args) => git(root, args);
  const status = () => ({
    execution: { pid:process.pid, ready:!stopping(), build },
    web:external(web.processStatus()), proxy:external(proxy.processStatus()), im:external(im.processStatus()),
    coordination:external(coordination.processStatus?.() || { state:'standalone', ready:true, pid:null }),
  });
  function unavailable(all) {
    return Object.keys(all).filter(k => k !== 'execution' && !all[k].ready && !(['im','proxy'].includes(k) && all[k].state === 'idle'));
  }
  function blockers() {
    const all = status(), reasons = unavailable(all);
    if (changing) reasons.push('componentRestart');
    if (all.proxy.active) reasons.push('upstream');
    if (all.im.pending) reasons.push('imPending');
    return reasons;
  }
  // Only worker entrypoints have no live imports in the daemon. In particular
  // adapters, shared themes/assets lists, wire codecs and dependencies are not hot.
  const exclusive = new Map([
    ['core/proxy-process-worker.js','proxy'], ['channels/im-worker.js','im'],
    ['channels/wecom-socket.js','im'], ['core/coordination-worker.js','coordination'],
  ]);
  async function classify(from, target) {
    if (!sha.test(from) || !sha.test(target) || from === target) return false;
    await run('merge-base', '--is-ancestor', from, target);
    // Include both sides of renames and reject symlinks, submodules and deletions.
    const changes = (await run('diff', '--no-renames', '--raw', '-z', from, target, '--')).split('\0');
    if (!changes[0] || changes.pop() !== '') return false;
    let role;
    for (let i = 0; i < changes.length; i += 2) {
      if (!/^:(?:100644|000000) 100644 \w+ \w+ [AM]$/.test(changes[i]) || !changes[i+1]) return false;
      const file = changes[i+1];
      const next = webChange(file) ? 'web' : exclusive.get(file);
      if (!next || (role && role !== next)) return false;
      role = next;
    }
    return role;
  }
  async function checkDisk(target) {
    if (!sha.test(target) || await run('rev-parse','HEAD') !== target || await run('status','--porcelain','--untracked-files=normal')) {
      throw conflict('磁盘版本已变化或工作区不干净，拒绝加载新进程');
    }
  }
  async function canSwitch(from, target) {
    if (release !== from) return false;
    const role = await classify(from, target);
    if (!role || !services[role].processStatus) return false;
    const disk = await run('rev-parse','HEAD');
    if (disk !== from && disk !== target) return false;
    await checkDisk(disk);
    return role;
  }
  function available(component) {
    if (changing || stopping()) return false;
    const before = services[component].processStatus?.();
    if (!before) return false;
    const idle = before.state === 'idle' && !before.pid;
    if (!before.ready && !(idle && ['proxy','im'].includes(component))) return false;
    if (component === 'proxy') return proxyBusy() === false && before.active === 0;
    if (component === 'im' || component === 'coordination') {
      const io = im.processStatus();
      if (imBusy() !== false || io.pending !== 0 || (!io.ready && io.state !== 'idle')) return false;
      if (component === 'coordination') {
        const view = coordination.status();
        return view.hasQuorum === true && view.quorum?.reachable === true;
      }
    }
    return true;
  }
  async function replace(component, target, before) {
    const service = services[component];
    // An unused, lazy worker has no in-memory state. Its first request loads
    // the new file; do not fabricate a PID or a loaded build for it.
    if (before.state === 'idle' && !before.pid) return before;
    await service.restart(component === 'proxy' ? { expected:target } : target);
    const after = service.processStatus();
    if (!after.ready || !(after.generation > before.generation) || target && after.build?.gitCommit !== target) {
      throw conflict('新进程构建未确认，请检查健康状态');
    }
    return after;
  }
  async function activate(component, target) {
    await checkDisk(target);
    if (!available(component)) return false;
    changing = true;
    try {
      await replace(component, target, services[component].processStatus());
      release = target;
      return true;
    } finally { changing = false; }
  }
  async function restart({ component, generation }) {
    if (typeof component !== 'string' || !Object.hasOwn(services, component) || !Number.isSafeInteger(generation) || generation < 0) {
      throw Object.assign(Error('请指定可重启组件与当前 generation'), { status:400 });
    }
    const unlock = reserveDeployment(dir);
    try {
      if (release && fs.existsSync(path.join(root, '.git')) && await run('rev-parse','HEAD') !== release) throw conflict('版本不一致，请通过更新服务切换');
      const service = services[component], before = service.processStatus?.();
      if (stopping() || changing || !before?.ready || external(before).generation !== generation) throw conflict('组件未就绪或代次已变化，请重新读取健康状态');
      if (!available(component)) throw conflict('组件正在处理请求、授权不足或状态未知，请稍后再试');
      changing = true;
      try {
        return external(await replace(component, release, before));
      } finally { changing = false; }
    } finally { unlock(); }
  }
  return { status, restart, blockers, healthy:() => !unavailable(status()).length, classify, canSwitch, available, activate, release:() => release };
}
module.exports = { createComponents };
