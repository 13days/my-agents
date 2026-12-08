// A request may repeat history and append system/developer metadata after the
// latest user input. Stop at a model response or a record of unknown provenance.
function requestInputStart(entries, roleOf) {
  let i = entries.length;
  while (i > 0) {
    const role = roleOf(entries[i - 1]);
    if (role !== 'user' && role !== 'system' && role !== 'developer') break;
    i--;
  }
  return i;
}

function* recentCaptureInputs(record) {
  const messages = Array.isArray(record.messages) ? record.messages : [];
  const start = requestInputStart(messages, message => message?.role);
  for (let i = start; i < messages.length; i++) {
    if (messages[i].role !== 'user') continue;
    for (const part of messages[i].parts || []) {
      if (part?.kind === 'text' || part?.kind === 'tool_result') yield part;
    }
  }
}
module.exports = { recentCaptureInputs, requestInputStart };
