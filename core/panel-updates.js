const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const pkg = require('../package.json');
const { atomicWriteJson } = require('./safe-fs');
const { buildInfo } = require('./build-info');
const { reserveDeployment, createDrain } = require('./self-heal/node-update');

const repository = pkg.repository.url;
const registry = 'https://registry.npmjs.org';
const sha = /^[a-f0-9]{40}$/;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const hour = 3600000;

function newerRelease(latest, installed) {
  if (!stable.test(latest)) throw Error('npm 返回了无效的正式版本号');
  const [base, prerelease] = installed.split('+')[0].split('-');
  if (!stable.test(base)) throw Error('无法识别当前版本');
  const a = latest.split('.').map(BigInt), b = base.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return !!prerelease;
}

function createInstaller({ root = path.resolve(__dirname, '..'), run, fetchJson } = {}) {
  root = fs.realpathSync(root);
  run ||= async (program, args, timeout = 20000) => {
    try {
      const { stdout } = await exec(program, args, { cwd: root, timeout, maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      return stdout.trim();
    } catch (error) {
      // Avoid returning private paths, remote credentials or npm configuration to the UI.
      if (error.code === 'ENOENT') throw Error('找不到 ' + program + '，请检查面板服务的 PATH');
      if (error.killed) throw Error(program + ' 超时，请稍后重试');
      throw Object.assign(Error(program + ' 执行失败，请检查网络、目录权限或本地改动'), { code: error.code });
    }
  };
  fetchJson ||= async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw Error('npm 返回 HTTP ' + response.status);
    return response.json();
  };
  const git = (...args) => run('git', args);
  const npxDir = path.resolve(root, '../../..');
  async function source() {
    if (fs.existsSync(path.join(root, '.git'))) {
      const origin = await git('remote', 'get-url', 'origin');
      const official = [repository, repository.replace(/\.git$/, ''), repository.replace('https://github.com/', 'git@github.com:')].includes(origin);
      if (official && await git('rev-parse', '--abbrev-ref', 'HEAD') === 'main') return 'git';
      return 'custom-git';
    }
    if (path.basename(path.dirname(npxDir)) === '_npx' &&
        root === path.join(npxDir, 'node_modules', pkg.name) && fs.existsSync(path.join(npxDir, 'package.json'))) return 'npx';
    const npmRoot = await run('npm', ['root', '--global']);
    if (fs.existsSync(path.join(npmRoot, pkg.name)) && fs.realpathSync(path.join(npmRoot, pkg.name)) === root) return 'npm';
    return 'custom';
  }
  async function github(commit, compare) {
    const remote = (await git('ls-remote', '--exit-code', repository, 'refs/heads/main')).split(/\s+/)[0];
    if (!sha.test(remote)) throw Error('GitHub 返回了无效的提交');
    if (!compare || remote === commit) return { value: remote, newer: false };
    if (!sha.test(commit)) throw Error('无法确认当前 Git 提交');
    // Fetch objects only. Checking for updates must leave branches and the checkout untouched.
    await git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', repository, 'refs/heads/main');
    try { await git('merge-base', '--is-ancestor', commit, remote); }
    catch (error) {
      if (error.code !== 1) throw error;
      try { await git('merge-base', '--is-ancestor', remote, commit); }
      catch { throw Error('本地分支与 GitHub main 已分叉，请在终端处理'); }
      return { value: remote, newer: false };
    }
    return { value: remote, newer: true };
  }
  async function npm(version) {
    const release = await fetchJson(registry + '/' + encodeURIComponent(pkg.name) + '/latest');
    return { value: release.version, newer: newerRelease(release.version, version) };
  }
  async function prepare(kind, target, build, previous) {
    if (kind !== await source()) throw Error('安装来源已变化，请重新检查');
    if (kind === 'git') {
      if (!sha.test(target) || !sha.test(build.gitCommit)) throw Error('目标提交无效');
      const latest = await github(build.gitCommit, true);
      if (!latest.newer || target === build.gitCommit) throw Error('GitHub 版本已变化，请重新检查');
      // main may advance while the update is queued. Keep the approved commit.
      await git('merge-base', '--is-ancestor', build.gitCommit, target);
      if (previous && sha.test(previous)) await git('merge-base','--is-ancestor',previous,target);
      await git('merge-base', '--is-ancestor', target, latest.value);
    } else if (kind === 'npm' || kind === 'npx') {
      if (!newerRelease(target, build.version)) throw Error('目标版本无效');
      await run('npm', ['cache', 'add', '--registry', registry, '--ignore-scripts', pkg.name + '@' + target], 300000);
    } else throw Error('当前安装由外部工具管理，请使用原安装方式更新');
  }
  async function install(kind, target, build, idle) {
    if (kind !== await source()) throw Error('安装来源已变化，请重新检查');
    if (kind === 'git') {
      if (!sha.test(target) || !sha.test(build.gitCommit)) throw Error('目标提交无效');
      const before = await git('rev-parse', 'HEAD');
      if (before !== build.gitCommit && before !== target) throw Error('磁盘版本已变化，请先重启面板');
      if (!idle()) return false;
      // Git refuses overlapping tracked/untracked changes, including ignored files.
      await git('merge', '--ff-only', '--no-overwrite-ignore', target);
      if (await git('rev-parse', 'HEAD') !== target) throw Error('Git 提交校验失败');
      if (await git('diff', '--name-only', build.gitCommit, target, '--', 'package.json', 'package-lock.json')) {
        await run('npm', ['install', '--no-package-lock', '--no-audit', '--no-fund'], 300000);
      }
    } else if (kind === 'npm' || kind === 'npx') {
      if (!newerRelease(target, build.version)) throw Error('目标版本无效');
      const args = kind === 'npm' ? ['--global'] : ['--prefix', npxDir, '--save-exact'];
      if (!idle()) return false;
      await run('npm', ['install', ...args, '--registry', registry, '--prefer-offline', '--no-audit', '--no-fund', pkg.name + '@' + target], 300000);
      if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version !== target) throw Error('安装后的版本与请求不符');
    } else throw Error('当前安装由外部工具管理，请使用原安装方式更新');
  }
  async function preparePackage(target, directory) {
    if (!stable.test(target)) throw Error('目标版本无效');
    await run('npm',['install','--ignore-scripts','--prefix',directory,'--registry',registry,'--prefer-offline',
      '--no-package-lock','--no-audit','--no-fund','--omit=dev',pkg.name+'@'+target],300000);
    const dest = path.join(directory,'node_modules',pkg.name);
    const info = JSON.parse(fs.readFileSync(path.join(dest,'package.json'),'utf8'));
    if (info.name !== pkg.name || info.version !== target) throw Error('界面安装包校验失败');
    return dest;
  }
  return { source, github, npm, prepare, preparePackage, install, head: () => git('rev-parse', 'HEAD') };
}

function createPanelUpdates({ dir, components, build = buildInfo, installer = createInstaller(), now = Date.now,
  busy = () => false, tasks, restart, setDraining, notify = async () => {}, log = console }) {
  const { idle: noWork, drain } = createDrain(busy, setDraining);
  let release, attempted, waitingFor, replacementError;
  const file = path.join(dir, 'panel-update-install.json');
  const current = { version: build.version, get commit() { return components?.release() ?? build.gitCommit; } };
  let state = { current, source: '', checkedAt: 0, github: null, npm: null, target: '', job: null };
  let checking, advancing, initial, timer, retry, stopped = false;
  const runningVersion = kind => kind === 'git' ? current.commit : current.version;
  const active = () => ['preparing','queued','installing','installed','manual','restarting'].includes(state.job?.phase);
  try {
    const job = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (runningVersion(job.source) === job.target) state.job = { ...job, phase: 'done', error: '' };
    else if (['preparing','queued'].includes(job.phase) && runningVersion(job.source) === job.from) state.job = job;
    else if (job.phase !== 'done') state.job = { ...job, phase: 'failed', error: job.error || '更新中断，请重新检查运行版本' };
  } catch {}
  function status() {
    const waiting = ['queued','installed'].includes(state.job?.phase);
    const blockers = waiting && (!waitingFor || waitingFor === 'execution') ? busy() : [];
    const web = components?.webStatus?.();
    return { ...state, web, ...(waiting && {
      blockers:Array.isArray(blockers) ? blockers : blockers === false ? [] : ['busy'],
      tasks:tasks?.(), waitingFor, replacementError,
    }) };
  }
  function saveJob(job) { atomicWriteJson(file, job); state.job = job; }
  async function check(force = false) {
    if (checking) return checking;
    const selected = state.source === 'git' ? state.github : state.npm;
    const ttl = force ? 15000 : selected?.error || !state.source ? 15 * 60000 : 4 * hour;
    if (state.checkedAt && now() - state.checkedAt < ttl) return status();
    checking = (async () => {
      let source = '', error = '';
      try { source = await installer.source(); } catch (e) { error = e.message; }
      const result = fn => Promise.resolve().then(fn).catch(e => ({ error: e.message || '网络请求失败' }));
      const [github, npm] = await Promise.all([result(() => installer.github(current.commit, source === 'git')), result(() => installer.npm(current.version))]);
      const release = source === 'git' ? github : npm;
      state = { ...state, source, error, github, npm, checkedAt: now(), target: release.newer ? release.value : '' };
      return status();
    })().finally(() => { checking = null; });
    return checking;
  }
  function apply(expected) {
    if (active()) {
      if (expected === state.job.target) return status();
      // Only a new explicit approval can supersede a queued Git build, never a poll.
      if (advancing || state.job.phase !== 'queued' || state.job.source !== 'git' || state.source !== 'git') {
        throw Error('已有其他版本的更新正在进行');
      }
    }
    if (!expected || expected !== state.target || !['git','npm','npx'].includes(state.source)) throw Error('请先检查并选择当前可用的更新');
    const source = state.source, target = state.target;
    const previous = active() ? state.job.target : undefined;
    release ||= reserveDeployment(dir);
    try { saveJob({ source, target, ...(previous && {previous}), from: runningVersion(source), phase: 'preparing', at: now() }); }
    catch (error) { if (!active()) { release(); release = null; } throw error; }
    attempted = waitingFor = replacementError = undefined;
    resume();
    return status();
  }
  function resume() {
    let job = state.job;
    if (stopped || advancing || !['preparing','queued','installed'].includes(job?.phase)) return advancing;
    let hot = false;
    const idle = () => !stopped && (hot ? components.available(hot) : noWork());
    advancing = Promise.resolve().then(async () => {
      release ||= reserveDeployment(dir); // recovered job
      if (job.from !== runningVersion(job.source)) throw Error('运行版本已变化，请重新检查');
      const base = components ? { ...build, gitCommit:current.commit } : build;
      if (job.phase === 'preparing') {
        const {previous,...next} = job;
        try { await installer.prepare(job.source,job.target,base,previous); }
        catch (error) {
          if (job.source !== 'git' || !sha.test(previous)) throw error;
          replacementError = error.message;
          saveJob({ ...next, target:previous, phase:'queued' });
          return;
        }
        job = { ...next, phase:'queued' };
        saveJob(job);
      }
      // Recompute on recovery; never trust a fast-path flag in the journal.
      if (attempted && !noWork() && attempted.generation === components.status().web.generation) return;
      hot = job.source === 'git' && components && await components.canSwitch(job.from, job.target);
      waitingFor = hot || 'execution';
      if (!hot && components?.stageWeb && state.job.phase === 'queued' && !idle() && !stopped) {
        // Keep the live checkout and all execution state untouched while serving compatible UI.
        if (components.webStatus()?.commit !== job.target) {
          try { await components.stageWeb(job.source, job.from, job.target, installer.preparePackage); }
          catch { throw Error('新版界面未通过校验，已保留原页面和任务。请重新检查更新。'); }
          attempted = { generation:components.status().web.generation };
        }
      }
      if (!idle()) return;
      if (!hot) drain(true);
      if (!idle()) return;
      if (state.job.phase === 'queued') {
        saveJob({ ...job, phase: 'installing' });
        const installed = await installer.install(job.source, job.target, base, idle);
        saveJob({ ...job, phase: installed === false ? 'queued' : 'installed' });
        if (installed === false || !idle()) return;
      }
      if (restart && job.source === 'git' && installer.head && await installer.head() !== job.target) throw Error('磁盘版本已变化，取消重启');
      if (!idle()) return;
      if (hot) {
        saveJob({ ...job, component:hot, phase:'restarting' });
        if (!await components.activate(hot, job.target)) return saveJob({ ...job, phase:'installed' });
        state = { ...state, target:'', checkedAt:0, github:{ value:job.target, newer:false } };
        saveJob({ ...job, component:hot, phase:'done' });
        return;
      }
      saveJob({ ...job, phase: restart ? 'restarting' : 'manual' });
      if (restart) await restart();
    }).catch(error => saveJob({ ...job, phase: 'failed', error: error.message })).finally(() => {
      advancing = null;
      if (stopped || state.job.phase !== 'restarting') drain(false);
      if (stopped || !active()) { release?.(); release = null; }
      clearTimeout(retry);
      if (!stopped && ['queued','installed'].includes(state.job.phase)) {
        retry = setTimeout(resume, 3000);
        retry.unref();
      }
    });
    return advancing;
  }
  async function tick() {
    resume();
    const snapshot = await check();
    if (snapshot.target && !active()) {
      await notify(snapshot);
    }
  }
  function start() {
    const work = () => tick().catch(e => log.warn('版本检查：' + e.message));
    initial = setTimeout(work, 10000); initial.unref();
    timer = setInterval(work, 60000); timer.unref();
  }
  return { status, check, apply, start, stop() {
    stopped = true; clearTimeout(retry); clearTimeout(initial); clearInterval(timer);
    if (!advancing) release?.();
    drain(false);
  } };
}
module.exports = { createInstaller, createPanelUpdates, newerRelease };
