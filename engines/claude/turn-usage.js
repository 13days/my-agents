const { costOf } = require('./stats');

const valid = n => Number.isSafeInteger(n) && n >= 0;

// Claude repeats one response's cumulative counters across thinking, tools,
// text and stream deltas. Keep numbers and billing metadata only.
function createClaudeTurnUsage() {
  const responses = new Map();
  function add(message, at, requestId) {
    const { id, model, usage } = message;
    if (model === '<synthetic>' || (!model && !usage)) return;
    const key = id || requestId || Symbol();
    const row = responses.get(key) || { ms: at, cr: 0, cc: 0, c1: 0 };
    if (typeof model === 'string' && model) row.model = model;
    responses.set(key, row);
    if (!usage) return;
    if (usage.speed) row.speed = usage.speed;
    const counters = { in: usage.input_tokens, out: usage.output_tokens,
      cr: usage.cache_read_input_tokens, cc: usage.cache_creation_input_tokens,
      c1: usage.cache_creation?.ephemeral_1h_input_tokens };
    for (const [name, n] of Object.entries(counters)) {
      if (n == null) continue;
      if (!valid(n)) row.invalid = true;
      else row[name] = Math.max(row[name] ?? 0, n);
    }
  }
  function snapshot() {
    let model, input = 0, cached = 0, cacheWrite = 0, output = 0, cost = 0;
    let complete = true, priced = true;
    for (const row of responses.values()) {
      if (row.model) model = model && model !== row.model ? 'multiple' : row.model;
      if (row.invalid || !valid(row.in) || !valid(row.out)) {
        complete = false;
        continue;
      }
      input += row.in + row.cr + row.cc;
      cached += row.cr;
      cacheWrite += row.cc;
      output += row.out;
      // Never present a partial sum as the cost of the whole reply.
      const amount = costOf(row.model, row);
      if (amount == null) priced = false;
      else cost += amount;
    }
    const metered = complete && valid(input + output) && input + output > 0;
    if (!metered && !model) return;
    return { ...(model && { model, reported: true }), ...(metered && { input, cached, cacheWrite, output }),
      ...(metered && priced && { estimateUsd: cost }) };
  }
  return { add, snapshot, reset: () => responses.clear() };
}

module.exports = { createClaudeTurnUsage };
