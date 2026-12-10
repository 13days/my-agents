# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="三个相连的节点"> my-agents

**把 Mac 和 Linux 服务器上的 Codex、Claude Code、DeepSeek Harness 接成一个自托管工作台，让人和外部 Agent 都能在同一条会话里推进任务。**

在飞书里把需求交给 AI 同事，它能读懂话题里的复现步骤和补充要求，通过 my-agents 派给你电脑上的 Claude Code 或 Codex。你可以留在飞书里继续追问，也可以从手机网页接手同一条会话。一个面板可以调度多台机器，每条会话独立选择引擎、账号或模型代理。

[快速开始](#快速开始) · [网页](#网页) · [飞书](#飞书) · [AI 同事](#ai-同事) · [企业微信](#企业微信) · [终端](#终端) · [观看演示](#完整演示与文档) · [English](https://github.com/13days/my-agents/blob/main/README.en.md)

![从飞书、企微、网页、终端或外部 Agent（如飞书 AI 员工）的 skill 发起，经过 my-agents 到达执行机器、引擎和模型代理](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview-zh.gif)

## 各端怎么用

下面用 `design-kit` 的小屏结算问题演示一次跨端协作。网页和终端取自示例会话，飞书与企微展示消息预览，AI 同事一节展示远程 CLI 在示例项目中的实际输出。

### 网页

在电脑或手机浏览器打开面板，点放大镜搜项目、标签或记得的一句原话，进入任一有权访问的对话。电脑上也可以按 **⌘K / Ctrl+K**。终端刚跑完哪些测试、飞书里又补了什么要求，都能在原会话查看。直接在输入框追问、补充运行中的任务，或处理待确认的工具调用，执行仍留在原机器。

桌面可以拖出最多四个分屏，并排看实现和测试。手机在同一局域网或连上可访问面板的 VPN 后，用面板生成的一次性登录链接接手。下图是同一个示例会话在两种屏幕上的样子。[手机登录步骤](#用手机浏览器续聊) · [搜索、标签与产物](#在网页找回进度)

<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-mobile-zh.webp">
  <img src="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-zh.webp" alt="手绘主题下，电脑和手机都打开 design-kit 的结算回归会话，可查看测试结果并继续输入">
</picture>

### 飞书

群里有人发了截图，又补了一句「375 px 宽度才会挡住结算按钮」。在同一话题 **@机器人** 说「按上面的反馈修复，再测一下 320 px」。机器人会把它有权读取的话题消息、发送人和可用图片一起交给执行引擎，并在话题里回复。打开网页「对话」就能沿着同一份记录继续。

在「聊天软件 → 飞书」接入机器人。私聊可直接开始，已授权的话题可用 `/sessions design-kit` 找回终端或网页中已有的会话，点「切换」继续。任务完成卡也可以生成只读分享卡发给同事。[飞书命令与群权限](https://github.com/13days/my-agents/blob/main/docs/feishu-interaction.md) · [跨端接手动图](#用聊天软件接手终端会话)

![飞书话题消息与任务卡预览，QA 报告窄屏问题，用户引用上文交办，机器人返回两种宽度的测试结果](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/feishu-zh.webp)

<a name="外部-agent"></a>

### AI 同事

QA 在飞书话题里发了截图，说「375 px 宽时底栏挡住了结算按钮」。设计师接着说「只改移动端，桌面保持原样」。接入飞书 AI 员工后，你可以像和同事对话一样直接说「按上面说的做」。它通过自己的飞书授权读取讨论，知道要修哪个问题，也知道要保留哪部分行为。

> **你**　@AI 同事 按上面说的改，交给我 Mac 上的 Claude Code，320 px 也测一下。
>
> **AI 同事**　我找到了 `design-kit` 里原来的结算会话。320 px 和 375 px 两项回归都通过了。
>
> **你**　刚才跑的是哪个测试文件？
>
> **AI 同事**　是 `checkout.test.cjs`，里面有这两种宽度的用例。

AI 同事用 **my-agents skill** 找到已授权的项目，把话题里的要求交给你本机或已连接服务器上的 Claude Code、Codex 等 Agent 执行。已有相关会话就接着做，也可以按需新建。之后你在飞书里补充条件，它能追加到运行中的任务。任务结束后再追问，它可以沿用原会话开启下一轮，把答复带回当前话题。[安装 skill 并授权](#从另一个-agent-调度)

![示例项目的远程 CLI 实录，两轮请求使用同一条结算会话，先运行回归测试，再追问测试文件](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/agent-zh.webp)

### 企业微信

私聊智能机器人可以发文字、语音，也可以引用同事的消息再追问。在「聊天软件 → 企业微信」接入 API 模式长连接后，由要担任 Owner 的成员先私聊发送 `/whoami`。在面板允许该 Owner 私聊接手历史会话，就能用下面两条消息从手机找回已有的工作。另起任务用 `/new`，网页会保留执行记录。[企微接入与命令](https://github.com/13days/my-agents/blob/main/docs/im-channels.md) · [默认执行机器与项目](https://raw.githubusercontent.com/13days/my-agents/main/docs/wecom-defaults.png)

![企业微信私聊消息预览，发送 /sessions design-kit 查到结算回归，发送 /use 1 切回 Studio Mac 上的原会话](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/wecom.webp)

### 终端

在项目目录运行 `codex` 或 `claude` 开始工作，稍后可以从飞书或网页接手。要回到命令行，在原执行机器上用原账号运行 `codex resume` 从列表中选择，或用 `codex resume <会话ID>`、`claude --resume <会话ID>` 直接打开。若想从一台终端调度其他电脑，可以使用同一套远程 CLI 查会话、派任务。[终端接续说明](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [多机调度命令](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)

![Codex CLI 的恢复会话选择器，选中 Mobile checkout regression 后按回车即可续聊](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/terminal.webp)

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

在运行外部 Agent 的电脑上安装客户端。第二条命令会把随包提供的 skill 装入当前用户的 Codex 和 Claude Code 技能目录。把示例地址换成这台电脑能访问的面板地址。

```sh
npm install --global --ignore-scripts @13days/my-agents
my-agents skill install both
my-agents remote login https://panel.example.com --name review-agent
```

打开命令给出的授权链接，核对短码。只想让 Agent 读历史可选「只读」，要执行上面的结算回归任务就选「单项目协作」并指定已配置的项目。批准后命令会自动完成。重新加载 skill，让 Agent 用 `my-agents remote whoami` 核对权限，再把飞书话题里的验收要求交给它。

![面板授权列表显示飞书 AI 同事已接入，权限限定为 design-kit 单项目协作](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/grant-zh.webp)

飞书 AI 员工、OpenClaw 等能运行命令的 Agent 也可以主动发来授权链接。用 `my-agents remote catalog` 查看这份授权能做哪些操作。管理权限还可配置模型代理、聊天渠道和工作流。配对后，客户端会记住集群的备用入口，首选入口恢复后优先使用。[外部 Agent 的授权步骤](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#第一次连接) · [SKILL.md](https://raw.githubusercontent.com/13days/my-agents/main/skills/my-agents/SKILL.md) · [ClawHub](https://clawhub.ai/13days/skills/my-agents)

## 日常使用

### 用聊天软件接手终端会话

[![终端生成三条更新，飞书找到原会话并追问第二条，网页显示同一轮回答](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-handoff.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

*点击播放 30 秒有声演示，含中英字幕。演示使用手绘纸张主题和示例项目。*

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
