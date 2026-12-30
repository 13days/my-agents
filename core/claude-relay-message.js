const { visiblePromptText: visibleRelayText } = require('../conversation-state');
function queuedPromptText(row) {
  if (row?.type !== 'attachment' || row.attachment?.type !== 'queued_command') return '';
  const { prompt } = row.attachment;
  if (typeof prompt === 'string') return prompt;
  return Array.isArray(prompt) ? prompt.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n') : '';
}
// Display-only decoding of our IM bridge envelope. This does not change the
// native session's permission policy or turn peer text into execution approval.
function claudeRelayMessage(row) {
  if (!row || row.isSidechain) return null;
  if (row.type === 'attachment') {
    // Claude queues peer reports in prompt mode too. Their provenance lives on
    // the attachment, and a quoted bridge marker must not override it.
    if (row.attachment?.origin?.kind === 'peer') return null;
    const prompt = queuedPromptText(row);
    if (!prompt) return null;
    const match = /^\[来自(飞书|my-agents) · my-agents-im:([\w-]+)\]\r?\n/.exec(prompt);
    if (!match) {
      // Native mid-turn prompts are delivered as attachments, without a user row.
      // Background jobs use the same record type for their internal notifications.
      if (row.isMeta || row.attachment.isMeta || row.isCompactSummary || row.attachment.commandMode !== 'prompt') return null;
      const text = visibleRelayText(prompt);
      if (!text || /^(?:<(?:task-notification|system-reminder|command-|local-command|bash-|teammate-message)|Caveat:|\[Request interrupted by user)/i.test(text)) return null;
      return { text, source:'cli', relayMessageId:row.attachment.delivery_id || row.uuid };
    }
    const body = visibleRelayText(prompt.slice(match[0].length).trim());
    return body ? { text: body, relayMessageId: match[2], source: match[1] === '飞书' ? 'feishu' : 'panel' } : null;
  }
  if (row.type !== 'user') return null;
  const content = row.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter(block => block?.type === 'text').map(block => block.text || '').join('\n') : '';
  const match = /^Another Claude session sent a message:\r?\n\[来自(飞书|my-agents) · my-agents-im:([\w-]+)\]\r?\n/.exec(text);
  if (!match) return null;
  const footer = text.lastIndexOf('\n\nThis came from another Claude session');
  if (footer < match[0].length) return null;
  let body = text.slice(match[0].length, footer).trim();
  body = visibleRelayText(body);
  return body ? { text: body, relayMessageId: match[2], source: match[1] === '飞书' ? 'feishu' : 'panel' } : null;
}
module.exports = { queuedPromptText, claudeRelayMessage, visibleRelayText };
