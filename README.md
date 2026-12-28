# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="三个相连的节点"> my-agents

[![自动化测试](https://github.com/13days/my-agents/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/13days/my-agents/actions/workflows/test.yml)

**在飞书里把需求交给电脑上的 Claude Code，出门用手机接着问。**

my-agents 是一个自托管的 AI 编程工作台。Claude Code、Codex 和 DeepSeek Harness 在你的 Mac 或 Linux 服务器上运行。你可以从终端、网页、飞书或企业微信回到同一条会话。

[快速开始](#快速开始) · [macOS 原生客户端](macos/README.md) · [30 秒看跨端续聊](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4) · [接入 AI 同事](https://github.com/13days/my-agents/blob/main/docs/ai-colleague.md) · [English](https://github.com/13days/my-agents/blob/main/README.en.md)

<a name="什么时候用得上"></a><a name="ai-同事"></a><a name="从另一个-agent-调度"></a>

## 从一张截图到两项测试通过

飞书群里，测试同事贴了张截图。屏幕宽 375 px 时，底栏挡住了结算按钮。设计师补了一句「只改手机端」。

> **你**　@AI 同事 按上面说的改，交给我 Mac 上的 Claude Code，顺便测一下 320 px。<br>
> **AI 同事**　改好了，320 px 和 375 px 两项回归都通过了。<br>
> **你**　刚才跑的是哪个测试文件？<br>
> **AI 同事**　`checkout.test.cjs`，两个宽度的用例都在里面。

你不用把群消息逐条复制到终端。AI 同事用自己的飞书权限读取讨论和截图，通过 [my-agents Skill](https://github.com/13days/my-agents/blob/main/skills/my-agents/SKILL.md) 找到你授权项目里的原会话。Claude Code 在 Mac 上改代码、跑测试。换到手机上追问时，刚才的执行记录还在。

[![手绘动图展示飞书、企微、网页、终端和外部 Agent 如何连接执行机器、引擎与模型。点击播放完整演示](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview-zh.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

[观看完整演示 · 2 分 40 秒](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · 中文旁白，中英字幕

## 快速开始

<a name="搭建自己的面板"></a>

单机就能试。在 Mac 或 Linux 上准备好 Node.js 18+，[安装并登录 Claude Code 或 Codex](https://github.com/13days/my-agents/blob/main/docs/user-guide.md#2-安装与首次启动)，然后启动面板。

```sh
MY_AGENTS_NO_PROXY_SETUP=1 \
  npx --yes @13days/my-agents@latest
```

打开 [本机面板](http://localhost:4321)，点「对话 → 新对话」，选一个 Git 项目和已登录的引擎。试着问「最近三次提交分别改了什么？」

<details>
<summary>这条命令会安装什么？还没装 Node.js 怎么办？</summary>

上面的命令在前台启动面板，默认只允许本机访问。环境变量让它跳过 shell 代理配置。安装时会检查飞书和企微的命令行工具，缺少时装到当前用户的 `~/.local`。连接聊天账号需要另行授权。

已有 Git 和 curl 时，也可以先[查看安装脚本](https://github.com/13days/my-agents/blob/main/install.sh)，再用它按需安装 Node.js 并从源码启动面板。

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

</details>

<a name="日常使用"></a><a name="各端怎么用"></a><a name="网页"></a><a name="用手机浏览器续聊"></a>

## 离开电脑，任务继续跑

保持电脑在线，面板继续运行。在「远程接入 → 浏览器打开」按提示开启局域网访问，复制一次性登录链接。手机连接同一局域网或能访问面板的 VPN，在 10 分钟内打开链接。

在手机上打开刚才的会话，接着问「第二条影响哪些用户？」回到电脑上，这一问一答也在原会话里。

<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-mobile-zh.webp">
  <img src="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-zh.webp" alt="手帐主题下，电脑和手机都显示结算按钮在 320 px 和 375 px 下的回归测试结果，可以继续提问">
</picture>

<a name="在网页找回进度"></a>

忘了在哪台机器上聊过「结算按钮」？在网页按 **⌘K / Ctrl+K** 搜这句原话，点结果回到原会话。把另一条会话拖到旁边，就能一边看代码改动，一边看测试输出。[搜索、标签与分屏](https://github.com/13days/my-agents/blob/main/docs/workbench.md#找回一段问答)

## 使用指南

- <a name="飞书"></a><a name="企业微信"></a><a name="终端"></a><a name="用聊天软件接手终端会话"></a><a name="完整演示与文档"></a>**[直接用飞书或企微机器人](https://github.com/13days/my-agents/blob/main/docs/session-handoff.md)**　在已授权的聊天里用 `/sessions 项目名` 找到终端会话，切换后继续问。
- <a name="外部-agent"></a>**[让已有的 AI 同事派活](https://github.com/13days/my-agents/blob/main/docs/ai-colleague.md)**　为外部 Agent 安装 Skill，授权单个项目，或只允许查询历史。
- <a name="让不同机器和模型各做一件事"></a>**[组合机器、引擎和模型](https://github.com/13days/my-agents/blob/main/docs/workbench.md#选执行机器和模型)**　从一个终端让 Mac 改界面、Linux 跑测试。也能让 Claude Code 通过 Codex 订阅代理使用 GPT。
- <a name="查看盯盘任务和执行轨迹"></a><a name="让助理留意飞书里的后续"></a>**[跟进后续工作](https://github.com/13days/my-agents/blob/main/docs/workbench.md#查看盯盘任务和执行轨迹)**　查看 PR 监控和执行轨迹。单独授权后，飞书助理还能整理群聊和私聊里的新要求，等你确认。

[使用手册](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [远程 CLI 与 ACP](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md) · [引擎兼容性](https://github.com/13days/my-agents/blob/main/docs/engine-compatibility.md) · [集群部署](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)

[npm](https://www.npmjs.com/package/@13days/my-agents) · [发布记录](https://github.com/13days/my-agents/releases) · [安全政策](https://github.com/13days/my-agents/blob/main/SECURITY.md) · [参与贡献](https://github.com/13days/my-agents/blob/main/CONTRIBUTING.md) · [反馈问题](https://github.com/13days/my-agents/issues) · [MIT](https://github.com/13days/my-agents/blob/main/LICENSE)
