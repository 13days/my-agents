// A request often repeats the entire conversation. Only the user/tool-result
// suffix after the last model response represents inputs to this model step.
function* recentCaptureInputs(record) {
  const messages = Array.isArray(record.messages) ? record.messages : [];
  let start = messages.length;
  while (start && messages[start - 1]?.role === 'user') start--;
  for (let i = start; i < messages.length; i++) {
    for (const part of messages[i].parts || []) {
      if (part?.kind === 'text' || part?.kind === 'tool_result') yield part;
    }
  }
}
module.exports = { recentCaptureInputs };
