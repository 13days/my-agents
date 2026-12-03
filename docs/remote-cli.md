# 用 CLI 或其他 Agent 操作 my-agents

远端面板负责打开项目、启动引擎、选择账号和保留历史。另一台电脑只需 Node.js 18+、客户端及一个能访问面板的网络地址。Codex、Claude Code 或其他能运行命令的 Agent 都可以使用同一组 CLI 命令。

## 第一次连接

在调用方安装包含远程客户端的主分支版本。已经检出源码时，以下示例中的 `my-agents` 也可换成 `node /源码目录/server.js`。

```sh
npm install --global --ignore-scripts github:13days/my-agents#main
my-agents skill install both
```

`both` 安装到 Codex 和 Claude Code 的用户技能目录。单独安装用 `codex` 或 `claude`，其他兼容 Agent 用 `my-agents skill install --dir <skills-directory>`。重新加载调用方的技能列表，即可使用 `$my-agents`。单独使用 CLI 可以跳过技能安装。

1. 所有者在远端网页打开「电脑与 AI 账号 → 连接外部 Agent」，填写名称，选择只读、指定项目或面板管理，生成配对码。项目模式使用已配置的项目和机器目录映射。
2. 在调用方执行窗口显示的 `my-agents remote connect <面板地址>`，在隐藏输入提示处粘贴配对码。配对码在十分钟内可用一次。凭证绑定签发它的面板地址，保存在调用方的私有配置文件。
3. 执行 `my-agents remote whoami` 核对地址和权限。用 `my-agents remote catalog` 查看远端实际支持的命令。每个操作都可以用 `describe` 查看参数、路径和方法。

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

```sh
my-agents remote wait JOB_ID --timeout 180
my-agents remote jobs result JOB_ID
my-agents remote sessions artifacts SESSION_ID
```

可在另一台电脑使用同一签发面板和同一项目授权查询该项目的远程任务。等待超时退出码为 2，服务端继续运行。完成退出码为 0，失败、已取消或结果未知为 1。指定 `jobs events JOB_ID --after 0 --limit 100` 按序读取包含工具调用的日志，下一页传上次返回的 `next`。结果文本超过 256 Ki 字符会标记 `truncated`，完整记录可分批读。向运行中的任务追加消息使用 `jobs input JOB_ID --prompt ... --message-id ...`，需要停止时用 `jobs stop JOB_ID`。

## 按功能找命令

| 目标 | 命令组 |
| --- | --- |
| 查历史、标签、产物，发起和跟进任务 | `sessions`、`tags`、`search`、`jobs`、`chat` |
| 连接机器，选择项目和模型 | `machines`、`workspaces`、`cluster`、`engines`、`accounts`、`proxy`、`codex` |
| 设置聊天软件、处理助理建议 | `im`、`feishu`、`wecom`、`assistant` |
| 编辑命令、技能、专属助手、工作流和配置 | `commands`、`skills`、`agents`、`plugins`、`workflows`、`config` |
| 查询统计、诊断、更新和授权 | `usage`、`diagnostics`、`updates`、`panel`、`access` |

例如 `my-agents remote catalog tags`，再运行 `my-agents remote describe tags.edit`。GET 命令把命名参数作为查询条件，其他命令作为 JSON 字段。复杂对象或数组可通过 `--data @request.json` 或 `--data -` 传入。写操作中的查询参数用 `--query engine=codex`。JSON 默认输出到 stdout，流式订阅使用原生 SSE。

`remote panel views` 返回可打开的网页路径，可与 `whoami` 的面板地址组合。分屏布局、字号、主题和草稿属于各浏览器。执行机器上的服务安装、节点接入和首次集群初始化使用已有的 `my-agents service`、`node`、`cluster` 等本机命令。

## 权限与扩展

- **只读**可以查看全局对话、消息、任务和用量，适合可以读取历史的调用方。
- **指定项目**限定面板可查的会话和可调度的项目目录。运行仍使用配置好的引擎和该机器上的系统账号权限。需要文件系统隔离时，在隔离的执行环境中配置项目。项目凭证可查看并操作同一项目由远程接口发起的任务。
- **面板管理**可以操作聊天渠道、机器、账号、资源、诊断和更新，应只授予可信的调用方。签发其他授权、直接读取连接密钥和原始 API 命令需所有者身份。授权列表和撤销入口在签发面板。
- **能力发现**由服务端 `GET /api/capabilities` 提供协议版本、可用操作和参数说明。新增面板操作时，在 `remote/catalog.js` 登记方法、路径、权限和参数，CLI 和 skill 即可发现。CI 检查目录唯一性、路由族、网页静态调用和远程流程。所有者可通过 `my-agents remote api GET health` 直接访问面板原生接口。
