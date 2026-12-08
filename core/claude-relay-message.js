const { visiblePromptText: visibleRelayText } = require('../conversation-state');
// Display-only decoding of our IM bridge envelope. This does not change the
// native session's permission policy or turn peer text into execution approval.
function claudeRelayMessage(row) {
  if (!row || row.isSidechain) return null;
  if (row.type === 'attachment' && row.attachment?.type === 'queued_command' && typeof row.attachment.prompt === 'string') {
    const prompt = row.attachment.prompt;
    const match = /^\[来自(飞书|my-agents) · my-agents-im:([\w-]+)\]\r?\n/.exec(prompt);
    if (!match) return null;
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
module.exports = { claudeRelayMessage, visibleRelayText };
