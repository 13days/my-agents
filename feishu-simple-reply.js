const { turnOutcome } = require('./conversation-state');
const { sendMarkdown } = require('./feishu-markdown');
const { createSubtaskTracker } = require('./core/standard-events');

const KEY_MILESTONE = /(?:MR\s*#?\d+|merge_request|pull\/\d+|\b\d+\.\d+\.\d+(?:\.\d+)?\b|CI\b|PPE|ppe_|构建|编译|单测|测试通过|零失败|发布|部署|升级|合入|已提交|合并请求)/i;

// Simple chats use ordinary rich-text replies and a temporary reaction on the user's
// message. Long multi-step tasks stream throttled milestone updates into the same thread
// so users see key results without waiting 20 minutes for `done`.
function createSimpleReply({
  channel, msg, messageId, footer = '', delivered = () => false,
  onError = () => {}, onFinish = () => {}, onClose = () => {},
  now = Date.now, milestoneDelayMs = 20000, milestoneIntervalMs = 30000, keyMilestoneIntervalMs = 8000,
}) {
  const startedAt = now();
  const verifyOriginal = '结果待核对，请在面板查看原任务。';
  const subtasks = createSubtaskTracker();
  let reactionId, unsubscribe, timer, closed = false, closing, text = '', done = false, fallback = '已完成。', permissionPending = false, failed = false, handoverNotice = false;
  let hadToolSinceText = false, lastMilestoneAt = startedAt, lastMilestoneText = '', sentMilestones = 0;
  let sendChain = Promise.resolve();
  const errorText = error => msg.chatType === 'group' && /本轮尝试的账号：/.test(error) ? '模型账号暂时不可用，请在面板「AI 账号」查看本轮登录状态。' : error;
  async function clearReaction() {
    if (!reactionId) return;
    const id = reactionId; reactionId = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await channel.removeReaction(msg.messageId, id); return; }
      catch (e) { onError(e); }
    }
  }
  function close() {
    if (closing) return closing;
    closed = true; clearTimeout(timer); unsubscribe?.(); onClose();
    closing = clearReaction(); return closing;
  }
  function sendText(value) {
    sendChain = sendChain.then(() => sendMarkdown(channel, msg, value)).catch(onError);
    return sendChain;
  }
  function maybeSendMilestone({ force = false } = {}) {
    const chunk = text.trim();
    if (chunk.length < 12 || chunk === lastMilestoneText) return;
    const ts = now();
    if (!force && ts - startedAt < milestoneDelayMs) return;
    const interval = KEY_MILESTONE.test(chunk) ? keyMilestoneIntervalMs : milestoneIntervalMs;
    if (!force && ts - lastMilestoneAt < interval) return;
    lastMilestoneAt = ts;
    lastMilestoneText = chunk;
    sentMilestones++;
    text = '';
    hadToolSinceText = false;
    sendText(chunk);
  }
  async function finish() {
    if (closed) return;
    // Stop listening before awaiting the send, so error/done/end cannot send twice.
    closed = true; clearTimeout(timer); unsubscribe?.();
    try {
      await sendChain;
      const note = typeof footer === 'function' ? footer() : footer;
      // Messages the model already sent through the reply endpoint are the answer; skip a redundant "已完成。".
      const body = text || (sentMilestones || (!failed && fallback === '已完成。' && delivered()) ? '' : fallback);
      if (body && body.trim() !== lastMilestoneText) {
        await sendMarkdown(channel, msg, body + (note ? '\n\n' + note : ''), { attribution: true });
      }
    }
    catch (e) { onError(e); }
    finally { try { await onFinish({ failed, text: text || lastMilestoneText || fallback }); } catch (e) { onError(e); } await close(); }
  }
  return {
    async start() {
      try { reactionId = await channel.addReaction(msg.messageId, 'Typing'); if (closed) await clearReaction(); }
      catch (e) { onError(e); } // Missing reaction permission must not block Claude.
    },
    attach(watch) {
      unsubscribe = watch((event, data = {}) => {
        if (closed) return;
        if (event !== 'stopped' && event !== 'end' && data.messageId !== messageId) return;
        if (event === 'text') {
          const chunk = data.text || '';
          if (chunk) {
            if (hadToolSinceText && /[。！？.!?]$/.test(text.trimEnd()) && !/^[\s，。！？,.;:：；、）)\]]/.test(chunk)) text += '\n\n';
            text += chunk;
            hadToolSinceText = false;
          }
        }
        if (event === 'tool') {
          maybeSendMilestone();
          hadToolSinceText = true;
        }
        if (event === 'subtask_started' || event === 'subtask_finished') {
          subtasks.apply(event, data);
          if (event === 'subtask_started' && subtasks.hasBlocking) maybeSendMilestone();
          if (event === 'subtask_finished' && done && !subtasks.hasBlocking) { clearTimeout(timer); timer = setTimeout(finish, 0); }
        }
        if (event === 'warning' && ['native_background', 'native_summary'].includes(data.kind)) {
          maybeSendMilestone();
        }
        if (event === 'warning' && ['native_handoff','native_attachment'].includes(data.kind) && !handoverNotice) {
          handoverNotice = true;
          sendText(data.kind === 'native_attachment' ? '已连接原终端窗口，消息由原窗口处理，回到终端可直接继续。/stop 只断开 IM 同步。' : '问题已接收，等待原执行机器当前一轮结束后，自动接续同一个会话。/stop 可取消等待。');
        }
        if (event === 'warning' && ['native_approval','native_delivery_pending'].includes(data.kind)) sendText(data.warning);
        if (event === 'permission' && !permissionPending) {
          permissionPending = true;
          sendText('任务需要工具授权，请在当前任务所在面板中确认后继续。');
        }
        if (event === 'permission_resolved') permissionPending = false;
        if (event === 'error') {
          failed = done = true;
          text += (text ? '\n' : '') + (data.delivery === 'unknown' ? verifyOriginal : '未能完成：' + (errorText(data.error) || '执行失败'));
          subtasks.apply(event, data);
        }
        if (event === 'done') {
          const outcome = turnOutcome(data);
          if (!failed) text = outcome.finalText ?? text;
          if (outcome.state === 'failed') failed = true;
          done = true;
          if (data.terminalInterrupted) fallback = '已在原终端中断。';
          else if (data.terminalTakeover) fallback = '已由原终端接手。';
          else if (outcome.state === 'unknown') fallback = verifyOriginal;
          else if (data.interrupted) fallback = '';
          else if (failed) fallback = errorText(data.error) || '执行失败，请查看 Panel 中的任务记录。';
          if (outcome.state !== 'completed') subtasks.apply(event, data);
        }
        if (event === 'stopped') { done = true; fallback = '已停止。'; subtasks.apply(event, data); }
        if (event === 'end' && !done) { done = true; fallback = verifyOriginal; subtasks.apply(event, data); }
        if (done && !subtasks.hasBlocking) { clearTimeout(timer); timer = setTimeout(finish, 0); }
      });
      if (closed) unsubscribe?.();
    },
    close,
    get closed() { return closed; },
  };
}
module.exports = { createSimpleReply };
