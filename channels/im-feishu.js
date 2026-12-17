// Shared with the injectable channel factory. Only credentials and the domain
// selector cross IPC; callers can't supply an HTTP endpoint, logger or policy.
function channelOptions({ appId, appSecret, domain }) {
  return {
    appId, appSecret, domain: domain === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn',
    includeRawEvent: true,
    policy: { dmMode: 'open', requireMention: false, respondToMentionAll: true },
    safety: { chatQueue: { enabled: false }, batch: { text: { delayMs: 0, longDelayMs: 0, maxMessages: 1 }, media: { delayMs: 0, maxItems: 1 } } },
    wsConfig: { pingTimeout: 20 }, handshakeTimeoutMs: 12000,
    // A lost HTTP response does not mean the message wasn't delivered.
    outbound: { streamThrottleMs: 1200, retry: { maxAttempts: 1 } },
  };
}

// SDK resources are single-use wrappers with functions (not IPC values). Bound
// the read in the worker, before allocating a copy in the execution process.
async function readImage(resource) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of resource.getReadableStream()) {
    bytes += chunk.length;
    if (bytes > 5 * 1024 * 1024) throw Object.assign(new Error(), { code: 'IMAGE_LIMIT' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function createFeishuTransport(config, active, emit) {
  const sdk = require('@larksuiteoapi/node-sdk');
  const abort = new AbortController();
  // The SDK does asynchronous token acquisition before the actual API call,
  // including during reconnect. Fence both stages, not just the IPC request.
  async function request(options) {
    if (!active()) throw new Error();
    const result = await sdk.defaultHttpInstance.request({ timeout: 15000, ...options, signal: abort.signal });
    if (!active()) throw new Error();
    return result;
  }
  const channel = sdk.createLarkChannel({
    ...channelOptions(config), cache: new sdk.DefaultCache(),
    httpInstance: { request, post: (url, data, options) => request({ ...options, method: 'post', url, data }) },
    loggerLevel: sdk.LoggerLevel.error,
    // SDK errors can contain axios requests, authorization headers and WS URLs.
    logger: { error() {}, warn() {}, info() {}, debug() {}, trace() {} },
  });
  const { message, messageResource, chatMembers } = channel.rawClient.im.v1;
  const user = channel.rawClient.contact.v3.user;
  function snapshot() {
    const { openId, name } = channel.botIdentity || {};
    const { state, lastConnectTime, nextConnectTime, reconnectAttempts } = channel.getConnectionStatus() || {};
    return { bot: { openId, name }, status: { state, lastConnectTime, nextConnectTime, reconnectAttempts } };
  }
  // SDK raw envelopes also contain verification tokens. Business code only
  // needs sender/message metadata and the otherwise missing card form fields.
  function safeMessage({ raw, ...event }) {
    const { sender, message } = raw?.event || raw || {};
    return { ...event, raw: { sender, message } };
  }
  channel.on('message', event => emit('message', safeMessage(event)));
  channel.on('cardAction', ({ raw, ...event }) => {
    const form_value = (raw?.event || raw)?.action?.form_value;
    emit('cardAction', { ...event, raw: { action: { form_value } } });
  });
  channel.on('error', () => emit('error'));
  channel.on('reconnecting', () => emit('reconnecting'));
  channel.on('reconnected', () => emit('reconnected'));

  // Do not pass through arbitrary SDK options, URLs, upload sources, headers,
  // or dynamically resolve a dotted method supplied by the caller.
  const id = value => {
    if (typeof value !== 'string' || !/^[\w-]{1,512}$/.test(value)) throw new Error();
    return value;
  };
  async function invoke(method, [a, b, opts]) {
    const path = a?.path, params = a?.params, data = a?.data;
    switch (method) {
      case 'send': {
        const type = ['post', 'card', 'text', 'markdown'].find(key => b?.[key] != null);
        if (!type) throw new Error();
        return channel.send(id(a), { [type]: b[type] }, { replyTo: opts?.replyTo && id(opts.replyTo), replyInThread: !!opts?.replyInThread });
      }
      case 'getChatInfo': return channel.getChatInfo(id(a));
      case 'addReaction': return channel.addReaction(id(a), id(b));
      case 'removeReaction': return channel.removeReaction(id(a), id(b));
      case 'updateCard': return channel.updateCard(id(a), b);
      case 'normalize': return safeMessage(await sdk.normalize(a, { botIdentity: channel.botIdentity, includeRaw: true }));
      case 'image': return readImage(await messageResource.get({ path: { message_id: id(path.message_id), file_key: id(path.file_key) }, params: { type: 'image' } }));
      case 'user': return user.get({ path: { user_id: id(path.user_id) }, params: { user_id_type: 'open_id' } });
      case 'members': return chatMembers.get({ path: { chat_id: id(path.chat_id) }, params: {
        member_id_type: 'open_id', page_size: 100, page_token: params?.page_token,
      } });
      case 'list': {
        const { container_id_type, container_id, start_time, sort_type, page_size, page_token } = params;
        if (!['chat', 'thread'].includes(container_id_type)) throw new Error();
        return message.list({ params: { container_id_type, container_id: id(container_id), start_time, sort_type, page_size, page_token } });
      }
      case 'get': return message.get({ path: { message_id: id(path.message_id) }, params: { card_msg_content_type: params?.card_msg_content_type } });
      case 'patch': return message.patch({ path: { message_id: id(path.message_id) }, data: { content: data.content } });
      case 'reply': return message.reply({ path: { message_id: id(path.message_id) }, data: {
        msg_type: 'interactive', content: data.content, reply_in_thread: !!data.reply_in_thread, uuid: data.uuid,
      } });
      default: throw new Error();
    }
  }
  return {
    snapshot, invoke, connect: () => channel.connect(),
    async close() {
      abort.abort();
      // In SDK 1.76 disconnect() is a no-op during the initial handshake, and
      // reconnect may still have a socket in flight. In that case the worker
      // must exit; the controller waits for exit before acknowledging a fence.
      const client = channel.rawWsClient;
      if (client) {
        const state = channel.getConnectionStatus()?.state;
        if (!['connected', 'failed', 'idle'].includes(state)) throw new Error();
        const socket = client.wsConfig.getWSInstance();
        if (!socket && state === 'connected') throw new Error();
        // close(force) detaches all listeners before calling terminate(). Only
        // install our close observer afterwards; the worker bounds this wait.
        client.close({ force: true });
        if (socket && socket.readyState !== socket.CLOSED) await new Promise(resolve => socket.once('close', resolve));
      }
      if (channel.connected) await channel.disconnect();
      else await channel.safety.dispose(); // SDK 1.76 leaks sweepers on failed connect.
    },
  };
}
module.exports = { channelOptions, createFeishuTransport };
