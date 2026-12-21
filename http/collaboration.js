'use strict';
const { match } = require('../remote/catalog');
const { createCollaboration } = require('../core/collaboration/service');
const { normalizeOrigin } = require('../core/collaboration/transport');
const { connectionHint } = require('../node/connection-hint');

const isWire = (req, url) => req.method === 'POST' && url.pathname === '/api/collaboration/wire' && !url.search;

async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('协作请求过大'), { status:413 });
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* JSON parse errors can quote secret input. */ }
  throw Object.assign(new Error('需要有效的 JSON 对象'), { status:400 });
}

function createCollaborationHandler({ dir, port, bindHost, sessions, sendJSON, config, peer }) {
  const hint = () => connectionHint({ port, bindHost });
  function origin() {
    try { return normalizeOrigin(hint().lanOrigin); } catch { return ''; }
  }
  let service, receiving = 0;
  const start = () => service ||= createCollaboration({ dir, origin, sessions });
  function local(method,input) {
    if (method === 'invite' && input.mode !== 'relay' && hint().loopback &&
        (!input.origin || normalizeOrigin(input.origin) !== `http://127.0.0.1:${port}`)) {
      throw Object.assign(Error('执行面板仅监听本机，请先确认局域网或 VPN 访问设置'),{status:409,delivery:'not_sent'});
    }
    return start()[method](input);
  }
  const cluster = config?.clusterId && config.nodeId && config.token && Array.isArray(config.members) ?
    require('../core/collaboration/cluster').createClusterSharing({config,peer,local}) : null;
  async function handle(req, res, url, grant) {
    res.setHeader('Cache-Control', 'no-store');
    const wire = isWire(req, url);
    const op = match(req.method, url.pathname.slice(5));
    if (grant) return sendJSON(res, 403, { error:'仅限面板所有者管理协作' });
    if (!wire && op?.group !== 'collaboration') return sendJSON(res, 404, { error:'协作操作不存在' });
    if (req.method === 'POST' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return sendJSON(res, 415, { error:'需要 application/json' });
    if (wire && receiving >= 32) return sendJSON(res, 429, { error:'协作请求过多' });
    if (wire) receiving++;
    try {
      const input = req.method === 'GET' ? { id:url.searchParams.get('id') } : await body(req, wire ? 512 * 1024 : 32 * 1024);
      if (wire) return sendJSON(res, 200, await start().receive(input));
      const method = op.name.split('.')[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (!cluster && input.machineId !== undefined && input.machineId !== 'local') {
        return sendJSON(res, 403, { error:'目标不属于当前集群', delivery:'not_sent' });
      }
      return sendJSON(res, 200, await (cluster ? cluster.owner(method,input) : local(method,input)));
    } catch (error) {
      const status = error.status || 500;
      const message = status === 500 ? '协作处理失败，请核对状态' : error.message;
      return sendJSON(res, status, { error:message, ...(error.delivery && { delivery:error.delivery }) });
    } finally { if (wire) receiving--; }
  }
  return Object.assign(handle, { start, bindPeer:cluster?.bind, close:() => service?.close() });
}
module.exports = { createCollaborationHandler, isWire };
