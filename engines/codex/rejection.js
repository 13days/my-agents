'use strict';
const { isContextOverflow } = require('../../core/route-policy');

// Only stable categories may cross a provider boundary. A 400 alone never
// authorizes sending conversation history to another account.
const hints = Object.freeze({
  no_available_model: '没有可用的 Codex 模型。请切换账号或在「AI 账号 → Codex」设置可用模型后重试。',
  model_unavailable: '当前线路无法使用所选模型。请切换 Codex 账号或模型后重试。',
  context_length_exceeded: '上下文超过模型限制，请压缩对话后重试。',
  invalid_image: '模型拒绝了图片输入，请检查图片格式和大小。',
  invalid_encrypted_content: '当前线路无法使用这段历史记录，请切回之前成功的 Codex 账号。',
  provider_rejected: '代理拒绝了请求（HTTP 400）。请检查输入或切回之前成功的 Codex 账号。',
});
function classify(body, { fromHarness = false } = {}) {
  let value;
  try { value = JSON.parse(body); } catch { return; }
  if (isContextOverflow(value)) return 'context_length_exceeded';
  const error = value?.error;
  if (!error || typeof error !== 'object') return;
  const code = error.code || error.type;
  if (['model_not_found','model_unavailable','unsupported_model','model_not_supported','model_access_denied','model_disabled'].includes(code)) return 'model_unavailable';
  if (['invalid_image','invalid_encrypted_content'].includes(code)) return code;
  // A structured gateway refusal, not proof that the history itself is invalid.
  if (fromHarness && code === 'gateway_invalid_request') return code;
  if (error.type === 'gateway_error' && code === 'upstream_http_400' && error.status === 400 &&
      error.reason === 'invalid_request' && ['-4003',-4003].includes(error.upstream_code)) return 'gateway_invalid_request';
  if ((!code || code === 'invalid_request_error' || code === 'not_found_error') &&
      typeof error.message === 'string' && /^(?:the )?model(?: [`'"\w./:-]{1,120})? (?:does not exist|is (?:unavailable|not supported|not found|disabled))\b/i.test(error.message.trim())) return 'model_unavailable';
}
function reject(res, code, status = 400) {
  res.writeHead(status, {'content-type':'application/json'});
  res.end(JSON.stringify({error:{code, message:hints[code] || hints.provider_rejected}}));
}
// Match the CLI envelope as well as the already normalized runner result.
// Do not put untrusted error strings into shared history.
function failureCode(text) {
  if (typeof text !== 'string') return;
  if (text.includes('配置的代理不可用（HTTP 400）')) return 'provider_rejected';
  if (text.startsWith('{')) {
    try {
      const code = JSON.parse(text)?.error?.code;
      if (typeof code === 'string' && Object.hasOwn(hints, code)) return code;
    } catch {}
  }
  return Object.keys(hints).find(key => hints[key] === text);
}
module.exports = { hints, classify, reject, failureCode };
