const isEffort = value => ['low', 'medium', 'high', 'xhigh'].includes(value);

function sessionEffort(engine, value = '') {
  if (value === '') return '';
  if (!['claude', 'codex'].includes(engine) || !isEffort(value)) {
    throw Object.assign(new Error('推理强度仅支持 Codex 和 Claude Code 的 low、medium、high、xhigh'), { status: 400 });
  }
  return value;
}

module.exports = { isEffort, sessionEffort };
