// Incident ledger for self-healing: every failure seen anywhere in the cluster is
// normalised into a fingerprint so repeats count against one incident instead of
// flooding the owner. External causes (quota, rate limits, upstream outages, user
// input) are recorded but never sent to the automatic fixer.
const crypto = require('crypto');

const EXTERNAL = [
  /\b(429|rate.?limit|quota|overloaded|insufficient|billing|credit)/i,
  /额度|限流|余额|配额|账号.*(用尽|不可用|过期)|登录已过期|请重新登录|未登录/,
  /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network/i,
  /上游|upstream|502|503|504|Bad Gateway|Service Unavailable/i,
  /已取消|用户停止|stopped by user|aborted by user|任务准备已取消/,
  /JSON 格式无效|请输入|无效的|不能为空|过长|仅限发起人/,
];
const external = text => EXTERNAL.some(re => re.test(text));

// Strip the parts that differ between occurrences of the same defect.
function normalise(text) {
  return String(text || '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\b(om|oc|ou|omt|cli)_[\w-]+/g, '<$1>')
    .replace(/\b[0-9a-f]{12,}\b/gi, '<hex>')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '<ip>')
    .replace(/(\/[\w.@-]+){2,}/g, '<path>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .replace(/[「“"'][^」”"']{1,80}[」”"']/g, '<q>')
    .replace(/\s+/g, ' ').trim().slice(0, 240);
}

function createIncidents({ load = () => null, save = () => {}, now = Date.now, maxIncidents = 300, maxSamples = 6 } = {}) {
  const saved = load() || {};
  const items = new Map(Object.entries(saved.items || {}));
  let timer = null;
  const flush = () => { timer = null; try { save({ items: Object.fromEntries(items) }); } catch {} };
  const persist = () => { if (!timer) { timer = setTimeout(flush, 500); timer.unref?.(); } };
  const prune = () => {
    if (items.size <= maxIncidents) return;
    const order = [...items.values()].sort((a, b) => (['open', 'fixing', 'proposed', 'deploying'].includes(a.status) ? 1 : 0) - (['open', 'fixing', 'proposed', 'deploying'].includes(b.status) ? 1 : 0) || a.lastAt - b.lastAt);
    while (items.size > maxIncidents && order.length) items.delete(order.shift().id);
  };
  function record({ source = 'unknown', message = '', stack = '', sessionId = '', jobId = '', machineId = '', detail = '' } = {}) {
    const text = String(message || '').trim();
    if (!text) return null;
    const fingerprint = source + ':' + normalise(text);
    const id = crypto.createHash('sha1').update(fingerprint).digest('hex').slice(0, 10);
    const at = now();
    const item = items.get(id) || { id, fingerprint, source, message: text.slice(0, 2000), count: 0, firstAt: at, lastAt: at, samples: [], status: 'open', external: external(text) };
    item.count++; item.lastAt = at;
    if (stack && !item.stack) item.stack = String(stack).slice(0, 4000);
    item.samples.push({ at, sessionId, jobId, machineId, detail: String(detail || '').slice(0, 1000), message: text.slice(0, 500) });
    if (item.samples.length > maxSamples) item.samples.splice(0, item.samples.length - maxSamples);
    // A deployed fix that fails again reopens the incident so the next attempt sees the history.
    if (['deployed', 'resolved', 'ignored-once'].includes(item.status) && at - (item.statusAt || 0) > 60000) { item.status = 'open'; item.regressions = (item.regressions || 0) + 1; }
    items.set(id, item); prune(); persist();
    return item;
  }
  function update(id, patch) {
    const item = items.get(id);
    if (!item) return null;
    Object.assign(item, patch, patch.status ? { statusAt: now() } : {});
    persist();
    return item;
  }
  return {
    record, update, flush,
    get: id => items.get(id) || null,
    list: ({ status } = {}) => [...items.values()].filter(item => !status || item.status === status).sort((a, b) => b.lastAt - a.lastAt),
  };
}

module.exports = { createIncidents, normalise, external };
