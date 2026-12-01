const { sendMarkdown } = require('./feishu-markdown');
// Simple chats use ordinary rich-text replies and a temporary reaction on the user's
// message. Capture the transport so cleanup also works while the gateway stops.
function createSimpleReply({ channel, msg, messageId, footer = '', onError = () => {}, onFinish = () => {}, onClose = () => {} }) {
  let reactionId, unsubscribe, timer, closed = false, closing, text = '', done = false, fallback = '已完成。', permissionPending = false, failed = false, handoverNotice = false;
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
  async function sendText(value) {
    return sendMarkdown(channel, msg, value);
  }
  async function finish() {
    if (closed) return;
    // Stop listening before awaiting the send, so error/done/end cannot send twice.
    closed = true; clearTimeout(timer); unsubscribe?.();
    try {
      const note = typeof footer === 'function' ? footer() : footer;
      if (text || fallback) await sendMarkdown(channel, msg, (text || fallback) + (note ? '\n\n' + note : ''), { attribution: true });
    }
    catch (e) { onError(e); }
    finally { try { await onFinish({ failed, text: text || fallback }); } catch (e) { onError(e); } await close(); }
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
        if (event === 'text') text += data.text || '';
        if (event === 'warning' && ['native_handoff','native_attachment'].includes(data.kind) && !handoverNotice) {
          handoverNotice = true;
          sendText(data.kind === 'native_attachment' ? '已连接原终端窗口，消息由原窗口处理，回到终端可直接继续。/stop 只断开 IM 同步。' : '问题已接收，等待原执行机器当前一轮结束后，自动接续同一个会话。/stop 可取消等待。').catch(onError);
        }
        if (event === 'warning' && ['native_approval','native_delivery_pending'].includes(data.kind)) sendText(data.warning).catch(onError);
        if (event === 'permission' && !permissionPending) {
          permissionPending = true;
          sendText('任务需要工具授权，请在当前任务所在面板中确认后继续。').catch(onError);
        }
        if (event === 'permission_resolved') permissionPending = false;
        if (event === 'error') { failed = true; text += (text ? '\n' : '') + '未能完成：' + (errorText(data.error) || '执行失败'); done = true; }
        if (event === 'done') {
          if (data.finalText && !data.isError && !data.interrupted) text = data.finalText;
          if (data.isError) failed = true;
          done = true;
          if (data.terminalInterrupted) fallback = '已在原终端中断。';
          else if (data.terminalTakeover) fallback = '已由原终端接手。';
          else if (data.interrupted) fallback = '';
          else if (data.isError) fallback = errorText(data.error) || '执行失败，请查看 Panel 中的任务记录。';
        }
        if (event === 'stopped') { done = true; fallback = '已停止。'; }
        if (event === 'end' && !done) { done = true; fallback = '任务连接已结束，请重新发送消息继续。'; }
        if (done) { clearTimeout(timer); timer = setTimeout(finish, 0); }
      });
      if (closed) unsubscribe?.();
    },
    close,
    get closed() { return closed; },
  };
}
module.exports = { createSimpleReply };
