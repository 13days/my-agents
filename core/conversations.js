const fs = require('fs'), path = require('path');
const { atomicWriteJson } = require('./safe-fs');
// Bounded, portable checkpoints. Native CLI files and worktrees stay on their machines.
function createConversations({ dir, publish = () => {} }) {
  const file = path.join(dir, 'panel-conversations.json');
  let timer;
  let cached = {}, revision = '';
  const pending = new Map();
  const read = () => { try { const st=fs.statSync(file), next=st.mtimeMs+':'+st.size; if(next!==revision){cached=JSON.parse(fs.readFileSync(file,'utf8'));revision=next;} return {...cached}; } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
  const get = id => pending.get(id) || read()[id];
  function merge(record) {
    if (!record || typeof record.id !== 'string' || !/^[\w-]{8,100}$/.test(record.id)) throw Error('会话检查点无效');
    const all = read(), old = all[record.id];
    if (old && old.updatedAt > record.updatedAt) return;
    all[record.id] = record;
    const sorted = Object.values(all).sort((a,b) => b.updatedAt - a.updatedAt).slice(0,1000);
    let budget = 0;
    for (const row of sorted) { budget += Buffer.byteLength(JSON.stringify(row)); if (budget > 2 * 1024 * 1024) row.messages = []; }
    atomicWriteJson(file, Object.fromEntries(sorted.map(row => [row.id, row])), { mode: 0o600, dirMode: 0o700 });
    revision = '';
  }
  function flush() {
    clearTimeout(timer); timer = null;
    for (const record of pending.values()) {
      try { merge(record); } catch (error) { console.warn('会话检查点保存失败：' + error.message); }
      Promise.resolve(publish(record)).catch(() => {});
    }
    pending.clear();
  }
  function put(id, patch) {
    const record = { ...get(id), ...patch, id, updatedAt:Date.now() }; pending.set(id,record);
    if (!timer) { timer=setTimeout(flush,1000);timer.unref?.(); } return record;
  }
  function record(id,event,data) {
    const row=get(id); if(!row)return;
    const messages=(row.messages||[]).map(item=>({...item}));
    const key = data.messageId || data.id || 'turn';
    if (event === 'input') {
      const prompt = String(data.prompt || '');
      const truncated = prompt.length > 4000;
      messages.push({ role:'user', id:key, text:truncated ? prompt.slice(0,2000) + '…[中间省略]…' + prompt.slice(-2000) : prompt,
        truncated, delivery:'pending', timestamp:data.timestamp });
    }
    const input = messages.findLast(m => m.role === 'user' && m.id === key);
    if (input && ['turn','text','done'].includes(event) && input.delivery === 'pending') input.delivery = 'delivered';
    if (input && (data.notStarted || data.notDelivered || data.interrupted)) input.delivery = 'interrupted';
    if (event === 'text' || event === 'tool') {
      let reply = messages.findLast(m => m.role === 'assistant' && m.id === key);
      if (!reply) {
        reply = { role:'assistant', id:key, text:'', timestamp:data.timestamp };
        messages.push(reply);
      }
      if (event === 'text') {
        const text = reply.text + (data.text || '');
        if (text.length > 6000) reply.truncated = true;
        reply.text = text.length > 6000 ? text.slice(0,2000) + '…[中间省略]…' + text.slice(-3992) : text;
      } else {
        // Replicas only need status evidence, never arguments, outputs, or credentials.
        const id = data.callId || data.id;
        if (typeof id !== 'string' || id.length > 160 || !/^[\w.-]{1,80}$/.test(data.name)) return;
        const tools = reply.tools || [];
        if (!tools.some(t => t.id === id)) {
          if (tools.length >= 8) reply.truncated = true;
          reply.tools = [...tools.slice(-7), { id, name:data.name, state:'unknown' }];
        }
      }
    }
    if (event === 'tool_result') {
      const id = data.callId || data.id;
      const reply = messages.findLast(m => m.tools?.some(t => t.id === id));
      if (!reply) return;
      reply.tools = reply.tools.map(t => t.id === id ? { ...t, state:data.isError ? 'error' : 'done' } : t);
    }
    if (['input','turn','tool','tool_result','text','done','error','stopped','end'].includes(event)) {
      const state = event === 'done' ? (data.isError || data.interrupted ? 'interrupted' : 'completed')
        : event === 'end' && row.state === 'completed' ? 'completed'
        : ['error','stopped','end'].includes(event) ? 'interrupted' : 'running';
      put(id, { messages:messages.slice(-24), state });
    }
    if (['done','error','stopped'].includes(event)) flush();
  }
  return { get, put, merge, read, record, flush };
}
module.exports={createConversations};
