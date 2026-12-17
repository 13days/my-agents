const isEffort = value => ['low', 'medium', 'high', 'xhigh'].includes(value);

function sessionEffort(engine, value = '') {
  if (value === '') return '';
  if (!['claude', 'codex'].includes(engine) || !isEffort(value)) {
    throw Object.assign(new Error('推理强度仅支持 Codex 和 Claude Code 的 low、medium、high、xhigh'), { status: 400 });
  }
  return value;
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

module.exports = { isEffort, sessionEffort, applyEffort };
