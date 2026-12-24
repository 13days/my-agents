const { validModelId, isClaudeModel } = require('../../core/model-id');
const { toolboxCapabilities } = require('../../core/toolbox');
const { resolveCodex, codexEnvironment } = require('./cli');
const { createCodexRunner } = require('./runner');
const { codexRelayConfig, RELAY_TOKEN_ENV } = require('./proxy');


// Codex has no stdin protocol for follow-up turns, so the turn input is plain
// text: channel context is prepended to the prompt.
function codexTurnInput({ prompt, images, context = '' }) {
  const text = prompt || (images?.length ? '请查看这些图片。' : '');
  return { prompt: context ? `${context}\n\n${text}` : text, images: images || [] };
}

// Codex CLI engine adapter. Thread ids are created by the CLI ('discovered').
// `sessions` answers which threads exist and which provider created them;
// `capture` decides whether new threads go through the panel proxy.
function createCodexEngine({ toolbox = null, sessions, nativeSessions = null, capture = () => null, accounts = false, env = process.env } = {}) {
  return {
    toolbox,
    id: 'codex',
    meta: { label: 'Codex', short: 'Codex', emblem: '◎', color: '#10a37f', aliases: ['openai-codex'], upstreamHint: '可停止任务后检查网络或登录状态' },
    capabilities: {
      sessionId: 'discovered', steer: 'restart', streamingText: false, reasoning: true, permissions: 'none',
      accounts: !!accounts, images: true, ...toolboxCapabilities({ project: ['skills'], otherResources: ['config'] }),
      usage: { cost: false }, search: true, wrapped: false, capture: true,
    },
    detect: () => resolveCodex({ env }),
    validModel: model => validModelId('codex', model),
    owns: id => !!sessions.pathFor(id),
    nativeSessionAvailable: async id => !!await nativeSessions?.find(id),
    // `routeEnv` comes from a hub when this adapter runs inside a remote node: the hub's proxy
    // via this node's relay, authenticated with a relay token instead of a local Codex login.
    async open({ host, sessionId, nativeOnly = false, cwd, model, effort, useAccountModel, accountId, routeEnv, emit, onIdle, onClosed }) {
      if (sessionId && await nativeSessions?.find(sessionId)) return nativeSessions.open({ sessionId, transcriptPath:sessions.pathFor, emit, onIdle, onClosed });
      if (nativeOnly) throw new Error('原 Codex 会话已退出或切换，未另起执行进程');
      // A resumed thread must keep the provider identifier it was created with.
      const provider = sessionId ? sessions.provider(sessionId) : '';
      const relayed = routeEnv?.MY_AGENTS_CODEX_BASE && routeEnv[RELAY_TOKEN_ENV] ? routeEnv : null;
      const defaultModel = useAccountModel ? model || '*' : '';
      const routing = { accountId: relayed?.MY_AGENTS_CODEX_ACCOUNT || accountId, provider, defaultModel, inheritEffort: !effort };
      const proxy = relayed ? { config: codexRelayConfig(relayed.MY_AGENTS_CODEX_BASE, { ...routing, provider: provider || 'panel' }) } : capture(routing);
      const relayToken = relayed?.[RELAY_TOKEN_ENV] || proxy?.env?.[RELAY_TOKEN_ENV];
      const info = resolveCodex({ env });
      let stopping = false, closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        runner.stop();
        onClosed();
      };
      const runner = createCodexRunner({
        transcriptPath: sessions?.pathFor,
        onThread: () => { if (!sessionId) sessions?.invalidate?.(); },
        cli: info.path, cwd, threadId: sessionId, model, config: [...(proxy?.config || []), ...(effort ? [`model_reasoning_effort=${JSON.stringify(effort)}`] : []), ...(provider ? [`model_provider=${JSON.stringify(provider)}`] : [])],
        env: codexEnvironment({ ...env, ...(proxy?.env || {}), ...(provider === 'openai' && relayToken ? { CODEX_API_KEY: relayToken } : {}), ...(relayed ? { [RELAY_TOKEN_ENV]: relayed[RELAY_TOKEN_ENV], NO_PROXY: relayed.NO_PROXY, no_proxy: relayed.no_proxy } : {}), PWD: cwd }, info), spawnImpl: host.spawn, tmpDir: host.join(host.tmpDir(), 'my-agents-codex'),
        emit: (event, data) => {
          emit(event, data);
          if (event === 'done' && stopping) close();
        },
        onIdle: () => { emit('idle', {}); onIdle(); },
      });
      return {
        ready: runner.ready,
        routed: !!proxy,
        submit: (id, input, steer, onAccept) => runner.submit(id, codexTurnInput(input), steer, onAccept),
        steerQueued: runner.steerQueued,
        stop() {
          stopping = true;
          runner.stop();
          if (runner.running) {
            runner.kill('SIGTERM');
            const force = setTimeout(() => { if (runner.running) runner.kill('SIGKILL'); }, 5000);
            force.unref?.();
          } else close();
        },
        close() {
          stopping = true;
          runner.stop();
          if (runner.running) {
            runner.kill('SIGTERM');
            const force = setTimeout(() => { if (runner.running) runner.kill('SIGKILL'); }, 5000);
            force.unref?.();
          }
          close();
        },
        respondPermission() { throw new Error('Codex 会话不需要授权确认'); },
        get currentId() { return runner.currentId; },
        get pendingCount() { return runner.pendingCount; },
        get busy() { return !!(runner.currentId || runner.pendingCount); },
      };
    },
  };
}
module.exports = { createCodexEngine, codexTurnInput, isClaudeModel };
