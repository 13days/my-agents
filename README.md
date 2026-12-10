# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="三个相连的节点"> my-agents

**把 Mac 和 Linux 服务器上的 Codex、Claude Code、DeepSeek Harness 接成一个自托管工作台，让人和外部 Agent 都能在同一条会话里推进任务。**

人可以从终端、网页、飞书或企微开始。外部 Agent（例如具备命令执行能力的飞书 AI 员工）通过 **my-agents skill** 接入同一项目。代码在选定的机器上执行，模型使用面板配置的账号或代理。

[搭建面板](#快速开始) · [给我的 Agent 安装 skill](#从另一个-agent-调度) · [找回盯盘任务](#查看盯盘任务和执行轨迹) · [观看演示](#完整演示与文档) · [English](https://github.com/13days/my-agents/blob/main/README.en.md)

![从飞书、企微、网页、终端或外部 Agent（如飞书 AI 员工）的 skill 发起，经过 my-agents 到达执行机器、引擎和模型代理](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview-zh.gif)

## 它能帮你做什么

- **一个终端调度多台机器，多个终端也能接手同一台。** 在笔记本的 CLI 上，让 Mac 改界面、Linux 服务器跑测试。换到另一台已授权电脑，可以查进度，也可以接着给原会话发任务。[多机执行](#让不同机器和模型各做一件事)
- **让外部 Agent 跨电脑找会话，回到原机器接着做。** 例如，对飞书 AI 员工说「找到上周讨论移动端回归的 Codex 会话，接着跑测试」。它能在授权范围内按项目、标签找会话，核对最近几轮，在原机器上续跑。有全文搜索权限时，还能凭记得的一句原话找回问答。[安装 skill 并配对](#从另一个-agent-调度)
- **换入口，继续同一条对话。** 在终端开始代码审查，出门用飞书追问，也可以在已授权的手机浏览器里看进度、接着发消息。[聊天软件接手](#用聊天软件接手终端会话) · [手机网页续聊](#用手机浏览器续聊)
- **同一个引擎接多个模型。** 在 Linux 上用 Claude Code 读写项目，每个会话可以选网关提供的模型，也可以通过 Codex 订阅代理使用 GPT。[模型选择与代理](#让不同机器和模型各做一件事)
- **多台电脑组成集群，聊天接入可以自动接管。** 用三台完整面板组网时，即使当前接收消息的电脑离线，其余两台保持互通就能选出新的接收电脑。已经运行的 CLI 任务仍在原机器上执行。[集群搭建与接管](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)
- **让助理跟上聊天里的变化。** 把飞书群聊和私聊里的相关消息合在一起，结合后续回复判断是否还有事要做，再由你确认。[助理与审批](#让助理留意飞书里的后续)

## 快速开始

### 搭建自己的面板

**体验 GitHub 主分支的新功能**，在装有 Git 和 curl 的 Mac 或 Linux 电脑上运行。首次安装会下载源码、按需安装 Node.js 并启动面板。

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

**用 npm 运行**需要 Node.js 18+。已全局安装旧包的用户可按迁移说明切换。[npm 包](https://www.npmjs.com/package/@13days/my-agents) · [旧包迁移](https://github.com/13days/my-agents/blob/main/docs/migration.md#switch-the-npm-package)

```sh
npx --yes @13days/my-agents@latest
```

在执行机器上登录 Codex 或 Claude Code，或在面板配置已有的模型网关。打开 **[localhost:4321](http://localhost:4321)**，点「对话 → 新对话」，选引擎和一个 Git 项目，发一句「把最近几次提交整理成三条更新」。看到三条更新后，就可以用手机接着问第二条。[引擎安装与开机常驻](https://github.com/13days/my-agents/blob/main/docs/agent-install.md)

### 从另一个 Agent 调度

> 用 my-agents 找到「移动端」项目里带「产品需求」标签的对话，在原机器上跑回归测试。告诉我现在卡在哪一步，完成后把结论和报告链接给我。

你的 Agent 可以读回飞书或终端开始的对话，沿用原项目和引擎，也可以在另一个已配置项目里新建任务。它拿到任务 ID 后可以查当前工具、待确认项和最近输出，中途追加要求或停止任务，稍后取回最终答复和产物。持有面板管理权限的 Agent 还可以管理机器、模型代理、聊天渠道和工作流。每次连接实际开放的命令由 `my-agents remote catalog` 列出。

在运行外部 Agent 的电脑上安装客户端。第二条命令会把随包提供的 skill 装入当前用户的 Codex 和 Claude Code 技能目录。把示例地址换成这台电脑能访问的面板地址。

```sh
npm install --global --ignore-scripts @13days/my-agents
my-agents skill install both
my-agents remote login https://panel.example.com --name review-agent
```

打开命令给出的授权链接，核对短码。只想让 Agent 读历史可选「只读」，要执行上面的回归任务就选「单项目协作」并指定已配置的项目。批准后命令会自动完成。重新加载 skill，让 Agent 用 `my-agents remote whoami` 核对权限，再把上面的任务交给它。

飞书 AI 员工、OpenClaw 等能运行命令的 Agent 也可以主动发来授权链接。配对后，客户端会记住同一集群的备用入口，首选入口恢复后下次优先用它。[外部 Agent 的授权步骤](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#第一次连接) · [SKILL.md](https://raw.githubusercontent.com/13days/my-agents/main/skills/my-agents/SKILL.md) · [ClawHub](https://clawhub.ai/13days/skills/my-agents)

## 日常使用

### 用聊天软件接手终端会话

[![终端生成三条更新，飞书找到原会话并追问第二条，网页显示同一轮回答](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-handoff.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

*点击播放 30 秒有声演示，含中英字幕。演示使用手绘纸张主题和示例项目。*

**飞书 / Lark。** 在「聊天软件 → 飞书」扫码创建机器人，或填入已有应用凭据并配对。私聊发 `/sessions design-kit`，把示例名换成自己的项目，点结果右侧的「切换」即可追问。要把结果发给同事，可以从自己的完成卡生成只读分享卡。[飞书命令](https://github.com/13days/my-agents/blob/main/docs/feishu-interaction.md) · [只读分享卡动图](https://raw.githubusercontent.com/13days/my-agents/main/docs/feishu-share.gif)

**企业微信。** 创建智能机器人，选「API 模式 → 长连接」，在「聊天软件 → 企业微信」填入 Bot ID 和 Secret。由要担任 Owner 的成员先私聊发 `/whoami`。在接入页允许已配对的 Owner 私聊接手面板和终端会话，再发 `/sessions design-kit`，用 `/use 1` 选第一条。要另起任务可发 `/new`，默认机器、文件夹、引擎和模型都在接入页设置。[企业微信权限与命令](https://github.com/13days/my-agents/blob/main/docs/im-channels.md) · [查看配置界面](https://raw.githubusercontent.com/13days/my-agents/main/docs/wecom-defaults.png)

**回到终端。** 在原机器上，使用原会话的 CLI 和账号，运行 `codex resume <会话ID>` 或 `claude --resume <会话ID>`，就能继续处理同一个项目。[终端接续条件](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

### 在网页找回进度

同事从飞书设计群提了一个需求。过几天只记得是移动端的问题，你仍然可以找到原话。

1. **按项目习惯整理。** 常用对话可拖进「收藏」或自建文件夹。一条对话也能有多个标签，例如「产品需求」、执行机器名和「飞书 · 设计组」。跨机器接续后仍可按原来的手动名称找到它。
2. **按主题或原话找。** 按 **⌘K / Ctrl+K**，在「标签」同时选两个标签可缩小范围，在「问答」输入“移动端”可搜原话。在「管理标签」开启「AI 自动标签」后，系统会按用户提问归类，优先复用已有的简短标签，也能创建新主题。
3. **并排跟进。** 从列表把另一条会话拖到对话区边缘，或点「分屏」，最多同时看四条会话。右上角的「产物」保存当前主对话最终答复中的链接，下次回来还能找到。
4. **看工作花了多少。** 打开「更多 → 工作报告」，选项目和时间，按费用或 Token 排序，点一条对话就能接着做。使用订阅或自定义代理时，也可以给模型设置参考单价。

![手绘主题下，同时选择“产品需求”和“飞书 · 设计组”，找到两条符合条件的对话](https://raw.githubusercontent.com/13days/my-agents/main/docs/tag-search-zh.png)

### 查看盯盘任务和执行轨迹

让 Claude Code 帮你盯一条 PR 后，点启动回复下的「查看监控任务」，或打开原对话顶部的「会话监控」。忘了在哪条对话？按 **⌘K / Ctrl+K → 任务**，搜 PR 编号、描述或监控任务 ID，点结果回到原会话。状态来自引擎回执。「已启动」表示引擎确认过启动，超过预计时间仍无结束回执时会单独标出。这个入口已在 GitHub 主分支提供，npm 0.20.0 尚未包含。

![手绘主题的任务搜索中，搜索 PR 42 显示两次会话监控的状态，可打开原会话](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-monitors-zh.png)

- **看某一轮怎么执行。** 打开「查看执行轨迹」，跳到对应轮次，展开工具调用、系统提醒（SR）或当时的技能清单查看原文。有对应的代理抓包时，可以从轨迹打开请求。工具旁的模型名称会注明来源，例如模型响应或路由记录。[执行轨迹与模型来源](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#按电脑查看用量对话和代理请求)
- **安排周期任务。** 想每天定时跑一次检查，可以在「设置 → 定时任务」创建并启用计划，由集群主节点触发。[定时任务命令](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#安全策略定时任务skill-校验与-acp)

### 用手机浏览器续聊

让运行面板的 Mac 或 Linux 服务器保持在线。手机在同一局域网时可以直接连接，出门后先接入能访问面板的 VPN。在已登录的面板打开 **电脑与 AI 账号 → 复制登录链接**，把链接发给自己，用手机浏览器打开。选择原对话就能查看工具进度或继续发消息。链接在 10 分钟内可用一次，登录后可以收藏面板地址，下次用同一浏览器打开。另一台电脑也可以这样接入。[跨设备访问说明](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

### 让不同机器和模型各做一件事

例如，让 Mac 上的 Claude Code 改界面，同时让 Linux 服务器上的 Codex 跑测试。每条会话都保留自己的执行机器、引擎和项目目录。装有 `agy` 的机器还可以使用实验性的 Antigravity CLI 引擎运行文本会话。

- **查看每台电脑的工作。** 在「更多」选择电脑，看 Claude Code 或 Codex 用了多少 Token，按项目找回最近对话，或在承接流量的电脑上排查某次代理请求。[使用指南](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)
- **查看各台电脑的工具。** 在「工具箱」选电脑和引擎，搜索技能、命令或扩展，点开就能阅读目标机器上的内容。外部 Agent 也可通过 `my-agents remote toolbox` 查询。[远程 CLI 手册](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)
- **加一台 Linux 服务器。** 在「电脑与 AI 账号 → 连接电脑」选择 SSH 主机并浏览项目文件夹。免密 SSH 可以直接接入，远端无需预装 my-agents。密码或多因素登录可先自行登录，再运行面板生成的命令。[机器、项目目录与独立工作区](https://github.com/13days/my-agents/blob/main/docs/execution-workspaces.md)
- **为不同会话选不同模型。** 在「电脑与 AI 账号 → AI 账号 → Claude Code」连接兼容 Anthropic Messages 的自定义网关。点账号行里的「首选模型」为每个网关分别设置默认值。新对话可以单独选模型，有固定映射的代理可在「固定映射」中调整规则。如果 Claude Code 卡在上游排队，可在会话里切换「首选代理」触发重试。装有 `dsh` 的机器也可以在 DeepSeek Harness 里复用这个网关。[模型与账号设置](https://github.com/13days/my-agents/blob/main/docs/user-guide.md#claude-代理账号的模型列表) · [DeepSeek Harness](https://github.com/13days/my-agents/blob/main/docs/deepseek-harness.md)
- **用 Codex 订阅给 Claude Code 提供 GPT。** 在「AI 账号」登录带 Codex 权限的 ChatGPT 订阅，在 Claude Code 中选「添加账号 → Codex 订阅代理 → 填入 Claude Code 账号」。订阅提供可用的 GPT 模型，读写文件和执行命令仍由所选机器上的 Claude Code 完成。[Codex 订阅代理](https://github.com/13days/my-agents/blob/main/docs/codex-subscription-proxy.md)
- **让机器人持续在线。** Mac 支持防闲置睡眠和登录自启。部署三台完整面板时，两台在线即可选出新的消息接收节点。已经启动的 CLI 任务继续依赖原执行机器。[集群部署与接管](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)

### 让助理留意飞书里的后续

在「助理」单独授权个人飞书账号，选择要关注的私聊和群聊。同事在群里提需求、又在私聊补充细节时，可以看到助理读了哪些消息、建议交给哪条会话，以及执行结果。你可以确认、改选会话或忽略建议。后续回复和你的核对记录都会参与判断。

![两条设计讨论合并为一条建议，等待确认后交给相关会话](https://raw.githubusercontent.com/13days/my-agents/main/docs/assistant-review-preview.png)

消息同步和模型分析可分别关闭，模型分析可设置每日预算。[助理的读取范围、审批和预算](https://github.com/13days/my-agents/blob/main/docs/heartflow.md)

## 完整演示与文档

[![播放 2 分 40 秒手绘版产品演示，查看跨端接手、多机执行、模型代理和助理审批](https://raw.githubusercontent.com/13days/my-agents/main/docs/product-tour-zh.png)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

**2 分 40 秒 · 中文旁白 · 中英字幕**　[下载 MP4](https://raw.githubusercontent.com/13days/my-agents/c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · [下载字幕](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-intro.srt)

主分支的「检查更新」会分别显示 GitHub 和 npm 的版本。任务运行时可先安排更新，面板空闲后再安装。已连接的聊天软件每 24 小时最多收到一条更新提醒。[使用手册](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [发布记录](https://github.com/13days/my-agents/releases) · [反馈问题](https://github.com/13days/my-agents/issues) · [MIT 许可证](https://github.com/13days/my-agents/blob/main/LICENSE)
