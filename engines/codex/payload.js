'use strict';

// Keep the existing wire limit on every hop. Only the authenticated executor
// may read a larger body, and only to reduce historical tool observations.
const WIRE_LIMIT = 32 * 1024 ** 2;
const READ_LIMIT = 64 * 1024 ** 2;
const TARGET = 28 * 1024 ** 2;

function fitToolHistory(payload, bytes, target = TARGET) {
  if (bytes <= target || !Array.isArray(payload?.input)) return 0;
  const images = [];
  for (const item of payload.input) {
    if (item?.type !== 'function_call_output' || !Array.isArray(item.output)) continue;
    for (const [index, block] of item.output.entries()) {
      if (block?.type === 'input_image' && typeof block.image_url === 'string' &&
          block.image_url.length > 1024 && block.image_url.startsWith('data:image/')) {
        images.push({output:item.output,index});
      }
    }
  }
  // Preserve the newest two tool images for comparisons. Never edit a user
  // attachment, a tool call ID, text output, or the on-disk transcript.
  let omitted = 0;
  for (const {output,index} of images.slice(0,-2)) {
    if (bytes <= target) break;
    const marker = {type:'input_text',text:'[Earlier tool image omitted for request size. Inspect the original again if needed.]'};
    bytes -= output[index].image_url.length - marker.text.length;
    output[index] = marker;
    omitted++;
  }
  return omitted;
}

function rejectLargeRequest(res, upstream = false) {
  if (res.headersSent || res.destroyed) return;
  // Codex retries unknown HTTP statuses (including 413 and 422) five
  // times. A 400 invalid_request_error ends the turn without replay.
  res.writeHead(400, {'content-type':'application/json; charset=utf-8'});
  res.end(JSON.stringify({error:{type:'invalid_request_error', code:'request_too_large',
    message:(upstream ? '上游拒绝了过大的请求' : '请求超过代理大小限制，未发送到模型') + '。请压缩会话上下文或减少图片后再试。'}}));
}

module.exports = { WIRE_LIMIT, READ_LIMIT, fitToolHistory, rejectLargeRequest };
