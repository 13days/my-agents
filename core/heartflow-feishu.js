const { execFile } = require('node:child_process');
const { findLarkCLI } = require('../lark-setup');

function needsPersonalLogin(error) {
  return error?.code === 'LARK_AUTH' || /invalid_grant|\b20064\b|refresh[_ ]token.{0,90}(?:revoked|invalid|expired)|need_user_authorization/i.test(String(error?.message || error));
}

// CLI diagnostics can contain response bodies, identifiers or authorization URLs.
function readError(error, detail) {
  if (error?.code === 'ENOENT') return Error('未找到 lark-cli，请安装 @larksuite/cli 后重试');
  const message = [detail?.type, detail?.subtype, detail?.code, detail?.message].join(' ');
  if (/page[ _-]?token/i.test(message) && /invalid|expired|失效|无效/i.test(message)) return Error('page_token invalid');
  if (needsPersonalLogin(message) || /\bauth\b|unauthenticated|not logged in|user_access_token|token expired|99991668|99991677|230027|99991676|99991679/i.test(message)) {
    return Object.assign(Error('请在运行助理的机器上用 lark-cli auth login 完成个人授权'), {code:'LARK_AUTH'});
  }
  if (/permission|scope|99991672|权限/i.test(message)) return Error('飞书应用或个人授权缺少读取权限，请核对助理所需权限');
  return Error(error?.killed ? 'lark-cli 读取超时' : 'lark-cli 读取失败，请检查应用配置、网络和个人授权');
}
const paging = token => ({page_size:50, ...(token && {page_token:token})});
const iso = seconds => new Date(seconds * 1000).toISOString().replace('.000Z','Z');
function items(data) {
  if (!Array.isArray(data.items)) throw Error('飞书未返回有效列表');
  return data.items;
}
function pageOf(data, messages) {
  if (data.has_more && !data.page_token) throw Error('飞书分页游标缺失');
  return {messages,has_more:!!data.has_more,page_token:data.page_token};
}
function createPersonalFeishu({ cli = findLarkCLI() || process.env.LARK_CLI || 'lark-cli', execute = execFile } = {}) {
  function call(args) {
    return new Promise((resolve,reject) => execute(cli,[...args,'--as','user','--json'],
      {timeout:45000,maxBuffer:8*1024*1024,windowsHide:true},(error,stdout,stderr)=>{
        let result;
        for (const stream of [stdout,stderr]) {
          try { result=JSON.parse(stream); break; } catch {}
        }
        if (error || !result?.ok || result.identity !== 'user' || !result.data) return reject(readError(error,result?.error));
        resolve(result.data);
      }));
  }
  // Use raw message endpoints: shortcut output rounds timestamps to minutes
  // and collapses parent_id into thread_id. Neither is safe for incremental sync.
  const api = (path, params = {}, body) => call(['api',body ? 'POST' : 'GET','/open-apis/'+path,
    '--params',JSON.stringify(params),...(body ? ['--data',JSON.stringify(body)] : [])]);
  async function identity() {
    const {open_id,name} = await api('authen/v1/user_info');
    if (!open_id) throw Error('无法确认当前飞书用户身份');
    return {user:{open_id,name}};
  }
  async function messages(ids) {
    if (!ids.length) return {messages:[]};
    const data = await api('im/v1/messages/mget',{message_ids:ids,with_sender_name:true});
    return {messages:items(data)};
  }
  async function recent(floor,upper,token) {
    const time_range = {start_time:iso(Math.floor(floor/1000)),end_time:iso(Math.ceil(upper/1000))};
    const data = await api('im/v1/messages/search',paging(token),{query:'',filter:{time_range}});
    const ids = items(data).map(item=>item.meta_data?.message_id);
    if (!ids.length) return pageOf(data,[]);
    if (ids.some(id=>!id)) throw Error('飞书搜索未返回有效消息 ID');
    const rows = (await messages(ids)).messages;
    const found = new Map(rows.map(m=>[m.message_id,m]));
    if (ids.some(id=>!found.has(id))) throw Error('飞书消息详情不完整，保留同步进度');
    const chat_ids = [...new Set(rows.map(m=>m.chat_id).filter(Boolean))];
    const chats = new Map();
    if (chat_ids.length) {
      const info = await api('im/v1/chats/batch_query',{user_id_type:'open_id'},{chat_ids});
      for (const chat of items(info)) chats.set(chat.chat_id,chat);
    }
    return pageOf(data,ids.map(id=>{
      const m=found.get(id), chat=chats.get(m.chat_id);
      return {...m,chat_type:chat?.chat_mode || m.chat_type,chat_default_name:chat?.name || m.chat_default_name};
    }));
  }
  return {
    identity, recent, messages,
    async checkReactionIdentity(selfId) {
      if (!selfId || (await identity()).user.open_id !== selfId) throw Error('表情读取身份与消息来源不同，请检查 lark-cli 当前应用和用户');
    },
    reactions:(id,token)=>api('im/v1/messages/'+encodeURIComponent(id)+'/reactions',{user_id_type:'open_id',...paging(token)}),
    async search(query) {
      const result=await call(['im','+chat-search','--query='+String(query).slice(0,100)]);
      if (result.chats === null && result.total === 0) return {items:[]};
      if (!Array.isArray(result.chats)) throw Error('飞书未返回聊天列表');
      return {items:result.chats.map(({chat_id,name,chat_name})=>({chat_id,name:name || chat_name || chat_id}))};
    },
    async page(chatId,token) {
      const data=await api('im/v1/messages',{container_id_type:'chat',container_id:chatId,sort_type:'ByCreateTimeDesc',with_sender_name:true,...paging(token)});
      return pageOf(data,items(data));
    },
  };
}
function normalizeMessage(m) {
  let body;try{body=JSON.parse(m.body?.content || '{}');}catch{body={text:m.body?.content || ''};}
  function extract(x) { if(typeof x==='string')return x; if(Array.isArray(x))return x.map(extract).filter(Boolean).join('\n'); if(!x || typeof x!=='object')return ''; if(x.text)return x.text; if(x.tag==='img')return '[图片，需查看原消息]'; if(x.title || x.content)return [x.title,extract(x.content)].filter(Boolean).join('\n'); return Object.values(x).map(extract).filter(Boolean).join('\n'); }
  let text=extract(body); for(const mention of m.mentions || [])text=text.split(mention.key).join('@'+mention.name);
  return {identityEnriched:true,mentionNames:(m.mentions||[]).filter(x=>x.id&&x.name).map(x=>({id:typeof x.id==='object'?x.id.open_id:x.id,name:x.name})),id:m.message_id,chatId:m.chat_id,chatName:m.chat_default_name || m.chat_id,chatType:m.chat_type,senderId:m.sender?.id || '',senderType:m.sender?.sender_type || m.sender?.type || '',senderName:m.sender?.name || m.sender?.sender_name || m.sender?.id || '',text:text.slice(0,16000),type:m.msg_type,deleted:!!m.deleted,createdAt:Number(m.create_time),updatedAt:Number(m.update_time || m.create_time),parentId:m.parent_id || '',threadId:m.thread_id || m.root_id || '',mentions:(m.mentions||[]).map(x=>x.id),chatUrl:'https://applink.feishu.cn/client/chat/open?openChatId='+encodeURIComponent(m.chat_id)};
}
module.exports={createPersonalFeishu,normalizeMessage,needsPersonalLogin};
