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

在调用方机器上用 Node.js 18+ 安装客户端，再安装随包提供的 skill。下面的命令安装到当前用户的 Codex 和 Claude Code 技能目录。只需要一种引擎时，将 `both` 换成 `codex` 或 `claude`。

```sh
npm install --global --ignore-scripts @13days/my-agents
my-agents skill install both
```

OpenClaw 等其他 Agent 可以用 `my-agents skill install --dir <skills-directory>` 指定技能目录，然后重新加载技能。需要与 GitHub 主分支同步时，使用 `npm install --global --ignore-scripts github:13days/my-agents#main` 安装对应的客户端和内置 skill。也可以用 skills.sh 将主分支 skill 装入当前项目，命令为 `npx skills add 13days/my-agents --skill my-agents -a codex claude-code`（Node.js 22.20+）。

**有人在终端操作时**，把 `https://panel.example.com` 换成调用方可达的面板地址，执行以下命令。已登录面板的所有者打开输出中的授权链接、核对短码并选择权限。要让 Agent 在某个项目执行，选「单项目协作」并指定一个已配置的项目。批准后 CLI 自动保存连接。

```sh
my-agents remote login https://panel.example.com --name review-agent
my-agents remote whoami
my-agents remote catalog
```

**从外部 Agent 发起时**，可以分两次调用，让 Agent 在等待人确认时结束当前命令。

1. 调用 `my-agents remote login https://panel.example.com --name review-agent --no-wait`。把响应里的 `verificationUrl` 和 `userCode` 发给所有者核对，将 `deviceCode` 留在调用方。
2. 所有者批准后，在同一客户端运行 `my-agents remote login https://panel.example.com --complete "$DEVICE_CODE"`，其中 `DEVICE_CODE` 取第一步响应的 `deviceCode`。成功后用 `my-agents remote whoami` 查看实际连接地址和权限，用 `my-agents remote catalog` 发现可用操作。

所有者也可以从「远程接入 → 外部 Agent → 新增连接」生成配对命令。默认选择「项目协作 → 所有项目」，可在当前和以后配置的项目中查看对话、派发任务和续聊。要缩小范围，在「授权项目」选择一个具体项目。管理机器、账号或聊天渠道需另选「面板管理」。配对码十分钟内可用一次。

全项目凭证的角色是 `projects`。运行 `my-agents remote whoami` 查看 `projects` 中的项目名称和 ID。有多个项目时，新任务通过 `--workspace-id` 指定目标；接续已有会话时会按原目录匹配项目。

### 配对地址离线时

配对成功会保存当时的集群面板入口。每次运行 CLI 都先连接原配对地址，平时读取能力列表时会顺带获取最新地址，在后台更新本地缓存。已配对的旧配置在升级 CLI 后成功连上一次即可补齐。运行 `my-agents remote whoami` 可以查看：

| 字段 | 含义 |
| --- | --- |
| `preferredPanel` | 配对时选择的首选入口 |
| `panel` | 本次实际提供服务的入口 |
| `endpoints` | 本配置可尝试的面板地址，首选在前 |

发现入口时，首选入口连接失败或入口网关暂不可用，CLI 会尝试同一集群的其他面板。原地址恢复后，下次调用自动优先使用。见证节点不提供面板接口。HTTPS 配对仅尝试 HTTPS 备选入口。只有已配对的 Agent 凭证支持跨节点切换；本机面板所有者凭证保留在原入口。更新前一直离线且没有缓存的客户端，需要先连接一个已知可达的面板。

已配对却连不上时，在**原调用环境**用同一配置运行 `my-agents remote whoami`。候选入口用尽后，按首选和备选序号查看错误发生在入口验证（不发令牌）还是能力查询。只需反馈阶段和错误码，不粘贴地址、凭证或完整输出。`ECONNREFUSED` 表示建立连接被拒，HTTP 502/503/504 可能来自中间网关；都不能证明配对失效。集群内互通不保证云沙箱能访问内网地址。先核对入口是否变化及调用方网络是否允许访问，不要注销、重新配对或重放任务。若明确收到 401/403，再根据失败阶段核对入口身份、凭证状态或权限范围。业务接口返回 502 不等同于发现入口失败。

写请求在已经发出、结果未知时会返回核对提示。入口切换不会迁移运行中的任务或各机独有的记录。查询指定电脑的数据时继续传入 `--machine-id`。

协议 v1 在 `POST /api/agent-access/redeem` 和持配对凭证的 `GET /api/capabilities` 响应中附带 `endpoints`。它包含集群、当前面板、授权 ID，以及各面板的成员 ID 和入口列表。CLI 在使用缓存的成员入口前通过 `POST /api/agent-access/endpoint-proof` 核对节点身份，验证通过才向该地址发送凭证。

在「电脑与 AI 账号 → 连接电脑」中，每张机器卡片列出实际通过该面板配对或访问过的外部 Agent。所有者也可用 `my-agents remote access list` 查看每份授权的 `machineIds`。旧版授权会根据接收面板的历史任务或下一次凭证访问补齐归属。任务实际在哪台机器运行，可在任务详情中查看。

只监听本机的面板可通过 SSH 转发接入，例如在调用方运行 `ssh -N -L 14321:127.0.0.1:4321 user@server`，再连接 `http://127.0.0.1:14321`。跨不可信网络使用 HTTPS 或 SSH 隧道。面板的 10 分钟网页登录链接用于让浏览器登录。Agent 通过上述授权链接或面板生成的配对命令取得独立授权。

### 只有一台 Mac，也能让手机打开面板

不需要集群或第二个执行节点。在 Mac 本机打开「远程接入 → 浏览器打开」，若显示“当前仅本机可访问”，点击 **开启局域网访问** 并确认。面板会先检查运行任务，空闲时保存设置并重启；重启完成后点击 **复制登录链接**，在同一局域网的手机/电脑上于 10 分钟内打开一次。外部设备始终需要登录验证，不会开放匿名 API。Mac 需要保持运行且不休眠；不同 Wi-Fi、蜂窝网络或防火墙隔离时，需先建立可信 VPN/安全隧道，开启监听本身不会提供公网穿透。

所有者 CLI 对应操作（`manage` / `project` / `read` 授权不能修改监听）：

```sh
my-agents remote panel network
my-agents remote panel enable-lan --data '{"enabled":true}'
# 等重启完成后执行；返回 path 与 lanOrigin，不要分享长期令牌
my-agents remote panel login-link
```

设置仅属于当前面板，保存在数据目录的 `panel-network.json`，不随集群同步；开启后默认使用 `0.0.0.0`，已有显式非回环监听地址保持不变。若需要恢复本机访问，停止面板，移除该文件中的 `lanEnabled` 设置，并确保启动配置 `MY_AGENTS_BIND=127.0.0.1` 后重新启动。旧 Node/启动方式不能自动重启时，Mac 可使用 `my-agents service install --bind 0.0.0.0`，前台运行则停止后用 `MY_AGENTS_BIND=0.0.0.0 my-agents` 启动（自定义数据目录/端口需保留原配置）。无 systemd 的后台启动同样传递 `--bind`、`--port`、`--proxy-port` 和 `--claude-dir`。

回归检查：单机默认不对外监听；明确确认才保存；有运行任务不重启；重启后本机页面可用，匿名 LAN API 被拒绝，单次链接可登录且不可重用；非 owner 无权开启；重新启动后配置仍有效。

自动化环境可以通过密钥管理器注入 `MY_AGENTS_PANEL_URL` 和 `MY_AGENTS_TOKEN`。可信的所有者客户端也可用 `connect <url> --token-stdin` 接受原有面板凭证。需要独立配置时设置 `MY_AGENTS_CLIENT_DIR`。运行 `remote logout` 移除本机保存的信息，在签发面板撤销授权会拒绝后续 API 请求，已经启动的任务继续由面板管理。

## 在第二台电脑接手续聊

先用标签找回会话并确认机器、引擎和项目。下例里的大写参数要换成面板返回的标识。

```sh
my-agents remote sessions find --tag 产品需求 --tag '飞书 · 设计组'
my-agents remote sessions messages SESSION_ID --source transcript --limit 5
my-agents remote jobs submit --session-id SESSION_ID --prompt '检查移动端的测试结果' --message-id review-mobile-001
```

网页新对话的项目选择器合并 `workspaces.list` 中的项目和 `sessions.list` 中的仓库目录。选择次数和未发起对话的目录只保留在当前浏览器。远程调用用 `machineId` 配合 `workspaceId` 或 `cwd` 指定位置。

网页新对话会记住当前浏览器上次手动选择的「独立工作区」或「原目录」。普通文件夹自动使用原目录，保留你的选择。接续已有会话时沿用原来的工作目录。

用 `my-agents remote workspaces check --machine-id MACHINE_ID --path PROJECT_PATH --engine claude --session-id SESSION_ID` 在原机器上核对目录和会话。此检查不会切换机器。连接中断或超时时，面板会重试只读查询。若仍未能确认，请等连接恢复后再查，无需修改项目路径。面板不会因为检查失败自动创建新会话或重发任务。

**Skill 和远程 CLI 新建任务默认使用项目原目录**，不受网页偏好影响。`--workspace-id` 只指定项目。咨询、查代码或做评审时，省略 `--worktree` 或传 `--worktree false` 即可。原目录能看到未提交的改动，写入也会直接影响项目文件。

悬停或点击网页对话右侧的刻度，展开「我的消息」。列表会自动分批加载全部历史提问，加载中也能搜索。收起后暂停，再次打开会继续加载。远程调用 `sessions messages` 时传入 `view=inputs` 可只取用户输入。返回的 `inputs[].index` 是从 0 开始的原始消息位置。将 `historyBefore` 用作下一页的 `before`，直到它为 0。

网页打开会话时先读最近 6 条，点击「加载更早的消息」每次向前读取 12 条。普通 `sessions messages` 仍返回完整字段。如需减小首次返回量，可传 `--view chat --limit 6`。含 `detailRef` 的消息可能用 `images[].deferred` 或 `tools[].outputDeferred` 标记暂缓返回的内容。使用同一会话的 `--source transcript --view chat-detail --limit 1 --before <detailRef.before>` 读取原消息，核对会话、位置和 `detailRef.key` 相同后再展示。标识变化时重新读取列表。详情沿用原读取权限，标识不能用于授权。旧版面板、运行快照和部分检查点可以直接返回完整字段。

重新连接远端会话时，正在执行的任务沿用原模型，追加消息会送入原任务。需要更换模型时，等任务空闲后再指定。

**你指定的模式优先。** 未指定时，Agent 可以根据任务自行选择。需要查看或接着修改未提交的代码时，沿用原目录。并行修改可能互相干扰，或需要独立试验时，Agent 可以给 `jobs submit` 或 `chat start` 加上 `--worktree true`，从 Git 当前提交创建独立分支和工作区。新工作区不带入未提交的改动。普通文件夹仍使用原目录。

`jobs submit` 提交后即返回 `jobId`。首次提交时未提供 `messageId`，CLI 会生成一个并先写到标准错误。网络中断后，带相同凭证、相同参数和原 `messageId` 再提交，可取回原任务。执行阶段遇到的错误保存在任务记录里。

新会话启动时，先用 `jobId` 跟踪任务。等引擎确认 `sessionId` 后，再用它读取或续接对话。已知 ID 时可直接用 `sessions messages SESSION_ID --source transcript` 读取执行机器的记录，无需先列出会话。网页发送首条消息后可以直接切换会话，切回时会接上进度，无需重发。

用 `chat start --engine codex --effort xhigh` 可以指定本次启动的推理强度。Codex 和 Claude Code 可选 `low`、`medium`、`high`、`xhigh`，省略时由面板代理按实际账号首选、引擎默认、工具自身设置依次取值。可用档位取决于上游模型。运行中可以用 `my-agents remote chat effort SESSION_ID --job-id JOB_ID --effort high` 调整面板代理的推理强度。用会话事件流的 `meta.jobId` 限定任务。返回 `applied:true` 后从下一次上游请求起使用该档位，已经发出的请求保持原样。传空字符串可取消覆盖。返回 `applied:false` 时当前连接不支持即时切换，空闲后用 `chat start --session-id SESSION_ID --effort high` 续聊。终端接管的会话由原终端控制。

Mac 1.7 与网页共用现有运行任务投递入口。Claude Code 回车追加，Codex 回车排队、Control + Return 打断并发送。“立即执行”调用 `chat.steer-queued`，只使用任务、当前轮和排队项的原标识。连接异常时只读核对，避免再次提交。

聊天按原生引擎返回的顺序展示进度正文和工具事件。已移除 `--progress-updates` 选项，执行机忽略旧客户端传来的 `progressUpdates` 字段。面板不追加阶段汇报要求，也不覆盖 Claude Code 的系统提示快照设置。已启动的进程和旧会话可能沿用原生引擎保存的指令。文件交付目录规则保持不变。

已有任务直接用 `chat send` 追加消息。网页事件流断开时，`chat start` 可带 `--join-running true` 和原 `--job-id` 接续仍在执行的任务。这个选项仍可在空闲时启动新一轮，投递结果不明时先核对消息记录。

直接调用 `chat start` 新建对话时请省略 `sessionId`。网页首条消息使用临时 `draftId`，只用于启动期间配合 `messageId` 取消本次请求。收到 `meta` 后以其中的正式 `sessionId` 为准。

执行期间用 `my-agents remote jobs show JOB_ID` 查看任务，或用 `my-agents remote jobs follow JOB_ID --format compact` 实时流式跟踪标准进度事件（`init` / `step_update` / `result`，支持 `--only phase,tool,permission,final`、`--after`、`--timeout`）。支持实时进度的面板会在 `progress` 中返回当前阶段、活跃工具、阻塞子任务数、最近输出或待确认项。跨集群查看全部机器的任务与准备中执行可用 `my-agents remote jobs list`（`?localOnly=1` 仅查当前入口面板）。

Claude Code 在对话里启动的盯盘会出现在 `jobs list` 的 `monitors` 中。按名称或原生任务 ID 查找，用 `sessionId` 回到原会话。网页在发起任务的回复下单列「监控」，展开即可查看每项监控的状态、期限和 ID。跨对话查找可用「⌘K / Ctrl K → 任务」。读取 `sessions messages SESSION_ID --source transcript --limit 1` 也能从 `monitors` 拿到该会话的监控回执，包括更早消息启动的任务。`started` 表示引擎确认启动，`expiresAt` 为预计到期时间。超过期限且没有结束回执时显示 `deadline_passed`。已完成、失败和主动停止分别显示 `completed`、`failed` 和 `stopped`。部分机器离线或读不到监控时，查看 `unavailable` 和 `monitorsUnavailable`。

```sh
my-agents remote wait JOB_ID --timeout 180
my-agents remote jobs result JOB_ID
my-agents remote sessions artifacts SESSION_ID
```

可在另一台电脑使用同一签发面板和同一项目授权查询该项目的远程任务。等待或流式跟踪超时退出码为 2，服务端继续运行。完成退出码为 0，失败、已取消或结果未知为 1。用 `jobs result JOB_ID --message-id MESSAGE_ID` 读取某一轮。返回的 `status` 表示整个任务，`turnStatus` 表示这条消息的结果。一个任务中可能同时有已完成和排队中的消息。收到结束或错误事件后，`finished` 为 true，成功须确认 `turnStatus` 为 SUCCESS。ERROR、INTERRUPTED、CANCELED 和 UNKNOWN 分别表示失败、被后续指令打断、已取消和结果未知。未收到终态或旧版面板可能没有这个字段，检查原事件和 delivery，避免重复执行。

指定 `jobs events JOB_ID --after 0 --limit 100 --format standard` 可按标准事件格式分页读取日志，下一页传上次返回的 `next`。结果文本超过 256 Ki 字符会标记 `truncated`，完整记录可分批读。向运行中的任务追加消息使用 `jobs input JOB_ID --prompt ... --message-id FOLLOWUP_ID [--mode insert|queue|steer]`，读取该后续轮次的答复须传 `jobs result JOB_ID --message-id FOLLOWUP_ID`，需要停止时用 `jobs stop JOB_ID`。

### 查看会话里的文件

网页会从执行机器读取助手最终回复中链接的图片、视频和音频。Codex 主对话进度消息中的视频链接也能播放，不会计入最终产物列表。点击播放链接可在对话浮窗中观看并拖动进度，点击下载链接可保存原文件。悬停在链接上能看到原路径。文件需要保留在原位置，执行机器也需要在线。

对于 `./成果/分镜本.html` 这样的相对路径，面板按回复时执行机器的工作目录定位文件。ZIP 直接下载，Markdown、TXT、JSON、JSONL 和 SQL 显示为文本，带有下载标记的链接直接保存文件。独立 HTML 在隔离环境中预览，可以运行内联脚本，无法加载外部依赖。文档和 ZIP 必须位于该工作目录内。

只有面板所有者可以读取文件。使用所有者凭证时，可以把回复中的原始路径传给 `sessions media`，将二进制输出重定向到新文件。普通 Agent 配对权限仅能读取已授权的对话或网页链接。

```sh
my-agents remote sessions media SESSION_ID --path "$MEDIA_PATH" > output.mp4
my-agents remote sessions media SESSION_ID --path "./成果/制作包.zip" > output.zip
```

托管 Claude 将交付文件保存在原工作区的 `artifacts/<会话 ID>/`。对于正文中的 `sandbox:/mnt/data/report.md`，CLI 传入 `--path /mnt/data/report.md`；执行机可以从该会话交付目录读取对应的文档。只读或可协作的会话分享仅传递正文。同事需要文件时，所有者可下载后通过 IM 发送附件。

接口 `GET /api/sessions/:id/media?path=…` 支持单段 `Range` 请求。浏览器加上 `download=1` 时按原文件名下载。只出现在用户输入、工具输出或代码示例里的路径无法通过此接口读取。

## 安全策略、定时任务、Skill 校验与 ACP

- **安全策略**：`my-agents remote policy get` 读取全局 `allow` / `ask` / `deny` 规则，`my-agents remote policy save` 保存并同步集群（命中 `ask` 在面板与飞书卡片弹出审批）。
- **定时任务**：`my-agents remote schedules list|create|update|enable|disable|run|remove|history` 管理当前面板的本机 Cron 计划（默认禁用）。`list` 返回 `localOnly: true` 与 `canRun`。只有有效主节点可以创建、修改、启用和立即执行；其他节点仍可查看列表与历史、停用或删除。切主不会迁移计划、目录或授权；原节点重新成为主节点后恢复执行本机计划。自动触发先持久化当分钟的标记，同分钟重启不会自动重发；标记写入后、实际派发前崩溃可能漏跑，先查历史再决定是否手动补跑。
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

`remote panel views` 返回可打开的网页路径，包括远程接入下的 `im.feishu`、`im.wecom`、`im.agents` 和 `im.devices`。这些路径可与 `whoami` 的面板地址组合。运行 `my-agents remote panel themes` 可查看该面板实际安装的主题、各语言名称和明暗模式。`palette: true` 表示该主题使用公共配色规则。可选字段 `preview` 按顺序提供背景、侧栏、文字和强调色。网页「外观 → 主题」下拉框显示当前名称和配色预览。展开后点选主题，或按方向键移动、回车确认、Esc 取消。选择「跟随系统」可恢复自动切换。

读取最新消息时可传 `pending=1`，通过 `queuedInputs` 查看尚未开始执行的托管输入。即使历史记录返回 `unchanged: true`，队列也可能变化。按消息 ID 区分重复提问，刷新时无需重新发送。

面板主人可用 `GET /api/sessions/:id/model-state` 查询会话模型。传 `view=control` 只确认执行方式和上次的模型选择，传 `view=request` 只查最近调用记录。省略参数会同时返回两者。`mode=unknown` 表示本次无法确认，不能据此判断会话由面板控制。

`chat active` 返回本机管理或执行的运行中会话 ID，执行节点使用引擎已确认的会话 ID。面板主人可在 `GET /api/chat/status` 加上 `?cluster=1` 获取集群去重后的 `running` 和各节点的 `sources`。节点可选的 `preparing` 只列出准备续接时明确请求的会话 ID。准备本身不计入 `running`，也不代表收到消息或完成回复。新草稿在引擎确认 ID 前不会列入会话状态，可在任务列表查看准备情况。节点的 `requests` 仅表示代理请求，`unavailable` 表示本次未取得状态。旧节点可能不区分准备和运行。

面板主人查看集群状态时，`sources[].replies` 可提供执行节点最近两分钟内最多 64 条成功回复的通知记录。`id` 为本次通知的临时标识，`sessionId` 定位对应的会话，`engine` 为引擎，`ageMs` 为距完成的毫秒数。没有记录或节点版本较旧时可以省略。记录不含会话名和消息正文，不作为投递回执或控制依据。

在同一个集群运行状态响应中，`sources[].backgroundOnly` 可列出该执行机确认仅剩后台工作的会话 ID，所有这些会话仍属于该来源的 `running`。执行器明细可带 `backgroundOnly: true`。只用与会话所在机器匹配且在线的来源。前台仍在处理、有新输入排队、状态未知或节点版本较旧时，按普通运行中展示。不要用该标记判断可以停止任务、重启服务或切换执行节点。

同一来源的 `backgroundWork` 提供运行会话 `sessionId`、当前后台任务 `ids` 和可选的 `joinJobId`。执行机确认托管 Claude 会话仍可接续后，使用原 `sessionId`、`machineId`、`jobId=joinJobId`、`joinRunning=true` 和新 `messageId` 提问。不得把已结束的消息当作停止目标。不要在投递结果不明时重发。任务详情沿用消息历史的读取权限。

托管 Claude Code 的 `backgroundWork[].schedules` 可列出会话内的原生定时任务。每项包含与 `ids` 对应的 `id` 和 `recurring`，可选有五段表达式 `schedule`、预计下一次执行时间 `nextFireAt`（Unix 毫秒）或正在执行的 `firing:true`。省略时不推断。用原会话继续提问或请 Claude 取消任务。面板自己的 `remote schedules` 不管理这些原生任务。

定时复查成功返回正文时，`sources[].replies` 也会有一条无正文的通知。读取原会话可看到完整答复。事件游标仍按原任务推进，自动回报的 `autonomous:true` 没有用户消息 ID，确认来自定时任务的结束事件带 `scheduled:true`。这类事件不能充当新输入的完成回执。

网页「设置 → 回复完成通知」仅保存在当前浏览器的当前站点，默认关闭。选择「仅后台」或「每次完成」后，在浏览器中允许系统通知，可点「发送测试通知」检查。仅后台模式会略过当前正查看的会话。点击正式通知打开 `/sessions/<id>?view=detail`。需保持面板页面打开，后台节流可能导致提醒延迟。系统通知需要支持通知的桌面浏览器和本机地址或 HTTPS，首次授权必须由用户操作。无法使用时回退到页面右上角卡片。CLI 不代替浏览器授权。

网页中，Codex 正在回复时点击「排队」或按 Enter 会排在当前轮之后。托管 Codex 接收消息后可以在对应的「已排队」旁点击「打断并发送」。选中消息会在当前轮退出后优先开始，其他排队项的顺序不变。Ctrl+Enter 可以直接打断并发送草稿。触屏回车、Shift+Enter 换行。Claude Code 默认插入补充，原生 Codex 终端和仅支持排队的引擎保持原策略。

要让已排队的消息优先执行，使用 `my-agents remote chat steer-queued SESSION_ID --job-id JOB_ID --active-message-id ACTIVE_ID --message-id QUEUED_ID`。对应 `POST /api/chat/:id/steer-queued`，需要聊天管理权限。`activeMessageId` 是最近开始、尚未结束的当前轮标识，`messageId` 取同任务已接收、尚未开始的排队输入标识。只传标识，不要重新提交正文或附件。过时的任务或轮次、已开始的消息、正在停止的任务都会拒绝操作。回执不明时只续读原任务的事件，核对 `status.kind=queued_steer` 和对应的 `turn`，不要自动重试。独立终端和旧执行器不支持此操作。

远程调用用 `chat send SESSION_ID --job-id JOB_ID --message-id MESSAGE_ID --mode steer --prompt ...` 打断当前托管回复，显式指定 `--mode queue` 可等待当前回复完成。网页断线时通过 `chat start` 接续，只有 `joinRunning:true` 且 `jobId` 与当前托管 Codex 任务一致时，`mode:steer` 才会中断它。未指定任务时沿用原接续策略，代次冲突时拒绝投递。请勿用停止整个任务再重发的方式模拟中断。

`jobs input` 和 `chat send` 向运行中的远端任务补充消息时会等待投递回执。`jobs show` 查看整个任务；同一任务还有待执行消息时，前一条完成不代表任务结束。查指定轮次用 `jobs result` 并传 `messageId`。`jobs stop` 和 `chat stop` 停止已运行的远端会话时等待执行机关闭回执，发送停止信号本身不算成功。超时或断线时先核对原任务，恢复连接后按原目标重试停止，不要重新投递输入。

`panel clean` 只报告待人工检查的旧工作区，即使磁盘紧急清理也不自动删除工作区。`selfheal status` 的 `node.runningCommit` 是执行进程加载的提交，`node.diskCommit` 是磁盘提交，`node.releaseCommit` 是完成切换的兼容发布。只有单组件兼容升级才允许未受影响的进程保留原构建。共享版本更新仍需排空；503 或连接断开时先区分未发送与投递未知，不自动重发。

### 单独重启本机服务（仅面板主人）

先运行 `my-agents remote panel health`，读取目标 `components` 的 `generation`。例如 `my-agents remote panel restart-component --component web --generation 3` 对应 `POST /api/health/restart`，JSON 为 `{"component":"web","generation":3}`。必须使用当前代次，不要照抄示例数字。该命令只作用于所连接的面板，不能通过普通 `manage`、项目或只读配对凭证调用。返回新进程状态；超时先复查，不盲重试。

- 可选 `web`、`proxy`、`im`、`coordination`；没有 `execution`。`idle` 未启动、单机未配置、忙碌、过时代次、无多数派的协调服务或正在部署时拒绝不安全的切换（409）。网关就绪后还要检查实际渠道连接，协调服务就绪后仍要等有效租约。
### 面板更新与草稿恢复

1. 用 `my-agents remote updates check` 检查当前安装来源，核对 `target`。用 `my-agents remote updates apply --target <target>` 提交该版本。两个 POST 均需 manage 或 owner。检查不会替换已有安排。Git 更新仍在 queued 且未进入切换时，可以明确提交新目标替换它。准备失败时原安排保留。
2. 用 `my-agents remote updates status` 只读核实（read）。`web.id` 标识当前提供的页面内容，`web.commit` 为其 Git 提交或 npm 版本。`current` 对应完成切换的发布。若 `web.commit` 已到 `job.target` 且 `job.phase` 仍为 queued，说明新页面已经可用，后台仍在处理旧任务。`waitingFor`、`tasks`、`blockers` 给出当时的组件和占用快照。完整生效后再核对 `panel health` 中的进程构建、就绪和节点连接。请求断线时先查状态，勿重复发送。
3. 兼容的界面会独立切换，聊天页自动保存草稿并刷新，分屏按原会话读取。Git 版本附带非网页可执行脚本时，兼容页面仍可先上线；脚本和执行服务等空闲再更新。仅看到 `queued` 不能确认页面已切换，须核对 `web.commit`。旧更新器自身要先完成一次整版升级。首次从旧客户端迁移时，旧标签页需刷新一次。输入法选词、图片处理中、投递回执未确认、共享编辑、切机中或草稿无法安全写入时保留当前页面。其他页面可在更新窗口手动刷新。后台或协议需要一起升级时，原执行服务在空闲后自动切换。不要强制重启持有任务的服务。

网页输入区的圆形方块按钮直接停止当前托管任务及其排队消息。跨机器操作时，读取会话列表中 `stopTarget` 的 `jobId` 和 `messageId`，连同 `nativeAttached: false` 提交给 `POST /api/chat/:id/stop`。仅在返回 `stopped: true` 后确认已停止。若任务已切换，请刷新列表，避免误停下一轮。网页接入独立终端时隐藏停止按钮，切换页面后自动恢复同步。原终端继续运行。

网页点放大镜或按 `⌘K` / `Ctrl+K`，默认搜索全部。顶栏收起且没有放大镜时，点「… → 搜索」。选「本次对话」可查当前分屏里的提问、回复和切机前的记录。远程调用时，用 `search messages` 跨项目搜索历史问答。只查指定会话时，用 `sessions messages` 逐页读取，在本地匹配正文。切换机器前的记录按 `previousSessionId` 单独分页。

T 恤图标打开「外观」。手机竖屏和窄分屏下，点右上角「…」可以查看详情、打开已有产物或分屏。请在主窗口的「… → 外观」调整主题、背景、字号与语言，各分屏共用这些设置。

分屏布局、字号、所选主题和自选背景图属于各浏览器。用户可在网页的「外观 → 背景图」上传静态或动态图片、调整背景透明度或恢复默认，同一面板地址的标签页同步设置，各分屏共用整页背景。执行机器上的服务安装、节点接入和首次集群初始化使用已有的 `my-agents service`、`node`、`cluster` 等本机命令。

### 项目、对话文件夹与收藏

网页侧栏展开「项目」后可按目录查看对话。项目与全局搜索共用映射，按 `sessions list` 中的机器和仓库根目录（缺失时取工作目录）匹配 `workspaces list`。同一项目的跨机目录可以合并，未映射的目录按机器和完整路径分开。网页不会把自动修复的临时工作区推荐为项目。原对话和任务仍可搜索，显式配置的项目映射优先。展开项目只改变视图，不会改动文件夹归属。

**删除项目**。网页在「对话 → 项目」点项目旁的「… → 删除项目」。远程端使用 `manage` 或 `owner` 凭证，先用 `my-agents remote workspaces list` 核对机器和目录，确认影响范围后执行 `my-agents remote workspaces save --data @request.json`。

- 对已配置项目，把 `config.projects` 中对应的完整对象原样放入 `removeProject`，包括 `id`、`name`、`paths`。会解除该项目在所有机器上的映射，依赖该项目的外部 Agent 访问也会失效。遇到配置冲突先重新读取并核对，不能自动重提。仅解除一台机器时，保留项目并通过 `projects` 和 `previousProjects` 更新映射。
- 对历史推断出的目录，单独提交 `{"removeProject":{"machineId":"MACHINE_ID","path":"/path/to/project"}}`。集群里使用真实机器 ID，不能使用 `local` 别名。相同路径在其他机器上仍可见。

移除记录按机器和完整目录保存在 `config.removedDirectories`，供侧栏、项目搜索和新对话过滤。文件、历史对话、收藏、运行任务和默认目录均保留。可在新对话中创建项目并选择原目录来恢复显示。新项目使用新的 ID，原来只授权给旧项目的 Agent 需要重新授权。

在自建文件夹点「… → 添加对话」，或在「收藏」点「＋」。选择已有对话后确认，效果等同于 `folders edit` 的 `move`。已在其他文件夹的对话会从原处移出。只有当前面板已加载的对话可以在选择器中查找。

`my-agents remote folders list` 的 `folders` 包含全部文件夹。网页的展开和收起状态保存在当前浏览器中。连到同一面板的其他设备可以独立设置。「收藏」是始终保留的默认文件夹，`defaultFolderId` 指向它。`locations` 将会话 ID 映射到唯一的文件夹 ID。`marks` 为旧客户端提供默认文件夹成员的收藏时间。`folders edit` 使用管理授权。

```bash
my-agents remote folders edit --action create --name 产品需求
my-agents remote folders edit --data '{"action":"move","id":"FOLDER_ID","sessions":["SESSION_ID"]}'
my-agents remote folders edit --data '{"action":"unfile","sessions":["SESSION_ID"]}'
```

自建文件夹改名用 `rename` 并传 `id`、`name`。`delete` 删除文件夹，里面的对话回到列表。`unfile` 移出对话。一次操作针对一条对话，交接过的对话按“根会话、其他阶段”的顺序传 `sessions`。一个对话可用 `tags list` 在多个标签下查看。

更换执行电脑、项目或引擎后，`sessions find` 按整条对话返回手动名称及当前阶段的执行位置。用 `sessions rename ID --title 名称` 改名后，后续阶段会沿用这个名字。查看指定阶段的原始消息可用 `sessions messages ID --source transcript`。

网页和 CLI 共用会话名称。首个有效任务决定自动名称，后续追问和跨机器接续保留原名。飞书消息会去除投递信息，自愈任务使用具体报错。最近的问题仍可搜索。历史会话在读取时应用相同规则，手动名称优先。


在网页「对话 → 按标签 → 管理标签」打开 **AI 自动标签**，或用管理凭证执行 `my-agents remote tags edit --data '{"action":"configureTopics","enabled":true}'`。主节点分批整理新旧对话，只抽取开头和最近的用户提问，优先复用同义标签，每个对话最多分配两个 AI 主题。手工解绑后会记住选择。首次安装默认关闭。每天最多向模型提交 60 个对话样本（UTC 日，重试计数），同样的提问抽样不会重复提交。用 `my-agents remote tags list` 查看 `automation`，关闭时将 `enabled` 改为 `false`。


旧指令 `favorite` 和 `move` 的空目标 `id:""` 都会把对话移到默认文件夹。`remove` 只移出该文件夹的成员。按 ID 执行 `rename` 和 `delete` 只适用于自建文件夹。

## 助理的个人飞书授权

运行 `my-agents remote assistant identity` 检查助理所在机器的个人飞书授权。按[个人消息授权](heartflow.md#个人消息授权)完成配置后，`my-agents remote assistant sync` 按已选范围同步。个人令牌保存在该机器的 Lark CLI 中。

## 分享：两套面板协作同一个会话

双方分别在**自己的面板**运行 `my-agents remote whoami`，确认是 `owner` 且地址正确。`collaboration` 组的 14 个操作仅限所有者，配对的 `manage` 也不能代办。不要交换远程登录凭证。用 `my-agents remote catalog collaboration` 列出命令，`my-agents remote describe collaboration.invite` 查看参数。

`invite` 必须指定权限。`--role view` 对应面板默认的「只读」，`--role write` 对应「协作」，网页批准协作后可直接向原 AI 发指令。需要停止共享时撤销成员即可。CLI 批准时显式指定 `--direct-send true` 才开启直发，省略保留逐条确认。只为可信成员开启直发，对方会使用你的工具权限和模型额度。网页从「对话 → 共享 → …」打开「分享」窗口，可选择会话、生成链接、申请加入和管理成员。「连接设置」里的连接方式、地址和对方的本机面板端口分别对应 `--mode`、`--origin` 和 `--guest-port`。

**跨机分享**可以从同集群任一完整成员的所有者面板发起。先运行 `my-agents remote collaboration list`。本机地址和中继状态见 `origin`、`relay`，其他执行机见 `hosts[]`。对照会话的执行机选择 `machineId`。若 `unavailable:true`，先检查直连和两端版本，记录暂缺不表示已撤销。

- `invite` 加 `--machine-id MACHINE_ID` 指定原执行机。`--origin` 填访客可达的执行机地址，或配合 `--mode relay` 填该机已保存的中继地址。配置中继仍需登录执行机。
- `approve`、`delivery`、`decide`、`revoke` 按本次 `list` 的 `hosted[].machineId` 传同一个参数。本机记录省略该字段。换面板后重新读列表。五个命令省略参数都在当前面板处理。
- `joined` 仅含本机加入的会话，访客继续在加入时的面板操作。签发或审批结果未知时先查执行机的记录，避免重新提交。

网页点开链接只显示「加入共享对话」。也可在「分享」中手动粘贴完整链接。受邀方确认申请后，在主栏点「复制核对码」，将 8 位身份核对码通过可信私聊发给邀请人。分享方在同集群任一面板的「分享 → 待你确认」中逐位比较，10 分钟内确认。网页无需填码。CLI 的 `approve --check` 需传这 8 位字符，保留前导零，不附分隔符。不要用它替代 `join` 的 `code`，也不要把邀请链接发到群聊或交给聊天机器人。

批准后可从「对话 → 共享」打开，列表和按标签视图都支持。网页把 `list` 中同一会话的多条 `hosted` 邀请合成一个入口，点击打开原会话。对 `joined` 只用成员 ID 调用 `read`，切走停止读取，收起分组保留当前对话。用 `send` 提交协作消息，用 `leave` 退出。逐条确认模式下，分享方在「分享 → 待你确认」中核对完整输入后决定是否批准，对应 `decide`。

`invite` 返回 `link`、`code`、`id` 和 `expiresAt`。只把 `link` 私发给受邀人。链接默认打开受邀人电脑的本机面板。如端口不是 4321，生成时加 `--guest-port 5555`（`guestPort` 为 1–65535 的整数）。这不会改变原执行机或中继地址。访客可直接点开链接，也可在自己的面板上用下面的 CLI 流程，二选一即可。

`inspect` 和 `join` 的 `code` 字段都接受完整分享链接，也兼容旧版专用码。在网页粘贴链接后，点「加入」对应 `inspect`，仅在本机解析地址。核对地址和名字后点「确认加入」才会发起 `join`。更换链接或名字后请重新核对。返回的兼容字段 `code` 与 `link` 共用同一次授权，两者都要保密。以下为分步示例，分别替换占位符。`ID` 是本次邀请或成员 ID，不是会话 ID。不要整段自动执行。

**可选：[自建 WSS 中继](../relay/README.md)**。只有分享方需要接入凭据。仅在原执行面板配置，用受保护的标准输入提供 `{"origin":"wss://relay.example.com","token":"独立接入凭据"}`（示例域名和凭据都要替换）。换地址必须先撤销原中继分享。不要把这个服务用于远程登录 `--relay`。

```sh
my-agents remote collaboration relay-test --data -   # 不保存；测试原地址可省略 token
my-agents remote collaboration relay-save --data -   # 验证成功后保存在本机，须提供 token
my-agents remote collaboration list                  # 确认 relay.connected 和规范化的 relay.origin
my-agents remote collaboration invite --mode relay --origin wss://relay.example.com --session-id SESSION_ID --role view
# 访客在自己面板用 inspect 核对 mode 和 origin；中继邀请须原样传入确认的 relayOrigin。
my-agents remote collaboration inspect --data -       # {"code":"完整分享链接"}
my-agents remote collaboration join --data -          # {"code":"完整分享链接","name":"显示名","relayOrigin":"wss://relay.example.com"}
```

只在决定停用时执行 `my-agents remote collaboration relay-disable --confirm true`，这同时撤销本机发出的全部中继邀请和成员并移除接入配置，直连和本人加入的协作保留。中继离线不表示授权已撤销。两种方式的身份核对、投递方式切换与撤销相同。以下为直连邀请及通用步骤。

```sh
# 主人从同集群另一面板操作。执行机就在本机时，省略以下主人命令的 --machine-id MACHINE_ID。
# 只读用 view，允许发言用 write。
my-agents remote collaboration invite --machine-id MACHINE_ID --session-id SESSION_ID --role write --title '讨论' --origin 192.168.1.10:4321
my-agents remote collaboration list

# 访客：从受保护的标准输入提供 JSON，inspect 只在本面板解析，不连接对方。
my-agents remote collaboration inspect --data -  # {"code":"完整分享链接"}
# 人工确认私网或 VPN 的 IPv4 地址与端口后再申请。
my-agents remote collaboration join --data -     # {"code":"完整分享链接","name":"显示名"}

# 主人：list 查看申请，另行核对双方的 8 位字符串，保留前导零。
my-agents remote collaboration approve --machine-id MACHINE_ID --id ID --check CHECK --direct-send true

# 可选。对已加入的 write 成员开启直发。改为 false 可恢复逐条确认。
my-agents remote collaboration delivery --machine-id MACHINE_ID --id ID --check CHECK --direct-send true

# 访客：查看近期文字和本人提议状态，按条生成并保留唯一的 messageId。
my-agents remote collaboration read --id ID
my-agents remote collaboration send --id ID --message-id MESSAGE_ID --text '请补充一段说明'

# 仅待审消息需要此步。主人用 list 核实会话、协作者、核对码及完整正文后逐条批准或拒绝。
my-agents remote collaboration decide --machine-id MACHINE_ID --id ID --request-id REQUEST_ID --accept true

# 结束协作时二选一：主人撤销，或访客离开。
my-agents remote collaboration revoke --machine-id MACHINE_ID --id ID
my-agents remote collaboration leave --id ID
```

一次性分享链接 10 分钟有效，申请另有 10 分钟核对期，批准后有效 7 天。不要将链接或旧码写入命令历史、日志或聊天机器人。申请回执未知时先用 `list` 核实，不要自动重试。`list` 中的 `hosted[].directSend` 及访客最新的 `read` 表示直发状态。切换只影响新消息，旧待审项仍用 `decide` 处理。只读成员不能开启直发。`send` 按执行机授权直送原 AI 或返回待审状态（最多 4000 字，`messageId` 为 8–100 位字母、数字、下划线或短横线）。`decide` 的 `REQUEST_ID` 取自 `list` 的 `hosted[].requests[].id`，`--accept false` 只用于取消旧待审消息。明确未投递及旧版的 `rejected` 统一返回 `not_sent`，原消息 ID 不会再次执行。实际投递时，原 AI 收到 `[协作者 名字 · 核对码]` 加换行和正文，沿用主人的工具权限、额度和既有上下文。结果未知先核对原会话和 `read`，不要换号补投。`leave` 返回 `notified:false` 时仅已在本机离开，需通知主人撤销。见[共享范围和限制](user-guide.md#和另一个-my-agents-用户协作同一条会话)。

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

工作报告以对话为单位。用 `--project`、`--engine` 和 `--days`（7、30 或 0 表示全部）限定范围，`--sort` 支持 `cost`、`tokens` 和 `recent`。用 `--offset` 翻页，`totals` 始终对应全部匹配工作。时间按 UTC 日期计算。`costUsd` 为可估部分，`pricing` 区分完整估价、部分估价、无价格和无用量（`priced/partial/unpriced/unmetered`）。内置 API 单价按请求模型、服务档位和上下文长度计算，订阅费用以实际账单为准。管理授权可用 `my-agents remote reports rate --query machineId=ID --data '{"model":"my-model","inputUsd":1,"cachedUsd":0.1,"outputUsd":3}'` 设置每百万 Token 的估价，或提交 `{"model":"my-model","remove":true}` 恢复默认。旧的只读 `reports activity` 保留，支持 `--since`（Unix 毫秒）。`archived` 表示只剩历史索引。请求可能包含完整的输入和输出，诊断需要管理授权。按处理请求的代理所在电脑排查，同一个请求编号可能出现在不同电脑上。纯执行节点提供会话和用量，由面板代理保留诊断记录。Claude Code 每日费用提醒可通过 `reports live` 读取、用 `reports budget` 在指定面板设置。

内置单价位于仓库的 [core/model-pricing.js](../core/model-pricing.js)，随代码发布。手动单价由所选电脑保存在其面板数据目录的 `panel-work-rates/` 下，按模型写入，默认不参与 Git 同步。选择远端电脑时，由该电脑处理查询和改价。

DeepSeek V4.1 Flash 1214 的已知别名共用 [DeepSeek 官方 API 价格](https://api-docs.deepseek.com/quick_start/pricing/)，按请求时间选择高峰或非高峰费率。网页在同一档位合并展示单价相同的记录，`reports work` 仍按原模型名和档位返回明细，便于追溯。

私有计价规则只在使用它们的电脑上配置。在面板数据目录下创建 `panel-pricing-aliases.json`，按需填写后缀和模型别名，保存后重启服务。例如 `{"suffixes":["-example"],"aliases":{"demo-model":"deepseek-flash"}}`。设置了 `MY_AGENTS_HOME` 时以该目录为准。配置文件不加入 Git，也不随集群配置同步。公开价目表仍随代码发布。

匹配公开价时仅移除一次最长的匹配后缀，再查一次本机模型别名，不区分大小写。未知模型仍然不估价。配置缺失或无效时只使用内置规则。消息和工作报告保留记录名，手动价按完整记录名优先匹配。该设置不改变代理选择或发送给模型的请求。公开价来源见[计价记录](fixes/data/2026-12-24-work-report-pricing.md)。

`reports work` 的 `priceDate` 是本地价目表日期。费用按当前价目表估算历史请求，非历史账单。顶层 `breakdown` 覆盖当前筛选的全部条目，`items[].breakdown` 给出每条会话的模型与档位明细。`model` 为记录名，`rate.model` 为匹配到的模型，`rate.band` 区分标准、快速、长上下文、峰谷和手动覆盖。单价按每百万 Token 的美元金额计算。`input`、`cached`、`output`、`write5m`、`write1h` 互不重叠，输出含推理。无单价时 `rate` 和 `costUsd` 为 null。手动价仅适用对应记录名，覆盖其全部档位，写入按输入价计算。恢复默认会删除该项覆盖。Codex 分叉只统计本会话的请求，原生线程累计值可能包含父会话用量。

在「电脑与 AI 账号 → AI 账号」选择 Claude Code 或 Codex，打开「账号与模型」。独立终端配置在「本机终端」，本机代理请求统计在「账号用量」，对应 CLI 命令为 `remote accounts usage --engine claude` 或 `--engine codex`。共享账号列表按备用顺序排列，展开一行可检查连接、查看凭证状态或编辑账号。「调整备用顺序」中的每次移动会同步到已连接的电脑。每行的「模型与推理强度」只保存到该账号。两项独立继承「新对话默认设置」。用 CLI 可通过 `remote accounts claude` 或 `remote accounts codex` 查看同一份列表。对应的 `claude-route` 和 `codex-route` 接受 `mode`、`selected` 和按账号 ID 排列的 `order`。只传 `order` 即可单独调整备用顺序。

执行机的完整面板如使用独立的 Claude Code 登录目录，可在服务环境设 `MY_AGENTS_CLAUDE_NATIVE_CONFIG=1`。托管的代理会话会从执行机 `CLAUDE_DIR`（默认 `~/.claude`）加载原生技能、指令、Hooks、插件和 MCP。仅对该机信任的配置启用。服务仍按原来的 `CLAUDE_CONFIG_DIR` 发现登录。此选项随服务启动生效，不能通过远程提交参数指定配置路径。

### 复用工具里的代理

在配置代理的电脑上打开「AI 账号 → 账号与模型」，选择要使用它的引擎。在「来自 Claude Code」「来自 Codex」或「来自 DeepSeek Harness」的账号行展开详情，核对地址后点「验证并接入」。登录和密钥继续由原工具管理。发现阶段不请求模型，不改写文件，也不改变默认账号。

| 配置来源 | 读取范围 |
| --- | --- |
| Claude Code | 用户目录的 `settings.json`，优先使用 `CLAUDE_CONFIG_DIR`。在 `env` 中设置 `ANTHROPIC_BASE_URL` 和 `ANTHROPIC_AUTH_TOKEN` 或 `ANTHROPIC_API_KEY`。面板进程环境若指定了地址，须同时提供凭证。支持 `ANTHROPIC_MODEL`、`model` 和模型系列默认值。 |
| Codex | `CODEX_HOME/config.toml`，默认在 `~/.codex`。读取 `model_providers` 的 `base_url`、`name`、Responses 协议及对应配置档的模型。支持 `env_key`、`experimental_bearer_token` 或单个认证头（Bearer、`X-Api-Key`、`Api-Key`）。无鉴权的回环服务需声明 `requires_openai_auth = false`。内置提供商的 `openai_base_url` 仅在面板环境的 `OPENAI_BASE_URL` 地址一致且同时有 `OPENAI_API_KEY` 时识别。 |
| DeepSeek Harness | `DSH_HOME/cordis.patch.yml`，默认在 `~/.dsh`。读取 `llm-pi-ai` 的 `config.providers`、回环 `baseURL`、模型清单和 `apiKeyEnv`。密钥取自面板进程环境或同目录下仅本人可读写的 `.credentials.yaml` 的 `refs`。 |

Claude Code 和 Codex 支持本机回环和明确配置的自定义 HTTPS 代理。只读取用户级配置，不执行登录助手，不借用订阅登录，不接入面板自身。环境变量须对运行面板的进程可见。换地址或凭证引用后要重新验证。

接入时若没有配置模型，先读取模型目录并选择首个有效模型 ID。验证会发送一次简短请求，可能消耗额度。Claude Code 与面板启动的 DeepSeek Harness 共用 Messages，Codex 单独验证 Responses。仅支持 Chat Completions 的代理无法通过验证。每台来源电脑独立接入。

使用管理授权连接来源面板也可以完成相同操作。将 `ACCOUNT_ID` 替换为列表中 `harness: true` 且 `localProvider: true` 的条目 ID。Claude Code 和 DeepSeek Harness 使用以下命令，Codex 将命令名中的 `claude` 改为 `codex`。

```bash
my-agents remote accounts claude
my-agents remote accounts claude-edit ACCOUNT_ID --data '{"enabled":true}'
my-agents remote accounts claude-check --account-id ACCOUNT_ID
```

接入成功后，在对话中选择该账号或将它设为首选。原有默认账号和轮换保持不变。`configSource` 标明配置来自 `claude`、`codex` 或 `deepseek`。`sourceLabels` 列出已接入来源，`localEnabled` 表示本机授权。执行机优先用本机登录，也可以直连同一集群里的其他来源。只接入一台时，该机需要保持在线。要撤销本机授权，把 `enabled` 改为 `false`，其他来源仍可用。

Codex 选择「跟随全局」并使用「故障切换」时，已启用且在 `order` 中的配置代理也能接替普通账号。带加密推理记录的续聊优先使用本机记录中上次成功且仍可用的账号，不写入手动固定。若线路明确拒绝加密历史，或该请求遇到已识别的网关参数拒绝，收到完整 HTTP 400 且尚未输出时继续尝试其他合规线路。自动选模型时重新读取每个账号的默认值，手选模型保留原 ID。普通 400、无效图片、上下文超限、响应截断或投递结果未知不按此规则换账号。全局手动或会话固定不跨账号。没有可用的兼容线路时保留错误和原始历史。

`sessions messages` 可在原用户消息上返回 `failureCode`：`model_unavailable`、`no_available_model`、`provider_rejected`、`invalid_encrypted_content`、`invalid_image`、`context_length_exceeded` 或 `request_too_large`。只作提示；缺失不表示成功。核实终态用原执行机的 `jobs result` 和对应 `--message-id`，不要靠重复提交判断。

### 对话用量与模型偏好

Codex 回复及完成事件可带 `codexUsage`。其中 `model` 优先取本轮用量记录（`reported=true`），缺少时取配置模型。不同请求的模型不同时标为 `multiple`。`input` 包含 `cached`，`output` 包含 `reasoning`，总量只加输入和输出。`estimateUsd` 表示按请求长度和 `tier` 估算的美元 API 费用，缺少用量、可用单价或计费信息时可以省略。工作报告默认使用同一套内置价，用户为工作报告单独设置的参考价优先。

面板主人请求 `sessions.messages` 时同时指定 `source=transcript`、`view=chat` 或 `view=chat-detail`、`replyProxies=1`，可得到 `messages[].proxyName`。只在 Claude 主回复能按会话和响应标识匹配实际代理时返回。普通历史、外部授权和提问索引省略该字段。历史缺失不代表使用直连。

Claude 历史的 `claudeMessages` 可在原生结束位置标记 `phase=final_answer`。同一用户问题之后可能收到多份已结束的答复。按原来的工具边界与 UTF-16 偏移显示，不能仅保留最后一次后台回报。此标记不代表进程退出。

Claude Code 回复及完成事件可带 `claudeUsage`。按主会话响应去重，同一轮的多次请求分别估价再合计。`model` 是实际返回的模型，混用时为 `multiple`。`input` 已含缓存命中 `cached` 和缓存写入 `cacheWrite`，总量为 `input + output`。计数缺失时可能只有模型，任一请求缺少可用单价时省略 `estimateUsd`。运行中的记录可能还在变化，估算金额不代表账单。

网页对话中，Claude Code、Codex、DeepSeek Harness 和 Antigravity 在运行时展示已收到的进度和工具，确认整轮结束后收起过程。Codex 沿用 `codexMessages` 和消息阶段，Antigravity 文本事件在新步骤起点可带 `workMessageStart: true`。DeepSeek Harness 与 Antigravity 历史回复的 `workMessages` 可包含 `start` 和 `toolsBefore`，含义与下文 Claude Code 相同。缺少可靠边界或历史经过截断时保留可读原文。可选的 `workPending` 只用于在未得到结束记录时保持展开，不能据此启停任务或判断投递结果。

Claude Code 的 `text` 事件可在一个新文本块开始时带 `claudeMessageStart: true`。原生历史中，助手回复的可选 `claudeMessages` 记录每个块的起始位置 `start`（原文中的 UTF-16 偏移）和之前的工具数 `toolsBefore`。网页按顺序展示进度说明与工具组，结束后收起过程、保留最后的正文。消息 `text` 沿用原始全文，检索和分叉无需更改。没有明确边界的旧记录不按段落猜测。

读取 Claude Code 原生记录时，最后一条消息可带 `claudeActivity`。其中 `startedAt` 是本轮用户输入时间，`at` 是阶段记录时间，`phase` 可为 `thinking`（模型请求）、`tools`（工具调用）、`waiting`（已收到工具结果，等待后续）和 `finished`（本轮结束）。仅供显示，不能据此停止任务、重投消息或判断执行机归属。旧记录和旧节点可不提供此字段。

读取会话消息时，`messages[].tools[]` 的 `model` 和 `modelSource` 对应该次调用。`response` 表示模型响应中报告的名称，`route` 表示匹配该调用 ID 的上游请求模型，`settings` 表示该轮客户端请求的模型。来源无法确定时可以没有这两个字段。

用管理凭证设置 Codex 或 Claude Code 的偏好。下面的命令分别查询模型、给一个账号设置首选、设置 Codex 默认推理强度和查询引擎默认值。

```bash
my-agents remote proxy models --engine claude --account-id ACCOUNT_ID
my-agents remote proxy account-model --engine claude --account-id ACCOUNT_ID --model MODEL_ID --effort high
my-agents remote proxy default --engine codex --effort xhigh
my-agents remote proxy defaults
```

`model` 和 `effort` 至少传一项，省略的字段保持原值。传 `--data '{"engine":"claude","accountId":"ACCOUNT_ID","effort":""}'` 可单独清除该账号的推理强度。`remote accounts claude` 和 `remote accounts codex` 返回 `preferredModel` 与 `preferredEffort`，`proxy defaults` 的 `efforts` 按引擎列出默认强度。未指定会话档位时，故障切换会重新读取备用账号的偏好。

当网关自定义模型的实际上下文大于 Claude Code 识别值时，可用管理权限在**执行机面板**上先运行 `my-agents remote panel settings`，再用 `my-agents remote panel configure --data '{"claudeContextWindows":{"custom-model":300000}}'` 设置窗口。请换成已核实容量的真实模型 ID。此字段整表替换，先合并要保留的其他条目；传 `{"claudeContextWindows":{}}` 清除。仅接受 64000–1000000 的整数 token 数，不支持通配符、Claude 模型别名和 `[1m]` 后缀。各执行机独立配置，不随入口面板转发。

窗口不等于压缩触发点。仅当新启动的托管代理进程所用模型 ID 与预计路由目标一致时生效，自动选择优先核对账号首选。已有窗口环境变量和 CLI 设置优先；不改 Codex、独立终端或仍在运行的进程。账号切换和故障转移不重算进程环境，请按可能使用的出口核实可用容量。

Claude Code 和 DeepSeek Harness 会话可通过 `remote proxy pin <id> --engine claude --accountId <accountId>` 设置首选代理（Harness 使用 `--engine deepseek`）。下一次模型请求优先走所选账号。Claude Code 请求在兼容代理上等待时，切换首选账号可立即改走新代理，已开始返回数据的连接会断开以便 CLI 重试。使用 `remote proxy sessions` 查看实际请求账号与备用路由。

`remote sessions list` 中的 `running` 表示集群目前观察到该会话在运行。管理这一轮的面板收到上游重试事件时，会附上 `upstreamWait`，知道状态码时可读 `upstreamWait.httpStatus`。网页在输入框旁显示同一状态。该轮继续输出或结束后，等待提示随下一次状态同步清除。

`remote sessions get <id>` 从执行机器读取详情。执行机器离线或仅有目录记录时，返回目录摘要及 `hasTranscript: false`。有原始记录时可用 `remote sessions replay <id>` 查看执行轨迹。按顺序读取 `turns`。Codex 的每条开发者或系统指令保留一个 `role: "context"` 事件。`messageRole` 是原始消息角色（`developer` 或 `system`），`contexts` 按消息内顺序列出内容块。以标签或 Markdown 标题开头的块通过 `contexts[].blockName` 返回原始块名，例如 `<skills_instructions>`。面板的「只看 SR」包含三种 `contexts[].kind`：`sr` 是系统提醒，`skills` 是当时提供的技能清单，`skill` 是载入的技能正文。CLI 可按这三个值筛选，展开内容取自 `text`。`source` 标明来自会话消息（`transcript`）、CLI 原生请求（`native`）或 Inspector 抓包（`capture`）。工具调用和返回通过工具 ID 关联。系统提示词单列在 `systemPrompt`。回放里的 `captures` 汇总各代理节点仍保留的同会话请求，用 `machineId` 和抓包 `id` 一起定位原文。只匹配到会话的请求在总览里显示，能匹配响应或工具 ID 的请求也会出现在对应步骤。`captureLookup.incomplete` 列出未能查完的节点。旧节点返回的字段可能较少。详情、回放受读取对话记录授权约束。

网页的执行轨迹按用户输入划分轮次。点轮次标题可展开或收起，使用「上一轮」「下一轮」，或输入轮号后按 Enter 跳转。「只看 SR」沿用原轮号，轮次导航跳过没有提醒的轮次。同一次 CLI 请求输入中的提醒显示在对应的「模型请求」前。首条输入以前的记录和未关联轮次的抓包在完整轨迹中单列。

## 切机、历史与分叉

`my-agents remote sessions messages SESSION_ID --source transcript --limit 30` 只读取一个阶段。用 `historyBefore` 作下一页 `before`；父阶段按 `sessions list` 的 `previousSessionId` 另起游标。`checkpoint: true` 是部分记录，远程读取暂时失败时应保留已显示的完整历史并重试。Claude Code 运行中收到的插话会单独显示。`pending=1` 的排队输入不能当作已执行的历史。

`sessions.duplicate` 默认在原机器上创建副本。Claude 和 Codex 原生文件复制按行处理，整份文件可以超过 32 MB，单条 JSONL 记录最多 32 MB。手机或其他面板远程发起也适用。显式选择另一台机器迁移 Claude 原始记录时，整份文件仍限 32 MB。留空 `note` 不会在原生副本中发起新一轮。

`sessions.fork`（`POST /api/sessions/:id/fork`）限具备原文权限的 owner，普通配对角色不可调用。请求示例：`{"forkAt":{"index":7},"title":"验证另一种方案"}`。索引从 0 开始，按该阶段全量消息计算；可加回复 `timestamp` 和正文 UTF-8 的 SHA-256 `digest`。只接受可精确定位的已完成 Claude/Codex 回复，成功返回新 `sessionId` 和 `started:false`，不发送问题。超时先检查会话列表，不自动重试。

Claude 分叉使用聊天历史中的实际提问边界。后台通知、内部摘要和工具回执不单独计为提问，原生中途追加输入仍会开启新一轮。正文摘要应基于历史接口返回的完整 `text` 计算。托管进程仍打开时，只有确认本轮成功且已空闲，才能从末条回复分叉。遇到 409 先重新读取目标回复，核对位置、时间和原文。不要改用整份会话复制。

Mac 客户端的“从此分叉”与 `/fork` 只调用已有分叉操作并回读新历史。旁支提问（`/btw` 或 `/side`）带有问题时，在确认新分支和所选回复后才单独向该分支提交。两条会话共用工作目录。上述斜杠命令由客户端处理，CLI 调用仍按分叉和提交两步执行。

`chat.start` 和 `chat.send` 在支持图片的引擎上都能传入 `images` 数组。每项包含 `mimeType` 和纯 Base64 字符串 `data`，支持 PNG、JPEG、WebP、GIF。每条消息最多 20 张，解码后每张最多 5 MB，合计最多 20 MB。远程调用前请自行压缩或分批发送。

完整面板 `chat.start` 用 `switchMachine:true` 和 `machineId` 显式换机。受限远程任务与 IM 不获得原生记录迁移能力。网页对话直接提交消息，未发送的文字和图片仅在当前浏览器标签页按会话自动保存，CLI 不读取或发送草稿。路径建议、图片标注和引用不会通过 CLI 自动同步。

用 `sessions messages SESSION_ID --source transcript` 读取回复下的子任务。启动工具的 `messages[].tools[].task` 包含类型 `kind`、名称 `name`、状态 `state`，引擎提供时还包含任务 ID、最近回报 `detail` 和更新时间。晚到的结果按任务 ID 回填到原工具，分页时请读取启动任务的那一页。`started` 只表示收到启动回执，`unknown` 表示缺少结果。仅通过实时事件上报的子任务可能不在原生历史里。

Codex 还会将独立的后台活动放在 `messages[].subtasks[]`，与 `tools[].task` 一起读取。原始事件流里的 `status` 可带 `kind=codex_task` 和 `task` 快照，按 `messageId` 和 `task.key` 合并。进程编号会在不同轮次复用。引擎提供时可读取 `startedAt`、`durationMs`、`exitCode` 和结果摘要。历史中的 `running` 只说明最后一次观测时仍在执行。主任务的结果以原有终态为准。

Codex 原始 `text` 事件可在每条助手消息的首段附带 `codexPhase`。取值为 `commentary`、`final_answer` 或引擎未标阶段时的 `message`。原生历史的助手消息可带 `codexMessages[]`，其中 `start` 是当前条目在 `text` 中的 UTF-16 起始偏移，`toolsBefore` 是它之前的工具数，`phase` 使用上述取值。旧数据可缺少这些字段，仍可直接读取完整 `text`。判断执行结果请继续使用该轮的终态。

后台命令的 `commandTitle` 是可选的展示名称，例如 `node --test` 或 `git diff`。它只保留程序名和可识别的操作，不能用于重新执行。若最初只有 `shell:数字` 标识，网页会先显示进程编号，等同一命令的名称到达再更新。

授权禁止读取工具输出时，消息历史及任务事件只返回子任务的标识、类型与状态。原始执行轨迹包含工具结果，因此该授权不能读取 `sessions.replay`。

网页将「规划」「监控」和「子任务」分别放在对应回复下。规划来自已加载的 Claude 任务工具或 Codex `update_plan` 记录，显示截至该回复的进度。缺少早期步骤时可加载更早的消息。完整执行记录仍使用 `jobs list`。网页「详情」中的「上下文用量」优先读取 Codex 原生记录。缺少记录时回退到请求诊断。

使用 `my-agents remote sessions get SESSION_ID --query view=usage` 按原详情权限从执行机查询 Codex 用量。返回 `id`、`engine`、`machineId` 和 `contextUsage`，不含对话正文。`latest.tokens` 是最近一次上报的上下文数量，`latest.window` 是已知窗口容量，二者的比值只代表该次快照。`total.tokens` 是当前原生线程累计量，优先取包含压缩请求的线程计数，旧记录使用累计快照。它可能与采用每日快照差额的工作报告不同。`cached` 已含在输入里，`reasoning` 已含在输出里。只有可计价记录与累计输入输出一致时才返回 `total.estimateUsd`。缺少数据时字段可省略，整个会话无计量记录时 `contextUsage` 为 null。

## 飞书与企业微信的接收节点

仅面板主人可以查看或修改。先查询 `machines` 中的机器 ID；`active` 是实际接收节点，不一定等于首选。每次只更新指定字段：

```sh
my-agents remote im-receivers get
my-agents remote im-receivers save --default-machine MACHINE_ID
my-agents remote im-receivers save --feishu OTHER_MACHINE_ID
my-agents remote im-receivers save --data '{"feishu":"","wecom":""}'
```

渠道留空跟随公共默认；`--data '{"defaultMachine":""}'` 让公共默认跟随协调者。指定目标不可用时由协调者临时接管，目标稳定恢复后自动回切。保存超时先重读配置。`cluster transfer` 是移交协调者，会影响调度，不用于设置收消息的机器。

## 跨机执行与失联处理

支持直连的集群面板把 `jobs submit` 发到执行机，入口保留轻量回执，执行机保存任务和日志。原入口退出后，可从另一个具备相同授权且直连执行机的入口用 `jobs show JOB_ID`、`jobs follow JOB_ID` 核对进度。回执不确定时查原任务，不换机器补发。入口与执行机都校验授权，已撤销、过期或范围不符时拒绝操作。

`chat start` 或 `chat send` 丢失回执时，保留发送时指定的 `messageId`，从原执行机只读核实。不要拿相同文本、同会话中另一个任务的进度或 HTTP 503 当作投递证据。

```sh
my-agents remote chat receipt --machine-id WORKER --message-id MESSAGE_ID
my-agents remote chat receipt --machine-id WORKER --message-id MESSAGE_ID --session-id SESSION_ID --job-id ORIGINAL_JOB_ID
my-agents remote chat watch SESSION_ID --machine-id WORKER --job-id JOB_ID --after JOB_ID:SEQ
```

`chat watch` 中，`tool` 与 `tool_result` 按工具 ID 配对，`text` 为正文增量。Claude Code 提供用量时，`status` 的 `kind=output_usage` 携带 `responseId` 与累计的 `outputTokens`。按消息和响应 ID 取最大值，再跨响应求和。此数据只供进度展示，可能延迟或缺失，不能与 `done.usage` 重复计费。

托管 Codex 可以在正式文字到达前报告 `status` 事件，`kind=model_progress`。标准格式为 `step_update`，`step.type=status`，`step.name=model_progress`。`characters` 为 0 表示已收到模型响应，正数表示当前模型请求已观察到的文字字符数。新请求可重新计数。此值只供展示，不计入正文或费用。手动停止的 Codex 轮次报告 CANCELED，插入新指令打断报告 INTERRUPTED。

`GET /api/chat/receipt` 只要求 `messageId`，建议指定 `machineId`，省略时只按已知归属或本机查询，不广播。已知会话可传 `sessionId`，追加输入可带原 `jobId`，只匹配该代或直接续接代。`accepted` 表示执行机已接收，不表示完成；以返回的实际 `sessionId`、`jobId` 恢复，换代时从头读。`not_sent` 表示原执行机有唯一的明确拒绝记录；不会返回失败正文。`unknown`、服务未升级、断线都不能当成未投递。网页在可见时只读查询迟到的回执，不重复提交。Codex 在创建会话前明确因加载云端配置超时退出时，执行机会在同一消息下重试启动一次。若仍明确超时则返回 `409/not_sent`，客户端可恢复未改写的草稿。查询与 `chat watch` 一样需要可读完整会话和工具事件的管理权限；仍受机器、引擎及操作分组限制。

`GET /api/chat/:id/events` 指定 `jobId` 可读已结束的任务，不会跟随同会话的新任务。首次读取省略游标；重连用 `after=JOB_ID:SEQ` 或 `Last-Event-ID: JOB_ID:SEQ`（请求头优先）。完整游标能独立指定任务，与显式 `jobId` 冲突返回 409。旧式纯数字游标不能独立区分代次。只重试读取，不重发 POST。回答 `chat.permission` 时，在请求体里同时提交当前 `jobId`、审批请求 `id` 和 `behavior`（`allow` 或 `deny`）。切换入口不改变执行代次。执行机本身重启仍须等空闲。

### 旧协议执行器

面板主人通过 `GET /api/chat/status?cluster=1` 查看 `sources[].executors[]`。来源 `id` 是执行机，`controller` 是发起面板，`connected` 表示控制连接，不代表模型服务可用。`proxyMode` 为 `executor`（执行机代理）、`relay`（发起面板转发）或 `native`（未注入面板代理）。旧节点可能不返回执行器列表。

控制连接断开后，先查看执行机的会话历史和运行状态，不要重发原输入。仅当执行器返回 `stopTarget` 时，面板主人可以用 `chat stop`（`POST /api/chat/:id/stop`）提交原样的 `jobId`、`messageId` 和 `nativeAttached:false`。轮次变化、原面板重连或外部终端会话均拒绝此操作。`stopped:false` 时先刷新状态。其他面板不会接管输入和审批，原控制面板重连后恢复事件。

新集群节点从本机已授权账号池生成代理环境。内置 Codex 订阅桥需来源面板升级并完成一次同步；第三方回环服务仍依赖来源机器。旧进程、普通 SSH/WS 节点可能继续使用转发。凭证续期仍受集群多数派约束。转发连续两次未确认时冷却 60 秒。HTTP 422 提示“投递结果未知”时，应先核对会话记录，不要自动重试；这不是额度耗尽的证据。

### 节点在线但操作超时

`my-agents remote cluster status`（`GET /api/cluster`）的 `diagnostics[].control` 提供最近控制探测确认时间 `lastAckAt`、耗时 `latencyMs`、连续失败次数 `failures`、匹配应答打断失败累计的时间 `lastProgressAt`、最近超时的方法及时间 `lastProbe`、`lastProbeAt`、主动断开时间 `lastResetAt` 和最近一次成功只读中转 `lastVia`、`lastViaAt`。时间戳为毫秒；连接重建后 `lastAckAt` 和 `lastProgressAt` 从 0 开始。它们都不是业务消息回执。

默认每 10 秒检查一次控制通道，2 秒未收到应答记一次超时；连续两次超时且期间无有效进展才主动重拨。仍在等待的探测迟回，或同一连接上自上次探测起新发 RPC 收到的匹配应答，可打断累计。单向来包和已过期请求不算。启动前的读取或 `panel login-link` 签发超时仍会立即单独复核连接。登录链接只由目标面板签发，不经第三台机器中转，也不自动重发；恢复后重新点击「复制登录链接」。

`workspaces check` 和启动准备中的目录、会话存在性和终端状态查询可经受信的非见证成员转发一跳。执行机不变；任务查找、启动、输入、工作区创建和审批不经第三方重放。同机同目录续聊可复用上次启动记录，新进程启动前仍在执行机核验路径。

跨机用 `chat start` 续接原 Claude 会话时，省略 `accountId` 沿用执行机的有效绑定，不拿入口缓存更换账号。显式选账号、新会话和切机不走此路径。代理预检拒绝时返回 `delivery:not_sent` 和具体原因，无需查询回执。

`chat start` 或 `chat send` 返回 `delivery:not_sent` 表示明确未投递，排除原因后再决定是否重试。网页仅在明确拒绝时恢复未被改写的草稿；仅当原生连接明确不支持运行中插入且返回 `409/not_sent` 时，才以原 `messageId` 改为排队。

`delivery:unknown` 表示启动、接续或提交未获确认。手动切机后已提交但目标标识不符，即使返回 409 也属于此类。网页只查原消息回执，不回填草稿、不补发。CLI 先用 `chat receipt` 查原消息，必要时核对会话历史和运行状态。已进入事件流时查看对应 `error` 事件；后台任务用 `jobs show` 查看异常投递标记，或用 `jobs result` 指定 `--message-id` 核对该轮。

## Codex 写入冲突

当原终端在启动期间加载同一会话，面板会在确认原请求未投递后重新检查一次原生队列。仍无法接入时，`chat.start` 返回 HTTP 409、`code=CODEX_WRITER_BUSY`、`delivery=not_sent`。在原终端继续，或等待释放后手动重试。不要对投递未知的请求自动重发。

### ACP 的实际执行边界

`my-agents acp` 使用本项目的 stdio JSON-RPC 方言（`2026-01`）。先发 `initialize`，按返回的 capabilities 选择功能。面板地址和令牌从启动参数或进程环境获取。当前实现不承诺兼容任意版本的第三方编辑器。

- `session/list` 支持 q、offset、limit。`session/load` 与 `session/resume` 在授权目录按完整 ID 定位，不会启动任务。继续会话时在 `session/prompt` 带上原 sessionId。多项目授权可以显式传 workspaceId，项目凭证不要传 cwd。
- `session/set_mode` 只支持 default。plan 和 accept-edits 无法由执行端保证，返回 -32602。模式字段与任务的排队、插入策略相互独立。模型 ID 按引擎校验格式，可用性仍由执行端和账号决定。
- `session/fork` 需要 Owner 权限和已结束助手回复的零基位置，例如 `{"sessionId":"…","forkAt":{"index":3},"title":"备选方案"}`。可传 timestamp 和 digest 核对原文，成功时创建原生分支，等待下一条输入。分叉响应丢失时先检查会话目录。
- 每轮传入稳定的 messageId。收到 jobId 后用 `jobs show`、`jobs events` 和 `jobs result` 核对结果。连接中断或 delivery 为 unknown 时保留原标识，不要换 ID 重新提交。status 表示任务整体状态，finished 表示收到该消息的结束或错误事件。通过 turnStatus 判断本轮结果。
- `session/cancel` 只停止本进程正在观察且取得回执的任务。可同时传 jobId 防止延迟取消命中新一轮。无匹配返回 cancelled=false。观察断开后使用原 jobId 查询或显式执行 `jobs stop`。

适配层的回放范围见[引擎兼容性检查](engine-compatibility.md)。

查询 `GET /api/proxy/sessions` 时，账号的 `routeName` 是不带来源后缀的名称。回环代理的 `via` 和 Harness 的 `sourceLabels` 表示依赖的服务机器或候选机器。凭证来源和实际网络出口可能不同，不能从账号名推断执行位置。托管 Codex 会自动压缩大请求中的图片和超长工具输出，原文件不变。收到完整 413 后最多自动尝试一次更小的请求。若仍超限，请压缩上下文或减少附件，避免原样重试。

### Superagent 模型路由

所有者可调用 `POST /api/superagent/route` 或 `my-agents remote superagent route --prompt "继续处理这个问题"`。可附带当前会话 ID（`foreground`）及最近的用户、助手正文（`context`，元素含 role、text）。可附带 shortlist（最多 16 个候选会话 ID），模型在执行目录里可见的至多 24 个候选中判定。返回 action 为 existing、ask 或 new，existing 附带会话 id，模型运行成功时附带 model、reason。该接口只分析去向，发送仍使用原有的聊天操作。网页通过面板已配置的模型代理调用，超时或失败时保留输入并提供手选。

同一接口传入 `mode: "suggest"` 和 `context` 时，省略 prompt，仅根据最近五条对话预测用户下一句，返回 suggestion 和可选的 model。没有明确建议时返回空字符串。该模式不读取会话目录，不执行建议。
