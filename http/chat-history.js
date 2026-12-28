const { createHash } = require('node:crypto');

// Plan and background-task summaries consume their outputs even when closed.
function deferred(tool) {
  return !tool.task && tool.id && tool.name !== 'TaskCreate' &&
    (tool.state === 'done' || tool.state === 'error') &&
    (typeof tool.output === 'string' ? tool.output.length > 2048 :
      Array.isArray(tool.output) && tool.output.some(block => block?.text?.length > 2048));
}

// Native history only. A live snapshot can have different boundaries from the
// transcript, so it can't be paged back by absolute offset. Never mutate the
// parsed transcript: CLI readers, forks and the next page need the full record.
function chatHistoryPage(page, view) {
  if ((view !== 'chat' && view !== 'chat-detail') || !page?.revision || !page.id ||
      page.checkpoint || page.liveReplay || !Number.isSafeInteger(page.historyBefore) ||
      page.historyBefore < 0 || !Array.isArray(page.messages)) return page;
  const messages = page.messages.map((message, index) => {
    if (message.interrupted) return message;
    const images = message.images?.some(image => typeof image?.data === 'string' && image.data.length > 65536);
    if (!images && !message.tools?.some(deferred)) return message;
    const before = page.historyBefore + index + 1;
    // An append changes the file revision. Bind the lookup to this message and
    // its actual payload so a rewritten transcript cannot fill a different row.
    const hash = createHash('sha256').update(JSON.stringify([page.id,before,message.role,message.id,message.timestamp,message.text]));
    const result = { ...message };
    if (images) result.images = message.images.map(image => {
      if (typeof image?.data !== 'string' || !image.data.length) return image;
      hash.update(JSON.stringify(image.mimeType || '')).update(image.data);
      return {mimeType:image.mimeType, deferred:true};
    });
    if (message.tools) result.tools = message.tools.map((tool, i) => {
      if (!deferred(tool)) return tool;
      const { output, ...summary } = tool;
      hash.update(JSON.stringify([i,tool.id,tool.name,output]));
      return {...summary, outputDeferred:true};
    });
    const detailRef = { before, key:hash.digest('hex') };
    return { ...(view === 'chat' ? result : message), detailRef };
  });
  return { ...page, messages };
}

module.exports = { chatHistoryPage };
