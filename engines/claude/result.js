function cliResultError(result) {
  if (!result.is_error && !String(result.subtype || '').startsWith('error_')) return '';
  const errors = (Array.isArray(result.errors) ? result.errors : []).map(error => typeof error === 'string' ? error : error?.message || JSON.stringify(error)).filter(Boolean);
  if (typeof result.result === 'string' && result.result.trim()) errors.push(result.result.trim());
  return [...new Set(errors)].join('\n') || `Claude Code 执行失败（${result.subtype || 'unknown'}）`;
}
function noResponseMarker(message) {
  return message?.model === '<synthetic>' && message.content?.length === 1 &&
    message.content[0].type === 'text' && message.content[0].text === 'No response requested.';
}
// Track only blocks that emitted text. A single response can contain both
// a progress update and the final answer, with distinct API block indices.
// Older unindexed snapshots stay together unless the response ID changes.
function claudeTextBoundary() {
  let response, block;
  return (id, index) => {
    const changed = Boolean(id && response && id !== response);
    const indexed = Number.isSafeInteger(index) && index >= 0;
    const boundary = changed || (indexed && block != null && index !== block);
    response = id;
    block = indexed ? index : undefined;
    return boundary;
  };
}
module.exports = { cliResultError, noResponseMarker, claudeTextBoundary };
