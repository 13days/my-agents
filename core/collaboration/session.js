'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { visiblePromptText, turnOutcome } = require('../../conversation-state');

function reject() {
  throw Object.assign(new Error('请在原执行面板选择未切机的托管会话，不能分享草稿或原生终端'), { status:409, delivery:'not_sent' });
}

// Project only managed text events. Never serialize engine history, tool blocks,
// assistant reasoning, attachments, workspace metadata or raw event objects.
function recentText(jobs) {
  const messages = [];
  for (const job of jobs) {
    const replies = new Map();
    for (const { event, data } of job.events) {
      if (event === 'input' && typeof data.prompt === 'string') {
        const text = visiblePromptText(data.prompt);
        if (text) messages.push({ role:'user', text });
      } else if (event === 'text' || event === 'done') {
        const text = event === 'done' ? turnOutcome(data).finalText : data.text;
        if (typeof text !== 'string' || !text) continue;
        let reply = replies.get(data.messageId);
        if (!reply) {
          reply = { role:'assistant', text:'' };
          replies.set(data.messageId, reply);
          messages.push(reply);
        }
        reply.text = event === 'done' ? text : reply.text + text;
        if (event === 'done') replies.delete(data.messageId);
      }
    }
  }
  const rows = [];
  let budget = 48 * 1024;
  for (const { role, text } of messages.slice(-24).reverse()) {
    const row = { role, text:text.length > 6000 ? text.slice(0,6000) + '…' : text };
    budget -= Buffer.byteLength(JSON.stringify(row)) + 1;
    if (budget < 0) break;
    rows.unshift(row);
  }
  return rows;
}

function createSessionBridge({ manager, runs, self, available, withInput }) {
  function matches(meta, target) {
    return meta && meta.sessionId === target.sessionId && meta.machineId === self() && meta.machineId === target.machineId &&
      meta.node === 'local' && !meta.nativeAttached && meta.engine === target.engine && meta.conversationId === target.conversationId &&
      meta.cwd === target.cwd && meta.workspaceId === target.workspaceId;
  }
  function checked(target) {
    const { sessionId } = target;
    const run = manager.get(sessionId), meta = run?.job?.meta;
    const row = meta && runs.byId(meta.jobId);
    if (!matches(meta, target) || run.id !== sessionId || run.node !== 'local' || run.engine !== target.engine || run.session?.nativeAttached ||
        row?.sessionId !== sessionId || row.node !== 'local' || row.jobMeta?.jobId !== meta.jobId || !matches(row.jobMeta, target) || !available(target)) reject();
    return run;
  }
  function bind(sessionId) {
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9-]{8,100}$/.test(sessionId)) reject();
    const meta = manager.get(sessionId)?.job?.meta;
    if (!meta?.conversationId || !meta.engine) reject();
    const { machineId, engine, conversationId, cwd, workspaceId } = meta;
    const target = { sessionId, machineId, engine, conversationId, cwd, workspaceId };
    checked(target);
    return target;
  }
  const current = target => checked(target).job.meta.jobId;
  function read(target) {
    const { sessionId } = target;
    const { job } = checked(target);
    const rows = runs.sessionJobs(sessionId).map(id => runs.byId(id)).sort((a,b) => b.createdAt - a.createdAt);
    const jobs = [job];
    // Preserve recent turns across idle reconnects without consulting a remote history provider.
    for (const row of rows) {
      if (row.id === job.meta.jobId) continue;
      if (jobs.length >= 3 || row.node !== 'local' || row.sessionId !== sessionId || !matches(row.jobMeta, target)) break;
      const prior = manager.get(row.id);
      if (prior?.job.meta.jobId !== row.id || !matches(prior.job.meta, target)) break;
      jobs.unshift(prior.job);
    }
    return { messages:recentText(jobs), busy:manager.busy(sessionId) };
  }
  function accepted(target, { jobId, messageId }) {
    const row = runs.uniqueDelivery(messageId);
    return !!row && row.id === row.jobMeta?.jobId && row.sessionId === target.sessionId && row.node === 'local' && matches(row.jobMeta, target) &&
      (row.id === jobId || row.jobMeta.resumedFrom === jobId) && !row.uncertainIds?.includes(messageId) && runs.acceptedByJob(row.id, messageId);
  }
  function submit(target, input, validate) {
    const authorizeLocation = async (location, owner, requested, engine) => {
      validate();
      if (requested !== target.sessionId || engine !== target.engine || location?.node !== 'local' || location.machineId !== self() ||
          location.handoff || location.workspaceId !== target.workspaceId) reject();
      // Native transcripts can use a symlink. The grant pins the original
      // resolved cwd, never re-resolve it through a possibly changed link.
      if (location.cwd !== target.cwd) {
        if (typeof location.cwd !== 'string' || !path.isAbsolute(location.cwd) ||
            await fs.realpath(location.cwd).catch(() => null) !== target.cwd) reject();
        validate();
      }
    };
    const beforeSubmit = ({ sessionId, nativeAttached, cwd }) => {
      validate();
      if (nativeAttached || sessionId !== target.sessionId || cwd !== target.cwd || current(target) !== input.jobId) reject();
    };
    return withInput(async () => {
      const result = await manager.continueInput(target.sessionId, { ...input, mode:'queue', resumeIfClosed:true }, authorizeLocation, beforeSubmit);
      if (result?.messageId !== input.messageId || !accepted(target, input)) throw new Error('未确认执行回执');
    });
  }
  return { bind, current, read, submit, accepted };
}
module.exports = { createSessionBridge };
