const test = require('node:test');
const assert = require('node:assert/strict');
const { createPersonalFeishu, normalizeMessage, needsPersonalLogin } = require('../core/heartflow-feishu');
const row = {message_id:'om_a',chat_id:'oc_a',create_time:'1798098000123',sender:{id:'ou_a',sender_name:'张三',sender_type:'user'},msg_type:'text',body:{content:'{"text":"测试"}'}};
function fixture(...responses) {
  const calls = [];
  const source = createPersonalFeishu({cli:'lark-cli',execute(cli,args,options,cb) {
    assert.equal(cli,'lark-cli');
    assert.equal(args[args.indexOf('--as')+1],'user');
    assert.ok(args.includes('--json'));
    assert.ok(!options.shell);
    calls.push(args);
    const data = responses.shift();
    if (data instanceof Error) return cb(data,'',data.message);
    cb(null,JSON.stringify({ok:true,identity:'user',data}));
  }});
  return {calls,source};
}
const field = (args,key) => JSON.parse(args[args.indexOf(key)+1]);
test('限定时间搜索，按原始 ID 批量补齐私聊群聊，保留分页和毫秒时间',async()=>{
  const {calls,source}=fixture({items:[{meta_data:{message_id:'om_a'}}],has_more:true,page_token:'next'},
    {items:[row]},{items:[{chat_id:'oc_a',chat_mode:'group',name:'群'}]});
  const result=await source.recent(10001,20001,'cursor');
  assert.deepEqual(calls[0].slice(0,3),['api','POST','/open-apis/im/v1/messages/search']);
  assert.deepEqual(field(calls[0],'--params'),{page_size:50,page_token:'cursor'});
  assert.deepEqual(field(calls[0],'--data'),{query:'',filter:{time_range:{start_time:'1970-01-01T00:00:10Z',end_time:'1970-01-01T00:00:21Z'}}});
  assert.deepEqual(field(calls[1],'--params').message_ids,['om_a']);
  assert.equal(result.page_token,'next');
  assert.equal(result.has_more,true);
  const m=normalizeMessage(result.messages[0]);
  assert.equal(m.senderName,'张三'); assert.equal(m.chatName,'群'); assert.equal(m.createdAt,1798098000123);
});
test('身份只返回必要字段，手选历史、引用、聊天搜索及表情都指定个人身份',async()=>{
  const {calls,source}=fixture({open_id:'ou_a',name:'A',union_id:'private'}, {items:[row]}, {items:[row]}, {chats:[{chat_id:'oc_a',name:'群'}]}, {items:[]});
  assert.deepEqual(await source.identity(),{user:{open_id:'ou_a',name:'A'}});
  assert.equal((await source.page('oc_a','next')).messages[0].message_id,'om_a');
  assert.equal(field(calls[1],'--params').page_token,'next');
  assert.equal(field(calls[1],'--params').sort_type,'ByCreateTimeDesc');
  assert.equal((await source.messages(['om_a'])).messages.length,1);
  assert.equal((await source.search('群')).items[0].name,'群');
  await source.reactions('om_a','r2');
  assert.equal(field(calls[4],'--params').page_token,'r2');
  assert.equal(calls[4][2],'/open-apis/im/v1/messages/om_a/reactions');
});
test('错误不透传凭据，授权失效、分页失效、消息缺失均不伪装空页',async()=>{
  const auth=Error(JSON.stringify({ok:false,error:{type:'auth',message:'need_user_authorization secret'}}));
  await assert.rejects(fixture(auth).source.identity(),e=>needsPersonalLogin(e)&&!e.message.includes('secret'));
  await assert.rejects(fixture(Error('{"error":{"message":"invalid page_token secret"}}')).source.recent(1,2),/page_token invalid/);
  await assert.rejects(fixture({items:[{meta_data:{message_id:'om_a'}}]},{items:[]}).source.recent(1,2),/详情/);
  await assert.rejects(fixture({}).source.page('oc_a'),/列表/);
  await assert.rejects(fixture({open_id:'ou_b'}).source.checkReactionIdentity('ou_a'),/不同/);
  assert.equal((await fixture({items:[],has_more:false}).source.recent(1,2)).messages.length,0);
});
test('公开 CLI 无搜索结果时返回 null 聊天列表',async()=>{
  assert.deepEqual(await fixture({chats:null,total:0}).source.search('empty'),{items:[]});
});
