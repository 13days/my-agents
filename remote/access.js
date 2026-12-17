const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { GRANT_ROLES } = require('./catalog');
const { atomicWriteJson } = require('../core/safe-fs');
const { validatePolicyRules } = require('../core/permission-policy');

const fail = (status, message) => Object.assign(new Error(message), { status });
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const publicGrant = ({
  id, name, role, workspaceId, createdAt, pairedAt, expiresAt, tokenExpiresAt, lastUsedAt,
  machineIds = [], operationGroups, allowedMachines, allowedEngines, maxConcurrentJobs,
  canReadTranscript, canReadToolOutput, canSendIM, rules,
}) => ({
  id, name, role, workspaceId, createdAt, pairedAt, expiresAt, machineIds,
  ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
  ...(lastUsedAt ? { lastUsedAt } : {}),
  ...(operationGroups?.length ? { operationGroups } : {}),
  ...(allowedMachines?.length ? { allowedMachines } : {}),
  ...(allowedEngines?.length ? { allowedEngines } : {}),
  ...(maxConcurrentJobs ? { maxConcurrentJobs } : {}),
  ...(canReadTranscript === false ? { canReadTranscript: false } : {}),
  ...(canReadToolOutput === false ? { canReadToolOutput: false } : {}),
  ...(canSendIM === false ? { canSendIM: false } : {}),
  ...(rules ? { rules } : {}),
});
function normalizeStringList(list, label) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string' || !item.trim())) throw fail(400, `${label} 必须为非空字符串数组`);
  return [...new Set(list.map(item => item.trim()))];
}
function prepareRedemption(code) {
  if (typeof code !== 'string' || !/^[\w-]{32}$/.test(code)) throw fail(401,'配对码无效、已使用或已过期');
  const token = 'ma_agent_' + crypto.randomBytes(32).toString('base64url');
  return { token, proof: { codeHash: digest(code), tokenHash: digest(token) } };
}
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
  const valid = () => load().filter(row => (row.pairedAt ? (!row.tokenExpiresAt || row.tokenExpiresAt > now()) : row.expiresAt > now()));
  function redeemProof({ codeHash, tokenHash }, machineId) {
    if (![codeHash, tokenHash].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) throw fail(400,'无效的配对请求');
    const rows = load();
    const row = rows.find(item => !item.pairedAt && item.expiresAt > now() && item.codeHash === codeHash);
    if (!row) throw fail(401,'配对码无效、已使用或已过期');
    const pairedAt = now();
    const tokenExpiresAt = row.tokenTtlSeconds ? pairedAt + row.tokenTtlSeconds * 1000 : row.tokenExpiresAt;
    const next = { ...publicGrant(row), pairedAt, expiresAt: undefined, ...(tokenExpiresAt ? { tokenExpiresAt } : {}), machineIds: [machineId], tokenHash };
    save(rows.map(item => item.id === row.id ? next : item));
    return publicGrant(next);
  }
  function requirePaired(row) {
    if (!row?.pairedAt || !row.tokenHash) throw fail(401,'Agent 凭证无效或已撤销');
    if (row.tokenExpiresAt && row.tokenExpiresAt <= now()) throw fail(401,'Agent 凭证已过期，请重新配对');
    return row;
  }
  return {
    list: () => valid().map(publicGrant),
    pairedGrant: id => publicGrant(requirePaired(load().find(item => item.id === id))),
    issue({
      name, role, workspaceId = '', tokenTtlSeconds, operationGroups, allowedMachines, allowedEngines,
      maxConcurrentJobs, canReadTranscript, canReadToolOutput, canSendIM, rules,
    }) {
      if (typeof name !== 'string' || !name.trim() || name.length > 80 || !GRANT_ROLES.includes(role)) throw fail(400,'需要名称及有效授权类型');
      if (role === 'projects' && workspaceId) throw fail(400,'所有项目授权无需指定 workspaceId');
      if (role === 'project' && !workspaceId) throw fail(400,'请选择授权项目');
      if (tokenTtlSeconds !== undefined && (!Number.isFinite(Number(tokenTtlSeconds)) || Number(tokenTtlSeconds) < 60)) throw fail(400,'tokenTtlSeconds 必须不小于 60 秒');
      if (maxConcurrentJobs !== undefined && (!Number.isInteger(Number(maxConcurrentJobs)) || Number(maxConcurrentJobs) < 1)) throw fail(400,'maxConcurrentJobs 必须为正整数');
      if (rules !== undefined) {
        const check = validatePolicyRules(rules);
        if (!check.valid) throw fail(400, check.error);
      }
      const normGroups = normalizeStringList(operationGroups, 'operationGroups');
      const normMachines = normalizeStringList(allowedMachines, 'allowedMachines');
      const normEngines = normalizeStringList(allowedEngines, 'allowedEngines');
      const rows = valid();
      if (rows.length >= 256) throw fail(409,'请先撤销不再使用的 Agent 授权');
      const code = crypto.randomBytes(24).toString('base64url');
      const row = {
        id: crypto.randomUUID(), name: name.trim(), role, workspaceId: role === 'project' ? workspaceId : '',
        createdAt: now(), expiresAt: now() + 600000, codeHash: digest(code),
        ...(tokenTtlSeconds !== undefined ? { tokenTtlSeconds: Math.floor(Number(tokenTtlSeconds)) } : {}),
        ...(normGroups?.length ? { operationGroups: normGroups } : {}),
        ...(normMachines?.length ? { allowedMachines: normMachines } : {}),
        ...(normEngines?.length ? { allowedEngines: normEngines } : {}),
        ...(maxConcurrentJobs !== undefined ? { maxConcurrentJobs: Number(maxConcurrentJobs) } : {}),
        ...(canReadTranscript === false ? { canReadTranscript: false } : {}),
        ...(canReadToolOutput === false ? { canReadToolOutput: false } : {}),
        ...(canSendIM === false ? { canSendIM: false } : {}),
        ...(rules ? { rules } : {}),
      };
      save([...rows, row]);
      return { ...publicGrant(row), code };
    },
    redeemProof,
    redeem(code, machineId = 'local') {
      const { token, proof } = prepareRedemption(code);
      return { grant: redeemProof(proof, machineId), token };
    },
    recordConnections(ids, machineId) {
      const wanted = new Set(ids);
      let changed = false;
      const next = load().map(row => {
        if (!row.pairedAt || !wanted.has(row.id) || row.machineIds?.includes(machineId)) return row;
        changed = true;
        return { ...row, machineIds: [...(row.machineIds || []), machineId] };
      });
      if (changed) save(next);
    },
    proveEndpoint(input) {
      const row = load().find(grant => grant.id === input.grantId && grant.pairedAt && grant.tokenHash);
      if (!row || typeof input.challenge !== 'string' || !/^[a-f0-9]{64}$/.test(input.challenge) || input.challenge.length !== 64) throw fail(403, '入口验证失败');
      const { proof } = require('./routes');
      const expected = proof(row.tokenHash, input, 'client');
      if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(input.challenge))) throw fail(403, '入口验证失败');
      return proof(row.tokenHash, input, 'panel');
    },
    authenticate(token) {
      const hash = digest(token);
      const rows = load();
      const row = requirePaired(rows.find(item => item.tokenHash === hash));
      const ts = now();
      if (!row.lastUsedAt || ts - row.lastUsedAt >= 60000) {
        try { save(rows.map(item => item.id === row.id ? { ...item, lastUsedAt: ts } : item)); } catch {}
        return publicGrant({ ...row, lastUsedAt: ts });
      }
      return publicGrant(row);
    },
    revoke(id) {
      const current = load(), next = current.filter(item => item.id !== id);
      if (next.length === current.length) throw fail(404,'授权不存在');
      save(next);
    },
  };
}
module.exports = { createAgentAccess, prepareRedemption, fail };
