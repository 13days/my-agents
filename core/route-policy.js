const RETRYABLE = new Set([401,402,403,408,429,500,502,503,504,529]);
const retryableStatus = status => RETRYABLE.has(Number(status));
function cooldownSeconds(status, retryAfter, now = Date.now()) {
  const seconds = Number(retryAfter), date = typeof retryAfter === 'string' ? Date.parse(retryAfter) : NaN;
  if (retryAfter !== undefined && Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 900);
  if (Number.isFinite(date) && date > now) return Math.min((date - now) / 1000, 900);
  return status === 429 || status === 402 ? 60 : status === 401 || status === 403 ? 300 : 15;
}

// Responses can reject the input in an HTTP error or inside a successful SSE stream.
function isContextOverflow(value) {
  const error = value?.response?.error ?? value?.error ?? value;
  const reason = value?.response?.incomplete_details?.reason;
  if ([value?.code, error?.code, error?.type, reason].includes('context_length_exceeded')) return true;
  const message = typeof error === 'string' ? error : error?.message;
  return typeof message === 'string' && /^(?:your input exceeds the context window of this model|this model's maximum context length is \d+ tokens|prompt is too long)\b/i.test(message.trim());
}

function modelRejection(status, text) {
  let body;
  try { body = JSON.parse(text); } catch {}
  if (isContextOverflow(body ?? text)) return null;
  const error = body?.error;
  if (status === 404 && error?.type === 'not_found_error' && typeof error.message === 'string'
      && /\bis switched off\b/i.test(error.message) && /\bis not served\b/i.test(error.message)) return 'provider_disabled';
  return /model/i.test(text) && /not.found|not.exist|unavailable|unsupported|not.support|no.access|not.have.access|不存在|不支持|不可用/i.test(text) ? 'model_unavailable' : null;
}
module.exports = { retryableStatus, cooldownSeconds, isContextOverflow, modelRejection };
