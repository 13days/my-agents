function createPermissionBridge({ child, publish, autoApprove = false, policyHooks = null, sessionContext = {} }) {
  const pending = new Map(), resolved = new Set();
  function cancel(id) {
    if (!pending.delete(id)) return;
    publish('permission_resolved', { id, behavior: 'cancelled' });
  }
  function sendHookResponse(id, behavior, entry, reason = '') {
    if (child.stdin.destroyed || child.stdin.writableEnded) throw new Error('会话连接已结束');
    const hookSpecificOutput = behavior === 'allow'
      ? { hookEventName: 'PreToolUse', permissionDecision: 'allow', ...(entry.updatedInput ? { updatedInput: entry.updatedInput } : {}) }
      : { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason || '用户或安全策略拒绝了本次工具调用' };
    child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { hookSpecificOutput } } }) + '\n');
  }
  return {
    handle(msg) {
      if (msg.type === 'control_cancel_request') { cancel(msg.request_id); return true; }
      if (msg.type !== 'control_request') return false;
      const subtype = msg.request?.subtype;

      // Claude CLI PreToolUse hook_callback (works even under --dangerously-skip-permissions).
      if (subtype === 'hook_callback' && msg.request?.callback_id === 'ma_policy') {
        const id = msg.request_id;
        if (typeof id !== 'string' || pending.has(id) || resolved.has(id)) return true;
        const hookInput = msg.request.input || {};
        const toolName = hookInput.tool_name || hookInput.tool || '';
        const toolInput = hookInput.tool_input || hookInput.input || {};
        const entry = { kind: 'hook', tool_name: toolName, input: toolInput };
        pending.set(id, entry);
        if (!policyHooks || typeof policyHooks.runEvent !== 'function') {
          this.respond(id, 'allow', { silent: true });
          return true;
        }
        policyHooks.runEvent('PreToolUse', { ...sessionContext, tool: toolName, input: toolInput }).then(outcome => {
          if (!pending.has(id)) return;
          if (outcome.overwrite) entry.updatedInput = { ...toolInput, ...outcome.overwrite };
          if (outcome.decision === 'deny') {
            this.respond(id, 'deny', { reason: '命中 my-agents 安全策略（已拦截）' });
            return;
          }
          if (outcome.decision === 'ask' || outcome.decision === 'force_ask') {
            publish('permission', {
              id,
              tool: toolName,
              input: entry.updatedInput || toolInput,
              description: '命中 my-agents 安全策略，请确认是否允许执行',
              forceAsk: outcome.decision === 'force_ask' || !outcome.persistable,
            });
            return;
          }
          this.respond(id, 'allow', { silent: true });
        }).catch(() => {
          if (pending.has(id)) this.respond(id, 'allow', { silent: true });
        });
        return true;
      }

      if (subtype !== 'can_use_tool') return false;
      const id = msg.request_id;
      if (typeof id !== 'string' || pending.has(id) || resolved.has(id)) return true;
      pending.set(id, { kind: 'can_use_tool', ...msg.request });
      if (policyHooks && typeof policyHooks.runEvent === 'function') {
        policyHooks.runEvent('PreToolUse', {
          ...sessionContext,
          tool: msg.request.tool_name,
          input: msg.request.input,
        }).then(outcome => {
          if (!pending.has(id)) return;
          if (outcome.overwrite) {
            pending.set(id, { kind: 'can_use_tool', ...msg.request, input: { ...(msg.request.input || {}), ...outcome.overwrite } });
          }
          if (outcome.decision === 'deny') { this.respond(id, 'deny'); return; }
          if (outcome.decision === 'allow' || outcome.decision === 'auto_approve') { this.respond(id, 'allow'); return; }
          if (outcome.decision === 'ask' || outcome.decision === 'force_ask') {
            publish('permission', { id, tool: msg.request.tool_name, input: pending.get(id).input, description: msg.request.description || msg.request.decision_reason || '', forceAsk: outcome.decision === 'force_ask' || !outcome.persistable });
            return;
          }
          if (autoApprove) { this.respond(id, 'allow'); return; }
          publish('permission', { id, tool: msg.request.tool_name, input: msg.request.input, description: msg.request.description || msg.request.decision_reason || '' });
        }).catch(() => {
          if (!pending.has(id)) return;
          if (autoApprove) { this.respond(id, 'allow'); return; }
          publish('permission', { id, tool: msg.request.tool_name, input: msg.request.input, description: msg.request.description || msg.request.decision_reason || '' });
        });
        return true;
      }
      if (autoApprove) { this.respond(id, 'allow'); return true; }
      publish('permission', { id, tool: msg.request.tool_name, input: msg.request.input, description: msg.request.description || msg.request.decision_reason || '' });
      return true;
    },
    respond(id, behavior, { silent = false, reason = '' } = {}) {
      const request = pending.get(id);
      if (!request) throw new Error('该权限请求已结束，请刷新会话');
      if (!['allow', 'deny'].includes(behavior)) throw new Error('无效的权限选择');
      if (child.stdin.destroyed || child.stdin.writableEnded) throw new Error('会话连接已结束');
      if (request.kind === 'hook') {
        sendHookResponse(id, behavior, request, reason);
      } else {
        const response = behavior === 'allow' ? { behavior, updatedInput: request.input } : { behavior, message: reason || '用户拒绝了本次工具调用' };
        child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response } }) + '\n');
      }
      pending.delete(id); resolved.add(id);
      if (!silent) publish('permission_resolved', { id, behavior, ...(autoApprove && request.kind !== 'hook' ? { automatic: true } : {}) });
    },
    clear() { for (const id of pending.keys()) cancel(id); },
    get size() { return pending.size; },
  };
}
module.exports = { createPermissionBridge };
