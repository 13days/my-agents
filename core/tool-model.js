// A tool belongs to the model response that requested it. Keep client defaults
// distinguishable when the engine doesn't expose that response's model.
function toolModel(value, modelSource = 'response') {
  if (typeof value !== 'string') return {};
  const model = value.trim();
  return model && model.length <= 256 && !model.startsWith('<') && !/[\u0000-\u001f]/.test(model) ? { model, modelSource } : {};
}

// Codex also emits display-only IDs such as item_0 that restart on every turn.
function codexCallId(id, itemId) {
  const callId = id || (/^(?:call_|fc_|ws_)/.test(itemId) && itemId);
  return callId ? { callId } : {};
}

module.exports = { toolModel, codexCallId };
