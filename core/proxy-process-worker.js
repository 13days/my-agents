'use strict';
const { Readable } = require('node:stream');
const { requestUpstream } = require('./upstreams');
const { buildInfo } = require('./build-info');

// Private fork endpoint. No listener, account configuration or retry policy.
const active = new Map();
function shutdown() {
  for (const attempt of active.values()) attempt.cancel();
  process.exit(0);
}
function send(message) {
  if (!process.connected) return shutdown();
  try { process.send(message, error => { if (error) shutdown(); }); }
  catch { shutdown(); }
}

function open({ id, options, chunk, last }) {
  let req, response, catalogController, catalogTimer;
  // Bound the amount of unconsumed data per stream independently. A slow
  // caller must not block the other requests multiplexed over this channel.
  let credits = 4;
  function cancel() {
    if (!active.delete(id)) return;
    clearTimeout(catalogTimer);
    catalogController?.abort();
    response?.destroy();
    req?.destroy();
  }
  function fail(error) {
    if (!active.has(id)) return;
    cancel();
    const code = error?.code || 'ECONNRESET';
    // Do not include headers, URLs or arbitrary parser errors in IPC errors.
    send({ type: 'error', id, code, connected: !!req?.connected,
      message: code === 'ETIMEDOUT' ? error.message : 'upstream connection failed: ' + code });
  }
  function upload(data, final) {
    if (final) return req.end(data);
    // Grant one further upload frame only after Node flushed this write.
    req.write(data, error => {
      if (error) return fail(error);
      if (active.has(id)) send({ type: 'more', id });
    });
  }
  function receive(res) {
    if (!active.has(id)) return res.destroy();
    response = res;
    send({ type: 'headers', id, statusCode: res.statusCode, headers: res.headers });
    res.on('data', data => {
      if (!active.has(id)) return;
      if (--credits === 0) res.pause();
      send({ type: 'data', id, chunk: data });
    });
    res.once('end', () => {
      if (res.complete === false) return fail();
      clearTimeout(catalogTimer);
      if (active.delete(id)) send({ type: 'end', id });
      if (req && !req.writableEnded) req.destroy(); // early rejection during upload
    });
    res.once('aborted', fail);
    res.once('error', fail);
    res.once('close', () => { if (!res.readableEnded) fail(); });
  }
  active.set(id, { cancel, upload, read(n) { credits += n; response.resume(); } });
  // Model discovery is a GET, not a model attempt. Keep fetch's decoding,
  // redirect handling and total deadline, using the same bounded return pipe.
  if (options.catalogURL) {
    catalogController = new AbortController();
    catalogTimer = setTimeout(() => catalogController.abort(), 3000);
    fetch(options.catalogURL, { headers: options.headers, signal: catalogController.signal }).then(result => {
      const stream = result.body ? Readable.fromWeb(result.body) : Readable.from([]);
      receive(Object.assign(stream, { statusCode: result.status, headers: {} }));
    }).catch(fail);
    return;
  }
  try {
    const { protocol, hostname, port, path, method, headers, connectTimeout, timeout } = options;
    if (protocol !== 'http:' && protocol !== 'https:') throw new Error('protocol');
    req = requestUpstream(null, { protocol, hostname, port, path, method, headers, connectTimeout, timeout }, receive);
    req.once('error', fail);
    req.once('close', () => { if (!response) fail(); });
    upload(chunk, last);
  } catch (error) { fail(error); }
}

if (require.main === module && process.send) {
  process.once('disconnect', shutdown);
  process.on('message', message => {
    const attempt = active.get(message.id);
    switch (message.type) {
      case 'open': return open(message);
      case 'upload': return attempt?.upload(message.chunk, message.last);
      case 'read': return attempt?.read(message.credits);
      case 'cancel': return attempt?.cancel();
    }
  });
  send({ type: 'ready', protocol: 1, build: buildInfo });
}
