// Both classifiers use the panel's existing Responses proxy without execution tools.
function createJsonModel({ url, token, instructions, maxOutputTokens, defaultModel, fetchImpl = fetch }) {
  return async function analyze(context, configuredModel, options = {}) {
    if (!configuredModel && !defaultModel) throw Error('请配置分析模型或账号池默认模型');
    const model = configuredModel || await defaultModel();
    const headers = { authorization:'Bearer ' + token, 'content-type':'application/json' };
    if (!configuredModel && model) headers['x-my-agents-default-model'] = model;
    const response = await fetchImpl(url, {
      method:'POST', headers, signal:options.signal || AbortSignal.timeout(90000),
      body:JSON.stringify({ model, store:false, stream:true, instructions,
        max_output_tokens:options.maxOutputTokens || maxOutputTokens,
        input:[{role:'user',content:[{type:'input_text',text:JSON.stringify(context)}]}],
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const reason = String(body.error?.message || body.detail || '').slice(0, 500);
      throw Error('模型请求失败 HTTP ' + response.status + (reason ? '：' + reason : ''));
    }

    const reader = response.body.getReader(), decoder = new TextDecoder();
    let pending = '', output = '', bytes = 0, usage = null;
    function consume(line) {
      if (!line.startsWith('data:') || line === 'data: [DONE]') return;
      let event;
      try { event = JSON.parse(line.slice(5)); } catch { return; }
      if (event.response?.usage) { usage = event.response.usage; options.onUsage?.(usage); }
      if (event.type === 'response.incomplete') throw Error('模型输出达到上限，未保存不完整判断');
      if (event.type === 'error' || event.type === 'response.failed') throw Error('模型分析失败');
      if (event.type === 'response.output_text.delta') output += event.delta || '';
      if (event.type === 'response.completed' && !output) {
        output = (event.response?.output || []).flatMap(item => item.content || []).map(part => part.text || '').join('');
      }
    }
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) { consume((pending + decoder.decode()).trim()); break; }
        bytes += value.length;
        if (bytes > 2 * 1024 * 1024) throw Error('模型输出过大');
        const lines = (pending + decoder.decode(value, { stream:true })).split('\n');
        pending = lines.pop();
        for (const line of lines) consume(line.trim());
      }
    } finally { await reader.cancel().catch(() => {}); }

    let result;
    try { result = JSON.parse(output.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '')); }
    catch { throw Error('模型未返回有效建议，请重试分析'); }
    return {model, usage, result};
  };
}
module.exports = { createJsonModel };
