const path = require('node:path');
const { validModelId, isClaudeModel } = require('../../core/model-id');
const { toolboxCapabilities } = require('../../core/toolbox');
const { resolveClaude, claudeEnvironment, supportsPromptSnapshot } = require('./cli');
const { openClaudeSession } = require('./session');

const PROVIDER_SWITCHES = ['CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_FOUNDRY'];

// Environment that points a session at the panel proxy, or {} when no proxy account is enabled.
async function accountRouteEnv(accounts, { sessionId, accountId }) {
  if (typeof accountId === 'string') {
    try { accounts.setSessionRoute(sessionId, accountId); } catch (e) { throw Object.assign(e, { status: 400 }); }
  }
  return { ...(accounts.clientEnv(sessionId) || {}), ...await accounts.modelEnvForSession(sessionId) };
}

function validContextWindows(windows) {
  return !!windows && typeof windows === 'object' && !Array.isArray(windows) &&
    Object.entries(windows).every(([id, size]) => validModelId('claude', id) && !isClaudeModel(id) &&
      !/^fable\b|[\[\]]/i.test(id) && Number.isSafeInteger(size) && size >= 64000 && size <= 1000000);
}

// Match the proxy's launch-time choice. An account preference takes precedence
// over the model map for automatic selection, never for an explicit --model.
function routedContextWindow(windows, accounts, sessionId, model, useAccountModel) {
  if (!validContextWindows(windows) || !Object.hasOwn(windows, model)) return;
  const target = accounts?.configuredTarget?.(sessionId, model);
  const routed = (useAccountModel && target?.preferredModel) || target?.model;
  if (routed === model) return String(windows[model]);
}

// Claude Code engine adapter. Panel-specific services (account routing,
// transcript lookup) are injected so the adapter also runs inside a remote node.
function createClaudeEngine({ toolbox = null, accounts = null, transcripts, nativeBusy = null, nativeSessions = null, policyHooks = null, contextWindows = null, routedConfigDir = null, timeoutMs = Number(process.env.CCP_CHAT_TIMEOUT_MS || 0), env = process.env } = {}) {
  const handovers = new Map();
  async function openActual({ host, sessionId, resume, cwd, model, effort, progressUpdates, useAccountModel, accountId, routeEnv, emit, onIdle, onClosed }) {
    // Enabled proxy accounts route through the panel (per-account usage); otherwise the CLI's own login is used.
    const clientEnv = routeEnv?.ANTHROPIC_BASE_URL ? { ...routeEnv } : accounts ? await accountRouteEnv(accounts, { sessionId, accountId }) : {};
    if (clientEnv.ANTHROPIC_BASE_URL) {
      clientEnv.ANTHROPIC_CUSTOM_HEADERS = [
        clientEnv.ANTHROPIC_CUSTOM_HEADERS ?? env.ANTHROPIC_CUSTOM_HEADERS,
        useAccountModel && 'x-my-agents-default-model: ' + (model || '*'),
        'x-my-agents-effort: ' + (effort || 'auto'),
      ].filter(Boolean).join('\n');
    }
    const info = resolveClaude({ env });
    const base = { ...env };
    // A routed session must reach the panel proxy, not a cloud provider configured in the shell.
    if (clientEnv.ANTHROPIC_BASE_URL) {
      delete base.CLAUDE_CODE_OAUTH_TOKEN;
      for (const key of PROVIDER_SWITCHES) delete base[key];
      // Only hint the child process: --settings would override explicit CLI settings.
      if (model && base.CLAUDE_CODE_MAX_CONTEXT_TOKENS == null && clientEnv.CLAUDE_CODE_MAX_CONTEXT_TOKENS == null) {
        const size = routedContextWindow(contextWindows?.(), accounts, sessionId, model, useAccountModel);
        if (size) base.CLAUDE_CODE_MAX_CONTEXT_TOKENS = size;
      }
    }
    const childEnv = claudeEnvironment({ ...base, ...clientEnv, PWD: cwd }, info);
    const settingsEnv = clientEnv.ANTHROPIC_BASE_URL ? { ...clientEnv, ...Object.fromEntries(PROVIDER_SWITCHES.map(key => [key, ''])) } : null;
    if (settingsEnv && routedConfigDir) {
      // Only change this CLI. The service still discovers logins in its own profile.
      // An explicit ~/.claude would also relocate Claude's ~/.claude.json (MCP).
      if (routedConfigDir === path.join(host.homeDir(), '.claude')) delete childEnv.CLAUDE_CONFIG_DIR;
      else childEnv.CLAUDE_CONFIG_DIR = routedConfigDir;
      settingsEnv.CLAUDE_CODE_OAUTH_TOKEN = '';
    }
    const session = openClaudeSession({
      host, cli: info.path, env: childEnv, cwd, sessionId, resume, model, effort, progressUpdates, settingsEnv,
      refreshSystemPrompt: resume && progressUpdates === true && await supportsPromptSnapshot(info, env),
      emit, onIdle, onClosed, timeoutMs, policyHooks,
      transcript: () => transcripts.messages(sessionId),
      transcriptPath: () => transcripts.path?.(sessionId) || '',
    });
    session.routed = !!clientEnv.ANTHROPIC_BASE_URL;
    return session;
  }
  return {
    toolbox,
    id: 'claude',
    meta: { label: 'Claude Code', short: 'Claude', emblem: '✳', color: '#d97757', aliases: ['cc', 'claude-code'], cliEnv: 'CLAUDE_CLI', upstreamHint: '请检查代理连接、上游服务或账号状态' },
    capabilities: {
      sessionId: 'assigned', steer: 'inject', liveInput: true, streamingText: true, reasoning: true, permissions: 'auto',
      accounts: !!accounts, images: true, ...toolboxCapabilities({ project: require('./resources').projectKinds, global: ['plugins'], otherResources: ['config'] }),
      usage: { cost: true }, search: true, wrapped: true, capture: true,
    },
    detect: () => resolveClaude({ env }),
    validModel: model => validModelId('claude', model),
    owns: id => !!transcripts.path(id),
    nativeSessionAvailable: id => !!nativeSessions?.find(id),
    // `routeEnv` comes from a hub when this adapter runs inside a remote node.
    async open({ host, sessionId, resume, nativeOnly = false, cwd, model, effort, progressUpdates, useAccountModel, accountId, routeEnv, emit, onIdle, onClosed }) {
      const options = { host, sessionId, resume, cwd, model, effort, progressUpdates, useAccountModel, accountId, routeEnv, emit, onIdle, onClosed };
      if (resume && nativeSessions) {
        const record = nativeSessions.find(sessionId);
        if (record) {
          return nativeSessions.open({
            record, sessionId, emit, onIdle, onClosed,
            fallback: nativeOnly ? null : () => openActual(options),
          });
        }
      }
      if (nativeOnly) throw new Error('原终端会话已退出或切换，未另起执行进程');
      if (handovers.has(sessionId)) throw Object.assign(new Error('这条会话已在等待 IM 接续，请在原任务卡片查看进展'), { status: 409 });
      if (resume && nativeBusy && await nativeBusy(sessionId)) {
        if (handovers.has(sessionId)) throw Object.assign(new Error('这条会话已在等待 IM 接续'), { status: 409 });
        const deferred = require('../../core/deferred-session').createDeferredSession({
          sessionId, busy: () => nativeBusy(sessionId), emit, routed: !!accounts || !!routeEnv?.ANTHROPIC_BASE_URL,
          open: closed => openActual({ ...options, onClosed: closed }),
          onClosed: () => { handovers.delete(sessionId); onClosed(); },
        });
        handovers.set(sessionId, deferred);
        return deferred;
      }
      return openActual(options);
    },
  };
}
module.exports = { createClaudeEngine, accountRouteEnv, validContextWindows };
