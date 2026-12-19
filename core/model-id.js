// Validate syntax only. The execution machine and its proxy resolve availability.
const isClaudeModel = model => /^(claude|opus|sonnet|haiku|default)\b/i.test(model);
function validModelId(engine, model) {
  if (typeof model !== 'string') return false;
  if (engine === 'codex' || engine === 'antigravity') {
    return /^[\w./:-]{1,100}$/.test(model) && (engine !== 'codex' || !isClaudeModel(model));
  }
  return /^[\w./:\[\]-]{1,100}$/.test(model);
}
module.exports = { validModelId, isClaudeModel };
