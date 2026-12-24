// OpenAI API reference rates in USD per million tokens, 2026-12-24.
// https://developers.openai.com/api/docs/pricing (input, cached input, output)
// These are comparisons for the configured model, never subscription charges.
const rates = new Map([
  ['gpt-6.3-astra', [8, .40, 40]],
  ['gpt-6.2-astra', [8, .40, 40]],
  ['gpt-6.2-sol', [2, .10, 10]],
  ['gpt-6.1-terra', [1, .05, 5]],
  ['gpt-6-luna', [.10, .01, .50]],
]);
const keys = ['input_tokens','cached_input_tokens','output_tokens','reasoning_output_tokens'];
function counts(raw) {
  if (!raw || !Number.isSafeInteger(raw.input_tokens) || !Number.isSafeInteger(raw.output_tokens)) return;
  const values = keys.map(k=>raw[k] ?? 0);
  if (values.every(n=>Number.isSafeInteger(n) && n>=0)) return values;
}

// The exec stream may report thread totals. Prefer per-turn records, with
// token_count deltas as a fallback for older writers. Never sum both sources.
function createTurnUsage({resumed=false}={}) {
  let previous, configuredModel, tier, turn, usage, reportedModel, priced, amount;
  function reset(id) {
    turn = id;
    usage = [0,0,0,0];
    reportedModel = '';
    priced = true;
    amount = 0;
  }
  reset();
  function add(total,delta,request,model) {
    if (!delta[0] && !delta[2]) return;
    usage = total;
    const [input,cached,output] = delta;
    const rate = rates.get(model);
    const fast = tier==='priority' || tier==='fast';
    const last = counts(request);
    // Do not select a length band for several requests combined, or guess
    // the price of cache writes with an unknown retention period.
    if (!rate || input<0 || output<0 || cached<0 || cached>input ||
        (last && last.some((n,i)=>n!==delta[i])) || request?.cache_write_input_tokens ||
        (!fast && tier && !['default','standard'].includes(tier))) priced=false;
    if (!priced) return;
    const long = input>272000;
    amount += ((rate[0]*(input-cached)+rate[1]*cached)*(long?2:1)+rate[2]*output*(long?1.5:1))*(fast?2:1);
  }
  function read(kind,p) {
    const settings = kind==='event_msg' && p.type==='thread_settings_applied' ? p.thread_settings : kind==='turn_context' ? p : null;
    if (settings) {
      if (typeof settings.model==='string' && settings.model) configuredModel=settings.model;
      if (Object.hasOwn(settings,'service_tier')) tier=settings.service_tier;
      return;
    }
    if (kind==='token_usage_record') {
      if (turn && p.turn_id && p.turn_id!==turn) return;
      const total = counts(p.turn_token_usage);
      if (!total || typeof p.model!=='string' || !p.model) return;
      if (!reportedModel) reset(turn);
      if (total[0]<usage[0] || total[2]<usage[2]) return;
      const delta = total.map((n,i)=>n-usage[i]);
      if (!delta[0] && !delta[2]) return;
      reportedModel = reportedModel && reportedModel!==p.model ? 'multiple' : p.model;
      add(total,delta,p.usage,p.model);
      return;
    }
    if (kind!=='event_msg') return;
    if (p.type==='task_started') return reset(p.turn_id);
    if (p.type!=='token_count') return;
    const total = counts(p.info?.total_token_usage);
    if (!total) return;
    const before = previous;
    previous = total;
    if (reportedModel) return;
    const resetCounter = before && total.some((n,i)=>n<before[i]);
    const delta = before && !resetCounter ? total.map((n,i)=>n-before[i])
      : counts(p.info.last_token_usage) || (!resumed && !resetCounter ? total : null);
    if (!delta) { priced=false; return; }
    add(usage.map((n,i)=>n+delta[i]),delta,p.info.last_token_usage,configuredModel);
  }
  function snapshot() {
    const [input,cached,output,reasoning] = usage;
    const model = reportedModel || configuredModel;
    const metered = input+output>0;
    if (!metered && !model) return;
    return {model, ...(reportedModel && {reported:true}), ...(metered && {input,cached,output,reasoning}), ...(metered && priced && {
      tier:tier==='priority'||tier==='fast'?'fast':'standard',estimateUsd:amount/1e6,
    })};
  }
  return {read,reset,snapshot};
}
module.exports={createTurnUsage};
