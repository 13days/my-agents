const { visiblePromptText } = require('../../conversation-state');
const { claudeRelayMessage } = require('../../core/claude-relay-message');

// 用户消息里真正由人输入的文本（排除工具返回、命令回显等系统注入内容）
function transcriptUserText(content) {
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter(b => b?.type === 'text').map(b => visiblePromptText(b.text)).filter(Boolean).join('\n') : '';
  const t = visiblePromptText(text);
  if (/^\[Request interrupted by user(?: for tool use)?\]$/i.test(t)) return '';
  if (!t || /^<(command-|local-command|system-reminder|bash-|task-notification)/.test(t) || t.startsWith('Caveat:')) return '';
  return t;
}

// History and native forks must split at exactly the same user inputs.
// null means ignore this record altogether. An empty list still allows
// assistant text, tool results and timing records to update the current turn.
const noInputs = Object.freeze([]);
function claudeHistoryInputs(row, dropped) {
  if (row.isSidechain || row.isCompactSummary) return null;
  const relay = claudeRelayMessage(row);
  if (row.isMeta && !relay) return null;
  if (row.type === 'attachment') return relay ? [{ role:'user', images:[], ...relay }] : null;
  if (row.type !== 'user') return noInputs;
  if (!row.message) return null;

  const inputs = [];
  // Interrupt markers may stand in for several actual inputs. A bare
  // interrupt notice without dropped IDs is not a new user message.
  if (Array.isArray(row.droppedPromptUuids)) {
    for (const id of row.droppedPromptUuids) {
      if (typeof id !== 'string' || dropped.has(id)) continue;
      dropped.add(id);
      inputs.push({ role:'user', id, text:'', interrupted:true });
    }
  }
  const content = row.message.content;
  const t = relay?.text || transcriptUserText(content);
  // Preserve the searchable original. Only mark a separate handoff block,
  // never guess where a multi-line human prompt starts.
  const first = !relay && Array.isArray(content) && content[0];
  const handoffBlock = first?.type === 'text' && /^执行位置已从 [^\n]+ 切换到 [^\n]+。(这是新的原生 Agent 会话。|已导入原生会话副本。|未原生接续（)/.test(first.text)
    ? transcriptUserText([first]) : '';
  const handoffLength = handoffBlock && t.startsWith(handoffBlock + '\n') ? handoffBlock.length : 0;
  const images = (Array.isArray(content) ? content : []).filter(b => b?.type === 'image' && b.source?.type === 'base64' && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(b.source.media_type)).map(b => ({ mimeType: b.source.media_type, data: b.source.data }));
  if (t || images.length) inputs.push({ role:'user', text:t, images, ...(handoffLength && { handoffLength }),
    ...(relay && { source:relay.source, relayMessageId:relay.relayMessageId }) });
  return inputs;
}

module.exports = { transcriptUserText, claudeHistoryInputs };
