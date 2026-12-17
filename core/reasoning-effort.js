const isEffort = value => ['low', 'medium', 'high', 'xhigh'].includes(value);

function sessionEffort(engine, value = '') {
  if (value === '') return '';
  if (!['claude', 'codex'].includes(engine) || !isEffort(value)) {
    throw Object.assign(new Error('推理强度仅支持 Codex 和 Claude Code 的 low、medium、high、xhigh'), { status: 400 });
  }
  return value;
}

// Only panel launches opt into defaults. CLI payloads can contain their own
// automatic effort, even when the user didn't make a selection in the panel.
function resolveEffort(live, startup, preferred, fallback) {
  const choice = live ?? startup;
  if (isEffort(choice)) return choice;
  if (choice !== 'auto' && choice !== '') return undefined;
  return preferred || fallback || (live === '' && startup !== 'auto' ? '' : undefined);
}

// undefined preserves the CLI request. An explicit reset removes only the effort override.
function applyEffort(payload, field, effort) {
  if (!isEffort(effort) && effort !== '') return false;
  const config = { ...payload[field] };
  if (effort) config.effort = effort;
  else delete config.effort;
  if (Object.keys(config).length) payload[field] = config;
  else delete payload[field];
  return true;
}

module.exports = { isEffort, sessionEffort, resolveEffort, applyEffort };
