# Mac 客户端的进度说明与最终答复混排

- 2026-12-28 · 1.1.0 本机验证通过。
- 范围包括 Claude Code、Codex、`claudeMessages`、`codexMessages`、`toolsBefore`、`codexPhase`、`ReplyTurn` 和 `MessageView`。
- [网页 Claude Code 步骤](2026-12-28-claude-turn-steps.md)、[Codex 消息阶段](2026-12-24-codex-turn-display.md)、[Codex 记忆引用](2026-12-24-codex-memory-citation.md)和[底栏](2026-12-24-claude-reply-footer.md)已处理相似问题。Mac 客户端使用独立的 SwiftUI 视图，先前的[表格修复](2026-12-28-macos-markdown-tables.md)只涉及正文排版。

## 现象与根因

旧客户端先显示整轮工具，再显示所有回复文字。服务端提供的文本块起点、工具位置和阶段字段没有进入客户端模型，过程说明既和答案一起复制，也无法在对应工具前后展开。拆分时还需处理服务使用 UTF-16 偏移、Swift 按扩展字形簇处理字符串的差异。

## 处置与边界

[消息模型](../../../macos/Sources/MyAgents/Models.swift)保留历史和流式边界。[回复拆分](../../../macos/Sources/MyAgents/ReplyTurn.swift)按原始偏移取出文字，将连续工具分组，优先使用明确的最终答复。旧数据或偏移无效时保留全文。只有过程说明时保持展开。Codex 记忆标记只在显示层过滤，代码示例保留。不会重写原生记录、调整授权或发送输入。

[原生界面](../../../macos/Sources/MyAgents/ReplyViews.swift)展示用时、工具摘要和失败数。复制或引用只使用可见答复，引用后由用户决定是否发送。费用仅在服务返回估算值时提供。回退到 1.0.1 可保留 Markdown 表格，执行过程会恢复为旧的合并展示。

## 回归与防复发

修前缺少按轮展示结构，另一个测试复现了把仅有的 Codex 进度当成最终答复。[客户端检查](../../../macos/Tests/ClientChecks.swift)覆盖中英文和 emoji 偏移、无效边界、工具前后顺序、多段 Markdown、旧历史、流式阶段、记忆引用及中断续读。`./macos/test.sh` 的 10 组检查和断线测试通过，`./macos/build.sh` 构建通过。

本机只读抽查两个引擎的 29 条回复，校验工具索引按原顺序各出现一次。用原生视图检查浅色、深色、窄窗口、生成中和完成后的工具折叠栏、表格和底栏。使用本地模拟数据检查界面，未重放业务操作或调用付费模型。此处只借鉴消息展示交互，未改动 Orca 源码。

## 2026-12-28 · 1.1.1 运行中提前折叠

**现象与根因**　`WorkSummary` 运行时展开，但内部的 `ToolGroup` 仍默认关闭，连续调用只剩两行相同的命令计数。旧测试验证了工具相对顺序，未验证每次调用在运行中都是独立可见的一行。调用模型也一直显示在消息开头。参考[运行进度](2026-12-24-claude-live-progress.md)确认单次工具返回不能结束一轮。

**处置**　[回复拆分](../../../macos/Sources/MyAgents/ReplyTurn.swift)给每次工具调用独立位置，生成中的文字按原顺序展示，收到终态再提取答复。[消息视图](../../../macos/Sources/MyAgents/Transcript.swift)显示提供方的说明和脚本，支持逐条复制，原始参数与返回结果仍按需查看。部分调用和完整参数用调用 ID 合并。客户端不执行脚本，不把模型推理或客户端猜测转成助手回复。[底栏](../../../macos/Sources/MyAgents/ReplyViews.swift)只在完成后展示引擎、模型、操作和用量。回退至 1.1.0 会恢复提前折叠，不影响原始会话。

**验证**　修前用 13 条连续调用复现只有一个工具组。修后 `./macos/test.sh` 的 11 组检查与断线续读通过，覆盖连续调用、部分与完整参数去重、命令原文、文本穿插和终态。另用既有 Claude Code 记录只读回放，36 次 Bash 的顺序、说明和脚本与历史一致，未重发。用本地合成消息核对深浅色、宽窄窗口、Claude Code 与 Codex、表格及长模型名换行。只展示服务实际返回的字段，历史接口已截断的参数无法由客户端补全。

## 2026-12-28 · 1.1.2 运行中完整脚本挤占正文

**复现**　1.1.1 消除了重复的命令计数，但旧检查只验证每次调用能否看到，误把“保留助手原话和操作顺序”落实为“所有脚本默认展开”。多行命令占满窗口，文字说明很难找到。新测试在修前复现 13 次调用产生 13 行详情。

**修正**　对照[面板设计记录](../../panel-design.md)所列 Orca 1.4.324 源码，[回复拆分](../../../macos/Sources/MyAgents/ReplyTurn.swift)按正文分隔调用区间，保留独立任务、提问和后台启动边界。[原生视图](../../../macos/Sources/MyAgents/ReplyViews.swift)默认只显示计时、原话和每组的简要状态，按首条调用标识记住展开选择。正在工作的末尾组显示最近操作，前序组仅在全部确认成功时打勾。命令正文和工具输出按需显示，不根据推理内容生成助手说明。回退到 1.1.1 恢复逐条显示，服务与原始记录不变。

**验证**　`./macos/test.sh` 通过 12 组检查和断线续读，覆盖文字顺序、连续命令聚合、活跃与结束状态、混合调用、失败与无回执、网页地址裁剪及独立任务。初次临时回放脚本误读追加消息的标识字段，修正为输入事件的 `id` 后，历史与运行记录的前 11 条命令逐条一致，连续 19 条命令只占一行。仅回放数据，未执行原命令。原生视图检查覆盖深浅色、宽窄窗口和模拟搜索、集成及 Bash 进度。116 项相关 Node 回归、发布构建和 ZIP 解压签名检查通过。

## 2026-12-28 · 1.2.1 底栏只显示输出 Token，费用藏在详情中

**现象与根因**　此前只调整了底栏位置和过程分组。Mac 的 `ChatMessage.applyUsage` 从单轮快照里只取输出量作摘要，估价仅拼进弹窗。修前通过含缓存和推理明细的样例复现了总数断言失败。[网页 Claude Code 底栏](2026-12-24-claude-reply-footer.md)与[Codex 用量](2026-12-24-codex-reply-usage.md)已经使用单轮口径，客户端可以直接复用现有数据。

**处置与边界**　[消息模型](../../../macos/Sources/MyAgents/Models.swift)从历史记录或完成事件的 `claudeUsage`、`codexUsage` 读取本轮输入和输出。缓存读写包含在输入中，推理包含在输出中。仅有单项时保留标识，不能使用整个线程的累计用量代替。金额只展示服务返回的 `estimateUsd`，保留小额提示，缺价时省略。仅有配置模型时注明来源。重连优先使用完成事件时间。[底栏](../../../macos/Sources/MyAgents/ReplyViews.swift)在答复下方展示操作、时间、智能体、模型、用量和估价。仅有工具调用时不显示复制和引用。回退到 1.2.0 会恢复旧摘要，无需改动计价和历史记录。

**验证**　`./macos/test.sh` 的 16 组检查与[模拟断线续读](../../../macos/Tests/loopback.cjs)通过，覆盖两种引擎的历史与流式结束、缺价、极小金额、多模型、单项计数、缓存与推理、旧记录和重连时间。140 项消息、历史与用量相关 Node 回归通过。发布构建、ZIP 解压及签名验证通过。原生窗口核对深浅色、宽窄窗、超长模型名及无正文场景。最初的混合样例误将已展开的历史子项当作运行中的命令图标，区分测量对象后验证子项保持 15 点缩进，活动行与[正文列](2026-12-28-macos-chat-column.md)对齐。离屏窗口未挂载时无法触发弹窗，改用已挂载的原生测试窗后，在宽窄两档均验证点击用量可见明细。只读核对现有记录，交互测试使用本机模拟数据，未调用付费模型或核对实际账单。

## 2026-12-29 · 1.5.0 连续命令只剩最后一条说明，运行状态与消息分离

**复现与原因**　检索 ReplyTurn、TurnProcess、ToolRunLabel、工作计时和[网页进度修复](2026-12-29-live-turn-display.md)。早期的聚合检查只要求把连续命令压成一行。只读比对同一问题的两个独立执行记录，一份在第一次调用后就有助手说明，另一份连续多次调用都没有正文。旧版只保留最近的命令说明，输入区的等待状态又与末组的进行时同时出现。切走后没有记录阅读位置，通用引擎的消息起点未参与拆分。

**处理与边界**　[拆分](../../../macos/Sources/MyAgents/ReplyTurn.swift)兼容三种历史位置和流式通用起点，按自然语言分组工具。没有说明文字且只有一组命令时额外保留最多两条不同的近期描述，详情仍需展开。末组沿用 Orca 的进行时直到收到后续正文或整轮结束，数字代表组内累计量，不能据此判断并发数。不会从脚本、工具结果或模型推理生成助手正文。[原生视图](../../../macos/Sources/MyAgents/ReplyViews.swift)把运行环移到回复末尾，沿用已有动画和减少动态效果设置。停止操作沿用目标核对和二次确认。

[会话](../../../macos/Sources/MyAgents/Models.swift)仅在内存记录离开时的行数、末行长度和识别本轮所需的标识。切回应用或会话后标出首处增长，单独的工具回执不算新消息。只标记可识别的同轮回复，重新启动应用后不保留。没有新增接口或改变执行归属。回退可恢复 1.4.1 客户端，不影响后台任务及原记录。

**验证**　先用混合工具组复现旧版摘要断言失败。修复后执行 `./macos/test.sh --window`，22 组检查、断线续读、原生窗口切走与返回、运行环唯一性和终态移除、滚动跟随、历史分页、图片粘贴及展开检查通过。另用合成记录检查深浅色、窄窗、大字号、无正文与完成状态，修正窄窗失败次数分行。只读回放两个 Claude Code 轮次与一个 Codex 轮次，核对调用顺序、混合组失败数、纯命令摘要，无重发和额外模型请求。以下消息与历史回归共 179 项通过。发布构建、ZIP 解压内容比对和本地签名校验通过。未在真实运行任务上触发停止。

```sh
node --test --test-concurrency=2 tests/{chat-stream,chat-insights,chat-job,chat-actions,chat-history-follow,conversation-state,conversations,codex-history-incremental,history-worker,chat-progress}.test.js
```

## 2026-12-29 · 1.5.1 中途思考摘要没有进入 Mac 聊天过程

**复现与根因**　检索 reasoning、thinking、chat-reasoning、工具分组。上一版保留助手正文和命令描述，但未接入网页已有的思考摘要事件。单独核对一轮只有工具和末尾正文的记录，期间实际没有摘要事件，后台状态重复工具标题。两种情况在旧客户端看起来相同。另见[代理和模型](2026-12-29-macos-model-display.md)。

**处理**　[消息分段](../../../macos/Sources/MyAgents/ReplyTurn.swift)按面板提供的摘要标识原位更新，记住首次出现时的工具数量和 UTF-16 位置。与正文分离，保留最终答复的复制、引用和分叉边界。运行时可折叠，长摘要先预览 160 字符。打开其他入口启动的运行任务时，[只读观察](../../../macos/Sources/MyAgents/RunDisplay.swift)复用已有任务事件端点，按会话、任务和消息过滤，摘要之外的事件只用于定位，不执行投递、停止或审批。离开视图后结束观察。没有事件流时保留正常历史读取。缺少位置的旧摘要集中在执行过程开头，原记录未提供的内容无法补出。不读取模型内部状态，不改变模型请求、采集或历史存储策略。回退至 1.5.0 恢复此前的工具展示。

**回归**　修前新增检查无法识别摘要分段。修后运行 `./macos/test.sh --window`，覆盖重复快照、交错命令、历史更新、无位置摘要、跨轮隔离、断线续读、模型详情、窄窗和滚动。通过[回环流](../../../macos/Tests/loopback.cjs)检查只读回放和增量更新，没有对真实会话重发提问。24 组客户端检查、原生窗口测试、以下 186 项面板回归、发布构建、ZIP 解压内容比对和本地签名检查通过。未额外调用付费模型，未实测跨机重新连接。

```sh
node --test --test-concurrency=2 tests/{chat-model-picker,chat-stream,chat-insights,chat-job,chat-history-follow,conversation-state,codex-history-incremental,history-worker,chat-progress,standard-events,chat-actions}.test.js
```

## 2026-12-29 · 1.6.0 混合工具只显示调用数量，缺少面向用户的阶段进度

**复现**　检索工具分组、reasoning、recentCommands、ReadEdge 和 Claude 启动参数。1.5.1 解决了已送达摘要的展示，但部分执行轮次持续返回工具调用。只读核对一个 46 次命令和 1 次其他调用的样本，此时没有助手正文和思考摘要。旧版只为纯命令组保留两条描述，混合调用会清空近期操作。用户也希望切回时不再插入蓝色「新消息」标记。

**处置与边界**　删除标记及相应离开、返回和草稿监听。保留前台刷新和[阅读位置](2026-12-28-macos-scroll.md)。[Mac 提交](../../../macos/Sources/MyAgents/Models.swift)在启动 Claude 对话时请求阶段汇报。[执行管理器](../../../core/session-manager.js)仅接受显式布尔开关，[Claude 适配器](../../../engines/claude/session.js)将固定的简短进度要求和文件交付指令合并为单一启动参数，不改变用户原文、授权、账号和原生配置。不额外提交消息，不要求输出内部推理。只对新启动或恢复的托管进程生效，运行中加入沿用原进程。接口见[远程手册](../../remote-cli.md)。

模型输出正文时继续按原顺序展示。连续工具组的「近期操作」从末尾最多 12 次调用中取至多 3 个不同操作，常见英文描述按关键词归类，其他描述保留短标题。归类可能不精确，可展开核实原调用。不从脚本、回执或隐藏内容生成结论。此展示不写入回复或历史。回退客户端会停止请求该开关，旧执行机忽略它。

**回归**　修前复现 Mac 请求未带开关、执行机未传递提示、混合工具缺少摘要。首版模拟测试误把 Claude 初始化帧当作用户输入，已改为按帧类型核验。用模拟 CLI 验证原提问不变、只追加一次固定提示、未开启或传入字符串时不生效。用模拟数据检查宽窄窗，未新建付费请求，具体模型汇报频率未实测。以下 267 项面板回归通过。

```sh
node --test --test-concurrency=2 tests/{chat-stream,session-manager,claude-cli,claude-native-session,chat-job,remote-cli,history-worker,execution-read,direct-agent-jobs,chat-history-follow,conversation-state,chat-progress,codex-history-incremental,chat-actions,chat-insights,standard-events,cluster-server}.test.js
```

## 2026-12-29 · 1.6.3 阶段消息被工具描述干扰，整轮展开时脚本也被打开

**复现**　检索 ToolRunLabel、TurnProcess、阶段折叠和只读事件回放。上一版尝试用命令描述补足无正文阶段，导致长标题与工具摘要重复。单条已完成命令还会直接显示标题。只读观察其他入口发起的任务时，正文事件只用于计算摘要偏移，显示需等历史刷新。旧的展开状态可能让手动查看过的脚本在任务结束后继续展开。

**处理**　[消息分段](../../../macos/Sources/MyAgents/ReplyTurn.swift)保留模型发出的正文和工具相对位置，删除本机对工具标题的概括。工具前的阶段文字不能作为末尾答复，完成事件单独返回的最终文字只补一次。[只读观察](../../../macos/Sources/MyAgents/RunDisplay.swift)按任务和消息校验，只有已知工具位置并且正文前缀一致时才补入更新。[原生视图](../../../macos/Sources/MyAgents/ReplyViews.swift)独立折叠各阶段，脚本、参数、标题和输出按需展开。结束后用时栏收起过程，重新打开时只展开阶段列表。保留错误和中断提示，不恢复分隔线。开启阶段更新的[托管进程](../../../engines/claude/session.js)请求助手在工具组之前发出面向用户的普通正文。已有进程沿用启动时的指令，未发出的消息不能补造。回退客户端和执行服务可恢复原展示，无需迁移数据。

**验证**　修前复现单条脚本标题出现在收起行，且启动提示缺少工具描述与公开正文的区别。修后 `./macos/test.sh --window` 的 24 组客户端检查、回环和原生窗口验证通过，覆盖部分参数去重、阶段顺序、终态折叠、答复边界和跨轮隔离。新增模拟用例最初重复使用上一轮的工具编号，改为使用当前轮次后复测通过。用已有记录只读复现三组调用与两段阶段消息交替，确认最终答复完整。合成数据检查深浅色、宽窄窗口、无正文和折叠前后状态。发布构建、安装包解压内容和签名通过。未对真实会话重发任务或检查供应商是否遵循新增提示。相关 Node 回归和调整后的启动参数检查通过。

```sh
node --test --test-concurrency=2 tests/{chat-stream,session-manager,claude-cli,claude-native-session,chat-job,remote-cli,history-worker,execution-read,direct-agent-jobs,chat-history-follow,conversation-state,chat-progress,codex-history-incremental,chat-actions,chat-insights,standard-events,cluster-server}.test.js
node --test tests/claude-cli.test.js
```

**2026-12-29 续聊排查**　若启动参数正确但上游仍只返回工具调用，还需核对实际请求是否沿用了旧系统提示。见[续聊时阶段要求未送达](../execution/2026-12-29-claude-resume-progress.md)。

**2026-12-29 · 1.6.4**　[撤销额外阶段汇报要求](../execution/2026-12-29-claude-resume-progress.md)。启动参数和 Mac 请求不再控制模型写作，原生正文、工具分组、折叠和最终答复的显示规则保持不变。

## 2026-12-30 · 完整答复被后续监控回报折叠

**现象**　Mac 1.8.2 只保留最后一次工具之后的文字。主会话已经发出一份完整清单，监控回报稍后唤醒同一个会话。两段都有原生结束标记，却共用一个历史消息位置。最后一段短通知把第一份答复挤进了过程折叠区。旧测试只验证单个答复和一组阶段消息。

**处置**　参照 [Orca 1.4.327 的答复保留规则](https://github.com/stablyai/orca/blob/v1.4.327/src/shared/native-chat/transcript/folding/native-chat-turn-fold.ts)。[历史读取器](../../../server.js)在主回复的 end_turn 或 stop_sequence 处保留结束标志。[Mac 分段](../../../macos/Sources/MyAgents/ReplyTurn.swift)保留这些答复、连续正文和提问前的说明。工具说明与命令保持原顺序。展开时已有正文只出现一次，收起后复制与导出仍保留可见答复。原始偏移、历史位置、分叉校验、提示词和 Codex 阶段规则不变。没有可用边界的旧数据保持整段可读。

**验证**　修前历史测试缺少两个原生答复标记，Mac 测试只得到补充文字。[历史回归](../../../tests/history-worker.test.js)、[客户端回归](../../../macos/Tests/ClientChecks.swift)、[窗口展开及收起](../../../macos/Tests/WindowChecks.swift)修后通过。本机只读回放验证 2,339 字符的原始清单与 174 字符的补充均完整出现。旧客户端仍可能折叠较早答复。监控显示另见[后台工作](2026-12-30-macos-background-work.md)。
