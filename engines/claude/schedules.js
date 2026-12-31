'use strict';

const { createHash } = require('node:crypto');

// The CLI owns the clock, jitter, delivery and cancellation. This is only
// the set of wakeups keeping this particular child alive.
const validId = id => typeof id === 'string' && /^[\w-]{1,120}$/.test(id);
const time = value => Number.isFinite(value) && value > 0 && value <= 8640000000000000 ? Math.trunc(value) : undefined;
const schedule = value => typeof value === 'string' && value.length <= 120 &&
  /^[\d*,/-]+(?: +[\d*,/-]+){4}$/.test(value) ? value : undefined;
const fingerprint = text => typeof text === 'string' && text ? createHash('sha256').update(text).digest('hex') : undefined;

// Whitelist fields again on peer input. The SDK Stop payload can contain the
// prompt, other tasks, paths and the complete last assistant message.
function publicSchedules(rows, ids) {
  if (!Array.isArray(rows)) return [];
  const allowed = new Set(ids);
  const result = [];
  for (const row of rows.slice(-128)) {
    if (typeof row?.id !== 'string' || !/^cron-[\w-]{1,120}$/.test(row.id) ||
        typeof row.recurring !== 'boolean' || !allowed.delete(row.id)) continue;
    const nextFireAt = time(row.nextFireAt), cron = schedule(row.schedule);
    result.push({ id:row.id, recurring:row.recurring, ...(cron && { schedule:cron }),
      ...(row.firing === true ? { firing:true } : nextFireAt && { nextFireAt }) });
  }
  return result;
}

function createSessionSchedules(onEmpty) {
  let jobs = new Map(), timer, firing, closed = false;
  // One-shot tasks leave the CLI list before their answer has arrived.
  function active() {
    return firing && !jobs.has(firing.id) ? [...jobs.values(),firing] : jobs.values();
  }
  function armExpiry() {
    clearTimeout(timer);
    let deadline = Infinity;
    for (const job of jobs.values()) if (job.expiresAt) deadline = Math.min(deadline, job.expiresAt);
    if (deadline === Infinity) return;
    // Native lifetimes can exceed the maximum setTimeout delay (30 days).
    timer = setTimeout(() => {
      const now = Date.now();
      for (const [id,job] of jobs) if (job.expiresAt <= now) jobs.delete(id);
      if (!jobs.size) onEmpty();
      else armExpiry();
    }, Math.max(1, Math.min(0x7fffffff,deadline-Date.now())));
    timer.unref?.();
  }

  function parse(row, input = {}) {
    if (!validId(row?.id) || typeof row.recurring !== 'boolean') return;
    const old = jobs.get(row.id);
    const next = time(row.next_fire_at ?? row.nextFireAt);
    const maxAge = time(row.maxAgeMs);
    const expiresAt = old?.expiresAt ?? (maxAge ? Date.now()+maxAge : undefined);
    return {
      id:row.id, recurring:row.recurring, schedule:schedule(row.schedule ?? row.cron ?? input?.cron) ?? old?.schedule,
      nextFireAt:next, expiresAt:expiresAt && Math.max(expiresAt,next || 0),
      // Stop can truncate prompts. Prefer the digest of the original tool input.
      fingerprint:old?.fingerprint ?? fingerprint(input?.prompt ?? row.prompt),
    };
  }
  function replace(list) {
    if (closed || !Array.isArray(list)) return;
    const fresh = new Map();
    for (const raw of list) {
      const item = parse(raw);
      if (!item || fresh.has(item.id)) return;
      fresh.set(item.id,item);
    }
    jobs = fresh;
    armExpiry();
  }
  return {
    get size() { return jobs.size + (firing && !jobs.has(firing.id) ? 1 : 0); },
    get ids() { return Array.from(active(), job => 'cron-'+job.id); },
    get rows() {
      return Array.from(active(), ({id,recurring,schedule,nextFireAt}) => ({
        id:'cron-'+id, recurring, ...(schedule && {schedule}),
        ...(firing?.id === id ? {firing:true} : nextFireAt && {nextFireAt}),
      }));
    },
    replace,
    receipt(tool, receipt) {
      if (closed || !receipt || !tool) return;
      if (tool.name === 'CronList') return replace(receipt.jobs);
      if (tool.name === 'CronCreate') {
        const value = parse(receipt,tool.cronInput);
        if (!value) return;
        jobs.set(value.id,value);
      } else if (tool.name === 'CronDelete') {
        if (!validId(receipt.id) || !jobs.delete(receipt.id)) return;
      } else return;
      armExpiry();
    },
    fired(prompt) {
      const hash = fingerprint(prompt);
      if (!hash) return false;
      const matches = [...jobs.values()].filter(job => job.fingerprint === hash);
      // A repeated prompt can confirm an automatic turn but not which ID
      // fired. Let the next authoritative snapshot settle those handles.
      if (matches.length !== 1) return matches.length > 0;
      firing = matches[0];
      if (!firing.recurring) jobs.delete(firing.id);
      else firing.nextFireAt = undefined;
      armExpiry();
      return true;
    },
    finish() { firing = undefined; },
    close() {
      closed = true;
      firing = undefined;
      clearTimeout(timer);
      jobs.clear();
    },
  };
}

module.exports = { createSessionSchedules, publicSchedules };
