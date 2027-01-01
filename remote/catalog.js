// This is the wire contract published by each installed panel. Paths are relative to /api/.
// Pairing transport is available before a bearer has been presented.
const pairingRoutes = { redeem:'agent-access/redeem', proof:'agent-access/endpoint-proof' };
const PROTOCOL = Object.freeze({ name: 'my-agents-remote', major: 1, minor: 1 });
const GRANT_ROLES = Object.freeze(['read', 'projects', 'project', 'manage']);
const operations = [];

const preferenceFields = {
  engine: { type:'string', enum:['claude','codex'] },
  model: { type:'string', description:'省略保留，空字符串清除' },
  effort: { type:'string', enum:['','low','medium','high','xhigh'], description:'省略保留，空字符串恢复继承' },
};
const relayFields = { origin:{type:'string'}, token:{type:'string',writeOnly:true,minLength:32,maxLength:128} };
const shareHost = {type:'string',description:'同集群的执行机器 ID，按 list.hosts 或 hosted[].machineId 指定，省略表示当前面板'};
const directSend = {type:'boolean',description:'仅 write 成员。true 允许今后的消息直接使用分享方的原会话工具权限和额度，false 逐条确认。不会处理已提交的消息'};
const shareInput = { type:'string', writeOnly:true, maxLength:1100, description:'完整分享链接，兼容旧版专用码，不接受 8 位身份核对码' };
const SCHEMAS = {
  'collaboration.relay-test': { type:'object', required:['origin'], properties:relayFields },
  'collaboration.relay-save': { type:'object', required:['origin','token'], properties:relayFields },
  'collaboration.relay-disable': { type:'object', required:['confirm'], properties:{confirm:{type:'boolean',const:true}} },
  'collaboration.invite': { type:'object', required:['sessionId','role'], properties:{
    machineId:shareHost, sessionId:{type:'string'}, title:{type:'string',maxLength:100}, origin:{type:'string'},
    role:{type:'string',enum:['view','write'],description:'view 只读，write 允许发言，由分享方批准加入时选择直发或逐条确认'},
    mode:{type:'string',enum:['direct','relay'],default:'direct'},
    guestPort:{type:'integer',minimum:1,maximum:65535,default:4321,description:'受邀人本机的面板端口，仅用于生成链接'},
  } },
  'collaboration.inspect': { type:'object', required:['code'], properties:{code:shareInput} },
  'collaboration.join': { type:'object', required:['code','name'], properties:{code:shareInput,name:{type:'string',maxLength:24},relayOrigin:{type:'string'}} },
  'collaboration.revoke': { type:'object', required:['id'], properties:{machineId:shareHost,id:{type:'string'}} },
  'collaboration.approve': { type:'object', required:['id','check'], properties:{machineId:shareHost,id:{type:'string'},check:{type:'string'},directSend} },
  'collaboration.delivery': { type:'object', required:['id','check','directSend'], properties:{machineId:shareHost,id:{type:'string'},check:{type:'string'},directSend} },
  'collaboration.send': { type:'object', required:['id','messageId','text'], properties:{
    id:{type:'string'}, messageId:{type:'string'}, text:{type:'string',maxLength:4000},
  } },
  'collaboration.decide': { type:'object', required:['id','requestId','accept'], properties:{machineId:shareHost,
    id:{type:'string'}, requestId:{type:'string'}, accept:{type:'boolean'},
  } },
  'panel.restart-component': { type:'object', additionalProperties:false, required:['component','generation'], properties:{
    component:{ type:'string', enum:['web','proxy','coordination','im'] }, generation:{ type:'integer', minimum:0 },
  } },
  'im-receivers.save': { type:'object', additionalProperties:false, properties:{ defaultMachine:{type:'string'}, feishu:{type:'string'}, wecom:{type:'string'} } },
  'proxy.account-model': { type:'object', required:['engine','accountId'], properties:{ ...preferenceFields, accountId:{type:'string'} } },
  'proxy.default': { type:'object', required:['engine'], properties:{ ...preferenceFields, engine:{type:'string', enum:['claude','codex','deepseek'], description:'DeepSeek Harness 只支持共享 Claude 的模型设置'} } },
  'sessions.fork': {
    type:'object', required:['forkAt'], additionalProperties:false,
    properties:{ forkAt:{ type:'object', required:['index'], properties:{ index:{type:'integer',minimum:0}, timestamp:{type:'string'}, digest:{type:'string',pattern:'^[0-9a-f]{64}$'} } }, title:{type:'string'} },
  },
  'access.pair': {
    type: 'object', required: ['name', 'role'],
    properties: {
      name: { type: 'string', maxLength: 80 },
      role: { type: 'string', enum: GRANT_ROLES },
      workspaceId: { type: 'string' },
      tokenTtlSeconds: { type: 'integer', minimum: 60 },
      operationGroups: { type: 'array', items: { type: 'string' } },
      allowedMachines: { type: 'array', items: { type: 'string' } },
      allowedEngines: { type: 'array', items: { type: 'string' } },
      maxConcurrentJobs: { type: 'integer', minimum: 1 },
      canReadTranscript: { type: 'boolean' },
      canReadToolOutput: { type: 'boolean' },
      canSendIM: { type: 'boolean' },
      rules: { type: 'object' },
    },
  },
  'jobs.submit': {
    type: 'object', required: ['prompt', 'messageId'],
    properties: {
      prompt: { type: 'string' },
      messageId: { type: 'string' },
      sessionId: { type: 'string' },
      engine: { type: 'string' },
      machineId: { type: 'string' },
      workspaceId: { type: 'string' },
      cwd: { type: 'string' },
      model: { type: 'string' },
      worktree: { type: 'boolean', default: false, description: '新任务默认使用项目原目录。用户指定的模式优先。未指定时，Agent 可为并行修改或独立试验传 true，从 Git 当前提交创建工作区。依赖未提交改动时用原目录。普通文件夹始终使用原目录，续接会话沿用已有目录。' },
      parentRunId: { type: 'string' },
      kind: { type: 'string', enum: ['foreground', 'background', 'daemon'] },
      blocksParentCompletion: { type: 'boolean' },
    },
  },
  'jobs.events': {
    type: 'object',
    properties: {
      after: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
      format: { type: 'string', enum: ['raw', 'standard'] },
    },
  },
  'jobs.input': {
    type: 'object', required: ['messageId'],
    properties: {
      prompt: { type: 'string' },
      messageId: { type: 'string' },
      mode: { type: 'string', enum: ['insert', 'queue', 'steer'] },
    },
  },
  'chat.steer-queued': {
    type:'object', required:['jobId','activeMessageId','messageId'],
    properties:{jobId:{type:'string'},activeMessageId:{type:'string'},messageId:{type:'string'}},
  },
  'chat.receipt': {
    type:'object', required:['messageId'],
    properties:{ messageId:{type:'string'}, sessionId:{type:'string'}, jobId:{type:'string'}, machineId:{type:'string'} },
  },
  'chat.permission': {
    type: 'object', required: ['id', 'behavior'],
    properties: {
      id: { type: 'string' },
      jobId: { type: 'string' },
      behavior: { type: 'string', enum: ['allow', 'deny'] },
    },
  },
  'sessions.find': {
    type: 'object',
    properties: {
      q: { type: 'string' },
      tag: { type: 'string' },
      engine: { type: 'string' },
      machineId: { type: 'string' },
      cachedPeers: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
      offset: { type: 'integer', minimum: 0 },
    },
  },
  'schedules.create': {
    type: 'object', required: ['name', 'cron', 'prompt'],
    properties: {
      name: { type: 'string' },
      cron: { type: 'string' },
      tz: { type: 'string' },
      prompt: { type: 'string' },
      enabled: { type: 'boolean' },
      restartPolicy: { type: 'string', enum: ['always', 'on-failure', 'never'] },
      accessGrants: { type: 'object' },
      notifyFeishu: { type: 'object' },
    },
  },
};

function group(area, rows) {
  for (const [name, method, path, summary, input = '', access = 'manage'] of rows) {
    const fullName = area + '.' + name;
    const streaming = fullName === 'chat.start' || fullName === 'chat.watch';
    const idempotent = method === 'GET' || method === 'PUT' || method === 'DELETE' || fullName === 'jobs.submit';
    operations.push({
      name: fullName,
      group: area,
      method,
      path,
      summary,
      input,
      access,
      idempotent,
      streaming,
      ...(SCHEMAS[fullName] ? { inputSchema: SCHEMAS[fullName] } : {}),
    });
  }
}
group('panel', [
  ['health','GET','health','运行版本、各服务进程和代次、集群与任务状态','','read'],
  ['restart-component','POST','health/restart','按代次独立重启本机组件，不停止执行服务；忙碌或状态未知时拒绝','component, generation','owner'],
  ['clean','POST','health/clean','执行磁盘清理，工作区只报告、不删除'],
  ['settings','GET','panel-config','读取本机面板偏好，包括 claudeContextWindows'], ['configure','PUT','panel-config','更新本机面板偏好','JSON 配置对象；可选 claudeContextWindows 整表替换，键为代理自定义模型 ID，值为 64000–1000000 的整数 token 数，{} 清除'],
  ['views','GET','agent-views','网页工作区和交互视图链接。网页 /settings 可为当前浏览器配置回复完成通知，授权和测试需在浏览器中操作。可用视图（含远程接入下的飞书、企业微信、外部 Agent 和「浏览器打开」，以及按工具区分账号、终端和用量的接入页、支持中文、英文、日文即时切换并保留当前输入和运行状态的对话视图（新对话与续聊共用项目和引擎面包屑及输入工具栏，可选机器、目录、模型和代理账号，Codex 与 Claude Code 可在模型旁或模型浮窗选择推理强度，窄屏通过「更多操作」打开详情、产物、分屏和外观设置，同步历史或加载更早消息时保持阅读位置）、按浏览器保存选择的主题下拉框和自选背景图（在「外观」预览配色并切换主题、上传背景图、调整背景透明度或恢复默认，所有分屏共用一张静图或动图）、列表分组栏的访问历史导航，以及支持全宽长草稿、调节高度和拖入图片的输入区）','','read'],
  ['themes','GET','themes','列出面板主题、多语言名称、明暗模式、可选的预览色 preview 和公共配色标记 palette','','read'],
  ['network','GET','panel-network','读取当前面板的局域网监听、重启能力及任务阻塞状态（单机可用）','','owner'],
  ['enable-lan','POST','panel-network','主人确认开启当前面板局域网访问，持久化并空闲重启；其他设备仍需登录','enabled: true','owner'],
  ['login-link','POST','panel-access-link','为其他设备生成十分钟内可用一次的浏览器登录链接；仅本机监听时先启用局域网访问。签发超时检查直连，不中转登录凭证','machineId?','owner'],
  ['export','GET','export','导出配置包','?scope','owner'], ['import','POST','import','导入配置包','完整的配置包','owner'],
]);
group('collaboration', [
  ['list','GET','collaboration/list','列出同集群各执行机的邀请、成员和待确认消息，以及本面板加入的会话。网页从「对话 → 共享 → …」管理邀请与申请，hosts 提供远端地址、中继状态和不可用标记','','owner'],
  ['relay-test','POST','collaboration/relay-test','测试自建中继认证，不保存','origin: wss://地址, token?（仅原地址可省，保密）','owner'],
  ['relay-save','POST','collaboration/relay-save','验证并在本机启用自建中继，不改变直连默认值','origin: wss://地址, token（保密，用 --data -）','owner'],
  ['relay-disable','POST','collaboration/relay-disable','撤销本机发出的全部中继分享，停用并删除本机中继配置','confirm: true','owner'],
  ['inspect','POST','collaboration/inspect','在本机解析分享链接，返回连接方式和实际地址供确认，不申请加入','code: 分享链接（保密，用 --data -）','owner'],
  ['invite','POST','collaboration/invite','分享本机或同集群执行机托管的会话，原执行机签发十分钟单次链接 link 和兼容字段 code，只私发 link 给受邀人','machineId?, sessionId, title?, role: view|write, mode?: direct|relay, guestPort?: 对方本机面板端口, origin?: 私网 IPv4:端口，relay 必填已保存的 WSS 地址','owner'],
  ['join','POST','collaboration/join','确认 inspect 显示的地址和访客名字后申请加入，将 8 位身份核对码私发给邀请人','code: 分享链接（保密，用 --data -）, name（最多 24 字）, relayOrigin?（中继必填已核对的地址）','owner'],
  ['approve','POST','collaboration/approve','在申请后十分钟内核实受邀人私发的 8 位身份核对码，完全一致才授权单会话访问七天。网页协作默认直发，CLI 省略 directSend 时逐条确认','machineId?, id, check, directSend?: boolean','owner'],
  ['delivery','POST','collaboration/delivery','切换已加入协作者的直发权限，仅影响新消息。开启后无需逐条审批，使用原会话的工具权限和模型额度','machineId?, id, check, directSend: boolean','owner'],
  ['revoke','POST','collaboration/revoke','撤销本人签发的邀请或成员授权','machineId?, id','owner'],
  ['leave','POST','collaboration/leave','在本机移除协作并尝试通知所有者','id','owner'],
  ['read','GET','collaboration/read','读取已加入会话的授权状态、近期文字和本人发言状态，网页从「共享」打开，在对话主栏显示','?id','owner'],
  ['send','POST','collaboration/send','直发成员的消息直接进入原会话，旧授权可能待审。not_sent 表示未投递，结果未知不要换号重发','id, text（最多 4000 字）, messageId（稳定标识）','owner'],
  ['decide','POST','collaboration/decide','仅处理待审消息，true 批准，false 取消。直发消息无需处理','machineId?, id, requestId, accept: boolean','owner'],
]);
group('access', [
  ['list','GET','agent-access','列出 Agent 授权及历史接入面板 machineIds','?machineId（配对地址目标）, fresh=1（读取主节点）','owner'],
  ['pair','POST','agent-access/pair','签发十分钟单次配对码','name, role (read/projects/project/manage), workspaceId (project 必填，projects 授权所有已配置项目)','owner'],
  ['revoke','DELETE','agent-access/:id','撤销此面板上的配对或授权','','owner'],
]);
group('sessions', [
  ['find','GET','agent-sessions','按标题、项目、引擎、机器和多个标签查找会话','?q, tag (可重复), engine, machineId, cachedPeers, limit, offset','project'],
  ['list','GET','sessions','列出会话名称、标签和运行状态，可停止的托管轮次带 stopTarget。网页项目分组以 repository 或 cwd 匹配 workspaces.list 的机器路径，未映射时按机器和目录区分，自动修复工作区不单列为项目。新会话以引擎确认的 ID 为准。自动名称取首个有效任务，后续追问保留原名，手动改名优先。等待模型时附 upstreamWait 及已知的 HTTP 状态码','?q, cachedPeers','read'],
  ['get','GET','sessions/:id','从执行机器读取会话详情，缺少原始记录时返回目录摘要。view=usage 仅读取 Codex 最近上下文和本线程累计用量。网页输入框底部可分别打开执行位置、模型和代理浮窗，模型浮窗支持调用记录和筛选。网页支持跨页查找、引用、@ 最近路径、图片标注、任务与上下文诊断；网页直接提交消息，未发送的文字和图片仅在当前浏览器标签页按会话自动保存，CLI 不读取或发送草稿','?view=usage','read'],
  ['messages','GET','sessions/:id/messages','从会话所在机器读取对话消息、工具调用模型及来源。messages[].tools[].task 可选，记录这条回复启动的子 Agent、后台命令或监控的状态与最近回报。Codex 还会把独立后台活动放在 messages[].subtasks；能匹配到的模型拒绝会在对应用户消息附带 failureCode，仅表示本轮失败分类。可选的 messages[].codexUsage 或 messages[].claudeUsage 提供本轮模型、Token 和 API 估算费用。面板主人用 source=transcript 和 view=chat 或 chat-detail 请求 replyProxies=1 可附带 Claude 消息的 proxyName，授权令牌不返回。后台命令的可选 commandTitle 是用于展示的程序和操作简名，不能用来重跑命令。禁止读取工具输出时任务仅含标识、类型和状态。started 仅确认启动。跨机器历史按 previousSessionId 逐段独立分页。未结束的回复可带 workPending。DeepSeek Harness 与 Antigravity 回复可带 workMessages，Claude 回复可带 claudeMessages，记录过程文字和工具位置，phase=final_answer 表示原生答复结束，后续监控可能产生新的答复，text 保留全文。Claude 原生历史最后一条消息可带 claudeActivity，提供最近阶段与时间，不能用于控制任务。历史包含运行中已接收的插话和本会话的 monitors，以 task.id 匹配监控的 id 查看状态和 expiresAt。checkpoint 为部分记录。view=inputs 只返回用户输入、时间和原消息位置。view=chat 可按需读取大图和工具输出，带 detailRef 的消息用 source=transcript、view=chat-detail、before=detailRef.before 和 limit=1 读取，核对相同的 detailRef 后展示。pending=1 同时读取已排队但未执行的托管输入。网页「我的消息」展开后自动逐页加载','?source=transcript, before, since, limit, view=inputs|chat|chat-detail, pending=1, replyProxies=1','project'],
  ['model-state','GET','sessions/:id/model-state','读取会话执行方式和最近模型调用，支持单独查询','?view=control|request','owner'],
  ['artifacts','GET','sessions/:id/links','读取已保存产物','','project'],
  ['media','GET','sessions/:id/media','从执行机器读取最终回复链接的媒体、文档（含 SQL）或 ZIP，以及 Codex 主对话进度消息中链接的视频，支持工作区相对路径、会话交付目录中的 sandbox 文档和 Range，忽略 Markdown 链接目标两端的空白','?path, download=1','owner'],
  ['merge-preview','GET','sessions/:id/merge-preview','预览将源会话合入目标会话的轮数、字数和窗口压缩方式（支持增量去重）','?source, maxChars?, full?','read'],
  ['merge','POST','sessions/:id/merge','将源会话的新增上下文增量合入目标会话（不重复）','sourceId, note?, messageId?, maxChars?, full?'],
  ['fork','POST','sessions/:id/fork','在源机器从已完成回复创建原生分支（零基消息索引，按完整原文核对。末条回复须已结束，不自动发送，无法精确定位时拒绝）','forkAt:{index,timestamp?,digest?}, title?','owner'],
  ['duplicate-preview','GET','sessions/:id/duplicate-preview','预览基于当前会话创建独立副本的拷贝方式（Claude/Codex 优先原生工程拷贝，跨引擎降级摘要迁移）与历史规模','?engine?, machineId?, maxChars?','read'],
  ['duplicate','POST','sessions/:id/duplicate','创建独立会话副本：Claude/Codex 在原机可复制大型会话（保留历史、复制不调用模型），Claude 跨机器迁移上限 32 MB，填写 note 时可在副本内直接接续首条指令','title?, note?, engine?, machineId?, cwd?, model?, maxChars?, messageId?'],
  ['replay','GET','sessions/:id/replay','从执行机器读取逐轮执行轨迹、系统提示词原文、按原始消息归组的 Codex 指令内容块（含块名与技能清单）、系统提醒（SR）、技能正文、模型输出、工具调用、返回及跨机器的 Inspector 抓包索引，网页支持折叠轮次和按轮号跳转'],
  ['rename','PATCH','sessions/:id','重命名对话；接续阶段沿用手动名称','title'], ['delete','DELETE','sessions/:id','删除会话'],
  ['pin','PUT','sessions/:id/pin','置顶或取消','pinned:boolean'], ['favorite','PUT','sessions/:id/favorite','移入或移出默认收藏文件夹','favorite:boolean'],
]);
group('folders', [
  ['list','GET','session-folders','列出全部对话文件夹（含默认收藏）、默认文件夹 ID 和会话归属。分组展开状态由网页在本地保存','','read'],
  ['edit','POST','session-folders','管理自建文件夹，移动或移出对话。网页添加已有对话使用 move，一次传同一条对话的根 ID 和各阶段 ID。每条对话只归属一个文件夹，默认收藏常驻','action:create|rename|delete|move|unfile|favorite|remove, id?, name?, sessions[]?'],
]);
group('tags', [['list','GET','session-tags','列出标签、会话绑定和 AI 自动标签状态','','read'],['edit','POST','session-tags','管理标签或启停 AI 话题归类','action (create/rename/delete/attach/detach/configureTopics), id, name, sessions[], enabled (boolean for configureTopics)']]);
group('search', [['messages','GET','search','跨项目搜索历史问答，空格分隔的关键词需出现在同一条消息中。网页「本次对话」使用已加载的正文和 sessions.messages 分页查找，不受全局搜索结果页限制','?q (必填), engine, before','read']]);
group('jobs', [
  ['submit','POST','agent-jobs','后台启动或接续并返回持久任务标识。新任务默认使用原目录','prompt, messageId (重试键), sessionId?, engine?, machineId?, workspaceId?, cwd?, model?, worktree? (默认 false)','project'],
  ['show','GET','agent-jobs/:id','读取整个任务的状态、异常投递标记及会话链接；有待执行消息时保持运行中','','project'],
  ['result','GET','agent-jobs/:id/result','按消息读取答复、错误和产物。status 是整个任务状态，turnStatus 是指定消息的结果状态（有终态事件时返回）','?messageId (默认首轮)','project'],
  ['events','GET','agent-jobs/:id/events','分页读取指定任务持久事件','?after (数字游标), limit','project'],
  ['input','POST','agent-jobs/:id/input','向同一运行中的任务补充消息，等待投递回执，结果未知时先核对任务','prompt, messageId, mode? (insert/queue/steer)','project'],
  ['stop','POST','agent-jobs/:id/stop','按任务标识停止对应执行，远程运行中的会话需等待执行机关闭回执','','project'],
  ['list','GET','tasks','列出集群任务、准备中的执行及 Claude Code 会话监控（monitors），可在网页全局搜索的「任务」中查找。单条回复下可直接展开监控和子任务','?localOnly=1','read'],
]);
const imageParams = 'images? (最多 20 张，每张最多 5 MB，合计最多 20 MB，含 mimeType 和 base64 data，支持 PNG/JPEG/WebP/GIF)';
group('chat', [
  ['start','POST','chat','启动会话并订阅 SSE。跨机普通续接 Claude 省略 accountId 时沿用执行机有效绑定，代理预检明确拒绝返回 not_sent。Codex 启动前明确云配置超时可在同一准备记录内重新启动一次，仍明确拒绝返回 409/not_sent。Codex 确认写入冲突且无法接入原终端时返回 409 CODEX_WRITER_BUSY，未发送。控制连接异常时区分未投递与投递未知，不自动重发。完整面板手动切机可尝试 Claude 原生副本，失败时明确标注检查点或无历史。重连运行中的远端任务时沿用原模型，空闲后可切换。网页记住的工作区模式仅用于网页新对话。手机网页回车换行，点发送按钮提交。网页自动压缩大图，API 调用方需自行控制大小','prompt, messageId, ' + imageParams + ', sessionId? (仅续聊), draftId? (新对话启动期间取消请求用), engine?, model?, effort? (Codex / Claude Code: low|medium|high|xhigh), joinRunning? (运行中接续原任务), jobId? (限定接续任务), mode? (接续已指定 jobId 的托管 Codex 时可用 steer 中断当前轮并发送), cwd?, machineId?, switchMachine? (显式切换), workspaceId?, worktree? (默认 false 使用原目录，true 优先使用 Git 独立工作区，普通文件夹始终使用原目录)'],
  ['active','GET','chat/status','列出运行中会话 ID。面板主人可查询集群执行器、代理模式、控制连接和失联轮次 stopTarget。sources[].preparing 可选，仅表示正在准备续接的会话，不计入 running。sources[].backgroundOnly 是执行机确认仅剩后台工作的运行中会话 ID 子集，仅供显示。可选 backgroundWork 按 sessionId 附带活动任务 ids 和可选的 Claude 会话定时任务 schedules（id、recurring、可选 schedule、nextFireAt 毫秒或 firing）。joinJobId 仅用于按同一托管任务接续，不能当作停止目标。仅主人可见的 sources[].replies 是近期成功回复的短期通知记录，不含对话内容','?cluster=1','read'],
  ['receipt','GET','chat/receipt','按原消息 ID 只读查询执行机回执：accepted 已接收，not_sent 明确未发送，unknown 未知且不可重发','?messageId=...&machineId=...&sessionId=...&jobId=...'],
  ['watch','GET','chat/:id/events','从执行机跟踪正文、工具和可用的输出 token 进度，Claude 的新文本块可带 claudeMessageStart，Antigravity 的新步骤可带 workMessageStart，指定 jobId 只读该代任务','?machineId=...&jobId=...&after=jobId:seq'],
  ['effort','POST','chat/:id/effort','变更当前代理任务后续模型请求的推理强度，applied=false 时保留原设置','jobId, effort (low|medium|high|xhigh，空字符串恢复默认)'],
  ['send','POST','chat/:id/input','向运行中的会话发送补充消息。网页中 Codex 默认排队，托管任务可以显式打断，投递未知时先核对记录','prompt, messageId, ' + imageParams + ', mode? (insert/queue/steer), jobId?, resumeIfClosed?'],
  ['steer-queued','POST','chat/:id/steer-queued','中断指定的托管 Codex 回复，优先执行同任务中已排队的消息。只传原标识，不重发正文。结果未知时查看原任务事件','jobId, activeMessageId (当前回复), messageId (已排队消息)'],
  ['stop','POST','chat/:id/stop','停止会话任务。网页仅为可停止的托管任务显示停止按钮，接入原终端时自动同步。远程运行中的会话需等待关闭回执；可传入列表 stopTarget 的两个标识和 nativeAttached=false 以限定当前轮次；失联执行器仅限面板主人且必须传三项','jobId?, messageId?, nativeAttached?'],
  ['permission','POST','chat/:id/permission','回答指定任务的待处理审批请求','id, behavior, jobId?'],
  ['clear-pending','POST','chat/:id/clear-pending','清理待接收输入；需断开远端会话时等待关闭回执','ids[]'],
]);
group('workspaces', [
  ['list','GET','workspaces','已配置的项目、机器和目录。网页还合并 sessions.list 的 repository 或 cwd，跳过 config.removedDirectories 中的机器和目录组合'],
  ['save','PUT','workspaces','创建或更新项目映射，或更改默认目录。删除项单独提交 removeProject。已配置项目需原样传入 workspaces.list 的完整项目对象，会解除其全部映射和基于此项目的访问。自动推荐项传机器和完整路径。保留文件、对话和运行任务，重新配置目录可恢复推荐。','projects[], previousProjects? | directory | defaultMachine | removeProject: {id,name,paths} 或 {machineId,path}','manage'],
  ['browse','GET','workspaces/directories','浏览执行机器文件夹','?machineId, path, hidden, offset'],
  ['check','GET','workspaces/check','在指定机器上核对目录和原会话，超时可经受信节点只读探测，不切换执行机','?machineId, workspaceId, path, sessionId, engine'],
  ['projects','GET','projects','已知的项目目录','','read'],['choose','POST','choose-folder','在面板所在电脑打开目录选择器'],
]);
group('machines', [
  ['list','GET','nodes','机器、连接状态和节点接入信息','','owner'],['add','POST','nodes','保存节点连接','id, label, ssh, command'],
  ['provision','POST','nodes/provision','通过 SSH 接入机器','ssh, label?'],['remove','DELETE','nodes/:id','移除节点'],
  ['reconnect','POST','nodes/:id/reconnect','重新连接节点'],
]);
group('im-receivers', [
  ['get','GET','im-receivers','查询首选和当前接收节点','','owner'],
  ['save','POST','im-receivers','部分更新接收偏好，空串恢复自动或跟随默认；不切主','defaultMachine?, feishu?, wecom?','owner'],
]);
group('cluster',[['status','GET','cluster','集群成员、选举、服务状态和 diagnostics[].control 控制通道健康'],['transfer','POST','cluster/transfer','移交集群协调者，影响调度和共享配置，不用于指定 IM 接收节点','target']]);
group('engines',[['list','GET','engines','当前可用引擎、机器与能力','','read'],['claude','GET','claude','Claude Code 安装状态'],['codex','GET','codex','Codex 安装状态']]);
group('accounts', [
  ...['claude','codex'].flatMap(engine => [
    [engine,'GET','accounts/'+engine,'按备用顺序列出 '+engine+' 账号、状态、首选项及 Claude Code、Codex、DeepSeek Harness 配置的代理来源','?refresh'],
    [engine+'-check','POST','accounts/'+engine+'/check','检查账号及可用模型','accountId'],
    [engine+'-import','POST','accounts/'+engine,'导入授权','auth?, name?'],
    [engine+'-proxy','POST','accounts/'+engine+'/proxy','配置代理账号','url, token, name?'],
    [engine+'-route','PUT','accounts/'+engine+'/routing',engine==='codex' ? '设置全局账号策略、首选和备用顺序；故障切换时加密续聊优先用仍可用的上次成功账号' : '设置新对话的账号选择方式、首选账号或备用顺序','mode?, selected?, order?'],
    [engine+'-edit','PUT','accounts/'+engine+'/:id','修改账号。自动发现的代理仅在来源电脑启停，接入时会发送一次模型验证请求','账号配置对象，自动发现的代理仅接受 enabled 布尔值'],
    [engine+'-remove','DELETE','accounts/'+engine+'/:id','移除账号'],
  ]),
  ['signin','POST','signin','开始、完成或取消订阅登录','engine | id, code | id, cancel'],
  ['signin-status','GET','signin/:id','查询订阅登录进度'],
  ['usage','GET','account-usage','查看所选引擎经本机代理的请求、Token 明细与费用','?engine'],
]);
group('proxy', [
  ['status','GET','proxy','账号代理状态'], ['save','PUT','proxy','保存代理设置','mode, accounts, selected?'],
  ['sessions','GET','proxy/sessions','会话首选账号、代理依赖的机器和实际请求账号'], ['pin','PUT','proxy/sessions/:id','设置会话首选账号，Claude 兼容代理从下一次模型请求生效','engine, accountId'],
  ['models','GET','proxy/models','读取可用模型、账号首选和引擎默认推理强度','?engine, accountId, sessionId, refresh'],
  ['account-model','PUT','proxy/account-model','设置账号首选模型或推理强度。至少传一项，空字符串清除对应项','engine, accountId, model?, effort? (low|medium|high|xhigh)'],
  ['defaults','GET','proxy/default-models','各引擎默认模型和推理强度'],
  ['default','PUT','proxy/default-models','设置引擎默认模型或推理强度。至少传一项，空字符串清除对应项','engine, model?, effort? (low|medium|high|xhigh)'],
  ['statusline','GET','proxy/statusline','当前路由与模型','?sessionId, clientModel'],
  ['import','POST','proxy/import','导入已有终端代理配置'], ['setup','POST','proxy/setup','安装代理集成'], ['reset','POST','proxy/reset','复位代理配置'],
  ['codex-bridge','GET','codex-bridge','读取订阅代理接入信息','','owner'], ['deepseek','GET','deepseek-provider','读取独立 Harness 在本机使用的 Provider、模型和代理凭证','','owner'],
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
  ['identity','GET','heartflow/identity','检查助理所在机器的 lark-cli 个人授权，仅返回用户 open_id 和名称'],['chats','GET','heartflow/chats','搜索关注范围','?q'],
  ['sessions','GET','heartflow/sessions','查找建议可续接的会话','?q'],
  ...[['config','更新助理配置','配置对象'],['sync','用 lark-cli 个人身份增量读取消息，身份不匹配时暂停'],['analyze','分析待处理消息'],['matters','编辑事项','事项对象'],
    ['drafts','保存草稿','草稿对象'],['organize','合并或拆分建议','proposals, splitIds'],['reconcile','核对投递结果']].map(([n,s,b])=>[n,'POST','heartflow/'+n,s,b]),
  ...[['review','处理建议','action, sessionId?'],['feedback','记录核对反馈','反馈对象'],['learning','调整学习记录','enabled']].map(([n,s,b])=>[n,'POST','heartflow/'+n+'/:id',s,b]),
]);
group('agent-auth',[['start','POST','agent-auth/start','发起外部 Agent 设备码配对','name?, clientHost?, role?, publicKey?, coldStart?'],['inspect','GET','agent-auth/inspect/:code','查询配对核对码公开信息','','read'],['poll','POST','agent-auth/poll','轮询配对审批状态并一次性换取凭据','deviceCode'],['fulfill','POST','agent-auth/fulfill','冷启动向暗号板回传端到端加密凭据','userCode, sealed'],['approve','POST','agent-auth/approve','批准外部 Agent 接入','userCode, role?, workspaceId?'],['deny','POST','agent-auth/deny','拒绝外部 Agent 接入','userCode']]);
group('selfheal',[['status','GET','selfheal','自愈状态：故障、修复、上线进度和配置，区分 node.runningCommit 与 node.diskCommit','','read'],['config','PUT','selfheal','调整自愈配置','enabled?, autoFix?, threshold?, maxPerDay?, engine?'],['fix','POST','selfheal/fix/:id','立即为某个故障起草修复'],['review','POST','selfheal/review','批准、驳回或暂缓修复','id, decision'],['deploy','POST','selfheal/deploy','把指定提交灰度上线到所有节点','target']]);
group('superagent',[['route','POST','superagent/route','按上下文推荐会话，mode=suggest 时仅建议下一句，不投递','prompt?, foreground?, context?, shortlist?, mode?','owner']]);
group('updates',[
  ['status','GET','updates','查看界面版本 web.commit、完整发布 current、更新目标和当前等待原因','','read'],
  ['check','POST','updates/check','检查 GitHub / npm，保留已安排的更新','','manage'],
  ['apply','POST','updates/apply','安装指定版本，兼容界面可先切换。再次指定新版可替换排队中的 Git 更新','target','manage'],
]);
group('usage', ['stats','usage','wrapped','voyage','statusline','live'].map(n=>[n,'GET',n,'读取 '+n+' 用量或回顾',n==='wrapped'?'?machineId, days':['stats','voyage'].includes(n)?'?machineId':'','read']));
group('reports', [
  ['machines','GET','reports/machines','列出各电脑及支持的报告','','read'],
  ['live','GET','reports/live','查看指定电脑今日 Claude 用量快照','?machineId','read'],
  ['budget','PUT','reports/budget','调整指定面板的每日费用提醒','dailyBudget；?machineId'],
  ['rate','PUT','reports/rate','设置指定模型的工作报告单价（USD / 百万 Token），覆盖内置各档位，remove 为 true 时恢复内置计价','model, inputUsd?, cachedUsd?, outputUsd?, remove?；?machineId'],
  ['work','GET','reports/work','按工作项查看指定电脑、项目和周期的 Token 与 API 估价。priceDate 是内置单价日期，breakdown 和 items[].breakdown 按模型和计费档位列出用量、单价和小计','?machineId, days, project, engine, sort, offset, limit','read'],
  ['activity','GET','reports/activity','按最近活动查看电脑上的对话','?machineId, since, project, engine, offset, limit','read'],
]);
group('diagnostics',[['list','GET','inspector','列出请求诊断，可按会话筛选','?machineId, since, sessionId'],['get','GET','inspector/:id','查看请求详情及记录的提示词原文','?machineId'],['navigation','GET','inspector/:id/navigation','定位诊断会话','?machineId'],['clear','DELETE','inspector','清空请求记录','?machineId'],['clear-archive','DELETE','inspector/archive','清空旧归档','?machineId']]);
group('toolbox', [
  ['machines','GET','toolbox/machines','列出各电脑的默认引擎、工具类型与项目范围'],
  ['list','GET','toolbox/list','查看指定电脑的工具','?machineId, engine, workspaceId, kind'],
  ['get','GET','toolbox/get','阅读指定电脑的工具详情','?machineId, engine, workspaceId, kind, key'],
]);
group('policy', [
  ['get','GET','policy','读取全局安全策略规则（allow/ask/deny）与 Hooks','','read'],
  ['save','PUT','policy','保存全局安全策略规则并同步集群','rules: { allow[], ask[], deny[] }'],
]);
group('schedules', [
  ['list','GET','schedules','列出本机计划与最近触发状态，返回 localOnly、canRun；切主不迁移','','read'],
  ['create','POST','schedules','在当前主节点创建定时任务（默认禁用，需显式启用）','name, cron, prompt, tz?, enabled?, restartPolicy?, accessGrants?, notifyFeishu?'],
  ['update','PUT','schedules/:id','在当前主节点更新本机计划配置','name?, cron?, prompt?, tz?, enabled?, restartPolicy?, accessGrants?'],
  ['enable','POST','schedules/:id/enable','在当前主节点启用本机计划'],
  ['disable','POST','schedules/:id/disable','禁用定时任务'],
  ['run','POST','schedules/:id/run','在当前主节点立即手动触发一次本机计划'],
  ['remove','DELETE','schedules/:id','删除定时任务'],
  ['history','GET','schedules/:id/history','查看定时任务执行历史与事件','?limit','read'],
]);
for (const type of ['commands','skills','agents','workflows','plugins','config']) {
  const rows = [['list','GET',type,'列出 '+type,'?engine, scope'],['get','GET',type+'/:key','读取资源','?engine, scope']];
  if (!['plugins','config'].includes(type)) rows.push(['create','POST',type,'新建资源','name, content；?engine, scope']);
  if (type!=='plugins') rows.push(['edit','PUT',type+'/:key','修改资源内容','content；?engine, scope']);
  if (type!=='config') rows.push(['remove','DELETE',type+'/:key','移除资源','?engine, scope']);
  group(type, rows);
}

function allowed(op, role, grant = null) {
  if (grant?.operationGroups?.length && !grant.operationGroups.includes(op.group)) return false;
  if (grant?.canSendIM === false && ['feishu.reply', 'feishu.configure', 'wecom.configure'].includes(op.name)) return false;
  if ((grant?.canReadTranscript === false || grant?.canReadToolOutput === false) && ['chat.watch','chat.receipt'].includes(op.name)) return false;
  if (grant?.canReadToolOutput === false && op.name === 'sessions.replay') return false;
  if (grant?.canReadTranscript === false && ['sessions.get', 'sessions.messages', 'sessions.fork', 'sessions.replay', 'search.messages'].includes(op.name)) return false;
  if (role === 'owner') return true;
  if (role === 'manage') return op.access !== 'owner';
  if (role === 'read') return op.access === 'read' || ['sessions.find','sessions.messages','sessions.artifacts','jobs.show','jobs.result','jobs.events'].includes(op.name);
  return (role === 'project' || role === 'projects') && op.access === 'project';
}

function validateInput(op, data = {}, query = null) {
  const schema = op?.inputSchema;
  if (!schema) return { valid: true };
  const source = op.method === 'GET' && query ? Object.fromEntries(query.entries()) : (data || {});
  if (Array.isArray(schema.required)) {
    for (const req of schema.required) {
      if (source[req] === undefined || source[req] === '') return { valid: false, error: `缺少必填参数：${req}` };
    }
  }
  if (op.name === 'sessions.fork' && (!Number.isSafeInteger(source.forkAt?.index) || source.forkAt.index < 0)) {
    return { valid:false, error:'forkAt.index 必须为非负整数' };
  }
  if (schema.properties) {
    for (const [key, prop] of Object.entries(schema.properties)) {
      const val = source[key];
      if (val === undefined) continue;
      if (prop.enum && !prop.enum.includes(val)) return { valid: false, error: `参数 ${key} 必须为 ${prop.enum.join(' / ')}` };
      if (prop.type === 'integer') {
        const n = typeof val === 'number' ? val : Number(val);
        if (!Number.isInteger(n)) return { valid: false, error: `参数 ${key} 必须为整数` };
        if (prop.minimum !== undefined && n < prop.minimum) return { valid: false, error: `参数 ${key} 不能小于 ${prop.minimum}` };
        if (prop.maximum !== undefined && n > prop.maximum) return { valid: false, error: `参数 ${key} 不能大于 ${prop.maximum}` };
      }
      if (prop.type === 'boolean' && typeof val !== 'boolean' && !['true', 'false', '1', '0'].includes(String(val))) {
        return { valid: false, error: `参数 ${key} 必须为布尔值` };
      }
    }
  }
  return { valid: true };
}

const matchers = operations.map(op => ({ op, parts: op.path.split('/') }));
function match(method, path) {
  const parts = path.split('/');
  return matchers.find(row => row.op.method === method && row.parts.length === parts.length &&
    row.parts.every((part,i) => part === parts[i] || part.startsWith(':') && parts[i] && !/%2f|%5c/i.test(parts[i])))?.op;
}
module.exports = { GRANT_ROLES, PROTOCOL, operations, allowed, match, validateInput, pairingRoutes };
