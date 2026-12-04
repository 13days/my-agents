// Cross-engine Policy Hooks framework for my-agents.
// Events: SessionStart, PreToolUse, PostToolUse, PreInvocation, PostInvocation, Stop
// PreToolUse decisions: allow, auto_approve, deny, ask, force_ask, deny_unless_prior_grant
// Supports tool input overwrite, injectSteps, Stop continuation with continuationActive + loop cap (10),
// and workspace trust boundary enforcement for project-level `.agents/hooks.json`.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { evaluatePolicy, toolToPolicyRequest } = require('./permission-policy');
const { isWithinWorkspace } = require('./resource-validator');

const HOOK_EVENTS = new Set(['SessionStart', 'PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop']);
const TOOL_DECISIONS = new Set(['allow', 'auto_approve', 'deny', 'ask', 'force_ask', 'deny_unless_prior_grant']);
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_CONTINUATIONS = 10;

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

function loadHookDefinitions({ dataDir, cwd = '' }) {
  const defs = [];
  if (dataDir) {
    const globalConf = readJsonSafe(path.join(dataDir, 'policy-hooks.json'));
    if (globalConf?.hooks && Array.isArray(globalConf.hooks)) {
      for (const h of globalConf.hooks) defs.push({ ...h, source: 'global', baseDir: dataDir });
    }
  }
  if (cwd) {
    const projectFile = path.join(cwd, '.agents', 'hooks.json');
    if (isWithinWorkspace(cwd, projectFile)) {
      const projConf = readJsonSafe(projectFile);
      if (projConf?.hooks && Array.isArray(projConf.hooks)) {
        for (const h of projConf.hooks) {
          // Enforce workspace trust boundary for project hook scripts.
          if (h.script) {
            const scriptPath = path.isAbsolute(h.script) ? h.script : path.resolve(cwd, h.script);
            if (!isWithinWorkspace(cwd, scriptPath)) continue;
            defs.push({ ...h, script: scriptPath, source: 'project', baseDir: cwd });
          } else if (typeof h.handler === 'function') {
            defs.push({ ...h, source: 'project', baseDir: cwd });
          }
        }
      }
    }
  }
  return defs;
}

function runScriptHook(hook, payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise(resolve => {
    const cmd = hook.command || process.execPath;
    const args = hook.script ? [hook.script, ...(hook.args || [])] : (hook.args || []);
    let stdout = '', finished = false;
    const child = spawn(cmd, args, { cwd: hook.baseDir || process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try { child.kill('SIGKILL'); } catch {}
      resolve({ timedOut: true });
    }, hook.timeoutMs || timeoutMs);
    timer.unref?.();
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.on('error', err => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      resolve({ error: err.message });
    });
    child.on('close', () => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      try { resolve(stdout.trim() ? JSON.parse(stdout.trim()) : {}); }
      catch { resolve({}); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

function createPolicyHooks({ dataDir, rules = null, inlineHooks = [], maxContinuations = DEFAULT_MAX_CONTINUATIONS } = {}) {
  const continuationCounts = new Map(); // sessionId -> count

  async function runEvent(event, context = {}) {
    if (!HOOK_EVENTS.has(event)) throw new Error(`未知 Policy Hook 事件：${event}`);
    const sessionId = context.sessionId || 'default';
    const currentCount = continuationCounts.get(sessionId) || 0;
    const payload = {
      event,
      ...context,
      continuationActive: currentCount > 0,
      continuationCount: currentCount,
      maxContinuations,
      timestamp: new Date().toISOString(),
    };

    const hooks = [
      ...inlineHooks.filter(h => h.event === event || h.event === '*'),
      ...loadHookDefinitions({ dataDir, cwd: context.cwd }).filter(h => h.event === event || h.event === '*'),
    ];

    let decision = null;
    let overwrite = null;
    const injectSteps = [];
    let forceContinue = false;
    let persistable = true;

    // Static action(target) policy rules evaluated before PreToolUse hooks.
    if (event === 'PreToolUse' && (rules || context.rules)) {
      const activeRules = context.rules || rules;
      const req = toolToPolicyRequest(context.tool, context.input);
      const staticRes = evaluatePolicy(activeRules, { ...req, defaultDecision: 'default' });
      if (staticRes.decision !== 'default') {
        decision = staticRes.decision;
        persistable = staticRes.persistable;
      }
    }

    for (const hook of hooks) {
      if (hook.tool && context.tool && hook.tool !== '*' && hook.tool !== context.tool) continue;
      let res;
      if (typeof hook.handler === 'function') res = await hook.handler(payload);
      else if (hook.script || hook.command) res = await runScriptHook(hook, payload);
      if (!res || typeof res !== 'object') continue;

      if (Array.isArray(res.injectSteps)) injectSteps.push(...res.injectSteps);
      if (res.overwrite && typeof res.overwrite === 'object') overwrite = { ...(overwrite || {}), ...res.overwrite };

      if (event === 'PreToolUse' && TOOL_DECISIONS.has(res.decision)) {
        // Precedence: deny > force_ask > ask > deny_unless_prior_grant > auto_approve > allow
        const rank = { deny: 6, force_ask: 5, ask: 4, deny_unless_prior_grant: 3, auto_approve: 2, allow: 1 };
        if (!decision || (rank[res.decision] || 0) >= (rank[decision] || 0)) {
          decision = res.decision;
          if (res.decision === 'force_ask' || res.decision === 'ask') persistable = false;
        }
      }
      if (event === 'Stop' && res.decision === 'continue') {
        if (currentCount < maxContinuations) {
          forceContinue = true;
          continuationCounts.set(sessionId, currentCount + 1);
        }
      }
    }

    if (event === 'Stop' && !forceContinue) {
      continuationCounts.delete(sessionId);
    }

    if (event === 'PreToolUse' && decision === 'deny_unless_prior_grant') {
      decision = context.hasPriorGrant ? 'allow' : 'deny';
    }

    return {
      event,
      decision: event === 'Stop' ? (forceContinue ? 'continue' : 'stop') : (decision || 'default'),
      persistable,
      ...(overwrite ? { overwrite } : {}),
      ...(injectSteps.length ? { injectSteps } : {}),
      continuationActive: (continuationCounts.get(sessionId) || 0) > 0,
      continuationCount: continuationCounts.get(sessionId) || 0,
    };
  }

  return {
    runEvent,
    resetSession: sessionId => continuationCounts.delete(sessionId),
  };
}

module.exports = {
  HOOK_EVENTS,
  TOOL_DECISIONS,
  DEFAULT_MAX_CONTINUATIONS,
  loadHookDefinitions,
  createPolicyHooks,
};
