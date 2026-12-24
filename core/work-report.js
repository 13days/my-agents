const {priceDate,publicRate,estimate}=require('./model-pricing');

// Public bins have already been selected per request by the Codex reader.
// Custom prices are resolved at query time so editing a rate also reprices history.
function addUsage(add,rates,day,model,usage,options={}) {
  const {input,cached,output,write5m=0,write1h=0}=usage;
  const custom=rates.get(model);
  const rate=custom ? {...custom,model,band:'manual'}
    : Object.hasOwn(options,'rate') ? options.rate
    : publicRate(model,{input:input+cached+write5m+write1h,at:options.at,tier:options.tier});
  const quantity=input+cached+output+write5m+write1h;
  const cost=estimate(rate,usage);
  add(day,quantity,cost,model,{rate:cost===null?null:rate,input,cached,output,write5m,write1h});
}

// A work item is one conversation on the selected executor. Dollar estimates
// cover only requests with a known price. Token totals still include unpriced usage.
function buildWorkReport(rows, { days = 7, engine, project, sort, offset = 0, limit = 30 }, readUsage, now = new Date()) {
  if (![0, 7, 30].includes(days)) throw Object.assign(new Error('days 可选 7、30 或 0（全部）'), { status: 400 });
  const dayMs = 86400000;
  const today = now.toISOString().slice(0, 10);
  const end = Date.parse(today) + dayMs;
  const start = days ? end - days * dayMs : 0;
  const sinceDay = start ? new Date(start).toISOString().slice(0, 10) : null;
  const trendStart = end - (days || 30) * dayMs;
  const trend = new Map();
  for (let ms = trendStart; ms < end; ms += dayMs) trend.set(new Date(ms).toISOString().slice(0, 10), 0);

  const breakdown = new Map();
  function recordBin(bins,model,detail,cost) {
    const key=JSON.stringify([model,detail.rate?.band]);
    const bin=bins.get(key) || {model,rate:detail.rate,input:0,cached:0,output:0,write5m:0,write1h:0,costUsd:null};
    for (const k of ['input','cached','output','write5m','write1h']) bin[k]+=detail[k];
    if (cost!=null) bin.costUsd=(bin.costUsd ?? 0)+cost;
    bins.set(key,bin);
  }
  const byCost=bins=>[...bins.values()].sort((a,b)=>(b.costUsd ?? -1)-(a.costUsd ?? -1));
  const items = [], projects = new Set(), engines = new Set(), models = new Set();
  const totals = { tokens: null, costUsd: null, meteredItems: 0, pricedItems: 0, partialItems: 0 };
  for (const row of rows) {
    if (row.last < start) continue;
    if (row.project) projects.add(row.project);
    engines.add(row.engine);
    if ((engine && row.engine !== engine) || (project && row.project !== project)) continue;

    let tokens = null, costUsd = null, missingPrice = false;
    const rowBins=new Map();
    readUsage(row, start, (day, quantity, cost, model, detail) => {
      if (!day && days) return;
      if (day && (day > today || (sinceDay && day < sinceDay))) return;
      if (model && model !== 'unknown') models.add(model);
      if (detail) {
        recordBin(breakdown,model,detail,cost);
        recordBin(rowBins,model,detail,cost);
      }
      tokens = (tokens ?? 0) + quantity;
      if (cost == null) missingPrice = true;
      else costUsd = (costUsd ?? 0) + cost;
      if (trend.has(day)) trend.set(day, trend.get(day) + quantity);
    });
    const pricing = tokens === null ? 'unmetered' : costUsd === null ? 'unpriced' : missingPrice ? 'partial' : 'priced';
    if (tokens !== null) { totals.tokens = (totals.tokens ?? 0) + tokens; totals.meteredItems++; }
    if (costUsd !== null) totals.costUsd = (totals.costUsd ?? 0) + costUsd;
    if (pricing === 'priced') totals.pricedItems++;
    if (pricing === 'partial') totals.partialItems++;
    items.push({ id: row.id, title: row.title, project: row.project, engine: row.engine, last: row.last,
      archived: !!row.archived, tokens, costUsd, pricing, breakdown:byCost(rowBins) });
  }
  const field = sort === 'cost' ? 'costUsd' : sort === 'tokens' ? 'tokens' : 'last';
  items.sort((a, b) => (b[field] ?? -1) - (a[field] ?? -1) || b.last - a.last || a.id.localeCompare(b.id));
  offset = Math.min(offset, Math.max(0, Math.floor((items.length - 1) / limit) * limit));
  return { priceDate, breakdown:byCost(breakdown),
    timeZone: 'UTC', from: start || null, until: end, total: items.length, offset, totals,
    daily: Array.from(trend, ([day, tokens]) => ({ day, tokens })), projects: [...projects].sort(),
    engines: [...engines].sort(), models: [...models].sort(), items: items.slice(offset, offset + limit) };
}
module.exports = { buildWorkReport, addUsage };
