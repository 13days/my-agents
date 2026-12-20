const { StringDecoder } = require('node:string_decoder');

// Observe Responses SSE without decoding the full answer a second time. Only a
// count leaves this observer. The CLI still owns messages, tools and completion.
const FRAME_LIMIT = 64 * 1024;
function streamProgress(report, now = Date.now) {
  const decoder = new StringDecoder('utf8');
  let pending = '', data = '', oversized = false, ended = false;
  let characters = 0, reported = -1, lastAt = 0;
  function dispatch() {
    let frame;
    try { frame = JSON.parse(data); } catch { return; }
    switch (frame?.type) {
      case 'response.created':
      case 'response.in_progress':
        if (reported >= 0) return;
        break;
      case 'response.output_text.delta':
        if (typeof frame.delta !== 'string' || !frame.delta) return;
        for (const _ of frame.delta) characters++;
        break;
      case 'response.completed':
        ended = true;
        if (reported < 0 || characters === reported) return;
        break;
      case 'error':
      case 'response.failed':
      case 'response.incomplete':
        ended = true;
        return;
      default: return;
    }
    const at = now();
    if (reported > 0 && !ended && at - lastAt < 1000) return;
    lastAt = at;
    reported = characters;
    report(characters);
  }

  return chunk => {
    if (ended) return;
    const text = decoder.write(chunk);
    let start = 0;
    while (start < text.length && !ended) {
      const lf = text.indexOf('\n', start);
      const end = lf < 0 ? text.length : lf;
      if (pending !== null) {
        if (pending.length + end - start + data.length > FRAME_LIMIT) {
          oversized = true;
          pending = null; // Stay on this line until LF, even across chunks.
          data = '';
        } else pending += text.slice(start, end);
      }
      if (lf < 0) return;
      if (pending === '' || pending === '\r') {
        if (data && !oversized) dispatch();
        data = '';
        oversized = false;
      } else if (!oversized && pending.startsWith('data:')) {
        data += pending.slice(5).replace(/\r$/, '') + '\n';
      }
      pending = '';
      start = lf + 1;
    }
  };
}

module.exports = { streamProgress };
