# 换个设备，继续同一条会话

[返回首页](../README.md) · [English](session-handoff.en.md)

在终端让 Codex 整理最近三次提交。出门后，从飞书找到这条会话，问「第二条影响哪些用户？」回到网页，还能看到刚才的追问和回复。点击动图观看这次接手，约 30 秒，含中英字幕。

[![终端生成更新摘要，飞书追问第二条，网页显示同一次问答](session-handoff.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

## 网页和手机

在「对话」点放大镜，或按 **⌘K / Ctrl+K**，输入项目名、标签或记得的一句原话。点结果进入原会话，看工具进度或继续发消息。桌面还可以把另一条会话拖到对话区边缘，并排看实现和测试。[搜索与分屏](workbench.md#找回一段问答)

要用手机接手，让执行机器保持在线，手机连上能访问面板的局域网或 VPN。在已登录的面板点「远程接入 → 浏览器打开 → 复制登录链接」，用手机浏览器打开。链接在十分钟内可用一次。登录后可以收藏面板地址，下次在同一浏览器直接打开。

<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-mobile-zh.webp">
  <img src="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-zh.webp" alt="手绘主题的 design-kit 结算回归会话，桌面与手机上都能看到测试结果和追问输入框">
</picture>

## 飞书

在「远程接入 → 飞书」接入机器人。假设群里刚发了结算页面的截图，又补充「375 px 才会挡住按钮」。在那个话题 **@机器人** 说「按上面的反馈修复，320 px 也测一下」。机器人把有权读取的消息、发送人和可用图片交给引擎，在原话题回复。稍后打开网页「对话」就能看到同一份记录。

私聊可以直接交办。要接着终端里的工作，在已授权的聊天发送 `/sessions design-kit`，找到已有会话，点「切换」后再追问。[飞书命令与群权限](feishu-interaction.md) · [通过飞书 AI 同事派活](ai-colleague.md)

![示例飞书话题预览，QA 反馈小屏问题，同事引用上文交办，完成卡列出两种宽度的测试结果](entry-points/feishu-zh.webp)

## 企业微信

在「远程接入 → 企业微信」接入 API 模式长连接。由要担任 Owner 的成员先私聊机器人发送 `/whoami`，在面板允许该 Owner 私聊接手面板和终端会话。现在可以用文字、语音或引用消息追问。[接入步骤与聊天权限](im-channels.md)

1. 私聊发送 `/sessions design-kit`，找到原来的结算会话。
2. 如果它排在第一条，发送 `/use 1`，再问「375 px 的测试通过了吗？」另起任务用 `/new`。

![企微私聊预览，查找结算回归会话后通过序号切回原来的 Mac](entry-points/wecom.webp)

## 终端

在项目目录运行 `codex` 或 `claude` 开始工作。换回终端时，在**原执行机器上用原账号**运行 `codex resume` 从列表选择，也可以用 `codex resume <会话ID>` 或 `claude --resume <会话ID>` 直接打开。运行中的原生 Codex 窗口需要支持消息队列的 daemon 才能从网页或飞书接入。[原生会话的接续条件](user-guide.md#原-codex-终端网页和飞书之间接续)

![Codex CLI 的会话选择器中已选中 Mobile checkout regression，按回车即可续聊](entry-points/terminal.webp)

## 完整产品演示

[![手绘产品演示封面，点击观看跨端接手、多机执行、模型代理和助理审批](product-tour-zh.png)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

2 分 40 秒，中文旁白，中英字幕。[下载视频](https://raw.githubusercontent.com/13days/my-agents/c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · [下载字幕](my-agents-intro.srt)

## 在网页改换执行机器

手动切换受信在线节点的 Claude 会话时，完整权限面板会尝试校验原始记录并在目标机器创建新 ID 的副本。不会复制项目文件、进程或工具状态。源任务仍在运行时拒绝切换。离线、跨引擎、记录不完整或迁移不可用时，会说明只交接检查点或没有可用历史。检查点排除未确认输入，不重放旧命令。网页另按父链只读加载旧阶段；原生副本与原记录可能重叠。
