// Composable action(target) permission policy engine inspired by Antigravity CLI:
// - Rules: { allow: [], ask: [], deny: [] } with precedence Deny > Ask > Allow
// - Actions: read_file, write_file, read_url, execute_url, command, mcp, unsandboxed
// - Implicit rules: allow write_file(x) -> allow read_file(x); deny read_file(x) -> deny write_file(x)
// - Compound shell commands split on |, &&, ||, ; and wrappers (sudo, env, timeout, nohup, command) stripped
// - Dynamic/subshell constructs ($(...), backticks, <(...), git -c core.pager=) force fallback to `ask`
// - `force_ask` is strictly one-shot and never persisted into allow rules.

const ACTIONS = new Set(['read_file', 'write_file', 'read_url', 'execute_url', 'command', 'mcp', 'unsandboxed']);
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'command', 'exec', 'time', 'nice']);
const DYNAMIC_SHELL = /\$\(|`|<[(]|>[(]|\beval\b|\bgit\s+[^|;&]*-c\s+\S*(?:pager|sshCommand|fsmonitor|core\.editor)=/i;

function parseRule(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^([a-z_]+)\(([\s\S]*)\)$/);
  if (!match) return null;
  const [, action, target] = match;
  if (!ACTIONS.has(action)) return null;
  return { action, target: target.trim(), raw: trimmed };
}

function tokenizeShell(input) {
  const tokens = [];
  let current = '', quote = '', escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escape) { current += ch; escape = false; continue; }
    if (ch === '\\' && quote !== "'") { escape = true; continue; }
    if (quote) {
      if (ch === quote) quote = '';
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (current) { tokens.push(current); current = ''; } continue; }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

function splitCompoundCommand(cmd) {
  const parts = [];
  let current = '', quote = '', escape = false;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i], next = cmd[i + 1];
    if (escape) { current += ch; escape = false; continue; }
    if (ch === '\\' && quote !== "'") { current += ch; escape = true; continue; }
    if (quote) { if (ch === quote) quote = ''; current += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) parts.push(current.trim());
      current = ''; i++; continue;
    }
    if (ch === '|' || ch === ';' || ch === '\n') {
      if (current.trim()) parts.push(current.trim());
      current = ''; continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function stripWrappers(tokens) {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    // Leading VAR=VAL assignments
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) { idx++; continue; }
    if (tok === 'timeout') {
      idx++;
      while (idx < tokens.length && tokens[idx].startsWith('-')) idx++;
      if (idx < tokens.length && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[idx])) idx++;
      continue;
    }
    if (WRAPPERS.has(tok)) {
      idx++;
      while (idx < tokens.length && tokens[idx].startsWith('-')) idx++;
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

function matchTarget(action, pattern, value) {
  if (!pattern || pattern === '*') return true;
  if (pattern.startsWith('regex:')) {
    const expr = pattern.slice(6).trim();
    try { return new RegExp(`^(?:${expr})$`).test(String(value || '')); }
    catch { return false; }
  }
  if (action === 'command') {
    const patTokens = tokenizeShell(pattern);
    const valTokens = stripWrappers(tokenizeShell(String(value || '')));
    if (!patTokens.length || valTokens.length < patTokens.length) return false;
    return patTokens.every((pt, i) => {
      if (pt === '*') return true;
      if (pt.startsWith('regex:')) {
        try { return new RegExp(`^(?:${pt.slice(6)})$`).test(valTokens[i]); } catch { return false; }
      }
      return valTokens[i] === pt;
    });
  }
  if (action === 'read_file' || action === 'write_file') {
    const norm = s => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    const p = norm(pattern), v = norm(value);
    if (p.endsWith('/*')) {
      const prefix = p.slice(0, -2);
      return v === prefix || v.startsWith(prefix + '/');
    }
    return v === p || v.startsWith(p + '/');
  }
  if (action === 'read_url' || action === 'execute_url') {
    try {
      const host = new URL(value).hostname.toLowerCase();
      const pat = pattern.toLowerCase();
      if (pat.startsWith('*.')) return host === pat.slice(2) || host.endsWith(pat.slice(1));
      return host === pat || String(value).startsWith(pattern);
    } catch {
      return String(value || '').startsWith(pattern);
    }
  }
  return String(value || '') === pattern || (pattern.endsWith('*') && String(value || '').startsWith(pattern.slice(0, -1)));
}

function matchesAction(rule, action) {
  if (rule.action === action) return true;
  return false;
}

function evaluateSingle(rules, action, target) {
  const parsed = {
    deny: (rules?.deny || []).map(parseRule).filter(Boolean),
    ask: (rules?.ask || []).map(parseRule).filter(Boolean),
    allow: (rules?.allow || []).map(parseRule).filter(Boolean),
  };
  // Deny > Ask > Allow; implicit: deny read_file(x) denies write_file(x); allow write_file(x) allows read_file(x).
  for (const r of parsed.deny) {
    if ((matchesAction(r, action) || (action === 'write_file' && r.action === 'read_file')) && matchTarget(r.action, r.target, target)) {
      return { decision: 'deny', matchedRule: r.raw, persistable: false };
    }
  }
  for (const r of parsed.ask) {
    if (matchesAction(r, action) && matchTarget(r.action, r.target, target)) {
      return { decision: 'ask', matchedRule: r.raw, persistable: false };
    }
  }
  for (const r of parsed.allow) {
    if ((matchesAction(r, action) || (action === 'read_file' && r.action === 'write_file')) && matchTarget(r.action, r.target, target)) {
      return { decision: 'allow', matchedRule: r.raw, persistable: true };
    }
  }
  return { decision: 'default', matchedRule: null, persistable: false };
}

function evaluatePolicy(rules, { action, target, defaultDecision = 'ask' }) {
  if (!ACTIONS.has(action)) return { decision: defaultDecision, matchedRule: null, persistable: false };
  if (action === 'command') {
    const raw = String(target || '').trim();
    if (!raw) return { decision: defaultDecision, matchedRule: null, persistable: false };
    // Dynamic shell expansions disable allow matching and always fall back to ask (unless explicitly denied).
    const isDynamic = DYNAMIC_SHELL.test(raw);
    const segments = splitCompoundCommand(raw);
    if (!segments.length) return { decision: defaultDecision, matchedRule: null, persistable: false };
    let allAllowed = true;
    const matched = [];
    for (const seg of segments) {
      const stripped = stripWrappers(tokenizeShell(seg));
      if (!stripped.length || stripped[0].includes('$')) {
        return { decision: 'ask', matchedRule: null, reason: 'dynamic_command', persistable: false };
      }
      const res = evaluateSingle(rules, 'command', seg);
      if (res.decision === 'deny') return res;
      if (res.decision === 'ask') return { ...res, persistable: false };
      if (res.decision !== 'allow') allAllowed = false;
      else if (res.matchedRule) matched.push(res.matchedRule);
    }
    if (isDynamic) return { decision: 'ask', matchedRule: null, reason: 'dynamic_shell_construct', persistable: false };
    if (allAllowed) return { decision: 'allow', matchedRule: matched.join(' && '), persistable: true };
    return { decision: defaultDecision, matchedRule: null, persistable: false };
  }
  const single = evaluateSingle(rules, action, target);
  return single.decision === 'default' ? { decision: defaultDecision, matchedRule: null, persistable: false } : single;
}

// Map a generic tool call (Claude/Codex/AGY) to { action, target } for policy evaluation.
function toolToPolicyRequest(toolName, input = {}) {
  const name = String(toolName || '');
  const lower = name.toLowerCase();
  if (['bash', 'shell', 'exec', 'run_command', 'terminal'].includes(lower)) {
    return { action: 'command', target: String(input.command || input.cmd || '') };
  }
  if (['read', 'read_file', 'view', 'glob', 'grep'].includes(lower)) {
    return { action: 'read_file', target: String(input.file_path || input.path || '') };
  }
  if (['write', 'edit', 'notebookedit', 'write_file', 'multiedit'].includes(lower)) {
    return { action: 'write_file', target: String(input.file_path || input.notebook_path || input.path || '') };
  }
  if (['webfetch', 'web_fetch', 'fetch'].includes(lower)) {
    return { action: 'read_url', target: String(input.url || '') };
  }
  if (lower.startsWith('mcp__') || lower.startsWith('mcp:')) {
    return { action: 'mcp', target: name };
  }
  return { action: 'mcp', target: name };
}

function validatePolicyRules(rules) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return { valid: false, error: 'rules 必须为对象' };
  for (const key of ['allow', 'ask', 'deny']) {
    if (rules[key] === undefined) continue;
    if (!Array.isArray(rules[key])) return { valid: false, error: `rules.${key} 必须为字符串数组` };
    for (const item of rules[key]) {
      if (!parseRule(item)) return { valid: false, error: `无效的权限规则：${item}` };
    }
  }
  return { valid: true };
}

module.exports = {
  ACTIONS,
  parseRule,
  splitCompoundCommand,
  stripWrappers,
  evaluatePolicy,
  toolToPolicyRequest,
  validatePolicyRules,
};
