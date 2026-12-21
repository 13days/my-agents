'use strict';
// Standalone WSS upstream. No panel imports, application keys, HTTP forwarding or offline queue.
const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const PATH = '/v1/collaboration';
const LIMIT = 352 * 1024;
const identifier = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const validToken = value => typeof value === 'string' && /^[\w-]{32,128}$/.test(value);
function envelope(box) {
  const encoded = (s, n) => typeof s === 'string' && s.length === n && /^[\w-]+$/.test(s);
  return box?.v === 1 && identifier(box.id) && Number.isSafeInteger(box.at) && encoded(box.iv,16) && encoded(box.tag,22) &&
    typeof box.body === 'string' && box.body.length > 0 && box.body.length <= 349526 && /^[\w-]+$/.test(box.body) && Object.keys(box).length === 6;
}
function bucket(rate) {
  let remaining = rate, start = performance.now();
  return () => {
    const now = performance.now();
    remaining = Math.min(rate, remaining + (now - start) * rate / 1000);
    start = now;
    if (remaining < 1) return false;
    remaining--;
    return true;
  };
}
function send(ws, frame) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > 2 * LIMIT) { ws.terminate(); return false; }
  ws.send(JSON.stringify(frame));
  return true;
}

function attachRelay(server, { token, maxConnections = 256, rate = 100 }) {
  if (!validToken(token)) throw new Error('Set a dedicated RELAY_TOKEN (32–128 URL-safe characters)');
  if (![maxConnections, rate].every(n => Number.isInteger(n) && n > 0 && n <= 10000)) throw new Error('Invalid relay limits');
  const wss = new WebSocketServer({ noServer:true, maxPayload:LIMIT, perMessageDeflate:false });
  const routes = new Map(), allowConnection = bucket(rate);
  const authorized = value => validToken(value) && value.length === token.length && timingSafeEqual(Buffer.from(value), Buffer.from(token));
  function upgrade(req, socket, head) {
    if (req.method !== 'GET' || req.url !== PATH || req.headers.origin !== undefined || req.headers['sec-websocket-protocol'] ||
        wss.clients.size >= maxConnections || !allowConnection()) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  }
  server.on('upgrade', upgrade);
  wss.on('connection', ws => {
    let host, finished = false;
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    const timer = setTimeout(() => ws.terminate(), 5000);
    ws.once('close', () => {
      clearTimeout(timer);
      if (!host) return;
      routes.delete(host.route);
      for (const reply of host.pending.values()) reply({ op:'offline' });
    });
    function end(frame) {
      finished = true;
      if (send(ws, frame)) ws.close();
    }
    ws.on('message', (raw, binary) => {
      if (binary || finished) return ws.terminate();
      let msg;
      try { msg = JSON.parse(raw); } catch { return ws.terminate(); }
      if (host) {
        // A reply can only go back to a still-pending caller on this exact host socket.
        if (msg?.op !== 'reply' || !identifier(msg.ref) || !host.allowReply()) return ws.terminate();
        const reply = host.pending.get(msg.ref);
        if (!reply) return;
        if (envelope(msg.box)) reply({ op:'result', box:msg.box });
        else reply({ op:msg.status === 410 ? 'gone' : 'failed' });
        return;
      }
      if (msg?.op === 'probe' || msg?.op === 'host') {
        if (!authorized(msg.token)) return end({ op:'denied' });
        if (msg.op === 'probe') return end({ op:'ready' });
        if (!identifier(msg.route) || routes.has(msg.route)) return end({ op:'unavailable' });
        clearTimeout(timer);
        host = { ws, route:msg.route, pending:new Map(), allow:bucket(32), allowReply:bucket(64) };
        routes.set(msg.route, host);
        send(ws, { op:'ready' });
        return;
      }
      if (msg?.op !== 'call' || !identifier(msg.route) || !envelope(msg.box)) return ws.terminate();
      const target = routes.get(msg.route);
      if (!target) return end({ op:'offline' });
      if (target.pending.size >= 32 || !target.allow()) return end({ op:'busy' });
      // One short-lived connection per guest call. There is never a second delivery attempt.
      finished = true;
      clearTimeout(timer);
      const ref = randomBytes(16).toString('hex');
      const timeout = setTimeout(() => reply({ op:'failed' }), 13000);
      function cleanup() { clearTimeout(timeout); target.pending.delete(ref); }
      function reply(frame) { cleanup(); end(frame); }
      target.pending.set(ref, reply);
      ws.once('close', cleanup);
      if (!send(target.ws, { op:'request', ref, box:msg.box })) reply({ op:'offline' });
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 20000);
  heartbeat.unref();
  const close = wss.close.bind(wss);
  wss.close = callback => {
    server.removeListener('upgrade', upgrade);
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    close(callback);
  };
  return wss;
}

if (require.main === module) {
  const { RELAY_TOKEN, RELAY_MAX_CONNECTIONS = '256', RELAY_RATE = '100', RELAY_BIND = '127.0.0.1', PORT = '8080' } = process.env;
  const server = http.createServer({ headersTimeout:5000, requestTimeout:10000 }, (_, res) => res.writeHead(404).end());
  const relay = attachRelay(server, { token:RELAY_TOKEN, maxConnections:Number(RELAY_MAX_CONNECTIONS), rate:Number(RELAY_RATE) });
  server.maxConnections = 2 * Number(RELAY_MAX_CONNECTIONS);
  server.listen(Number(PORT), RELAY_BIND);
  const stop = () => { relay.close(); server.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
module.exports = { attachRelay };
