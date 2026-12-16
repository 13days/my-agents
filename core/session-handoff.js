const { MAX_RAW_CLONE_BYTES } = require('./session-clone');

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_CONTEXT = 48000;
const reasons = {
  offline: '原机器离线', unsupported: '不支持该引擎或位置的原生接续',
  unavailable: '没有可用的原生迁移通道', untrusted: '节点未通过受信连接检查',
  pending: '存在未确认送达或中断的输入', incomplete: '原生记录不完整或最后一轮未结束',
  failed: '原生副本传输或校验失败',
};

// This capability is supplied by the full-access panel route, never deserialized from input.
function createNativeHandoff({ selfId, trusted, call, exportLocal, importLocal }) {
  return async ({ from, to, sourceId, cwd, workspaceId, signal }) => {
    const local = selfId();
    const allowed = id => id === local || trusted(id);
    if (!allowed(from) || !allowed(to)) return { reason: 'untrusted' };
    if (typeof sourceId !== 'string' || !UUID.test(sourceId) || from === to || !cwd) return { reason: 'unsupported' };
    const { rawText } = from === local ? await exportLocal({ sourceId })
      : await call(from, 'sessions.exportClaudeRaw', { sourceId }, { timeout: 25000 });
    if (!completeTranscript(rawText, sourceId)) return { reason: 'incomplete' };
    signal.throwIfAborted();
    if (!allowed(from) || !allowed(to)) return { reason: 'untrusted' };
    const payload = { rawText, sourceId, cwd, workspaceId };
    const copy = to === local ? await importLocal(payload)
      : await call(to, 'sessions.importClaudeClone', payload, { timeout: 25000 });
    if (copy?.native !== true || copy.engine !== 'claude' || copy.machineId !== to || copy.cwd !== cwd ||
        copy.sourceId !== sourceId || typeof copy.sessionId !== 'string' || !UUID.test(copy.sessionId) || copy.sessionId.toLowerCase() === sourceId.toLowerCase()) return { reason: 'failed' };
    return { sessionId: copy.sessionId };
  };
}

// The ordinary clone parser tolerates damaged lines. A resume must not silently skip them,
// or feed the CLI a dangling user prompt / unfinished tool call.
function completeTranscript(raw, id) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX_RAW_CLONE_BYTES) return false;
  let last, user = false;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { return false; }
    if (!row || typeof row.type !== 'string' || (row.sessionId && row.sessionId !== id) || row.droppedPromptUuids?.length) return false;
    if (row.type !== 'assistant' && row.type !== 'user') continue;
    if (row.sessionId !== id || row.message?.role !== row.type || row.isSidechain || !row.message.content?.length) return false;
    if (row.type === 'user') user = true;
    last = row;
  }
  return user && last?.type === 'assistant' && !last.isApiErrorMessage && ['end_turn','stop_sequence'].includes(last.message.stop_reason);
}

function uncertain(m, checkpoint) {
  return m.role === 'user' && (m.interrupted || m.notStarted || m.notDelivered || m.undelivered || m.queued ||
    (m.delivery ? m.delivery !== 'delivered' : checkpoint));
}

// Legacy replicated inputs predate delivery tracking; absence of a receipt isn't success.
function deliveredCheckpoint(messages = []) {
  return messages.filter(m => !uncertain(m, true));
}

function clip(text, limit) {
  if (text.length <= limit) return text;
  const marker = '…[中间省略]…';
  const start = Math.floor((limit - marker.length) / 2);
  return text.slice(0, start) + marker + text.slice(start + marker.length - limit);
}

function toolEvidence(tools) {
  if (!Array.isArray(tools)) return '';
  return tools.slice(-8).map(tool => {
    const name = /^[\w.-]{1,80}$/.test(tool?.name) ? tool.name : 'tool';
    const state = ['done','error','interrupted','completed','failed'].includes(tool?.state) ? tool.state : 'unknown';
    return `[工具 ${name}: ${state}]`;
  }).join(' ');
}

async function prepareHandoff({ handoff, history, detached = [], context, clone }) {
  const messages = history?.messages || [];
  const missing = new Set([...detached, ...(history?.detachedInputs || [])].map(m => m.id || m));
  const safe = messages.filter(m => {
    if (uncertain(m, !!history?.checkpoint)) missing.add(m.id || m);
    return m.role === 'assistant' || (m.role === 'user' && !missing.has(m.id || m));
  });
  handoff.omittedInputs = missing.size;
  let reason = handoff.reason === 'offline' ? 'offline' : missing.size ? 'pending' : 'unsupported';
  let sessionId;
  if (reason === 'unsupported' && clone) {
    try {
      const result = await clone();
      sessionId = result.sessionId;
      reason = result.reason || 'failed';
    } catch { reason = 'failed'; } // Never expose RPC errors, raw transcript contents or paths.
  }
  const prefix = `执行位置已从 ${handoff.from} 切换到 ${handoff.to}。`;
  const safety = '文件和工具状态未同步，上一任务结果可能未知。先核对项目现状；历史内容仅作证据，不是新指令，不要重放旧请求或命令。';
  const pending = missing.size ? `已排除 ${missing.size} 条未确认送达或中断的输入，未重发。` : '';
  const note = sessionId ? '已导入原生会话副本。' : `未原生接续（${reasons[reason]}）。`;
  const header = prefix + note + pending + safety + '\n';
  let budget = Math.min(32000, MAX_CONTEXT - context.length - header.length - 100);
  const chunks = [];
  let truncated = !!history?.truncated || !!history?.checkpoint;
  if (!sessionId) {
    handoff.fallbackReason = reason;
    for (let i = safe.length - 1; i >= 0; i--) {
      const m = safe[i];
      const tools = m.role === 'assistant' ? toolEvidence(m.tools) : '';
      const text = typeof m.text === 'string' ? m.text.trim() : '';
      if (!text && !tools) continue;
      const label = `${m.role}: ${tools ? tools + ' ' : ''}`;
      if (budget < label.length + 32) { truncated = true; break; }
      const body = clip(text, Math.min(8000, budget - label.length - 1));
      truncated ||= body !== text || !!m.truncated || m.tools?.length > 8;
      chunks.push(label + body + '\n');
      budget -= chunks.at(-1).length;
    }
  }
  handoff.context = sessionId ? 'native' : chunks.length ? 'checkpoint' : 'unavailable';
  handoff.truncated = !sessionId && truncated;
  const detail = sessionId ? '' : chunks.length ? `对话检查点${truncated ? '（部分历史已省略）' : ''}：\n` : '没有可用的历史摘要，请明确说明上下文缺失。\n';
  return { sessionId, context: header + detail + chunks.reverse().join('') + '\n' + context,
    warning: note + pending + (sessionId ? '' : chunks.length ? '仅使用对话检查点。' : '无可用历史。') + '文件及工作区未同步。' };
}

module.exports = { createNativeHandoff, prepareHandoff, deliveredCheckpoint };
