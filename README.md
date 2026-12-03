# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="三个相连的节点"> my-agents

**在终端让 Codex 检查代码，出门后在飞书追问，回到网页继续看它改了什么。三个入口接的是同一条会话。**

my-agents 是自托管的 AI 编程工作台。你可以用网页、飞书 / Lark 或企业微信操作自己 Mac 和 Linux 服务器上的 Codex、Claude Code 和 DeepSeek Harness。项目文件和命令执行留在所选机器上，模型通过你配置的账号或网关调用。

[快速开始](#快速开始) · [接入聊天软件](#用聊天软件接手终端会话) · [完整演示](#完整演示与文档) · [English](https://github.com/13days/my-agents/blob/main/README.en.md)

[![终端生成三条更新，飞书找到原会话并追问第二条，网页显示同一轮回答](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-handoff.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

*点击播放 30 秒有声演示，含中英字幕。演示使用手绘纸张主题和示例项目。*

## 快速开始

**体验 GitHub 主分支的新功能**，在装有 Git 和 curl 的 Mac 或 Linux 电脑上运行。首次安装会下载源码、按需安装 Node.js 并启动面板。

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

**用 npm 运行**需要 Node.js 18+。如果 npm 找不到 `@13days/my-agents`，可用上面的 GitHub 安装命令。已全局安装旧包的用户请按迁移说明切换。[旧包迁移](https://github.com/13days/my-agents/blob/main/docs/migration.md#switch-the-npm-package)

```sh
npx --yes @13days/my-agents@latest
```

在执行机器上登录 Codex 或 Claude Code，或在面板配置已有的模型网关。打开 **[localhost:4321](http://localhost:4321)**，点「对话 → 新对话」，选引擎和一个 Git 项目，发一句「把最近几次提交整理成三条更新」。看到三条更新后，就可以用手机接着问第二条。[引擎安装与开机常驻](https://github.com/13days/my-agents/blob/main/docs/agent-install.md)

## 从另一个 Agent 调度

在「电脑与 AI 账号 → 连接外部 Agent」给调用方配对。用 `my-agents skill install both` 将 skill 安装到 Codex 和 Claude Code，再用 `my-agents remote catalog` 查看远端面板当前授权的操作。你可以让另一个 Agent 按项目或飞书标签找到原对话，交给原机器继续执行，稍后凭任务 ID 取回答复和产物。[客户端安装、授权与命令](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)

## 用聊天软件接手终端会话

**飞书 / Lark。** 在「聊天软件 → 飞书」扫码创建机器人，或填入已有应用凭据并配对。私聊发 `/sessions design-kit`，把示例名换成自己的项目，点结果右侧的「切换」即可追问。要把结果发给同事，可以从自己的完成卡生成只读分享卡。[飞书命令](https://github.com/13days/my-agents/blob/main/docs/feishu-interaction.md) · [只读分享卡动图](https://raw.githubusercontent.com/13days/my-agents/main/docs/feishu-share.gif)

**企业微信。** 创建智能机器人，选「API 模式 → 长连接」，在「聊天软件 → 企业微信」填入 Bot ID 和 Secret。由要担任 Owner 的成员先私聊发 `/whoami`。在接入页允许已配对的 Owner 私聊接手面板和终端会话，再发 `/sessions design-kit`，用 `/use 1` 选第一条。要另起任务可发 `/new`，默认机器、文件夹、引擎和模型都在接入页设置。[企业微信权限与命令](https://github.com/13days/my-agents/blob/main/docs/im-channels.md) · [查看配置界面](https://raw.githubusercontent.com/13days/my-agents/main/docs/wecom-defaults.png)

**回到终端。** 在原机器上，使用原会话的 CLI 和账号，运行 `codex resume <会话ID>` 或 `claude --resume <会话ID>`，就能继续处理同一个项目。[终端接续条件](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

## 在网页找回进度

同事从飞书设计群提了一个需求。过几天只记得是移动端的问题，你仍然可以找到原话。

1. **按标签找。** 从飞书新建会话并成功发送首条消息后，会话会带上「飞书 · 群名简称」或「飞书 · 私聊」。在会话的「··· → 编辑标签」里再加一个「产品需求」。
2. **在对话里搜。** 按 **⌘K / Ctrl+K**，在「标签」页同时选中两个标签，就能看到两者都匹配的会话。切到「问答」输入“移动端”可搜原话，切到「任务」可查关联的执行记录。「管理标签」支持新建、改名和删除。
3. **并排跟进。** 从列表把另一条会话拖到对话区边缘，或点「分屏」，最多同时看四条会话。右上角的「产物」保存当前主对话最终答复中的链接，下次回来还能找到。

![手绘主题下，同时选择“产品需求”和“飞书 · 设计组”，找到两条符合条件的对话](https://raw.githubusercontent.com/13days/my-agents/main/docs/tag-search-zh.png)

需要换台电脑时，在「电脑与 AI 账号」复制登录链接，在能访问面板的局域网或 VPN 中打开。链接在 10 分钟内可兑换一次，登录后可以直接访问面板地址。[跨设备访问与会话接续](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

## 让不同机器和模型各做一件事

例如，让 Mac 上的 Claude Code 改界面，同时让 Linux 服务器上的 Codex 跑测试。每条会话都记得自己的执行机器、引擎和项目目录。

![网页、飞书和企微如何连接到面板集群、执行机器、CLI 引擎和模型代理](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview-zh.gif)

- **加一台 Linux 服务器。** 在「电脑与 AI 账号 → 连接电脑」选择 SSH 主机并浏览项目文件夹。免密 SSH 可以直接接入，远端无需预装 my-agents。密码或多因素登录可先自行登录，再运行面板生成的命令。[机器、项目目录与独立工作区](https://github.com/13days/my-agents/blob/main/docs/execution-workspaces.md)
- **给 Claude Code 用 GPT。** 在「AI 账号」登录带 Codex 权限的 ChatGPT 订阅，选「使用 Codex 订阅代理 → 填入 Claude Code 账号」。工具和命令由 Claude Code 执行，模型请求走订阅代理。已有兼容 Anthropic Messages 的网关也可以接入，安装了 `dsh` 的 DeepSeek Harness 能复用它。[Codex 订阅代理](https://github.com/13days/my-agents/blob/main/docs/codex-subscription-proxy.md) · [DeepSeek Harness](https://github.com/13days/my-agents/blob/main/docs/deepseek-harness.md)
- **让机器人持续在线。** Mac 支持防闲置睡眠和登录自启。部署三台完整面板时，两台在线即可选出新的消息接收节点。已经启动的 CLI 任务继续依赖原执行机器。[集群部署与接管](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)

## 让助理留意飞书里的后续

在「助理」单独授权个人飞书账号，选择要关注的私聊和群聊。同事在群里提需求、又在私聊补充细节时，可以看到助理读了哪些消息、建议交给哪条会话，以及执行结果。你可以确认、改选会话或忽略建议。后续回复和你的核对记录都会参与判断。

![两条设计讨论合并为一条建议，等待确认后交给相关会话](https://raw.githubusercontent.com/13days/my-agents/main/docs/assistant-review-preview.png)

消息同步和模型分析可分别关闭，模型分析可设置每日预算。[助理的读取范围、审批和预算](https://github.com/13days/my-agents/blob/main/docs/heartflow.md)

## 完整演示与文档

[![播放 2 分 40 秒手绘版产品演示，查看跨端接手、多机执行、模型代理和助理审批](https://raw.githubusercontent.com/13days/my-agents/main/docs/product-tour-zh.png)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

**2 分 40 秒 · 中文旁白 · 中英字幕**　[下载 MP4](https://raw.githubusercontent.com/13days/my-agents/c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · [下载字幕](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-intro.srt)

主分支的「检查更新」会分别显示 GitHub 和 npm 的版本。任务运行时可先安排更新，面板空闲后再安装。已连接的聊天软件每 24 小时最多收到一条更新提醒。[使用手册](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [发布记录](https://github.com/13days/my-agents/releases) · [反馈问题](https://github.com/13days/my-agents/issues) · [MIT 许可证](https://github.com/13days/my-agents/blob/main/LICENSE)
