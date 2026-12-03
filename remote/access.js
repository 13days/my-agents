const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWriteJson } = require('../core/safe-fs');

const fail = (status, message) => Object.assign(new Error(message), { status });
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const publicGrant = ({ id, name, role, workspaceId, createdAt, pairedAt, expiresAt }) =>
  ({ id, name, role, workspaceId, createdAt, pairedAt, expiresAt });
function createAgentAccess(dir, now = Date.now) {
  const file = path.join(dir, 'panel-external-agents.json');
  let grants = [], revision = '';
  function load() {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) { grants = []; revision = ''; return grants; }
    const nextRev = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    if (nextRev !== revision) {
      grants = JSON.parse(fs.readFileSync(file, 'utf8'));
      revision = nextRev;
    }
    return grants;
  }
  load();
  function save(next) {
    atomicWriteJson(file, next, { fsync: true });
    grants = next;
    revision = '';
  }
  const valid = () => load().filter(row => row.pairedAt || row.expiresAt > now());
  return {
    list: () => valid().map(publicGrant),
    issue({ name, role, workspaceId = '' }) {
      if (typeof name !== 'string' || !name.trim() || name.length > 80 || !['read','project','manage'].includes(role)) throw fail(400,'需要名称及有效授权类型');
      if (role === 'project' && !workspaceId) throw fail(400,'请选择授权项目');
      const rows = valid();
      if (rows.length >= 256) throw fail(409,'请先撤销不再使用的 Agent 授权');
      const code = crypto.randomBytes(24).toString('base64url');
      const row = { id: crypto.randomUUID(), name: name.trim(), role, workspaceId: role === 'project' ? workspaceId : '', createdAt: now(), expiresAt: now() + 600000, codeHash: digest(code) };
      save([...rows, row]);
      return { ...publicGrant(row), code };
    },
    redeem(code) {
      if (typeof code !== 'string' || !/^[\w-]{32}$/.test(code)) throw fail(401,'配对码无效、已使用或已过期');
      const current = load(), hash = digest(code), row = current.filter(r => r.pairedAt || r.expiresAt > now()).find(item => item.codeHash === hash);
      if (!row) throw fail(401,'配对码无效、已使用或已过期');
      const token = 'ma_agent_' + crypto.randomBytes(32).toString('base64url');
      const next = { ...publicGrant(row), pairedAt: now(), expiresAt: undefined, tokenHash: digest(token) };
      save(current.map(item => item.id === row.id ? next : item));
      return { grant: publicGrant(next), token };
    },
    authenticate(token) {
      const hash = digest(token);
      const row = load().find(item => item.tokenHash === hash);
      if (!row) throw fail(401,'Agent 凭证无效或已撤销');
      return publicGrant(row);
    },
    revoke(id) {
      const current = load(), next = current.filter(item => item.id !== id);
      if (next.length === current.length) throw fail(404,'授权不存在');
      save(next);
    },
  };
}
module.exports = { createAgentAccess, fail };
