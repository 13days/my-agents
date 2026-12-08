# 用 CLI 或其他 Agent 操作 my-agents

从具备命令执行能力的飞书 AI 员工、OpenClaw、Codex、Claude Code 等 Agent 发起工作，远端面板负责打开项目、启动引擎、选择账号和保留历史。调用方只需客户端和可达的面板地址。用 `remote sessions find` 查找飞书、企微、网页和终端使用过的会话，用 `remote jobs submit` 续接或新建任务。任务运行时可看进度、追加要求，结束后取回答复和产物。管理授权还可操作模型代理、聊天渠道和工作流。[skill 原文](https://raw.githubusercontent.com/13days/my-agents/main/skills/my-agents/SKILL.md)

## 查看一台电脑上的 Agent 工具

网页从「工作 → 工具箱」进入。CLI 使用面板的所有者或管理授权，先取机器 ID，再读取那台电脑自己的目录。

```sh
my-agents remote toolbox machines
my-agents remote toolbox list --machine-id MACHINE --engine codex --kind skills
my-agents remote toolbox get --machine-id MACHINE --engine codex --kind skills --key RESOURCE_KEY
```

MACHINE 使用第一步返回的 id，RESOURCE_KEY 使用列表的 key。省略 `--engine` 时使用目标电脑在 `defaultEngine` 返回的引擎。`kinds` 列出全局工具类型，`projectKinds` 列出可用 `--workspace-id` 查询的项目工具类型。电脑离线时返回离线状态。三个操作都只读。

## 第一次连接

**安装到当前 Agent。** 在调用方用 Node.js 18+ 安装 CLI，再选择技能的安装目录。下面的 skills CLI 命令需要 Node.js 22.20+，默认安装到当前项目。

```sh
npm install --global --ignore-scripts @13days/my-agents
npx skills add 13days/my-agents --skill my-agents -a codex claude-code
```

- **安装到用户技能目录**：`my-agents skill install both` 安装客户端自带的版本，单独安装可把 `both` 换成 `codex` 或 `claude`。
- **OpenClaw 或其他兼容 Agent**：向该 Agent 使用的技能目录运行 `my-agents skill install --dir <skills-directory>`。重新加载调用方的技能列表，再请它使用 `my-agents`。只有 shell 工具的 Agent 也可以直接调用 CLI。
- **跟随主分支**：面板使用 GitHub main 时，可用 `npm install --global --ignore-scripts github:13days/my-agents#main` 获取同版本客户端及内置 skill。已有源码也可直接调用 `node /源码目录/server.js remote`。

**连接到已有面板。** 配对后，Agent 发起的任务会在授权的执行机器上运行。

1. 所有者在远端网页打开「电脑与 AI 账号 → 连接外部 Agent」，点「新增连接」，填写名称并选择接入电脑。选择只读、单项目协作或面板管理后，点「生成配对命令」。项目模式使用已配置的项目和机器目录映射。
2. 在调用方终端执行窗口中复制的完整配对命令，配对码在十分钟内可用一次。网页确认接入后会返回授权列表，调用方在私有配置文件内保存连接地址与凭证。
3. 执行 `my-agents remote whoami` 核对地址和权限。用 `my-agents remote catalog` 查看远端实际支持的命令。每个操作都可以用 `describe` 查看参数、路径和方法。

### 配对地址离线时

配对成功会保存当时的集群面板入口。每次运行 CLI 都先连接原配对地址，平时读取能力列表时会顺带获取最新地址，在后台更新本地缓存。已配对的旧配置在升级 CLI 后成功连上一次即可补齐。运行 `my-agents remote whoami` 可以查看：

| 字段 | 含义 |
| --- | --- |
| `preferredPanel` | 配对时选择的首选入口 |
| `panel` | 本次实际提供服务的入口 |
| `endpoints` | 本配置可尝试的面板地址，首选在前 |

首选入口连接失败或入口网关暂不可用时，CLI 尝试同一集群的其他面板。原地址恢复后，下次调用自动优先使用。见证节点不提供面板接口。HTTPS 配对仅尝试 HTTPS 备选入口。只有已配对的 Agent 凭证支持跨节点切换；本机面板所有者凭证保留在原入口。更新前一直离线且没有缓存的客户端，需要先连接一个已知可达的面板。

写请求在已经发出、结果未知时会返回核对提示。入口切换不会迁移运行中的任务或各机独有的记录。查询指定电脑的数据时继续传入 `--machine-id`。

协议 v1 在 `POST /api/agent-access/redeem` 和持配对凭证的 `GET /api/capabilities` 响应中附带 `endpoints`。它包含集群、当前面板、授权 ID，以及各面板的成员 ID 和入口列表。CLI 在使用缓存的成员入口前通过 `POST /api/agent-access/endpoint-proof` 核对节点身份，验证通过才向该地址发送凭证。

在「电脑与 AI 账号 → 连接电脑」中，每张机器卡片列出实际通过该面板配对或访问过的外部 Agent。所有者也可用 `my-agents remote access list` 查看每份授权的 `machineIds`。旧版授权会根据接收面板的历史任务或下一次凭证访问补齐归属。任务实际在哪台机器运行，可在任务详情中查看。

只监听本机的面板可通过 SSH 转发接入，例如在调用方运行 `ssh -N -L 14321:127.0.0.1:4321 user@server`，再连接 `http://127.0.0.1:14321`。跨不可信网络使用 HTTPS 或 SSH 隧道。面板现有的 10 分钟网页登录链接用于浏览器，Agent 使用单独签发的配对码。

自动化环境可以通过密钥管理器注入 `MY_AGENTS_PANEL_URL` 和 `MY_AGENTS_TOKEN`。可信的所有者客户端也可用 `connect <url> --token-stdin` 接受原有面板凭证。需要独立配置时设置 `MY_AGENTS_CLIENT_DIR`。运行 `remote logout` 移除本机保存的信息，在签发面板撤销授权会拒绝后续 API 请求，已经启动的任务继续由面板管理。

## 在第二台电脑接手续聊

先用标签找回会话并确认机器、引擎和项目。下例里的大写参数要换成面板返回的标识。

```sh
my-agents remote sessions find --tag 产品需求 --tag '飞书 · 设计组'
my-agents remote sessions messages SESSION_ID --source transcript --limit 5
my-agents remote jobs submit --session-id SESSION_ID --prompt '检查移动端的测试结果' --message-id review-mobile-001
```

提交后即返回 `jobId`。首次提交时未提供 `messageId`，CLI 会生成一个并先写到标准错误。网络中断后，带相同凭证、相同参数和原 `messageId` 再提交，可取回原任务。执行阶段遇到的错误保存在任务记录里。

执行期间用 `my-agents remote jobs show JOB_ID` 查看任务，或用 `my-agents remote jobs follow JOB_ID --format compact` 实时流式跟踪标准进度事件（`init` / `step_update` / `result`，支持 `--only phase,tool,permission,final`、`--after`、`--timeout`）。支持实时进度的面板会在 `progress` 中返回当前阶段、活跃工具、阻塞子任务数、最近输出或待确认项。跨集群查看全部机器的任务与准备中执行可用 `my-agents remote jobs list`（`?localOnly=1` 仅查当前入口面板）。

Claude Code 在对话里启动的盯盘会出现在 `jobs list` 的 `monitors` 中。按名称或原生任务 ID 查找，用 `sessionId` 回到原会话。在原对话顶部点击「会话监控」，或在启动监控的回复下点击「查看监控任务」。跨对话查找可用「⌘K / Ctrl K → 任务」。读取 `sessions messages SESSION_ID --source transcript --limit 1` 也能从 `monitors` 拿到该会话的监控回执，包括更早消息启动的任务。`started` 表示引擎确认启动，`expiresAt` 为预计到期时间。超过期限且没有结束回执时显示 `deadline_passed`。已完成、失败和主动停止分别显示 `completed`、`failed` 和 `stopped`。部分机器离线或读不到监控时，查看 `unavailable` 和 `monitorsUnavailable`。

```sh
my-agents remote wait JOB_ID --timeout 180
my-agents remote jobs result JOB_ID
my-agents remote sessions artifacts SESSION_ID
```

可在另一台电脑使用同一签发面板和同一项目授权查询该项目的远程任务。等待或流式跟踪超时退出码为 2，服务端继续运行。完成退出码为 0，失败、已取消或结果未知为 1。指定 `jobs events JOB_ID --after 0 --limit 100 --format standard` 可按标准事件格式分页读取日志，下一页传上次返回的 `next`。结果文本超过 256 Ki 字符会标记 `truncated`，完整记录可分批读。向运行中的任务追加消息使用 `jobs input JOB_ID --prompt ... --message-id FOLLOWUP_ID [--mode insert|queue|steer]`，读取该后续轮次的答复须传 `jobs result JOB_ID --message-id FOLLOWUP_ID`，需要停止时用 `jobs stop JOB_ID`。

## 安全策略、定时任务、Skill 校验与 ACP

- **安全策略**：`my-agents remote policy get` 读取全局 `allow` / `ask` / `deny` 规则，`my-agents remote policy save` 保存并同步集群（命中 `ask` 在面板与飞书卡片弹出审批）。
- **定时任务**：`my-agents remote schedules list|create|update|enable|disable|run|remove|history` 管理单主节点 Cron 定时任务（默认禁用，需显式启用）。
- **Skill 校验与 ACP**：`my-agents skill validate [path] [--strict] [--json]` 校验 skill 元数据与工作区符号链接边界；`my-agents acp [--url <panel>]` 启动 stdio JSON-RPC 2.0 ACP 服务（通过 `MY_AGENTS_PANEL_URL` 和 `MY_AGENTS_TOKEN` 鉴权）。

## 按功能找命令

| 目标 | 命令组 |
| --- | --- |
| 查历史、标签、产物，发起和跟进任务 | `sessions`、`tags`、`search`、`jobs`、`chat` |
| 连接机器，选择项目和模型 | `machines`、`workspaces`、`cluster`、`engines`、`accounts`、`proxy`、`codex` |
| 设置聊天软件、处理助理建议 | `im`、`feishu`、`wecom`、`assistant` |
| 编辑命令、技能、专属助手、工作流和配置 | `commands`、`skills`、`agents`、`plugins`、`workflows`、`config` |
| 查询统计、诊断、更新和授权 | `reports`、`usage`、`diagnostics`、`updates`、`panel`、`access` |

例如 `my-agents remote catalog tags`，再运行 `my-agents remote describe tags.edit`。GET 命令把命名参数作为查询条件，其他命令作为 JSON 字段。复杂对象或数组可通过 `--data @request.json` 或 `--data -` 传入。写操作中的查询参数用 `--query engine=codex`。JSON 默认输出到 stdout，流式订阅使用原生 SSE。

`remote panel views` 返回可打开的网页路径，可与 `whoami` 的面板地址组合。运行 `my-agents remote panel themes` 可查看该面板实际安装的主题、各语言名称和明暗模式。分屏布局、字号、所选主题、自选背景图和草稿属于各浏览器。用户可在网页的「显示 → 背景图」上传静态或动态图片、调整背景透明度或恢复默认，同一面板地址的标签页同步设置，各分屏共用整页背景。执行机器上的服务安装、节点接入和首次集群初始化使用已有的 `my-agents service`、`node`、`cluster` 等本机命令。

### 对话文件夹与收藏

`my-agents remote folders list` 的 `folders` 包含全部文件夹。「收藏」是始终保留的默认文件夹，`defaultFolderId` 指向它。`locations` 将会话 ID 映射到唯一的文件夹 ID。`marks` 为旧客户端提供默认文件夹成员的收藏时间。`folders edit` 使用管理授权。

```bash
my-agents remote folders edit --action create --name 产品需求
my-agents remote folders edit --data '{"action":"move","id":"FOLDER_ID","sessions":["SESSION_ID"]}'
my-agents remote folders edit --data '{"action":"unfile","sessions":["SESSION_ID"]}'
```

自建文件夹改名用 `rename` 并传 `id`、`name`。`delete` 删除文件夹，里面的对话回到列表。`unfile` 移出对话。一次操作针对一条对话，交接过的对话按“根会话、其他阶段”的顺序传 `sessions`。一个对话可用 `tags list` 在多个标签下查看。

更换执行电脑、项目或引擎后，`sessions find` 按整条对话返回手动名称及当前阶段的执行位置。用 `sessions rename ID --title 名称` 改名后，后续阶段会沿用这个名字。查看指定阶段的原始消息可用 `sessions messages ID --source transcript`。

网页和 CLI 共用会话名称。飞书会话用用户提问命名，自愈任务用具体报错命名。发「继续」时优先沿用已有主题。历史会话在读取时应用相同规则，手动名称优先。


在网页「对话 → 按标签 → 管理标签」打开 **AI 自动标签**，或用管理凭证执行 `my-agents remote tags edit --data '{"action":"configureTopics","enabled":true}'`。主节点分批整理新旧对话，只抽取开头和最近的用户提问，优先复用同义标签，每个对话最多分配两个 AI 主题。手工解绑后会记住选择。首次安装默认关闭。每天最多向模型提交 60 个对话样本（UTC 日，重试计数），同样的提问抽样不会重复提交。用 `my-agents remote tags list` 查看 `automation`，关闭时将 `enabled` 改为 `false`。


旧指令 `favorite` 和 `move` 的空目标 `id:""` 都会把对话移到默认文件夹。`remove` 只移出该文件夹的成员。按 ID 执行 `rename` 和 `delete` 只适用于自建文件夹。


## 权限与扩展

- **只读**可以查看全局对话、消息、任务和用量，适合可以读取历史的调用方。
- **指定项目**限定面板可查的会话和可调度的项目目录。运行仍使用配置好的引擎和该机器上的系统账号权限。需要文件系统隔离时，在隔离的执行环境中配置项目。项目凭证可查看并操作同一项目由远程接口发起的任务。
- **面板管理**可以操作聊天渠道、机器、账号、资源、诊断和更新，应只授予可信的调用方。签发其他授权、直接读取连接密钥和原始 API 命令需所有者身份。授权列表和撤销入口在签发面板。
- **能力发现**由服务端 `GET /api/capabilities` 提供协议版本、可用操作和参数说明。新增面板操作时，在 `remote/catalog.js` 登记方法、路径、权限和参数，CLI 和 skill 即可发现。CI 检查目录唯一性、路由族、网页静态调用和远程流程。所有者可通过 `my-agents remote api GET health` 直接访问面板原生接口。

## 按电脑查看用量、对话和代理请求

从 `my-agents remote reports machines` 取得电脑的 `id`、在线状态和 `operations`。下列命令中的 ID 使用该列表返回的值。省略电脑时读取当前面板。

```sh
my-agents remote reports work --machine-id ID --days 7 --sort cost --limit 20
my-agents remote usage stats --machine-id ID
my-agents remote codex stats --machine-id ID
my-agents remote diagnostics list --machine-id ID --session-id SESSION_ID
my-agents remote diagnostics get REQUEST_ID --machine-id ID
```

工作报告以对话为单位。用 `--project`、`--engine` 和 `--days`（7、30 或 0 表示全部）限定范围，`--sort` 支持 `cost`、`tokens` 和 `recent`。用 `--offset` 翻页，`totals` 始终对应全部匹配工作。时间按 UTC 日期计算。`costUsd` 为可估部分，`pricing` 区分完整估价、部分估价、无价格和无用量（`priced/partial/unpriced/unmetered`）。订阅金额按需自定参考价。管理授权可用 `my-agents remote reports rate --query machineId=ID --data '{"model":"my-model","inputUsd":1,"cachedUsd":0.1,"outputUsd":3}'` 设置每百万 Token 的估价，或提交 `{"model":"my-model","remove":true}` 恢复默认。旧的只读 `reports activity` 保留，支持 `--since`（Unix 毫秒）。`archived` 表示只剩历史索引。请求可能包含完整的输入和输出，诊断需要管理授权。按处理请求的代理所在电脑排查，同一个请求编号可能出现在不同电脑上。纯执行节点提供会话和用量，由面板代理保留诊断记录。Claude Code 每日费用提醒可通过 `reports live` 读取、用 `reports budget` 在指定面板设置。

在「电脑与 AI 账号 → AI 账号」选择 Claude Code 或 Codex，打开「账号与模型」。独立终端配置在「本机终端」，本机代理请求统计在「账号用量」，对应 CLI 命令为 `remote accounts usage --engine claude` 或 `--engine codex`。共享账号列表按备用顺序排列，展开一行可检查连接、查看凭证状态或编辑账号。「调整备用顺序」中的每次移动会同步到已连接的电脑。每行的「首选模型」只保存到该账号。「新对话默认设置」中的模型供未设首选的账号使用。用 CLI 可通过 `remote accounts claude` 或 `remote accounts codex` 查看同一份列表。对应的 `claude-route` 和 `codex-route` 接受 `mode`、`selected` 和按账号 ID 排列的 `order`。只传 `order` 即可单独调整备用顺序。

读取会话消息时，`messages[].tools[]` 的 `model` 和 `modelSource` 对应该次调用。`response` 表示模型响应中报告的名称，`route` 表示匹配该调用 ID 的上游请求模型，`settings` 表示该轮客户端请求的模型。来源无法确定时可以没有这两个字段。

用 `my-agents remote proxy models --engine claude --accountId ACCOUNT_ID` 查看这个账号的模型，再用 `my-agents remote proxy account-model --engine claude --accountId ACCOUNT_ID --model MODEL_ID` 保存首选。Codex 使用 `--engine codex`。传 `--data '{"engine":"claude","accountId":"ACCOUNT_ID","model":""}'` 可清除该账号的首选模型。使用 `remote accounts claude` 或 `remote accounts codex` 检查返回的 `preferredModel`。

Claude Code 和 DeepSeek Harness 会话可通过 `remote proxy pin <id> --engine claude --accountId <accountId>` 设置首选代理（Harness 使用 `--engine deepseek`）。下一次模型请求优先走所选账号。使用 `remote proxy sessions` 查看实际请求账号与备用路由；切换时已经发出的请求会在原账号上结束。

`remote sessions list` 中的 `running` 表示集群目前观察到该会话在运行。管理这一轮的面板收到上游重试事件时，会附上 `upstreamWait`，知道状态码时可读 `upstreamWait.httpStatus`。网页在输入框旁显示同一状态。该轮继续输出或结束后，等待提示随下一次状态同步清除。

`remote sessions get <id>` 从执行机器读取详情。执行机器离线或仅有目录记录时，返回目录摘要及 `hasTranscript: false`。有原始记录时可用 `remote sessions replay <id>` 查看执行轨迹。按顺序读取 `turns`。Codex 的每条开发者或系统指令保留一个 `role: "context"` 事件。`messageRole` 是原始消息角色（`developer` 或 `system`），`contexts` 按消息内顺序列出内容块。以标签或 Markdown 标题开头的块通过 `contexts[].blockName` 返回原始块名，例如 `<skills_instructions>`。面板的「只看 SR」包含三种 `contexts[].kind`：`sr` 是系统提醒，`skills` 是当时提供的技能清单，`skill` 是载入的技能正文。CLI 可按这三个值筛选，展开内容取自 `text`。`source` 标明来自会话消息（`transcript`）、CLI 原生请求（`native`）或 Inspector 抓包（`capture`）。工具调用和返回通过工具 ID 关联。系统提示词单列在 `systemPrompt`。回放里的 `captures` 汇总各代理节点仍保留的同会话请求，用 `machineId` 和抓包 `id` 一起定位原文。只匹配到会话的请求在总览里显示，能匹配响应或工具 ID 的请求也会出现在对应步骤。`captureLookup.incomplete` 列出未能查完的节点。旧节点返回的字段可能较少。详情、回放受读取对话记录授权约束。

网页的执行轨迹按用户输入划分轮次。点轮次标题可展开或收起，使用「上一轮」「下一轮」，或输入轮号后按 Enter 跳转。「只看 SR」沿用原轮号，轮次导航跳过没有提醒的轮次。同一次 CLI 请求输入中的提醒显示在对应的「模型请求」前。首条输入以前的记录和未关联轮次的抓包在完整轨迹中单列。
