// Model upstreams behind the local capture proxy. Each engine that routes
// through the panel registers one: which request paths it owns, how to relay
// them, and how to read a captured exchange. The proxy server and the capture
// recorder dispatch here instead of testing for a specific engine.
function createUpstreams() {
  const list = [];
  let fallback = null;
  const upstreams = {
    // { id, engine, match(url) → bool, handle(req, res), extract?(rec, { stream }) }
    add(upstream, { isDefault = false } = {}) {
      if (!upstream?.id || typeof upstream.handle !== 'function') throw new Error('上游缺少 id 或 handle');
      if (isDefault) fallback = upstream; else list.push(upstream);
      return upstream;
    },
    for: url => list.find(upstream => upstream.match?.(String(url || ''))) || fallback,
    handle(req, res) {
      const upstream = upstreams.for(req.url);
      if (upstream) return upstream.handle(req, res);
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '没有匹配的上游' }));
    },
    list: () => [...list, ...(fallback ? [fallback] : [])].map(({ id, engine }) => ({ id, engine })),
  };
  return upstreams;
}
// The production transport owns its own sockets/timers. Keep the native path
// for standalone adapters, injected clients and the outbound worker itself.
function requestUpstream(transport, options, onResponse) {
  if (transport?.request) return transport.request(options, onResponse);
  const { connectTimeout = options.timeout || 120000, ...target } = options;
  const tls = target.protocol === 'https:';
  const client = tls ? transport?.https || require('https') : transport?.http || require('http');
  const { upstreamNetwork } = require('../upstream-network');
  const req = client.request({ ...upstreamNetwork, ...target }, response => {
    connected();
    onResponse(response);
  });
  const timer = setTimeout(() => req.destroy(Object.assign(new Error('upstream connect timeout'), { code: 'ETIMEDOUT' })), connectTimeout);
  timer.unref();
  const clear = () => clearTimeout(timer);
  function connected() { req.connected = true; clear(); }
  req.once('socket', socket => {
    if (!socket.connecting && (!tls || socket.encrypted && !socket.secureConnecting)) connected();
    else socket.once(tls ? 'secureConnect' : 'connect', connected);
  });
  req.once('error', clear);
  req.once('close', clear);
  req.setTimeout(target.timeout ?? 120000, () => req.destroy(Object.assign(new Error('upstream timeout'), { code: 'ETIMEDOUT' })));
  return req;
}
module.exports = { createUpstreams, requestUpstream };
