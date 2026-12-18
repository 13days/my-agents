# 让飞书 AI 同事调度你的 Claude Code 或 Codex

[返回首页](../README.md) · [English](ai-colleague.en.md)

QA 在飞书话题里贴了截图，说「375 px 宽时底栏挡住了结算按钮」。设计师补充「只改移动端，桌面保持原样」。飞书 AI 同事通过它自己的飞书权限读到这两条消息，再用 **my-agents skill** 找到你授权的项目，把复现条件和修改范围一起交给你电脑上的 Agent。

## 从群里交办，再问一句

> **你**　@AI 同事 按上面说的改，交给我 Mac 上的 Claude Code，320 px 也测一下。
>
> **AI 同事**　我找到了 `design-kit` 里原来的结算会话。320 px 和 375 px 两项回归都通过了。
>
> **你**　刚才跑的是哪个测试文件？
>
> **AI 同事**　是 `checkout.test.cjs`，里面有这两种宽度的用例。

第二问沿用第一问的会话，因此可以查到刚运行的测试。执行期间也能追加要求。找不到相关会话时，AI 同事可以在获准的项目里新建一条。下面是示例项目的远程 CLI 实录。

![示例项目的两轮远程 CLI 请求，先完成回归测试，再在同一会话查出测试文件名](entry-points/agent-zh.webp)

## 给 AI 同事一个项目的权限

1. 在**运行外部 Agent 的机器**上准备 Node.js 18+，安装客户端和 skill。下面将 skill 装到当前用户的 Codex 和 Claude Code。其他能运行命令的 Agent（如 OpenClaw）可将第二条命令改为 `my-agents skill install --dir <技能目录>`。

   ```sh
   npm install --global --ignore-scripts @13days/my-agents
   my-agents skill install both
   ```

2. 用调用方可访问的面板地址替换示例地址，发起配对。

   ```sh
   my-agents remote login https://panel.example.com --name review-agent
   ```

3. 在已登录的面板打开授权链接，核对短码。选「单项目协作」并指定项目，就能派活和续聊。只想查询历史时可选「只读」。批准后重新加载 skill，运行 `my-agents remote whoami` 检查实际权限。

![面板的授权记录显示飞书 AI 同事仅获准协作 design-kit 项目，可从此处撤销授权](entry-points/grant-zh.webp)

已配对但遇到 `502` 或 `ECONNREFUSED` 时，先在 AI 同事所在的原环境运行 `my-agents remote whoami`，按[入口故障说明](remote-cli.md#配对地址离线时)排查。面板之间能互通，不代表沙箱能访问内网地址。不要仅凭这些错误重新授权或重发任务。

AI 同事也可以主动发起配对，把授权链接发给你。配对成功后，它用 `my-agents remote catalog` 查看可用操作，并记住同一集群的备用面板地址。[远程 CLI 与无人值守配对](remote-cli.md#第一次连接) · [Skill 原文](../skills/my-agents/SKILL.md) · [ClawHub](https://clawhub.ai/13days/skills/my-agents)
