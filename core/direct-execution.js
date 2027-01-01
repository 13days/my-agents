const { eventFrame, parseCursor } = require('./chat-job');
const { makeInitEvent } = require('./standard-events');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

const fail = (status, message) => Object.assign(Error(message), { status, delivery:'not_sent' });
const reads = new Set(['locate','describe','page','history','modelState','lookupJob','observe','receipt','recoverTurn']);

// The route cache contains hints, never session objects or write authority.
// Only an authenticated, current, non-witness peer can serve execution.*.
function createDirectExecution({ self, members, node, peer, manager, store, locate, ownerOf, resolve, plan, defaultEngine }) {
  const sessions = new Map(), jobs = new Map(), generations = new Map();
  const workers = () => members().filter(m => !m.witness && m.id !== self());
  const member = id => workers().some(m => m.id === id);
  const capable = id => member(id) && node(id)?.info?.directExecution && node(id).peer === peer(id) && !!peer(id);
  function remember(map, id, target) {
    if (!id) return;
    map.delete(id); map.set(id,target);
    if (map.size > 2048) map.delete(map.keys().next().value);
  }
  function bind(id, connection, handlers) {
    for (const [method, handler] of Object.entries(handlers)) connection.handle('execution.' + method, input => {
      if (connection !== peer(id) || !member(id) || connection.closed || input?.target !== self()) throw fail(403,'执行连接或目标无效');
      return handler(input);
    });
  }
  async function call(target, method, input) {
    if (!capable(target)) throw fail(503,'执行机未直连或尚未升级，请核对节点状态');
    let reply;
    try {
      reply = await peer(target).call('execution.'+method, { ...input, target }, {
        timeout: method === 'locate' || method === 'lookupJob' ? 2500 : method === 'start' ? 180000 : 30000,
      });
    } catch (error) {
      if (!reads.has(method) && !error.delivery && (!error.status || error.status >= 500)) error.delivery = 'unknown';
      error.status ||= 503;
      throw error;
    }
    const meta = method === 'jobs' ? reply?.data : reply?.meta;
    if (meta?.jobId) {
      remember(jobs,meta.jobId,target);
      // Replaying an older generation must not change the route of future writes.
      if (method !== 'describe' || !input.jobId) remember(sessions,meta.sessionId,target);
      if (method === 'start') remember(generations,meta.sessionId,meta.jobId);
    }
    return reply;
  }
  async function discover(method, input) {
    const found = await Promise.all(workers().filter(m => capable(m.id)).map(async m =>
      await call(m.id,method,input) ? m.id : null));
    const ids = found.filter(Boolean);
    if (ids.length > 1) throw fail(409,'多个执行机报告同一任务，未发送请求');
    return ids[0];
  }
  async function findJob(jobId) {
    if (store.byId(jobId)) return null;
    const target = jobs.get(jobId) || await discover('lookupJob',{jobId});
    if (target) remember(jobs,jobId,target);
    return target;
  }
  async function targetOf(sessionId, jobId, probe = true) {
    if (!sessionId || !workers().length || manager.current(sessionId)?.job.closed === false) return null;
    const known = (jobId && jobs.get(jobId)) || sessions.get(sessionId) || locate(sessionId);
    if (known) return known;
    if (!probe) return null;
    const target = await discover('locate',{sessionId});
    if (target) remember(sessions,sessionId,target);
    return target;
  }
  // These are read-only routing probes, never evidence about a subsequent write RPC.
  function preflightFailure(error) {
    error.delivery ??= 'not_sent';
    throw error;
  }
  async function control(sessionId, jobId, probe) {
    const target = await targetOf(sessionId,jobId,probe).catch(preflightFailure);
    if (!target || !member(target)) return null;
    if (!peer(target) || !node(target)) throw fail(503,'原执行机未连接，未改道或重发');
    return capable(target) ? target : null;
  }
  async function route(input) {
    if (!workers().length) return null;
    const id = input.sessionId;
    const existing = id && manager.current(id);
    if (existing && !existing.job.closed && !input.switchMachine) return null;
    const known = id && await targetOf(id, input.jobId, !input.machineId && !input.node);
    const owner = id ? await ownerOf(id, known ? { machineId:known } : undefined) : null;
    const location = await resolve(input, owner);
    const target = location.machineId;
    if (!member(target)) return null;
    if (!node(target) || !peer(target)) throw fail(503,'执行机未连接');
    if (!capable(target)) return null; // Older, directly connected session.* executor.
    const engineId = (input.switchMachine && input.engine) || owner?.engine || input.engine || defaultEngine();
    // A new IM topic already has an ID. Omit the hint for peers that only
    // default a missing argument, and let the executor check its own records.
    const execution = { target, location, engineId, plan:plan(engineId,input) };
    if (owner) execution.owner = { id, engine:owner.engine, machineId:owner.machineId, project:owner.project, workspaceId:owner.workspaceId };
    return execution;
  }
  async function start(input, channel, grantId = '') {
    const execution = await route(input).catch(preflightFailure);
    if (!execution) return null;
    const {target} = execution;
    // A draft may be stopped while the worker is still preparing the workspace.
    remember(sessions,input.draftId,target);
    const reply = await call(target,'start',{execution,channel,input,grantId});
    return { ...reply, target };
  }
  return { bind, call, capable, control, route, start, findJob, cached: id => sessions.get(id), generation: id => generations.get(id) };
}

// A slow HTTP client stops pulling, not the producer. No subscription on the
// executor outlives a single bounded long poll, even if the ingress disappears.
async function subscribeExecution(call, target, {meta, after, grantId, op}, req, res, url) {
  if (res.destroyed) return;
  const format = url.searchParams.get('format') === 'standard' ? 'standard' : 'raw';
  const {jobId,sessionId} = meta;
  let cursor = after ?? parseCursor(req.headers['last-event-id'] || url.searchParams.get('after'), jobId) ?? 0;
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  const write = async text => {
    if (!text || res.destroyed) return;
    if (!res.write(text)) await once(res,'drain',{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])});
  };
  res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
  try {
    await write(format === 'standard' ? eventFrame(meta,'raw','init',makeInitEvent(meta)) : eventFrame(meta,'raw','meta',meta));
    let end, replayed = false, failures = 0;
    while (!res.destroyed && !res.writableEnded) {
      let page;
      try {
        page = await call(target,'page',{sessionId,jobId,after:cursor,wait:replayed,grantId,op});
        failures = 0;
      } catch (error) {
        if (![502,503,504].includes(error.status) || ++failures > 4) throw error;
        await delay(250 * 2 ** (failures - 1), undefined, {signal:abort.signal});
        continue;
      }
      end ??= page.sequence;
      for (const row of page.rows) {
        if (res.destroyed) return;
        if (row.seq !== cursor + 1) throw Error('执行事件不连续');
        cursor = row.seq;
        await write(eventFrame(meta,format,row.event,row.data,cursor));
      }
      if (!replayed && cursor >= end) {
        replayed = true;
        if (format === 'raw') await write(eventFrame(meta,'raw','replay_end',{}));
      } else if (!page.rows.length) await write(': keep-alive\n\n');
      if (page.closed && cursor >= page.sequence) {
        // Match local replay: EOF alone looks like a disconnect to the browser.
        // This closes the subscription, not the turn; don't invent a journal ID.
        if (format === 'raw' && page.rows.at(-1)?.event !== 'end') await write(eventFrame(meta,format,'end',{}));
        return res.end();
      }
    }
  } catch { res.destroy(); } // Only reconnect the read cursor. Never retry input.
}

function watchExecution(call,target,sessionId,listener,jobId) {
  let cancelled = false;
  async function follow() {
    jobId ||= (await call(target,'describe',{sessionId})).meta.jobId;
    let after = 0, failures = 0;
    while (!cancelled) {
      let page;
      try { page = await call(target,'page',{sessionId,jobId,after,wait:true}); }
      catch (error) { if (++failures >= 30 || error.status === 409) throw error; await delay(1000); continue; }
      failures = 0;
      for (const row of page.rows) {
        if (cancelled) return;
        after = row.seq; listener(row.event,row.data);
      }
      if (page.closed && after >= page.sequence) return;
    }
  }
  follow().catch(error => { if (!cancelled) listener('warning',{kind:'execution_disconnected',warning:error.message}); });
  return () => { cancelled = true; };
}
module.exports = { createDirectExecution, subscribeExecution, watchExecution };
