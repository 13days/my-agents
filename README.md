# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="三个相连的节点"> my-agents

**在终端开工，在飞书追问，在手机上看结果。** my-agents 是一个自托管工作台，把你 Mac 和 Linux 服务器上的 Claude Code、Codex 和 DeepSeek Harness 接到同一个面板。

[English](https://github.com/13days/my-agents/blob/main/README.en.md) · [快速开始](#快速开始) · [使用指南](#使用指南)

## 什么时候用得上

- **离开电脑，任务还在跑。** 用手机浏览器、飞书或企业微信打开同一条会话，查看测试结果，接着问「第二项为什么失败了？」任务继续在原机器上执行。
- **需求散在飞书的几条消息里。** 对接入的 AI 同事说「按上面讨论的改」。它能读取获准访问的话题，把截图和补充要求交给你电脑上的 Claude Code 或 Codex，在原话题回复。之后还可以继续追问。
- **代码、算力和模型分在不同地方。** 从一个终端调度多台机器，也能从多个入口连接同一台。让 Mac 改界面、Linux 跑测试，或让 Claude Code 用 Codex 订阅里的 GPT 模型。
- **只记得一句原话，忘了在哪台机器聊过。** 在网页按 ⌘K / Ctrl+K 跨机器搜问答、标签或任务，点结果回到原会话，找回测试记录和交付链接。

[![手绘架构动图：飞书、企业微信、网页、终端和外部 Agent 怎样连接到执行机器、引擎与模型。点击播放产品演示](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview-zh.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

*点击动图观看 2 分 40 秒产品演示，中文旁白，中英字幕。*

## 快速开始

<a name="搭建自己的面板"></a>在装有 Git 和 curl 的 Mac 或 Linux 上运行，安装脚本会按需安装 Node.js 并启动面板。

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

在执行机器上登录 Codex 或 Claude Code，打开 [本机面板](http://localhost:4321)，点「对话 → 新对话」，选引擎和项目，问一句「最近三次提交改了什么？」已有 Node.js 18+ 也可以直接运行 `npx --yes @13days/my-agents@latest` 体验 npm 版。

## 使用指南

- <a name="日常使用"></a><a name="各端怎么用"></a><a name="网页"></a><a name="飞书"></a><a name="企业微信"></a><a name="终端"></a><a name="用手机浏览器续聊"></a><a name="用聊天软件接手终端会话"></a><a name="完整演示与文档"></a>[跨端接手一条会话](https://github.com/13days/my-agents/blob/main/docs/session-handoff.md) · 网页、手机、飞书、企微和终端的分端截图与 30 秒演示。
- <a name="ai-同事"></a><a name="外部-agent"></a><a name="从另一个-agent-调度"></a>[让飞书 AI 同事调度本地 Agent](https://github.com/13days/my-agents/blob/main/docs/ai-colleague.md) · 从项目授权到连续两轮对话，附 skill 安装命令。
- <a name="在网页找回进度"></a><a name="查看盯盘任务和执行轨迹"></a><a name="让不同机器和模型各做一件事"></a><a name="让助理留意飞书里的后续"></a>[管理多台机器上的工作](https://github.com/13days/my-agents/blob/main/docs/workbench.md) · 搜索、监控、模型代理、集群接管与飞书助理。

[使用手册](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [npm](https://www.npmjs.com/package/@13days/my-agents) · [发布记录](https://github.com/13days/my-agents/releases) · [反馈问题](https://github.com/13days/my-agents/issues) · [MIT](https://github.com/13days/my-agents/blob/main/LICENSE)
