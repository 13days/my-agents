'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteFile } = require('./safe-fs');

// Capture bodies age out quickly. Retain only opaque links from a specific
// session/response pair to the local account. Never infer from a current pin.
const digest = value => crypto.createHash('sha256').update(value).digest('base64url');
const key = (session, response) => digest(JSON.stringify([session.toLowerCase(), response]));
const ambiguous = '-'.repeat(43);
const rowSize = 88; // Two 43-byte digests, separator and newline.

function matches(meta, session, response) {
  return typeof session === 'string' && typeof meta?.sessionId === 'string' && meta.respMsgId === response &&
    meta.sessionId.toLowerCase() === session.toLowerCase() &&
    (!meta.engine || meta.engine === 'claude') && meta.purpose === 'model_request' &&
    !meta.observation?.hop && !meta.routing?.auxiliary && !meta.incomplete &&
    meta.status >= 200 && meta.status < 300 && (!meta.streamOutcome || meta.streamOutcome === 'success');
}

function createReplyProxies(dir, {limit = 32768} = {}) {
  const file = path.join(dir, 'panel-reply-proxies.index');
  const routes = new Map();
  let written = 0;
  try {
    const stat = fs.lstatSync(file);
    written = limit; // Replace an invalid file before attempting another append.
    if (stat.isFile() && stat.size <= rowSize * limit) {
      const rows = fs.readFileSync(file, 'utf8').split('\n');
      rows.pop(); // Ignore a torn append.
      for (const row of rows) if (/^[\w-]{43} [\w-]{43}$/.test(row)) routes.set(row.slice(0,43),row.slice(44));
      written = stat.size % rowSize ? limit : rows.length;
    }
  } catch { /* A missing or damaged optional index must not block the panel. */ }

  function record(meta) {
    const {sessionId, respMsgId, upstreamId} = meta || {};
    if (!sessionId || typeof respMsgId !== 'string' || !respMsgId || typeof upstreamId !== 'string' ||
        !upstreamId || !matches(meta,sessionId,respMsgId)) return;
    const id = key(sessionId,respMsgId), account = digest(upstreamId);
    const previous = routes.get(id);
    if (previous === account || previous === ambiguous) return;
    const value = previous ? ambiguous : account;
    if (previous) routes.delete(id);
    routes.set(id,value);
    try {
      if (written >= limit) {
        while (routes.size > Math.floor(limit * 0.75)) routes.delete(routes.keys().next().value);
        atomicWriteFile(file, Array.from(routes, ([id,value]) => id+' '+value+'\n').join(''));
        written = routes.size;
      } else {
        const {O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW} = fs.constants;
        fs.appendFileSync(file, id+' '+value+'\n',{mode:0o600,flag:O_WRONLY|O_APPEND|O_CREAT|O_NOFOLLOW});
        written++;
      }
    } catch { written = limit; } // No retries or writes to the conversation.
  }

  function lookup(session, response, accounts, capture) {
    if (!response) return '';
    const account = routes.get(key(session,response));
    if (account === ambiguous) return '';
    if (matches(capture,session,response)) {
      if (account && capture.upstreamId && digest(capture.upstreamId) !== account) return '';
      const name = capture.observation?.proxyName || capture.upstreamName;
      if (typeof name === 'string' && name.trim()) return name.trim();
    }
    if (!account) return '';
    return accounts.find(item=>item.id && digest(item.id) === account)?.name || '';
  }

  function clear() {
    fs.rmSync(file,{force:true});
    routes.clear();
    written = 0;
  }
  return { record, lookup, clear };
}

module.exports = { createReplyProxies };
