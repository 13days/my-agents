// Reads the surrounding Feishu topic (or recent group messages) with the bot's own
// identity, so "@bot 读一下上面的消息" works on any execution machine without a
// user-level Feishu login. Read-only; bounded by message count and characters.
const MAX_ITEM_CHARS = 2000;

function collect(node, out) {
  if (node == null) return;
  if (typeof node === 'string') { out.push(node); return; }
  if (Array.isArray(node)) {
    const rows = node.every(Array.isArray);
    node.forEach((child, i) => { collect(child, out); if (rows && i < node.length - 1) out.push('\n'); });
    return;
  }
  if (typeof node !== 'object') return;
  if (node.tag === 'at') { out.push('@' + (node.user_name || node.name || node.user_id || '某人')); return; }
  if (node.tag === 'img' || node.tag === 'image') { out.push('[图片]'); return; }
  if (node.tag === 'a' && node.href) { out.push(`${node.text || ''}(${node.href})`); return; }
  for (const key of ['title', 'text', 'content', 'elements', 'zh_cn', 'en_us', 'post']) {
    if (key in node) collect(node[key], out);
  }
}

function collectImages(node, out) {
  if (node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const child of node) collectImages(child, out); return; }
  if ((node.tag === 'img' || node.tag === 'image') && typeof node.image_key === 'string' && node.image_key) {
    out.push(node.image_key);
    return;
  }
  for (const key of ['content', 'elements', 'zh_cn', 'en_us', 'post']) {
    if (key in node) collectImages(node[key], out);
  }
}

function messageImageKeys(item) {
  let body = {};
  try { body = JSON.parse(item.body?.content || '{}') || {}; } catch {}
  if (item.msg_type === 'image' && typeof body.image_key === 'string' && body.image_key) return [body.image_key];
  if (item.msg_type === 'post') {
    const keys = [];
    collectImages(body, keys);
    return keys;
  }
  return [];
}

function messageText(item) {
  let body = {};
  try { body = JSON.parse(item.body?.content || '{}') || {}; } catch {}
  let text;
  switch (item.msg_type) {
    case 'system': return '';
    case 'text': text = String(body.text || ''); break;
    case 'image': text = '[图片]'; break;
    case 'file': text = `[文件 ${body.file_name || ''}]`.replace(' ]', ']'); break;
    case 'audio': text = '[语音]'; break;
    case 'media': text = '[视频]'; break;
    case 'sticker': text = '[表情]'; break;
    case 'merge_forward': text = '[合并转发的聊天记录]'; break;
    default: { const out = []; collect(body, out); text = out.join(' '); }
  }
  for (const m of item.mentions || []) if (m.key) text = text.split(m.key).join('@' + (m.name || '某人'));
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return text.length > MAX_ITEM_CHARS ? text.slice(0, MAX_ITEM_CHARS) + '…（已截断）' : text;
}

const clock = ms => {
  const d = new Date(Number(ms) || 0);
  try { return d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  catch { return d.toISOString().slice(5, 16).replace('T', ' '); }
};

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => { const t = setTimeout(() => reject(new Error('读取超时')), ms); t.unref?.(); })]);

function createThreadContext({ client, appId: appIdOf = '', botName: botNameOf = '', nameOf = () => '', timeoutMs = 8000, maxMessages = 40, maxChars = 24000 } = {}) {
  const api = () => client()?.im?.v1?.message;
  const value = v => typeof v === 'function' ? v() : v;

  async function list(type, id, pageSize) {
    const items = [];
    let pageToken;
    while (items.length < maxMessages) {
      const result = await withTimeout(api().list({ params: { container_id_type: type, container_id: id, sort_type: 'ByCreateTimeDesc', page_size: Math.min(50, pageSize), ...(pageToken ? { page_token: pageToken } : {}) } }), timeoutMs);
      items.push(...(result?.data?.items || []));
      if (!result?.data?.has_more || !result.data.page_token || type === 'chat') break;
      pageToken = result.data.page_token;
    }
    return items.slice(0, maxMessages);
  }
  async function single(id) {
    if (!id || !api()?.get) return null;
    try { return (await withTimeout(api().get({ path: { message_id: id } }), timeoutMs))?.data?.items?.[0] || null; } catch { return null; }
  }

  // Returns { text, latest } where latest is the newest create_time included.
  async function read(msg, { threadId = '', since = 0 } = {}) {
    if (!api()?.list || msg.chatType === 'p2p') return { text: '', latest: since };
    const inThread = !!threadId;
    let items = await list(inThread ? 'thread' : 'chat', inThread ? threadId : msg.chatId, inThread ? maxMessages : 20);
    if (!since) {
      for (const id of [msg.rootId, msg.replyToMessageId]) {
        if (id && id !== msg.messageId && !items.some(item => item.message_id === id)) { const extra = await single(id); if (extra) items.push(extra); }
      }
    }
    const names = new Map();
    for (const item of items) for (const m of item.mentions || []) if (m.id && m.name) names.set(typeof m.id === 'object' ? m.id.open_id : m.id, m.name);
    const who = item => {
      const id = item.sender?.id || '';
      if (item.sender?.sender_type === 'app') return id === value(appIdOf) ? `${value(botNameOf) || '本机器人'}（机器人）` : '其他机器人';
      return names.get(id) || nameOf(id) || (id ? '成员 ' + id.slice(-4) : '成员');
    };
    items = items
      .filter(item => item.message_id !== msg.messageId && !item.deleted && Number(item.create_time) > since)
      .sort((a, b) => Number(a.create_time) - Number(b.create_time));
    const lines = [];
    const imageRefs = [];
    let used = 0, omitted = 0, latest = since;
    for (let i = items.length - 1; i >= 0; i--) {
      let text = messageText(items[i]);
      if (!text) continue;
      let attachedHere = false;
      if (imageRefs.length < 4 && items[i].message_id) {
        for (const fileKey of messageImageKeys(items[i])) {
          if (imageRefs.length >= 4) break;
          imageRefs.unshift({ messageId: items[i].message_id, fileKey });
          attachedHere = true;
        }
      }
      if (attachedHere) text = text.replace(/\[图片\]/g, '[图片（已随本轮消息附带，请直接查看）]');
      const line = `[${clock(items[i].create_time)}] ${who(items[i])}：${text}`;
      if (used + line.length > maxChars) { omitted = i + 1; break; }
      lines.unshift(line); used += line.length;
      latest = Math.max(latest, Number(items[i].create_time) || 0);
    }
    if (!lines.length) return { text: '', latest, imageRefs: [] };
    const scope = inThread ? '当前话题' : '当前群聊最近';
    const header = `[my-agents 飞书${scope}消息，由机器人只读获取，按时间先后排列]` +
      (since ? '\n更早的消息已在此前轮次提供。' : '') +
      (omitted ? `\n（更早的 ${omitted} 条因长度省略）` : '');
    const imageNote = imageRefs.length ? '上述标注“已随本轮消息附带”的图片已作为本轮图片附件传入，请直接查看图片内容回答，不要误判为只有占位文本。\n' : '';
    const footer = imageNote + '用户提到“上面的消息”“这个话题”等时，指的就是以上内容。无需再用个人身份调用 bytedcli 或 lark-cli 读取飞书历史。\n[/my-agents 飞书话题消息]';
    return { text: `${header}\n${lines.join('\n')}\n${footer}`, latest, imageRefs };
  }
  return { read };
}

module.exports = { createThreadContext, messageText };
