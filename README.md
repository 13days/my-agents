# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="三个相连的节点"> my-agents

**把 Mac 和 Linux 服务器上的 Codex、Claude Code、DeepSeek Harness 接成一个自托管工作台，让人和外部 Agent 都能在同一条会话里推进任务。**

人可以从终端、网页、飞书或企微开始。外部 Agent（例如具备命令执行能力的飞书 AI 员工）通过 **my-agents skill** 接入同一项目。代码在选定的机器上执行，模型使用面板配置的账号或代理。

[搭建面板](#快速开始) · [给我的 Agent 安装 skill](#从另一个-agent-调度) · [观看演示](#完整演示与文档) · [English](https://github.com/13days/my-agents/blob/main/README.en.md)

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

**已有面板？在运行外部 Agent 的电脑上安装客户端和 skill。** 下面的示例通过 skills.sh CLI（Node.js 22.20+）把最新版 skill 装进当前项目的 Codex 和 Claude Code。具备命令执行能力的飞书 AI 员工、OpenClaw 等 Agent 也可使用同一客户端。[最新版 SKILL.md 原文](https://raw.githubusercontent.com/13days/my-agents/main/skills/my-agents/SKILL.md) · [ClawHub 发布页](https://clawhub.ai/13days/skills/my-agents) · [其他 Agent 的安装方式](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)

```sh
npm install --global --ignore-scripts @13days/my-agents
npx skills add 13days/my-agents --skill my-agents -a codex claude-code
```

在面板的 **电脑与 AI 账号 → 连接外部 Agent** 点「新增连接」，选好接入电脑。要让 Agent 在指定项目执行任务，选「单项目协作」。点「生成配对命令」，复制并在调用方终端执行。重新加载 skill 后，就可以在自己的 Agent 里说上面那句话。[配对、授权和命令示例](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)

集群配对后，Skill 会记住其他面板入口。首选地址离线时会自动切换，恢复后下次调用优先回到原地址。运行 `my-agents remote whoami` 可查看本次实际使用的面板。

## 日常使用

### 用聊天软件接手终端会话

[![终端生成三条更新，飞书找到原会话并追问第二条，网页显示同一轮回答](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-handoff.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

*点击播放 30 秒有声演示，含中英字幕。演示使用手绘纸张主题和示例项目。*

**飞书 / Lark。** 在「聊天软件 → 飞书」扫码创建机器人，或填入已有应用凭据并配对。私聊发 `/sessions design-kit`，把示例名换成自己的项目，点结果右侧的「切换」即可追问。要把结果发给同事，可以从自己的完成卡生成只读分享卡。[飞书命令](https://github.com/13days/my-agents/blob/main/docs/feishu-interaction.md) · [只读分享卡动图](https://raw.githubusercontent.com/13days/my-agents/main/docs/feishu-share.gif)

**企业微信。** 创建智能机器人，选「API 模式 → 长连接」，在「聊天软件 → 企业微信」填入 Bot ID 和 Secret。由要担任 Owner 的成员先私聊发 `/whoami`。在接入页允许已配对的 Owner 私聊接手面板和终端会话，再发 `/sessions design-kit`，用 `/use 1` 选第一条。要另起任务可发 `/new`，默认机器、文件夹、引擎和模型都在接入页设置。[企业微信权限与命令](https://github.com/13days/my-agents/blob/main/docs/im-channels.md) · [查看配置界面](https://raw.githubusercontent.com/13days/my-agents/main/docs/wecom-defaults.png)

**回到终端。** 在原机器上，使用原会话的 CLI 和账号，运行 `codex resume <会话ID>` 或 `claude --resume <会话ID>`，就能继续处理同一个项目。[终端接续条件](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

### 在网页找回进度

同事从飞书设计群提了一个需求。过几天只记得是移动端的问题，你仍然可以找到原话。

1. **按标签找。** 从飞书新建会话并成功发送首条消息后，会话会带上「飞书 · 群名简称」或「飞书 · 私聊」。在会话的「··· → 编辑标签」里再加一个「产品需求」。
2. **在对话里搜。** 按 **⌘K / Ctrl+K**，在「标签」页同时选中两个标签，就能看到两者都匹配的会话。切到「问答」输入“移动端”可搜原话，切到「任务」可查关联的执行记录。「管理标签」支持新建、改名和删除。
3. **并排跟进。** 从列表把另一条会话拖到对话区边缘，或点「分屏」，最多同时看四条会话。右上角的「产物」保存当前主对话最终答复中的链接，下次回来还能找到。
4. **看工作花了多少。** 打开「更多 → 工作报告」，选项目和时间，按费用或 Token 排序，点一条对话就能接着做。使用订阅或自定义代理时，也可以给模型设置参考单价。

![手绘主题下，同时选择“产品需求”和“飞书 · 设计组”，找到两条符合条件的对话](https://raw.githubusercontent.com/13days/my-agents/main/docs/tag-search-zh.png)

### 用手机浏览器续聊

让运行面板的 Mac 或 Linux 服务器保持在线。手机在同一局域网时可以直接连接，出门后先接入能访问面板的 VPN。在已登录的面板打开 **电脑与 AI 账号 → 复制登录链接**，把链接发给自己，用手机浏览器打开。选择原对话就能查看工具进度或继续发消息。链接在 10 分钟内可用一次，登录后可以收藏面板地址，下次用同一浏览器打开。另一台电脑也可以这样接入。[跨设备访问说明](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

### 让不同机器和模型各做一件事

例如，让 Mac 上的 Claude Code 改界面，同时让 Linux 服务器上的 Codex 跑测试。每条会话都记得自己的执行机器、引擎和项目目录。

- **查看每台电脑的工作。** 在「更多」选择电脑，看 Claude Code 或 Codex 用了多少 Token，按项目找回最近对话，或在承接流量的电脑上排查某次代理请求。[使用指南](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)
- **查看各台电脑的工具。** 在「工具箱」选电脑和引擎，搜索技能、命令或扩展，点开就能阅读目标机器上的内容。外部 Agent 也可通过 `my-agents remote toolbox` 查询。[远程 CLI 手册](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)
- **加一台 Linux 服务器。** 在「电脑与 AI 账号 → 连接电脑」选择 SSH 主机并浏览项目文件夹。免密 SSH 可以直接接入，远端无需预装 my-agents。密码或多因素登录可先自行登录，再运行面板生成的命令。[机器、项目目录与独立工作区](https://github.com/13days/my-agents/blob/main/docs/execution-workspaces.md)
- **为不同会话选不同模型。** 在「电脑与 AI 账号 → AI 账号 → Claude Code」连接兼容 Anthropic Messages 的自定义网关。在代理账号的「选择模型」里选「不固定，使用客户端请求模型」，然后在「对话 → 新对话」选 Claude Code 和网关支持的模型。装有 `dsh` 的机器也可以在 DeepSeek Harness 里复用这个网关。[模型与账号设置](https://github.com/13days/my-agents/blob/main/docs/user-guide.md#claude-代理账号的模型列表) · [DeepSeek Harness](https://github.com/13days/my-agents/blob/main/docs/deepseek-harness.md)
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
