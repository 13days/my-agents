'use strict';
// Plans carry logical account identities, never a controller's proxy URL or token.
const engines = new Set(['claude', 'deepseek', 'codex']);
function plan(engine, { sessionId, accountId }, router, self) {
  if (!engines.has(engine)) return null;
  if (engine === 'codex') return { accountId: accountId || '' };
  if (!router.clientEnv(sessionId, accountId)) return null;
  const routes = router.sessions();
  const globalId = id => {
    if (!id) return '';
    const row = router.status().accounts.find(a => a.id === id);
    return row && !row.shared && !row.managed ? `cluster:${self}:${id}` : id;
  };
  return { accountId: globalId(accountId ?? routes.routes[String(sessionId).toLowerCase()]),
    selected: routes.mode === 'manual' ? globalId(routes.selected) : '' };
}

function createExecutorProxy({ routing, self, router, pool }) {
  async function resolve(engine, options, request) {
    if (!engines.has(engine) || typeof request?.accountId !== 'string' || (request.selected !== undefined && typeof request.selected !== 'string')) throw Error('无效的执行机代理方案');
    const prefix = `cluster:${self()}:`;
    const local = id => id?.startsWith(prefix) ? id.slice(prefix.length) : id || '';
    const accountId = engine === 'codex' ? request.accountId : local(request.accountId);
    await pool().refresh();
    if (engine !== 'codex') {
      const status = router.status();
      if (!accountId && local(request.selected) !== (status.mode === 'manual' ? status.selected || '' : '')) {
        throw Error('执行机账号策略尚未同步，未切换账号或发送请求');
      }
      const chosen = accountId || (status.mode === 'manual' && status.selected);
      if (!router.clientEnv(options.sessionId, accountId || undefined) || (chosen && !status.accounts.some(a => a.id === chosen && a.enabled))) {
        throw Error('执行机不可用此代理，请检查账号同步或来源机器连接');
      }
      const previous = router.sessions().routes[String(options.sessionId).toLowerCase()];
      if (!accountId && previous) throw Error('执行机仍绑定其他会话账号，请同步路由后再试');
    }
    const env = await routing.engines[engine]({ ...options, accountId: accountId || undefined, executor: true });
    if (!env || !(engine === 'codex' ? env.MY_AGENTS_CODEX_BASE : env.ANTHROPIC_BASE_URL)) throw Error('执行机代理未就绪，未使用原生登录');
    return env;
  }
  return Object.assign(resolve, { target: routing.target });
}
module.exports = { plan, createExecutorProxy };
