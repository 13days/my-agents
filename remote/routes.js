const crypto = require('node:crypto');
const net = require('node:net');

function origin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw Error('请提供面板根地址，例如 https://panel.example.com');
  }
  return url.origin;
}

// Member configuration and the authenticated runtime handshake are the two address sources.
function panelRoutes(config, liveOrigin) {
  if (!config?.clusterId) return null;
  const members = [];
  for (const member of config.members) {
    if (member.witness) continue;
    const origins = new Set();
    for (const url of [member.url, liveOrigin(member.id)]) {
      if (!url) continue;
      try { origins.add(origin(url)); } catch { /* Invalid legacy entries are not panel endpoints. */ }
    }
    if (origins.size) members.push({ id: member.id, origins: [...origins] });
  }
  return { clusterId: config.clusterId, selfId: config.nodeId, members };
}

function loopback(base) {
  const host = new URL(base).hostname.replace(/^\[|\]$/g,'');
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || net.isIPv4(host) && host.startsWith('127.');
}

function backups(primary, routes) {
  if (!routes || !Array.isArray(routes.members)) return [];
  const found = new Set([primary]), options = [];
  for (const member of routes.members) {
    for (const raw of member.origins || []) {
      let base;
      try { base = origin(raw); } catch { continue; }
      if (found.has(base) || primary.startsWith('https:') && !base.startsWith('https:') || !loopback(primary) && loopback(base)) continue;
      found.add(base);
      options.push({ base, id: member.id });
    }
  }
  return options;
}

// A per-grant challenge proves that a discovered address belongs to its advertised node
// before a reusable bearer credential is sent there. Only the hash is replicated by panels.
function proof(tokenHash, { clusterId, id, base, nonce }, direction) {
  return crypto.createHmac('sha256', Buffer.from(tokenHash,'hex'))
    .update(JSON.stringify(['my-agents/panel-proof/v1', direction, clusterId, id, base, nonce])).digest('hex');
}

module.exports = { origin, panelRoutes, backups, proof };
