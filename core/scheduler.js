// Single-leader Cron / Sidecar Scheduler for my-agents:
// - Zero-dependency 5-field cron parser with IANA CRON_TZ timezone support via Intl.DateTimeFormat
// - Default disabled (enabled: false); must be explicitly enabled
// - Minimal pre-authorized accessGrants (workspaceId, engine, machineId, maxDurationMs, rules)
// - Separated storage under <DATA_DIR>/schedules/<id>/{meta.json, runs/, events.jsonl}
// - Single-leader guard via canRun() so cluster followers never double-fire schedules.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');

const RESTART_POLICIES = new Set(['always', 'on-failure', 'never']);
const SCHEDULE_ID_RE = /^[\w-]{4,80}$/;

function parseCronField(field, min, max) {
  const values = new Set();
  for (const part of String(field || '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const [rangePart, stepStr] = trimmed.split('/');
    const step = stepStr !== undefined ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let start = min, end = max;
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
        start = a; end = b;
      } else {
        const n = Number(rangePart);
        if (!Number.isInteger(n) || n < min || n > max) return null;
        start = n; end = stepStr !== undefined ? max : n;
      }
    }
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return values.size ? values : null;
}

function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minute = parseCronField(parts[0], 0, 59);
  const hour = parseCronField(parts[1], 0, 23);
  const dom = parseCronField(parts[2], 1, 31);
  const month = parseCronField(parts[3], 1, 12);
  const dow = parseCronField(parts[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dow) return null;
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  return { minute, hour, dom, month, dow };
}

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; }
  catch { return false; }
}

function datePartsInZone(ts, tz = 'Asia/Shanghai') {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  });
  const map = {};
  for (const part of fmt.formatToParts(new Date(ts))) map[part.type] = part.value;
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    minute: Number(map.minute),
    hour: Number(map.hour) % 24,
    dom: Number(map.day),
    month: Number(map.month),
    dow: dowMap[map.weekday] ?? 0,
    minuteKey: `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}`,
  };
}

function matchesCron(expr, ts, tz = 'Asia/Shanghai') {
  const parsed = parseCron(expr);
  if (!parsed) return false;
  const p = datePartsInZone(ts, tz);
  return parsed.minute.has(p.minute)
    && parsed.hour.has(p.hour)
    && parsed.dom.has(p.dom)
    && parsed.month.has(p.month)
    && parsed.dow.has(p.dow);
}

function createScheduler({ dir, now = Date.now, canRun = () => true, dispatch = null, onNotify = null, tickMs = 30000 }) {
  const root = path.join(dir, 'schedules');
  const schedules = new Map();
  // Object identity fences late completions even if an id is deleted and reused in the same millisecond.
  const activeRuns = new Map();
  let timer = null;

  function scheduleDir(id) { return path.join(root, id); }
  function metaFile(id) { return path.join(scheduleDir(id), 'meta.json'); }
  function eventsFile(id) { return path.join(scheduleDir(id), 'events.jsonl'); }

  function loadAll() {
    activeRuns.clear();
    schedules.clear();
    let names = [];
    try { names = fs.readdirSync(root); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const name of names) {
      if (!SCHEDULE_ID_RE.test(name)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile(name), 'utf8'));
        if (meta && meta.id === name) {
          // Older files have only the completion time; conservatively skip that minute on upgrade.
          if (meta.lastFiredMinute === undefined) meta.lastFiredMinute = Number.isFinite(meta.lastRunAt) ? Math.floor(meta.lastRunAt / 60000) : null;
          schedules.set(name, meta);
        }
      } catch {}
    }
  }
  loadAll();

  function persist(meta) {
    const base = scheduleDir(meta.id);
    fs.mkdirSync(path.join(base, 'runs'), { recursive: true, mode: 0o700 });
    atomicWriteJson(metaFile(meta.id), meta, { mode: 0o600, dirMode: 0o700, fsync: true });
    schedules.set(meta.id, meta);
    return meta;
  }

  function appendEvent(id, entry) {
    const file = eventsFile(id);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify({ ...entry, timestamp: new Date(now()).toISOString() }) + '\n', { mode: 0o600 });
  }

  function readHistory(id, limit = 50) {
    if (!schedules.has(id)) throw Object.assign(new Error('定时任务不存在'), { status: 404 });
    let raw = '';
    try { raw = fs.readFileSync(eventsFile(id), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const rows = raw.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
    return rows.slice(-Math.max(1, Math.min(200, Number(limit) || 50))).reverse();
  }

  function create(input = {}) {
    const name = String(input.name || '').trim();
    const cron = String(input.cron || '').trim();
    const prompt = String(input.prompt || '').trim();
    const tz = String(input.tz || 'Asia/Shanghai').trim();
    const restartPolicy = input.restartPolicy || 'never';
    if (!name || name.length > 80) throw Object.assign(new Error('定时任务名称必填且不超过 80 字符'), { status: 400 });
    if (!parseCron(cron)) throw Object.assign(new Error('无效的 5 字段 cron 表达式'), { status: 400 });
    if (!validTimeZone(tz)) throw Object.assign(new Error(`无效的时区：${tz}`), { status: 400 });
    if (!prompt) throw Object.assign(new Error('定时任务 prompt 不能为空'), { status: 400 });
    if (!RESTART_POLICIES.has(restartPolicy)) throw Object.assign(new Error('restartPolicy 必须为 always / on-failure / never'), { status: 400 });

    const id = input.id && SCHEDULE_ID_RE.test(input.id) && !schedules.has(input.id) ? input.id : 'sched-' + crypto.randomUUID().slice(0, 8);
    const meta = {
      id,
      name,
      cron,
      tz,
      prompt,
      // Safety default: disabled until explicitly enabled.
      enabled: input.enabled === true,
      restartPolicy,
      accessGrants: input.accessGrants && typeof input.accessGrants === 'object' ? {
        workspaceId: input.accessGrants.workspaceId || '',
        engine: input.accessGrants.engine || '',
        machineId: input.accessGrants.machineId || '',
        maxDurationMs: Number(input.accessGrants.maxDurationMs) || 600000,
        ...(input.accessGrants.rules ? { rules: input.accessGrants.rules } : {}),
      } : {},
      ...(input.notifyFeishu ? { notifyFeishu: input.notifyFeishu } : {}),
      createdAt: now(),
      updatedAt: now(),
      lastFiredMinute: null,
      lastRunAt: null,
      lastStatus: null,
    };
    persist(meta);
    appendEvent(id, { event: 'created', enabled: meta.enabled });
    return meta;
  }

  function update(id, patch = {}) {
    const cur = schedules.get(id);
    if (!cur) throw Object.assign(new Error('定时任务不存在'), { status: 404 });
    if (patch.cron !== undefined && !parseCron(patch.cron)) throw Object.assign(new Error('无效的 5 字段 cron 表达式'), { status: 400 });
    if (patch.tz !== undefined && !validTimeZone(patch.tz)) throw Object.assign(new Error(`无效的时区：${patch.tz}`), { status: 400 });
    if (patch.restartPolicy !== undefined && !RESTART_POLICIES.has(patch.restartPolicy)) throw Object.assign(new Error('restartPolicy 无效'), { status: 400 });
    const next = {
      ...cur,
      ...(patch.name !== undefined ? { name: String(patch.name).trim() } : {}),
      ...(patch.cron !== undefined ? { cron: String(patch.cron).trim() } : {}),
      ...(patch.tz !== undefined ? { tz: String(patch.tz).trim() } : {}),
      ...(patch.prompt !== undefined ? { prompt: String(patch.prompt).trim() } : {}),
      ...(patch.enabled !== undefined ? { enabled: !!patch.enabled } : {}),
      ...(patch.restartPolicy !== undefined ? { restartPolicy: patch.restartPolicy } : {}),
      ...(patch.accessGrants !== undefined ? { accessGrants: patch.accessGrants } : {}),
      ...(patch.notifyFeishu !== undefined ? { notifyFeishu: patch.notifyFeishu } : {}),
      updatedAt: now(),
    };
    persist(next);
    appendEvent(id, { event: 'updated', enabled: next.enabled });
    return next;
  }

  function remove(id) {
    if (!schedules.has(id)) throw Object.assign(new Error('定时任务不存在'), { status: 404 });
    fs.rmSync(scheduleDir(id), { recursive: true, force: true });
    schedules.delete(id);
    activeRuns.delete(id);
    return { removed: true, id };
  }

  async function trigger(id, { manual = false } = {}) {
    const item = schedules.get(id);
    if (!item) throw Object.assign(new Error('定时任务不存在'), { status: 404 });
    const messageId = `sched-${id}-${now()}`;
    appendEvent(id, { event: 'triggered', manual, messageId });
    const run = {};
    activeRuns.set(id, run);
    function finish(fields, event) {
      const current = schedules.get(id);
      if (!current || activeRuns.get(id) !== run) return false;
      persist({ ...current, ...fields, lastRunAt: now(), updatedAt: now() });
      appendEvent(id, { ...event, messageId });
      return current === item;
    }
    try {
      const outcome = dispatch ? await dispatch(item, { messageId, manual }) : { jobId: null, status: 'dispatched' };
      const status = outcome?.error ? 'failed' : (outcome?.status || 'dispatched');
      const jobId = outcome?.jobId || null;
      const unchanged = finish({ lastStatus: status, lastJobId: jobId, lastError: outcome?.error || null },
        { event: 'completed', status, jobId, ...(outcome?.error ? { error: outcome.error } : {}) });
      if (unchanged && onNotify && item.notifyFeishu) {
        try { await onNotify(item, outcome); } catch {}
      }
      return { triggered: true, id, messageId, outcome };
    } catch (error) {
      finish({ lastStatus: 'failed', lastError: error.message }, { event: 'failed', error: error.message });
      return { triggered: false, id, messageId, error: error.message };
    } finally {
      if (activeRuns.get(id) === run) activeRuns.delete(id);
    }
  }

  async function tick() {
    if (!canRun()) return [];
    const ts = now();
    const minute = Math.floor(ts / 60000);
    const fired = [];
    for (const item of schedules.values()) {
      if (!item.enabled || item.lastFiredMinute === minute || !matchesCron(item.cron, ts, item.tz)) continue;
      // A previous dispatch may have awaited past a lease/minute boundary. Never rewind a newer tick.
      if (!canRun() || Math.floor(now() / 60000) !== minute) break;
      // Reserve durably before dispatch: a crash in between can miss a run, but cannot replay it.
      persist({ ...item, lastFiredMinute: minute });
      if (!canRun()) break;
      fired.push(await trigger(item.id, { manual: false }));
    }
    return fired;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { tick().catch(() => {}); }, tickMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return {
    list: () => [...schedules.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
    get: id => schedules.get(id) || null,
    create,
    update,
    enable: id => update(id, { enabled: true }),
    disable: id => update(id, { enabled: false }),
    remove,
    trigger,
    history: readHistory,
    tick,
    start,
    stop,
    reload: loadAll,
  };
}

module.exports = {
  parseCron,
  matchesCron,
  datePartsInZone,
  validTimeZone,
  createScheduler,
};
