// This is the wire contract published by each installed panel. Paths are relative to /api/.
// Pairing transport is available before a bearer has been presented.
const pairingRoutes = { redeem:'agent-access/redeem', proof:'agent-access/endpoint-proof' };
const operations = [];
function group(area, rows) {
  for (const [name, method, path, summary, input = '', access = 'manage'] of rows) {
    operations.push({ name: area + '.' + name, method, path, summary, input, access });
  }
}
group('panel', [
  ['health','GET','health','运行版本、集群与任务状态','','read'],
  ['clean','POST','health/clean','执行磁盘清理'],
  ['settings','GET','panel-config','读取面板偏好'], ['configure','PUT','panel-config','更新面板偏好','JSON 配置对象'],
  ['views','GET','agent-views','网页工作区和交互视图链接','','read'],
  ['login-link','POST','panel-access-link','生成一次性浏览器登录链接','','owner'],
  ['export','GET','export','导出配置包','?scope','owner'], ['import','POST','import','导入配置包','完整的配置包','owner'],
]);
group('access', [
  ['list','GET','agent-access','列出 Agent 授权及历史接入面板 machineIds','?machineId（配对地址目标）, fresh=1（读取主节点）','owner'],
  ['pair','POST','agent-access/pair','签发十分钟单次配对码','name, role (read/project/manage), workspaceId (project)','owner'],
  ['revoke','DELETE','agent-access/:id','撤销此面板上的配对或授权','','owner'],
]);
group('sessions', [
  ['find','GET','agent-sessions','按标题、项目、引擎、机器和多个标签查找会话','?q, tag (可重复), engine, machineId, cachedPeers, limit, offset','project'],
  ['list','GET','sessions','列出会话和标签','?q, cachedPeers','read'],
  ['get','GET','sessions/:id','会话详情','','read'],
  ['messages','GET','sessions/:id/messages','读取对话消息','?source=transcript, before, since, limit','project'],
  ['artifacts','GET','sessions/:id/links','读取已保存产物','','project'],
  ['replay','GET','sessions/:id/replay','读取含工具调用的回放'],
  ['rename','PATCH','sessions/:id','重命名','title'], ['delete','DELETE','sessions/:id','删除会话'],
  ['pin','PUT','sessions/:id/pin','置顶或取消','pinned:boolean'], ['favorite','PUT','sessions/:id/favorite','加入或移出收藏','favorite:boolean'],
]);
group('tags', [['list','GET','session-tags','列出标签及会话绑定','','read'],['edit','POST','session-tags','新建、改名、删除或绑定标签','action, id, name, sessions[]']]);
group('search', [['messages','GET','search','跨项目搜索历史问答','?q (必填), engine, before','read']]);
group('jobs', [
  ['submit','POST','agent-jobs','后台启动或接续并返回持久任务标识','prompt, messageId (重试键), sessionId?, engine?, machineId?, workspaceId?, cwd?, model?, worktree?','project'],
  ['show','GET','agent-jobs/:id','读取指定任务的状态及会话链接','','project'],
  ['result','GET','agent-jobs/:id/result','读取指定一轮的答复、错误和产物','?messageId (默认首轮)','project'],
  ['events','GET','agent-jobs/:id/events','分页读取指定任务持久事件','?after (数字游标), limit','project'],
  ['input','POST','agent-jobs/:id/input','向同一运行中的任务补充消息','prompt, messageId, mode? (insert/queue/steer)','project'],
  ['stop','POST','agent-jobs/:id/stop','按任务标识停止对应执行','','project'],
  ['list','GET','tasks','列出任务和准备中的执行','','read'],
]);
group('chat', [
  ['start','POST','chat','启动会话并订阅 SSE','prompt, messageId, sessionId?, engine?, cwd?, machineId?'],
  ['active','GET','chat/status','查看运行中会话','','read'], ['watch','GET','chat/:id/events','流式跟踪现有会话','?after=jobId:seq'],
  ['send','POST','chat/:id/input','向运行中的会话插入或排队补充消息','prompt, messageId, mode?, jobId?'],
  ['stop','POST','chat/:id/stop','停止指定会话','jobId?, messageId?, nativeAttached?'],
  ['permission','POST','chat/:id/permission','回答引擎的审批请求','id, behavior'],
  ['clear-pending','POST','chat/:id/clear-pending','清理待接收输入','ids[]'],
]);
group('workspaces', [
  ['list','GET','workspaces','已配置的项目、机器和目录'],['save','PUT','workspaces','更新项目映射或默认目录','projects[], previousProjects? | directory | defaultMachine'],
  ['browse','GET','workspaces/directories','浏览执行机器文件夹','?machineId, path, hidden, offset'],
  ['check','GET','workspaces/check','检查执行目录或会话','?machineId, workspaceId, path, sessionId, engine'],
  ['projects','GET','projects','已知的项目目录','','read'],['choose','POST','choose-folder','在面板所在电脑打开目录选择器'],
]);
group('machines', [
  ['list','GET','nodes','机器、连接状态和节点接入信息','','owner'],['add','POST','nodes','保存节点连接','id, label, ssh, command'],
  ['provision','POST','nodes/provision','通过 SSH 接入机器','ssh, label?'],['remove','DELETE','nodes/:id','移除节点'],
  ['reconnect','POST','nodes/:id/reconnect','重新连接节点'],
]);
group('cluster',[['status','GET','cluster','集群成员、选举与服务状态'],['transfer','POST','cluster/transfer','移交 IM 主节点','target']]);
group('engines',[['list','GET','engines','当前可用引擎、机器与能力','','read'],['claude','GET','claude','Claude Code 安装状态'],['codex','GET','codex','Codex 安装状态']]);
group('accounts', [
  ...['claude','codex'].flatMap(engine => [
    [engine,'GET','accounts/'+engine,'列出 '+engine+' 账号','?refresh'],
    [engine+'-check','POST','accounts/'+engine+'/check','检查账号及可用模型','accountId'],
    [engine+'-import','POST','accounts/'+engine,'导入授权','auth?, name?'],
    [engine+'-proxy','POST','accounts/'+engine+'/proxy','配置代理账号','url, token, name?'],
    [engine+'-route','PUT','accounts/'+engine+'/routing','更新账号路由','mode, selected?'],
    [engine+'-edit','PUT','accounts/'+engine+'/:id','修改账号','账号配置对象'],
    [engine+'-remove','DELETE','accounts/'+engine+'/:id','移除账号'],
  ]),
  ['signin','POST','signin','开始、完成或取消订阅登录','engine | id, code | id, cancel'],
  ['signin-status','GET','signin/:id','查询订阅登录进度'],
  ['usage','GET','account-usage','按账号统计用量','?engine, limit'],
]);
group('proxy', [
  ['status','GET','proxy','账号代理状态'], ['save','PUT','proxy','保存代理设置','mode, accounts, selected?'],
  ['sessions','GET','proxy/sessions','会话的账号路由'], ['pin','PUT','proxy/sessions/:id','指定会话账号','engine, accountId'],
  ['models','GET','proxy/models','探测可用模型','?engine, accountId, sessionId, refresh'],
  ['defaults','GET','proxy/default-models','各引擎默认模型'], ['default','PUT','proxy/default-models','设置默认模型','engine, model'],
  ['statusline','GET','proxy/statusline','当前路由与模型','?sessionId, clientModel'],
  ['import','POST','proxy/import','导入已有终端代理配置'], ['setup','POST','proxy/setup','安装代理集成'], ['reset','POST','proxy/reset','复位代理配置'],
  ['codex-bridge','GET','codex-bridge','读取订阅代理接入信息','','owner'], ['deepseek','GET','deepseek-provider','读取 Harness 代理接入信息','','owner'],
]);
group('codex', [
  ['configure','PUT','codex','更新 Codex 面板设置','capture'], ['profile','POST','codex/profile','配置 Codex profile','JSON 配置'],
  ['terminal','GET','codex/terminal','查看终端集成'],['set-terminal','PUT','codex/terminal','开启或关闭终端集成','enabled'],
  ['stats','GET','codex/stats','Codex 使用统计','?machineId','read'],
]);
group('im',[['runtime','GET','im-runtime','聊天软件的运行设置'],['configure','PUT','im-runtime','设置接收、保活与自启','nativeAutoAccept?, keepAwake?, autoStart?']]);
group('feishu', [
  ['status','GET','feishu','机器人、连接与访问设置'],['configure','PUT','feishu','修改飞书配置','机器人与访问配置对象'],
  ['messages','GET','feishu/messages','机器人收到的消息','?before, userId, chatId'],
  ['refresh-contacts','POST','feishu/contacts/refresh','刷新联系人'],['label-contact','POST','feishu/contacts/label','标记联系人','id, label'],
  ['repair-card','POST','feishu/repair-card','修复卡片','消息定位对象'],['reply','POST','feishu/reply','向指定回复上下文发消息','token, text | card'],
  ['remove','DELETE','feishu/bots/:id','移除机器人'],['secret','POST','feishu/secret','取回应用密钥','','owner'],
  ['setup','POST','feishu/setup','扫码接入或修复回调','domain?, recover?, cancel?, repairCallbacks?'],
  ['pair','POST','feishu/pairing','生成飞书配对命令'],['connect','POST','feishu/connect','启动网关连接'],
]);
group('wecom',[['status','GET','wecom','企业微信机器人状态'],['configure','PUT','wecom','更新机器人设置','企微配置对象'],['models','GET','wecom/models','查询可用模型','?engine, machineId']]);
group('assistant', [
  ['status','GET','heartflow','助理已读内容、建议与执行情况','?revision'],
  ['identity','GET','heartflow/identity','个人飞书授权状态'],['chats','GET','heartflow/chats','搜索关注范围','?q'],
  ['sessions','GET','heartflow/sessions','查找建议可续接的会话','?q'],
  ...[['config','更新助理配置','配置对象'],['sync','增量读取消息'],['analyze','分析待处理消息'],['matters','编辑事项','事项对象'],
    ['drafts','保存草稿','草稿对象'],['organize','合并或拆分建议','proposals, splitIds'],['reconcile','核对投递结果']].map(([n,s,b])=>[n,'POST','heartflow/'+n,s,b]),
  ...[['review','处理建议','action, sessionId?'],['feedback','记录核对反馈','反馈对象'],['learning','调整学习记录','enabled']].map(([n,s,b])=>[n,'POST','heartflow/'+n+'/:id',s,b]),
]);
group('updates',[['status','GET','updates','当前安装与更新状态','','read'],['check','POST','updates/check','检查 GitHub / npm'],['apply','POST','updates/apply','安排空闲时更新','target']]);
group('usage', ['stats','usage','wrapped','voyage','statusline','live'].map(n=>[n,'GET',n,'读取 '+n+' 用量或回顾',n==='wrapped'?'?machineId, days':['stats','voyage'].includes(n)?'?machineId':'','read']));
group('reports', [
  ['machines','GET','reports/machines','列出各电脑及支持的报告','','read'],
  ['live','GET','reports/live','查看指定电脑今日 Claude 用量快照','?machineId','read'],
  ['budget','PUT','reports/budget','调整指定面板的每日费用提醒','dailyBudget；?machineId'],
  ['rate','PUT','reports/rate','设置工作报告的每百万 Token 参考价（USD），remove 为 true 时恢复默认','model, inputUsd?, cachedUsd?, outputUsd?, remove?；?machineId'],
  ['work','GET','reports/work','按工作项查看指定电脑、项目和周期的 Token 与估算费用','?machineId, days, project, engine, sort, offset, limit','read'],
  ['activity','GET','reports/activity','按最近活动查看电脑上的对话','?machineId, since, project, engine, offset, limit','read'],
]);
group('diagnostics',[['list','GET','inspector','列出请求诊断','?machineId, since'],['get','GET','inspector/:id','查看一次请求','?machineId'],['navigation','GET','inspector/:id/navigation','定位诊断会话','?machineId'],['clear','DELETE','inspector','清空请求记录','?machineId'],['clear-archive','DELETE','inspector/archive','清空旧归档','?machineId']]);
group('toolbox', [
  ['machines','GET','toolbox/machines','列出各电脑的默认引擎、工具类型与项目范围'],
  ['list','GET','toolbox/list','查看指定电脑的工具','?machineId, engine, workspaceId, kind'],
  ['get','GET','toolbox/get','阅读指定电脑的工具详情','?machineId, engine, workspaceId, kind, key'],
]);
for (const type of ['commands','skills','agents','workflows','plugins','config']) {
  const rows = [['list','GET',type,'列出 '+type,'?engine, scope'],['get','GET',type+'/:key','读取资源','?engine, scope']];
  if (!['plugins','config'].includes(type)) rows.push(['create','POST',type,'新建资源','name, content；?engine, scope']);
  if (type!=='plugins') rows.push(['edit','PUT',type+'/:key','修改资源内容','content；?engine, scope']);
  if (type!=='config') rows.push(['remove','DELETE',type+'/:key','移除资源','?engine, scope']);
  group(type, rows);
}

function allowed(op, role) {
  if (role === 'owner') return true;
  if (role === 'manage') return op.access !== 'owner';
  if (role === 'read') return op.access === 'read' || ['sessions.find','sessions.messages','sessions.artifacts','jobs.show','jobs.result','jobs.events'].includes(op.name);
  return role === 'project' && op.access === 'project';
}
const matchers = operations.map(op => ({ op, parts: op.path.split('/') }));
function match(method, path) {
  const parts = path.split('/');
  return matchers.find(row => row.op.method === method && row.parts.length === parts.length &&
    row.parts.every((part,i) => part === parts[i] || part.startsWith(':') && parts[i] && !/%2f|%5c/i.test(parts[i])))?.op;
}
module.exports = { operations, allowed, match, pairingRoutes };
