const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { buildInfo } = require('./build-info');
const { git, reserveDeployment } = require('./self-heal/node-update');
const { webChange } = require('../http/web-assets');
const { boundary, withWebRelease } = require('../http/web-release');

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
  async function inspect(from, target) {
    const blocked = {component:false, stage:false};
    if (!sha.test(from) || !sha.test(target) || from === target) return blocked;
    await run('merge-base', '--is-ancestor', from, target);
    const changes = (await run('diff', '--no-renames', '--raw', '-z', from, target, '--')).split('\0');
    if (!changes[0] || changes.pop() !== '') return blocked;
    const roles = new Set();
    let compatible = true;
    for (let i = 0; i < changes.length; i += 2) {
      const file = changes[i+1];
      // Non-Web executables never enter the snapshot or qualify for a worker-only release.
      // Keep mode changes, deletions (including renames), links and gitlinks blocked.
      const match = /^:(000000|100644|100755) (100644|100755) \w+ \w+ [AM]$/.exec(changes[i]);
      if (!file || !match || (match[1] !== '000000' && match[1] !== match[2])) return blocked;
      if (match[2] === '100755') {
        if (webChange(file) || boundary.includes(file)) return blocked;
        roles.add('execution');
        continue;
      }
      if (/^(?:docs\/.+\.md|tests\/.+\.test\.js)$/.test(file)) continue;
      if (boundary.includes(file)) compatible = false;
      if (file === 'index.html') {
        const html = await run('show',target+':index.html');
        if (!html.includes('<meta name="panel-api" content="1">')) return blocked;
      }
      roles.add(webChange(file) ? 'web' : exclusive.get(file) || 'execution');
    }
    // A documentation-only release can also be confirmed by the stateless Web worker.
    const role = roles.size ? [...roles][0] : 'web';
    return { component:roles.size <= 1 && role !== 'execution' ? role : false, stage:compatible && roles.has('web') };
  }
  async function classify(from,target) { return (await inspect(from,target)).component; }
  async function checkDisk(target, component) {
    // Only the Web worker is independent of local CLI metadata. Match a single
    // untracked directory, never a symlink, tracked edit, or another status entry.
    const changes = await run('status','--porcelain','-z','--untracked-files=normal');
    const metadataOnly = component === 'web' && changes === '?? .claude/\0';
    if (!sha.test(target) || await run('rev-parse','HEAD') !== target || (changes && !metadataOnly)) {
      throw conflict('磁盘版本已变化或工作区不干净，拒绝加载新进程');
    }
  }
  async function plan(from,target) {
    if (release !== from) return {};
    const result = await inspect(from,target);
    if (!result.component && !result.stage) return {};
    const disk = await run('rev-parse','HEAD');
    if (disk !== from && disk !== target) return {};
    await checkDisk(disk, result.component || 'web');
    return result;
  }
  async function canSwitch(from, target) {
    const {component} = await plan(from,target);
    return component && services[component].processStatus ? component : false;
  }
  async function canStageWeb(from,target) { return !!(await plan(from,target)).stage; }
  function webStatus() {
    const s = web.processStatus();
    return s.ready && s.assetId ? {id:s.assetId, commit:s.assetCommit} : null;
  }
  async function stageWeb(source, from, target, preparePackage) {
    if (!web.stage || !available('web')) return false;
    if (source === 'git') {
      if (!await canStageWeb(from,target)) return false;
    } else if (!preparePackage || !['npm','npx'].includes(source)) return false;
    return withWebRelease(root,source,target,preparePackage,async directory=>{
      if (!available('web')) return false;
      if (source === 'git') {
        if (release !== from) return false;
        const disk = await run('rev-parse','HEAD');
        if (disk !== from && disk !== target) return false;
        await checkDisk(disk, 'web');
      }
      changing = true;
      try {
        const before = web.processStatus();
        await web.stage(target,directory);
        return web.processStatus().generation > before.generation && webStatus()?.commit === target;
      } finally { changing = false; }
    });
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
    await checkDisk(target, component);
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
  return { status, restart, blockers, healthy:() => !unavailable(status()).length, classify, canSwitch, canStageWeb, webStatus, stageWeb, available, activate, release:() => release };
}
module.exports = { createComponents };
