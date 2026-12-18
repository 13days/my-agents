const path = require('path');
const { previewText } = require('./core/session-previews');
const { engineCatalog } = require('./channels/engine-catalog');
const PAGE_SIZE = 5;
const SESSION_PAGE_SIZE = 5;
const REPLY_PREVIEW = 2200;
const CARD_BYTE_BUDGET = 28000;
const cardBytes = card => Buffer.byteLength(JSON.stringify({ msg_type: 'interactive', content: JSON.stringify(card) }));
const clip = (value, max) => { const chars = Array.from(String(value || '')); return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join(''); };
const escape = value => String(value || '').replace(/([\\`*_[\]<>])/g, '\\$1').replace(/\s+/g, ' ');
const plain = value => ({ tag: 'plain_text', content: String(value || '') });
const markdown = (content, small = false) => ({ tag: 'markdown', content: String(content || '').replace(/<at\b/gi, '&lt;at'), text_size: small ? 'notation' : 'normal' });
const muted = content => markdown(`<font color='grey'>${content}</font>`, true);
const button = (text, value, type = 'default') => ({ tag: 'button', text: plain(text), type, size: 'small', behaviors: [{ type: 'callback', value }] });
function buttons(items) {
  return { tag: 'column_set', flex_mode: 'flow', horizontal_spacing: '4px', columns:
    items.map(item => ({ tag: 'column', elements: [item] })) };
}
const collapse = (title, elements, expanded = false, id) => ({
  tag: 'collapsible_panel', ...(id ? { element_id: id } : {}), expanded, padding: '0px 0px 0px 0px',
  header: { title: plain(title), icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' }, icon_position: 'follow_text', icon_expanded_angle: -180 },
  vertical_spacing: '4px', elements,
});
function card(title, elements, { subtitle = '', template = 'grey', summary = title, showHeader = true } = {}) {
  return { schema: '2.0', config: { width_mode: 'default', update_multi: true, summary: { content: clip(summary, 120) } }, ...(showHeader ? { header: { title: plain(clip(title, 64)), ...(subtitle ? { subtitle: plain(clip(subtitle, 100)) } : {}), template } } : {}), body: { padding: '8px 12px 8px 12px', vertical_spacing: '4px', elements } };
}
const TASK_DETAILS = 'task_details';
const RESULT_SIGNATURE = 'my_agents_reply_signature';
const SIGNATURE_DIVIDER = 'my_agents_reply_divider';
const brandLink = '[my-agents](' + require('./package.json').homepage + ')';
function signatureText(value) {
  return clip(value, 80).replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/([\\`*_\[\]~|])/g, '\\$1');
}
function replySignature(route, name, { engineLabel, reportedModel, requestedModel, finished = true } = {}) {
  const completed = route?.state === 'success' && (!route.childState || route.childState === 'success');
  const observed = completed ? route.responseModel || route.model : '';
  const model = signatureText(observed || (!route && reportedModel));
  const effort = model && completed && /^(none|minimal|low|medium|high|xhigh|max|ultra)$/.test(route.effort) ? ` (${route.effort})` : '';
  let modelText = finished ? '实际模型未记录' : '模型待确认';
  if (model) modelText = model + effort;
  else if (!finished && route?.state !== 'error' && (route?.childState || route?.state) === 'pending' && route.model) modelText = '调用中：' + signatureText(route.model);
  else if (requestedModel) modelText = '请求：' + signatureText(requestedModel);
  const recipient = name && !/^(ou_|on_|oc_)/.test(name) && signatureText(name);
  const details = [signatureText(engineLabel), modelText, recipient && `发送给：@${recipient}`].filter(Boolean);
  return brandLink + " <font color='grey'>· " + details.join(' · ') + "</font>";
}
function withReplySignature(original, signature = brandLink, engineLabel) {
  if (!Array.isArray(original.body?.elements)) return original;
  // Saved shares and interrupted cards can carry the previous linked label.
  if (signature?.startsWith('[my-agents · GitHub ↗](')) {
    signature = signature.replace('[my-agents · GitHub ↗]', '[my-agents]');
    if (engineLabel) signature = signature.replace(brandLink, () => brandLink + ' · ' + signatureText(engineLabel));
  }
  const panel = original.body.elements.find(item => item?.element_id === TASK_DETAILS && item.tag === 'collapsible_panel' &&
    /(?:^| · )(详情与操作|执行详情)$/.test(item.header?.title?.content));
  const elements = original.body.elements.filter(item => item !== panel && ![RESULT_SIGNATURE, SIGNATURE_DIVIDER].includes(item?.element_id));
  elements.push({ tag: 'hr', element_id: SIGNATURE_DIVIDER });
  if (panel) {
    const label = panel.header.title.content.split(' · ').at(-1);
    const title = { tag: 'markdown', content: signature + ' · ' + label };
    elements.push({ ...panel, header: { ...panel.header, title, icon_position: 'follow_text' } });
  } else {
    elements.push({ ...markdown(signature, true), element_id: RESULT_SIGNATURE });
  }
  return { ...original, body: { ...original.body, elements } };
}
function resultSnapshot(text, signature) {
  const excerpt = clip(text, 3600);
  return { text: excerpt, excerpt: excerpt !== text, signature };
}
function shareCard(result, engineLabel) {
  const title = result.excerpt ? '任务结果 · 摘录' : '任务结果';
  return withReplySignature(card(title, [markdown(result.text)], { subtitle: '', summary: result.text }), result.signature, engineLabel);
}
// Cards name engines through the catalog the gateway passes in (`context.engines`).
const catalogOf = context => context.engines || engineCatalog();
const sessionReference = item => ({ id: item.id, machineId: item.machineId || (item.node !== 'local' ? item.node : undefined), engine: item.engine, cwd: item.cwd || item.project, workspaceId: item.workspaceId, ...(item.title || item.sessionName ? { title: clip(previewText(item.sessionName || item.title), 120) } : {}) });
const action = (context, value) => ({ ...value, ...(context.expectedSessionId ? { expectedSessionId: context.expectedSessionId } : {}), ...(value.id && value.id === context.session?.id && (context.session.machineId || context.session.cwd) ? { session: context.session } : {}), owner: context.owner, key: context.key });
function row(title, detail, operation) {
  return { tag: 'column_set', flex_mode: 'stretch', horizontal_spacing: '8px', columns: [
    { tag: 'column', width: 'weighted', weight: 1, vertical_spacing: '0px', elements: [markdown(`**${title}**`), muted(detail)] },
    ...(operation ? [{ tag: 'column', width: 'auto', vertical_align: 'center', elements: [operation] }] : []),
  ] };
}
function helpCard({ sections, ...context }) {
  const elements = [markdown('直接发送问题可继续当前会话。'), buttons([
    button('找会话', action(context, { action: 'sessions' }), 'primary'),
    button('新建任务', action(context, { action: 'new_form' })),
  ])];
  for (const { title, rows } of sections) {
    const content = rows.map(([command, hint]) => '**' + command + '**  ' + hint).join('\n');
    elements.push(collapse(title, [markdown(content)]));
  }
  return card('飞书使用帮助', elements);
}
function sessionTime(value, timeZone) {
  if (!value) return '未记录';
  const at = typeof value === 'number' ? (value < 1e11 ? value * 1000 : value) : value;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '未记录' : new Intl.DateTimeFormat('zh-CN', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}
function sessionList({ rows, total, page, query, selected, ...context }) {
  const pages = Math.max(1, Math.ceil(total / SESSION_PAGE_SIZE));
  const timeZone = context.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const render = (previewSize, titleSize, previewCount) => {
    const elements = [muted(`${context.location ? context.location + ' · ' : ''}共 ${total} 个会话 · 第 ${page + 1} / ${pages} 页${query ? ' · 筛选：' + escape(clip(query, 50)) : ''}`)];
    elements.push({ tag: 'form', name: 'session_search', elements: [{ tag: 'column_set', flex_mode: 'none', horizontal_spacing: '4px', columns: [
      { tag: 'column', width: 'weighted', weight: 1, elements: [{ tag: 'input', name: 'query', input_type: 'text', default_value: query || '', max_length: 80, placeholder: plain('搜索名称、项目、分支或问题'), width: 'fill' }] },
      { tag: 'column', width: 'auto', vertical_align: 'center', elements: [{ ...button('搜索', action(context, { action: 'sessions_search' })), name: 'search_sessions', form_action_type: 'submit' }] },
    ] }] });
    if (context.unavailable?.length) elements.push(muted('部分机器暂不可读取，保留已知记录：' + context.unavailable.join('、')));
    rows.slice(0, SESSION_PAGE_SIZE).forEach((item, index) => {
      const rowContext = { ...context, session: sessionReference(item) };
      const number = page * SESSION_PAGE_SIZE + index + 1, current = item.id === selected;
      const title = previewText(item.sessionName || item.title) || (item.title ? '图片会话' : '未命名会话');
      const turns = Number.isInteger(item.turns) ? `${item.turns} 轮` : '轮次未记录';
      const messages = previewCount ? (item.userMessages || []).slice(-previewCount) : [];
      const previews = messages.map(message => `**第 ${message.round} 轮 · ${sessionTime(message.timestamp, timeZone)}**\n${escape(clip(message.text, previewSize))}`);
      if (!previews.length) previews.push(!previewCount ? '点击下方按钮查看用户消息。' : item.previewUnavailable ? '暂时无法读取用户消息；远程历史可能尚未同步。' : '暂无已保存的用户消息。');
      const contents = !previewCount && (item.userMessages || []).length ? [] : [markdown(previews.join('\n\n'), true)];
      if ((item.userMessages || []).length) contents.push(button('查看全部用户消息', action(rowContext, { action: 'user_messages', id: item.id })));
      const project = path.basename(item.repository || item.worktree?.repository || item.project || '');
      const last = sessionTime(item.lastAt || item.last, timeZone);
      const meta = [escape(clip(item.machineId || item.node, 24)), catalogOf(context).label(item.engine || 'claude'), escape(clip(project, 32)), turns, item.running && '运行中', last !== '未记录' && last.replace(/^\d{4}\//, '')].filter(Boolean);
      elements.push(row(`${number}. ${escape(clip(title, titleSize))}`, meta.join(' · '),
        button(current ? '当前会话' : '切换', action(rowContext, { action: 'switch', id: item.id }))));
      const latest = previewText(item.latestPrompt);
      if (latest && latest !== title && !messages.some(message => previewText(message.text) === latest)) contents.unshift(markdown('最近问题：' + escape(clip(latest, previewSize)), true));
      contents.push(muted([
        '创建 ' + sessionTime(item.createdAt || item.first, timeZone) + ' · 最近 ' + last + ' (' + timeZone + ')',
        (item.gitBranch || item.workspaceLabel) && '分支 / 工作区：' + escape(clip([item.gitBranch, item.workspaceLabel].filter(Boolean).join(' · '), 100)),
        '目录：' + escape(clip(item.cwd || item.project, 180)), '会话：' + escape(item.id),
      ].filter(Boolean).join('\n')));
      elements.push(collapse('会话详情', contents, false, 'session_messages_' + index));
    });
    if (!rows.length) elements.push(markdown('没有找到匹配的会话。试试其他关键词，或新建一个会话。'));
    const navigation = [];
    if (page > 0) navigation.push(button('← 上一页', action(context, { action: 'sessions', page: page - 1, query })));
    if (page + 1 < pages) navigation.push(button('下一页 →', action(context, { action: 'sessions', page: page + 1, query })));
    navigation.push(button('刷新', action(context, { action: 'sessions', page, query })), button('新建会话', action(context, { action: 'new_form' }), 'primary'));
    elements.push(buttons(navigation));
    return card('最近会话', elements, { summary: `${total} 个会话 · 选择一个继续工作` });
  };
  // Collapsed content still counts toward Feishu's 30 KB limit.
  let output;
  for (const [previewSize, titleSize, previewCount] of [[180, 120, 2], [100, 100, 2], [60, 80, 1], [40, 60, 1]]) {
    output = render(previewSize, titleSize, previewCount);
    if (cardBytes(output) < CARD_BYTE_BUDGET) break;
  }
  return output;
}
function sessionUserMessages({ item, data, listPage = 0, query = '', ...context }) {
  context.session = sessionReference(item);
  const timeZone = context.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const elements = [markdown(`**${escape(clip(previewText(item.title) || '图片会话', 90))}**`), muted(`${catalogOf(context).label(item.engine || 'claude')} · ${data.turns === null ? '轮次未记录' : data.turns + ' 轮'} · 第 ${data.page + 1} / ${data.pages} 页`), muted(`创建 ${sessionTime(data.createdAt || item.first, timeZone)} · 最近 ${sessionTime(data.lastAt || item.last, timeZone)}`)];
  for (const message of data.messages) elements.push(markdown(`**第 ${message.round} 轮 · ${sessionTime(message.timestamp, timeZone)}**\n${escape(clip(message.text, 1000))}`));
  if (!data.messages.length) elements.push(markdown(data.previewUnavailable ? '暂时无法读取用户消息。' : '暂无用户消息。'));
  const values = { action: 'user_messages', id: item.id, listPage, query };
  const navigation = [];
  if (data.page + 1 < data.pages) navigation.push(button('← 更早消息', action(context, { ...values, page: data.page + 1 })));
  if (data.page > 0) navigation.push(button('较新消息 →', action(context, { ...values, page: data.page - 1 })));
  navigation.push(button('返回会话列表', action(context, { action: 'sessions', page: listPage, query })), button('继续此会话', action(context, { action: 'switch', id: item.id }), 'primary'));
  elements.push(collapse('项目路径与会话 ID', [markdown(`${escape(item.project)}\n\`${item.id}\``, true)]), buttons(navigation), muted('这里只展示用户发送的消息；长消息显示摘要，邮箱已隐藏。完整原文保留在本机面板。'));
  return card('会话用户消息', elements);
}
function sessionRecovery({rows, missing, ...context}) {
  const elements=[markdown('这张旧卡片的会话 ID 暂时无法对应到历史，可能在任务启动前就已失败。原有会话不会被删除，也不会自动改绑到最近新建的任务。')];
  if(rows.length)elements.push(markdown('以下是同一话题中可确认的会话，请先查看历史，核对后再继续：'));
  for(const item of rows) {
    const scoped={...context,session:sessionReference(item)};
    elements.push(markdown(`**${escape(clip(previewText(item.title) || '历史会话',80))}**\n${escape(item.machineId || item.node || '机器未记录')} · ${catalogOf(context).label(item.engine || 'claude')} · ${escape(item.project)}`),buttons([button('查看历史',action(scoped,{action:'history',id:item.id})),button('继续此会话',action(scoped,{action:'switch',id:item.id}),'primary')]));
  }
  elements.push(buttons([button('全部会话',action(context,{action:'sessions'}))]),collapse('旧卡片引用',[markdown(`\`${escape(missing)}\``,true)]));
  return card('恢复旧会话',elements,{template:'orange',summary:'原有历史保留，请核对会话后接续'});
}
function projectList({ rows, total, page, defaultProject, engine = 'claude', node = 'local', nodeLabel = '本机', ...context }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE)), engines = catalogOf(context), remote = node !== 'local';
  const at = remote ? { node } : {};
  const elements = [muted(`${escape(nodeLabel)} · 选择项目，新建 ${engines.label(engine)} 会话 · ${page + 1} / ${pages}`)];
  rows.forEach((cwd, index) => elements.push(row(`${page * PAGE_SIZE + index + 1}. ${escape(path.posix.basename(cwd) || cwd)}`, cwd === defaultProject ? '默认项目' : escape(clip(path.posix.dirname(cwd), 80)), button('新建会话', action(context, { action: context.forms ? 'new_form' : 'new', cwd, engine, ...at })))));
  if (!rows.length) elements.push(markdown(remote ? `${escape(nodeLabel)}上还没有用过的项目。发送 /node ${node} ~/projects/app 开始，把示例路径换成远程电脑上的项目目录。` : '还没有可用项目。发送 /new 绝对路径 指定本机已有目录，或在 Panel 选择默认项目。'));
  const navigation = [];
  if (page > 0) navigation.push(button('← 上一页', action(context, { action: 'projects', page: page - 1, engine, ...at })));
  if (page + 1 < pages) navigation.push(button('下一页 →', action(context, { action: 'projects', page: page + 1, engine, ...at })));
  for (const other of engines.others(engine)) navigation.push(button(`改用 ${other.label}`, action(context, { action: 'projects', page, engine: other.id, ...at })));
  navigation.push(button('切换运行位置', action(context, { action: 'nodes' })), button('返回会话', action(context, { action: 'sessions' })));
  elements.push(buttons(navigation), muted(remote ? `使用未列出的目录：发送 /node ${node} /绝对路径（支持 ~/）。目录须已在${escape(nodeLabel)}上创建。` : `使用未列出的目录：发送 /new ${engine} /绝对路径（支持 ~/，路径有空格也可直接粘贴）。目录须已在本机创建，选用后会保留在列表中。`));
  return card('选择工作项目', elements, { subtitle: nodeLabel });
}
function nodePicker({ node = 'local', nodes = [], engine = 'claude', sessionId, ...context }) {
  context.expectedSessionId = sessionId;
  const engines = catalogOf(context);
  const current = nodes.find(item => item.id === node)?.label || node;
  const elements = [markdown(`**${context.location || '当前位置'} · 运行位置：${escape(current)}**`), muted(`当前聊天程序：${engines.label(engine)}。切换后在该机器上接续上一次会话，没有则选择项目新建。`)];
  for (const item of nodes) {
    const here = item.id === node;
    const detail = here ? '● 当前执行机器' : item.id === 'local' ? '当前面板所在机器' : `${item.connected ? '在线' : '离线'}${item.platform ? ' · ' + escape(item.platform) : ''}`;
    elements.push(row(escape(item.label || item.id), detail, here ? null : item.connected ? button('在此机器接续', action(context, { action: 'use_node', node: item.id })) : null));
  }
  if (nodes.length < 2) elements.push(markdown('还没有远程节点。请在「电脑与 AI 账号 → 连接电脑」添加电脑。'));
  elements.push(muted(`/node 节点名 路径 直接切到某台机器的指定目录，例如 /node ${escape(nodes[1]?.id || 'devbox')} ~/repos/项目。远程节点上的 Claude 和 Codex 都走面板的账号与抓包。`));
  if (sessionId) elements.push(buttons([button('返回会话设置', action(context, { action: 'view', id: sessionId }))]));
  return card('切换执行机器', elements, { subtitle: current });
}
function enginePicker({ engine = 'claude', defaultEngine = 'claude', cwd, sessionId, ...context }) {
  context.expectedSessionId = sessionId;
  const engines = catalogOf(context), ids = engines.ids();
  const elements = [markdown(`**${context.location || '当前位置'} · 当前聊天程序：${engines.label(engine)}**`), muted(`默认聊天程序：${engines.label(defaultEngine)}。不同话题独立绑定，同一话题成员共用。`), markdown('这是切换聊天程序，不是给当前对话更换 AI 模型。切换后接续目标程序上一次会话，无历史则新建；各程序分别保留上下文，不会合并对话。')];
  const choices = ids.filter(id => id !== engine).map(id => button(`切到 ${engines.label(id)} 会话`, action(context, cwd ? { action: 'use_engine', engine: id } : { action: context.forms ? 'new_form' : 'projects', engine: id })));
  if (choices.length) elements.push(buttons(choices));
  else elements.push(muted('当前只配置了这一种聊天程序。'));
  elements.push(muted(`${ids.map(id => '/' + id).join('、')} 可直接带问题；/engine 查看当前引擎；${ids.map(id => '/new ' + id).join(' 或 ')} 强制新建。`));
  if (sessionId) elements.push(buttons([button('返回会话设置', action(context, { action: 'view', id: sessionId }))]));
  return card('切换聊天程序', elements);
}
function permissions(context, binding, requests) {
  const elements = [];
  for (const request of requests.slice(0, 3)) {
    const preview = request.input?.command || request.input?.file_path || request.input?.url;
    elements.push(markdown(`**需要授权 · ${escape(request.tool)}**${request.description ? '\n' + escape(clip(request.description, 120)) : ''}${preview ? '\n```\n' + clip(preview, 180) + '\n```' : ''}`));
    elements.push(collapse('查看本次调用参数', [markdown('```json\n' + clip(JSON.stringify(request.input || {}, null, 2), 400) + '\n```', true)]));
    elements.push(buttons([button('允许本次调用', action(context, { action: 'permission', id: binding.id, requestId: request.id, ...(context.taskMessageId ? { taskMessageId: context.taskMessageId } : {}), behavior: 'allow' }), 'primary'), button('拒绝', action(context, { action: 'permission', id: binding.id, requestId: request.id, ...(context.taskMessageId ? { taskMessageId: context.taskMessageId } : {}), behavior: 'deny' }))]));
  }
  if (requests.length > 3) elements.push(muted(`另有 ${requests.length - 3} 项等待授权，处理后会依次显示。`));
  return elements;
}
function modelPicker({ engine, sessionId, model = '', models = [], accountName = '', forcedModel = '', notice = '', preferredModel = '', defaultModel = '', ...context }) {
  context.expectedSessionId = sessionId;
  const options = new Map(models.filter(item => typeof item.id === 'string' && item.id.length <= 100).slice(0, 50).map(item => [item.id, item.name || item.id]));
  if (model) options.set(model, options.get(model) || model);
  const fallback = preferredModel ? `账号首选（${preferredModel}）` : defaultModel ? `默认（${defaultModel}）` : engine === 'codex' ? '默认（账号实时推荐）' : '默认（CLI 配置）';
  const elements = [markdown(`**${context.location || '当前位置'} · ${catalogOf(context).label(engine)}**`), markdown(`模型：**${escape(model || fallback)}**`), muted(`全局默认（所有机器共享）：${escape(defaultModel || (engine === 'codex' ? '未设置，账号实时推荐' : '未设置，跟随网关 / CLI 配置'))}`)];
  if (notice) elements.push(markdown(escape(notice)));
  if (accountName) elements.push(muted(`代理账号：${escape(accountName)}`));
  if (forcedModel) elements.push(muted(`手动选择的模型受账号固定映射规则约束（${escape(forcedModel)}）。`));
  elements.push({ tag: 'select_static', placeholder: plain('选择模型'), width: 'fill', initial_option: model || '__default__', options: [
    { text: plain(preferredModel ? `默认（账号：${clip(preferredModel,30)}）` : defaultModel ? `默认（全局：${clip(defaultModel, 30)}）` : engine === 'codex' ? '默认（账号实时推荐）' : '默认（跟随网关 / CLI 配置）'), value: '__default__' },
    ...Array.from(options, ([id, name]) => ({ text: plain(clip(name, 48)), value: id })),
  ], behaviors: [{ type: 'callback', value: action(context, { action: 'set_model', id: sessionId, engine }) }] });
  elements.push(muted('下一轮生效，当前任务不受影响。/model 模型ID 可手动指定；/model default 恢复默认。模型选择按会话保存。'));
  if (!models.length) elements.push(muted('暂未获取可用模型列表，请恢复连接后刷新；无法验证的新模型不会保存。'));
  if (models.length > 50) elements.push(muted('下拉框展示前 50 个模型，其余可用 /model 模型ID 指定。'));
  const global = [];
  if (model && model !== defaultModel) global.push(button('设为全局默认', action(context, { action: 'set_default_model', id: sessionId, engine, model })));
  if (defaultModel) global.push(button('清除全局默认', action(context, { action: 'set_default_model', id: sessionId, engine, model: 'default' })));
  elements.push(buttons([button('刷新可用模型', action(context, { action: 'models', refresh: true })), button('返回会话设置', action(context, { action: 'view', id: sessionId })), ...global]));
  return card('选择 AI 模型', elements, { subtitle: catalogOf(context).label(engine) + ' · 仅此会话，下一轮生效' });
}
function currentSession({ binding, item, switched = false, exists = false, running, model = '默认（CLI 配置）', requests = [], nodeLabel = '本机', isCurrent = true, ...context }) {
  context.session = sessionReference(binding);
  context.expectedSessionId = binding.id;
  if (!isCurrent) requests = [];
  const pending = !item && !exists, title = item?.title || '新会话', engines = catalogOf(context), engineId = item?.engine || binding.engine || 'claude', engine = engines.label(engineId);
  const projectName = path.posix.basename(binding.worktree?.repository || binding.cwd) || binding.cwd, project = escape(projectName), where = escape(nodeLabel);
  const elements = pending ? [markdown(`**当前项目：${where} · ${project}**`), muted(`${context.location || '当前位置'} · ${engine} · 直接发送问题开始对话`)] : [markdown(`**${escape(clip(title, 100))}**`), muted(`${context.location ? context.location + ' · ' : ''}${engine} · ${where} · ${project} · ${running ? '● 正在运行' : '已就绪，直接发消息继续'}`)];
  elements.push(muted(`请求模型：${escape(model)}（代理可能映射为其他模型）`));
  if (binding.handoff) elements.push(markdown(`**${binding.handoff.from === binding.handoff.to ? '已创建接续会话 · ' + escape(binding.handoff.to) : '执行位置已切换：' + escape(binding.handoff.from) + ' → ' + escape(binding.handoff.to)}**\n${binding.handoff.reason === 'offline' ? '原机器离线，接管机器已接续新一轮。' : '已按手动选择创建接续会话。'}${binding.handoff.context === 'checkpoint' ? '上下文来自有限的对话检查点，文件和工具状态需核对。' : '没有可恢复的对话检查点，请补充必要上下文。'}`));
  if (binding.worktree) elements.push(muted(`独立工作区 · ${escape(binding.worktree.branch)}`));
  elements.push(...permissions(context, binding, requests), collapse(pending ? '项目位置' : '会话信息', [markdown(pending ? escape(binding.cwd) : `${escape(binding.cwd)}\n\`${binding.id}\``, true)]));
  const actions = pending ? [button('选择项目', action(context, { action: context.forms ? 'new_form' : 'projects', engine: engineId }), 'primary')] : [button('查看最近对话', action(context, { action: 'history', id: binding.id })), button(isCurrent ? '切换会话' : '切换到此会话', action(context, { action: isCurrent ? 'sessions' : 'switch', id: binding.id }), isCurrent ? 'default' : 'primary')];
  if (isCurrent) {
    if (!pending) actions.push(button('新建会话', action(context, { action: context.forms ? 'new_form' : 'projects', engine: engineId })));
    if (running) actions.push(button('结束本轮飞书任务', action(context, { action: 'stop', id: binding.id }), 'danger'));
    elements.push(buttons(actions));
    elements.push(collapse('更改模型、账号或执行机器', [
      muted('模型是回答问题的 AI；Claude Code / Codex 是运行它的聊天程序。切换程序会进入另一条会话，两边分别保留上下文。'),
      buttons([button('更换 AI 模型', action(context, { action: 'models', id: binding.id })), button('账号与连接', action(context, { action: 'route', id: binding.id })), button('切换执行机器', action(context, { action: 'nodes', id: binding.id })), button('切换聊天程序', action(context, { action: 'engine', id: binding.id })), button(`回复形式：${{ wide: '宽屏卡片', markdown: 'Markdown' }[context.replyFormat] || '标准卡片'}（切换）`, action(context, { action: 'reply_format', format: { card: 'wide', wide: 'markdown', markdown: 'card' }[context.replyFormat || 'card'] }))]),
    ]));
  } else elements.push(markdown('这不是本话题当前绑定的会话。可先查看对话；切换到此会话后再修改设置。'), buttons(actions));
  elements.push(muted('直接发送消息可继续当前会话。群和话题内已授权成员共用绑定；卡片操作限发起人。'));
  return card(switched ? '已切换到此会话' : pending ? '新会话已就绪' : '会话设置', elements, { template: requests.length ? 'orange' : 'grey' });
}
const TASK_REPLY = 'task_reply';
const TASK_STATUS = 'task_status';

function taskDetails(elements, title = '详情与操作') {
  return collapse(title, elements, false, TASK_DETAILS);
}

// Count the serialized card: controls, signatures and escaped Markdown share the same byte limit.
function fitTaskAnswer(card, reply, answer, done, sessionUrl) {
  const maxChars = done ? CARD_BYTE_BUDGET : REPLY_PREVIEW;
  const chars = Array.from(answer.slice(0, maxChars * 2)).slice(0, maxChars);
  const prefix = chars.join('');
  reply.content = markdown(prefix).content;
  if (prefix.length === answer.length && cardBytes(card) <= CARD_BYTE_BUDGET) return;

  const hint = done
    ? (sessionUrl ? `[在面板查看完整回复](${sessionUrl})` : '完整回复可在面板的原会话中查看。')
    : '正在输出，完成后可查看完整回复。';
  card.body.elements.splice(card.body.elements.indexOf(reply) + 1, 0, markdown(hint, true));
  reply.content += '…';
  if (cardBytes(card) <= CARD_BYTE_BUDGET) return;

  let low = 0, high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    reply.content = markdown(chars.slice(0, middle).join('') + '…').content;
    if (cardBytes(card) <= CARD_BYTE_BUDGET) low = middle;
    else high = middle - 1;
  }
  reply.content = markdown(chars.slice(0, low).join('') + '…').content;
}

function task({ binding, title, view, elapsed, nodeLabel = '', defaultNodeLabel = '', ...context }) {
  context.session = sessionReference(binding);
  const tools = [...view.tools.values()], requests = view.done || context.readOnly ? [] : [...view.permissions.values()];
  const detailed = context.detailed !== false;
  const complete = view.done && view.phase === '已完成';
  const failed = view.phase === '失败';
  const disconnected = ['连接已结束', '进度同步已中断', '结果待核对'].includes(view.phase);
  const attention = failed || disconnected || requests.length > 0 || (!view.done && !!view.warning) ||
    ['等待原窗口确认', '等待原会话接续', '投递待确认', '等待节点重连', '等待后台任务', '等待原会话汇总'].includes(view.phase);
  const phase = disconnected ? '进度同步已中断' : view.phase;
  const answer = (detailed || view.done) ? view.text : '';
  const seconds = Math.max(0, Math.floor(elapsed / 1000));
  const timing = `${seconds} 秒${tools.length ? ` · 工具 ${tools.filter(tool => tool.state === '已完成').length}/${tools.length}` : ''}`;
  const elements = [], details = [];
  if (disconnected) elements.push(markdown('执行结果尚未确认。请先查看最近对话，确认结果后再继续。'));
  if (detailed && !view.done && view.warning) elements.push({ ...muted(clip(view.warning, 500)), element_id: 'task_warning' });
  if (detailed) elements.push(...permissions(context, binding, requests));
  const reply = { ...markdown(''), element_id: TASK_REPLY };
  if (answer) elements.push(reply);
  else if (!attention || (!detailed && requests.length)) {
    const status = requests.length ? '等待授权，请在本机面板处理。' : complete ? '本轮已完成。' : phase + (view.done ? '。' : '…');
    elements.push({ ...markdown(status), element_id: TASK_STATUS });
  }
  if (detailed) {
    const actions = [button('查看最近对话', action(context, { action: 'history', id: binding.id })), button('会话设置', action(context, { action: 'view', id: binding.id }))];
    if (complete && answer.trim()) actions.unshift(button('生成分享卡', action(context, { action: 'share_result' }), 'primary'));
    if (view.done) actions.push(context.replyFormat === 'wide' ? button('改用 Markdown 回复', action(context, { action: 'reply_format', format: 'markdown' })) : button('改用宽屏卡片', action(context, { action: 'reply_format', format: 'wide' })));
    if (!context.readOnly) {
      if (view.done && failed && view.accepted) actions.push(button('继续未完成任务', action(context, { action: 'continue_task', id: binding.id }), 'primary'));
      if (!view.done && view.canFork) actions.push(button('另起会话立即处理', action(context, { action: 'fork_now', id: binding.id }), 'primary'));
      if (!view.done) actions.push(button(view.nativeAttached ? '断开飞书同步' : '停止当前任务', action(context, { action: 'stop', id: binding.id, ...(context.taskMessageId ? { taskMessageId: context.taskMessageId } : {}) }), 'danger'));
      if (view.nativeAttached && !view.done) details.push(muted('断开飞书同步后，原终端的任务仍会运行。'));
    }
    details.unshift(buttons(actions));
    if (title) details.push(markdown('**本轮问题**\n' + escape(clip(title, 250)), true));
    const route = view.modelRoute;
    const observedModel = route?.responseModel || route?.model || view.reportedModel;
    const model = observedModel ? `${route?.state === 'error' ? '尝试模型' : route?.state === 'pending' ? '调用模型' : '实际调用模型'}：${escape(observedModel)}` : view.done ? '实际模型：未获取到本轮路由记录' : '正在选择模型…';
    details.push(muted([
      ['会话信息', context.location, catalogOf(context).label(binding.engine || 'claude')].filter(Boolean).join(' · '),
      model, (route?.proxyName || route?.accountName) && '代理：' + escape(route.proxyName || route.accountName),
      nodeLabel && '执行机器：' + escape(nodeLabel) + (defaultNodeLabel ? '（本会话绑定，新话题默认：' + escape(defaultNodeLabel) + '）' : ''), '目录：' + escape(binding.cwd), '会话 ID：' + escape(binding.id),
      binding.worktree && '独立工作区 · ' + escape(binding.worktree.branch),
      view.nativeSession?.name && '原终端会话：' + escape(clip(view.nativeSession.name, 80)) + ' · ' + escape(String(view.nativeSession.id || binding.id).slice(0, 8)),
    ].filter(Boolean).join('\n')));
    if (binding.handoff) details.push(markdown(`**${binding.handoff.from === binding.handoff.to ? '已创建接续会话 · ' + escape(binding.handoff.to) : '执行位置已切换：' + escape(binding.handoff.from) + ' → ' + escape(binding.handoff.to)}**\n${binding.handoff.reason === 'offline' ? '原机器离线，接管机器已接续新一轮。' : '已按手动选择创建接续会话。'}${binding.handoff.context === 'checkpoint' ? '上下文来自有限的对话检查点，文件和工具状态需核对。' : '没有可恢复的对话检查点，请补充必要上下文。'}`));
    const reasoning = [...(view.reasoning?.values() || [])].join('\n\n');
    if (reasoning) details.push(markdown('**思考摘要**\n' + clip(reasoning, 3000), true));
  }
  details.push({ ...muted(phase + ' · ' + timing), element_id: 'task_timing' });
  const recent = tools.slice(detailed ? -4 : -8);
  if (recent.length < tools.length) details.push(muted(`显示最近 ${recent.length} 项，完整执行记录保存在面板。`));
  for (const tool of recent) {
    const lines = [`**${escape(clip(tool.name, 60))}** · ${escape(tool.state)}`];
    if (detailed && tool.input) lines.push('**输入**\n```json\n' + clip(tool.input, 120) + '\n```');
    if (detailed && tool.output) lines.push('**结果**\n```\n' + clip(tool.output, 200) + '\n```');
    details.push(markdown(lines.join('\n'), true));
  }
  elements.push(taskDetails(details, detailed ? '详情与操作' : '执行详情'));
  const summary = [view.phase, clip(answer || (detailed && title), 90)].filter(Boolean).join(' · ');
  const output = card(phase, elements, { showHeader: attention, subtitle: '', template: failed ? 'red' : 'orange', summary });
  const signed = withReplySignature(output, context.signature || replySignature(view.modelRoute, '', { engineLabel: catalogOf(context).label(binding.engine || 'claude'), reportedModel: view.reportedModel, finished: view.done === true }));
  if (answer) fitTaskAnswer(signed, reply, answer, view.done, detailed && context.sessionUrl);
  return signed;
}

// Stored progress cards may predate the compact layout. Keep the reply and
// historical details, but only restore controls that still work after restart.
function interruptedTask(original, engineLabel, retrying = false) {
  const output = JSON.parse(JSON.stringify(original));
  const previous = output.body.elements;
  const title = previous.find(item => item.element_id === TASK_DETAILS)?.header?.title;
  const signature = previous.find(item => item.element_id === RESULT_SIGNATURE)?.content ||
    (title?.tag === 'markdown' && title.content.replace(/ · (详情与操作|执行详情)$/, '')) || brandLink;
  const controls = [];
  const clean = value => {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clean).filter(Boolean);
    if (value.element_id === TASK_REPLY) return value;
    if (value.element_id === 'task_timing') value.content = value.content.replace(/^(<font color='grey'>).*? · /, '$1上次同步 · ');
    if ([TASK_STATUS, 'task_warning', RESULT_SIGNATURE, SIGNATURE_DIVIDER].includes(value.element_id)) return null;
    if (value.tag === 'button') {
      const callback = value.behaviors?.find(b => b.type === 'callback')?.value;
      if (callback && ['history', 'view'].includes(callback.action)) controls.push(callback);
      return null;
    }
    if (value.tag === 'markdown' && /^(正在处理你的请求，进展会更新在这张卡片中。|正在处理，完成后会显示回复。|等待授权，请在本机 Panel 处理。|请确认下方工具调用，授权后继续。|\*\*需要授权|<font color='grey'>另有 \d+ 项等待授权)/.test(value.content)) return null;
    if (value.tag === 'collapsible_panel' && /查看本次调用参数/.test(value.header?.title?.content || '')) return null;
    if (['plain_text', 'markdown'].includes(value.tag)) value.content = value.content.replace(/· 执行中(?=\n|$)/g, '· 上次同步时执行中');
    for (const key of Object.keys(value)) if (value[key] && typeof value[key] === 'object') value[key] = clean(value[key]);
    if (value.tag === 'column_set') { value.columns = value.columns.filter(c => c.elements?.length); if (!value.columns.length) return null; }
    return value;
  };
  const details = [];
  if (output.header?.subtitle?.content) details.push(muted(escape(output.header.subtitle.content)));
  const notice = retrying ? '暂时无法连接原执行机，正在重试同步。无需重新发送。' : '执行结果尚未确认。请先查看最近对话，再决定是否继续。';
  const elements = [markdown(notice)];
  for (const item of clean(previous)) {
    if (item.element_id === TASK_DETAILS) details.push(...item.elements);
    else if (item.tag === 'markdown' && item.text_size !== 'notation') elements.push(item);
    else if (item.tag === 'collapsible_panel') details.push(muted(escape(item.header.title.content)), ...item.elements);
    else details.push(item);
  }
  const reference = controls.find(c => c.action === 'history') || controls.find(c => c.action === 'view');
  if (reference) details.unshift(buttons([button('查看最近对话', { ...reference, action: 'history' }), button('会话设置', { ...reference, action: 'view' })]));
  if (details.length) elements.push(taskDetails(details, reference ? '详情与操作' : '执行详情'));
  output.header = { title: plain(retrying ? '等待执行机重连' : '进度同步已中断'), template: 'orange' };
  output.config.summary = { content: notice };
  output.body.elements = elements;
  return withReplySignature(output, signature, engineLabel);
}
const MODE_NAMES = { manual: '手动', failover: '自动故障转移', 'round-robin': '轮询' };
function accountState(account, selected, mode, now) {
  if (!account.enabled) return '已停用';
  const cooling = (account.cooldownUntil || 0) > now ? `冷却 ${Math.ceil((account.cooldownUntil - now) / 1000)} 秒` : '';
  const last = account.lastStatus ? `上次 ${account.lastStatus}` : '';
  return [mode === 'manual' && account.id === selected ? '● 当前' : '', cooling, last].filter(Boolean).join(' · ') || '可用';
}
function routes({ status, codex, pinned, sessionId, notice = '', now = Date.now(), ...context }) {
  context.expectedSessionId = sessionId;
  const { mode, selected, accounts = [] } = status;
  const elements = [];
  if (notice) elements.push(markdown(notice));
  elements.push(markdown('**账号决定请求由哪个订阅或代理提供；更换账号不会切换聊天程序。**'), muted('账号选择和分配策略会影响该程序的全局路由；已固定账号的会话继续沿用其设置。'));
  elements.push(muted(`${status.engine === 'codex' ? 'Codex 账号池' : 'Claude Code 账号池'}：${MODE_NAMES[mode] || mode}${status.connection && !status.connection.connected ? ' · ⚠ Claude 尚未接入本地代理' : ''}`));
  accounts.forEach((account, index) => {
    const current = mode === 'manual' && account.id === selected;
    elements.push(row(`${index + 1}. ${escape(clip(account.name, 40))}${account.id === pinned ? '（本会话固定）' : ''}`, escape(accountState(account, selected, mode, now)), current || !account.enabled ? null : button('使用此账号', action(context, { action: 'route', selected: account.id }))));
  });
  if (!accounts.length) elements.push(markdown('还没有配置可用账号，请在面板「电脑与 AI 账号 → AI 账号」添加或导入登录。'));
  const modes = [['failover', '自动故障转移'], ['round-robin', '轮询']].filter(([id]) => id !== mode).map(([id, label]) => button(label, action(context, { action: 'route', mode: id })));
  const controls = accounts.length ? modes : [];
  const advanced = accounts.length ? [button('清除账号冷却', action(context, { action: 'route', reset: true }))] : [];
  if (codex) advanced.push(button(codex.capture ? 'Codex 改为直连' : 'Codex 启用请求记录', action(context, { action: 'route', codexCapture: !codex.capture })));
  controls.push(button('刷新账号状态', action(context, { action: 'route' })));
  if (sessionId) controls.push(button('返回会话设置', action(context, { action: 'view', id: sessionId })));
  if (codex) elements.push(muted(`Codex：${codex.capture ? '经本地代理抓包' : '直连 OpenAI'}${codex.version ? ' · v' + escape(codex.version) : ''}${codex.authMode ? ' · ' + (codex.authMode === 'apikey' ? 'API Key' : 'ChatGPT 订阅') : ''}`));
  elements.push(buttons(controls), muted('/route 序号或名称 切换账号；/route auto 故障转移；/route rr 轮询；/route reset 清除冷却；/route pin 序号|off 固定当前会话；/route codex direct|proxy'));
  if (advanced.length) elements.push(collapse('连接诊断与冷却设置', [muted('清除冷却会立即重新尝试故障账号。Codex 直连将绕过本地请求记录，请仅在排查连接时调整。'), buttons(advanced)]));
  return card('账号与连接', elements, { subtitle: '账号与策略调整 · 后续请求生效', template: accounts.some(a => a.enabled && (a.cooldownUntil || 0) > now) ? 'orange' : 'grey', summary: `路由：${MODE_NAMES[mode] || mode}` });
}
module.exports = { helpCard, withReplySignature, replySignature, shareCard, resultSnapshot, interruptedTask, PAGE_SIZE, SESSION_PAGE_SIZE, REPLY_PREVIEW, card, markdown, button, buttons, collapse, sessionRecovery, sessionList, sessionUserMessages, projectList, nodePicker, enginePicker, modelPicker, currentSession, task, routes, MODE_NAMES };
