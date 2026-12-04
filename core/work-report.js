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

  const items = [], projects = new Set(), engines = new Set(), models = new Set();
  const totals = { tokens: null, costUsd: null, meteredItems: 0, pricedItems: 0, partialItems: 0 };
  for (const row of rows) {
    if (row.last < start) continue;
    if (row.project) projects.add(row.project);
    engines.add(row.engine);
    if ((engine && row.engine !== engine) || (project && row.project !== project)) continue;

    let tokens = null, costUsd = null, missingPrice = false;
    readUsage(row, start, (day, quantity, cost, model) => {
      if (!day && days) return;
      if (day && (day > today || (sinceDay && day < sinceDay))) return;
      if (model && model !== 'unknown') models.add(model);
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
      archived: !!row.archived, tokens, costUsd, pricing });
  }
  const field = sort === 'cost' ? 'costUsd' : sort === 'tokens' ? 'tokens' : 'last';
  items.sort((a, b) => (b[field] ?? -1) - (a[field] ?? -1) || b.last - a.last || a.id.localeCompare(b.id));
  offset = Math.min(offset, Math.max(0, Math.floor((items.length - 1) / limit) * limit));
  return { timeZone: 'UTC', from: start || null, until: end, total: items.length, offset, totals,
    daily: Array.from(trend, ([day, tokens]) => ({ day, tokens })), projects: [...projects].sort(),
    engines: [...engines].sort(), models: [...models].sort(), items: items.slice(offset, offset + limit) };
}
module.exports = { buildWorkReport };
