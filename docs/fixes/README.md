# 修复记录索引

[修复手册](../self-heal-runbook.md) · [新记录模板](TEMPLATE.md) · [当前架构与可靠性边界](../architecture-current.md)

从仓库根目录检索 `rg -n '故障ID|报错片段|模块名' docs/fixes/`。按**根因**选一个目录，首次使用时创建。文件名用首修日期和稳定的英文短名 `YYYY-MM-DD-<slug>.md`；复发沿用原路径。在下表补上可检索的症状和相对链接，不把结论堆进索引。确实没有合适类别时先补充分类。

| 目录 | 负责范围 | 症状 / 案例 |
| --- | --- | --- |
| `cluster/` | 节点发现、RPC、选举与复制 | [换网后仍连旧地址](cluster/2026-12-05-stale-address.md) · [慢线路快照积压](cluster/2026-12-05-snapshot-backlog.md) · [连接假在线、跨机回执丢失](cluster/2026-12-17-stalled-rpc.md) · [controlPing 迟回、直连反复重置](cluster/2026-12-18-control-timeout-streak.md) · [重连补传检查点反复重写整表](cluster/2026-12-18-checkpoint-mirror-amplification.md) |
| `execution/` | 执行权、会话、队列、审批、进程与恢复 | [大型会话副本超过安全拷贝上限](execution/2026-12-22-large-session-clone.md) · [重启后协作审批误报原会话不可用](execution/2026-12-20-collaboration-resume.md) · [企微和检查点最终答复不一致](execution/2026-12-19-turn-outcome.md) · [ACP 分叉、查找与取消](execution/2026-12-19-acp-contract.md) · [跨面板追问报会话占用 409](execution/2026-12-05-session-owner.md) · [旧版执行器空闲仍占用](execution/2026-12-18-legacy-executor-handoff.md) · [503 后核实原消息、SSE 读错任务](execution/2026-12-18-message-receipt.md) |
| `im/` | 飞书、企微、话题绑定、卡片和接收租约 | [飞书重连误处理旧话题](im/2026-12-22-feishu-gap-history.md) · [飞书转义分享链接漏拦截](im/2026-12-21-feishu-share-link.md) · [跨机新话题未启动却提示进度同步中断](execution/2026-12-18-im-draft-owner.md)、[面板已有回复，飞书停收或续租后进度同步中断](im/2026-12-18-feishu-task-card-recovery.md)、[首答后自主补充漏发](im/2026-12-18-feishu-follow-up.md) |
| `model/` | 模型代理、账号、路由、流式请求 | [Claude Code 自定义模型约 167K 自动压缩、300K 限制缩小默认 1M 窗口](model/2026-12-22-claude-proxy-context-window.md) · [Claude Code 把上下文超限显示为模型不存在或无权访问](model/2026-12-20-claude-context-overflow.md) · [Codex 反复先选返回 502 的出口](model/2026-12-20-codex-egress-selection.md) · [Codex 持续显示 HTTP 502 或 503，停止时才看到答复](model/2026-12-20-codex-stream-progress.md) |
| `ui/` | Web、主题、交互、进度展示 | [Codex 运行命令、详情定位、过程折叠与答复复制](ui/2026-12-24-codex-turn-display.md) · [任务列表区分运行中、运行完与已查看](ui/2026-12-23-session-task-indicator.md) · [外观中的主题下拉框](ui/2026-12-21-theme-dropdown.md) · [后台命令列表只显示「命令」](ui/2026-12-21-command-titles.md) · [删除项目后从历史重新出现](ui/2026-12-21-project-removal.md) · [自愈工作区编号出现在项目列表](ui/2026-12-21-repair-worktree-projects.md) · [项目分组与文件夹添加对话](ui/2026-12-21-library-projects.md) · [后台命令与子 Agent 的计数和底部布局](ui/2026-12-21-command-agent-groups.md) · [Codex 后台命令和子 Agent 缺少实时状态](ui/2026-12-21-codex-background-tasks.md) · [Claude Code 压缩长对话时一直显示正在思考](ui/2026-12-20-claude-compaction-progress.md) · [切回后空白回复带耗时、排队与插话重复显示运行进度](ui/2026-12-20-chat-observer-resume.md) · [键盘打开下拉菜单立即关闭](ui/2026-12-20-select-focus-scroll.md) · [展开侧栏后「…」缺少搜索](ui/2026-12-19-search-overflow.md) · [重复搜索入口、中文选词和多词漏搜](ui/2026-12-19-chat-finder.md) · [外观入口与窄屏图标](ui/2026-12-19-appearance-icon.md) · [接收节点窄屏触控不足 44px](ui/2026-12-19-receiver-touch.md) · [输入框只能添加 4 张图片](ui/2026-12-18-chat-image-limit.md) · [重开时旧回复闪现、子任务消失](ui/2026-12-18-chat-replay-followup.md) · [后台任务执行中被启动回执覆盖](ui/2026-12-18-subtask-progress.md) · [输出文字后工具进度消失、只剩工具计数](ui/2026-12-18-chat-progress.md) · [HTTP 503 被当作发送失败、追加重复投递](ui/2026-12-18-chat-delivery.md) |
| `data/` | 存储、历史、索引与迁移 | [Claude 活跃统计滞后](data/2026-12-20-claude-live-usage.md) · [Codex 续接历史线程内存耗尽](data/2026-12-18-codex-history-heap.md) |
| `access/` | 身份认证、授权与隔离 | [协作直发、撤权和投递前复核](access/2026-12-20-collaboration-guard.md) · [共享标题误用名字限制](access/2026-12-20-collaboration-label.md) · [共享账号交换重复接收](access/2026-12-20-account-delivery.md) · [配对入口 502、ECONNREFUSED 只报最后一项](access/2026-12-18-paired-discovery-errors.md) |
| `ops/` | 安装、配置、部署、升级与回滚 | [中继配置不可用阻断直连协作](ops/2026-12-21-collaboration-relay-profile.md) |
| `ui/` | 分享界面 | [移除主导航分享入口、共享分组待审提醒、邀请链接和身份核对码、待确认列表、共享分组和主栏阅读、同集群分享与执行机签发、断线与回执、原位审核、地址核对、窄屏与邀请去重](ui/2026-12-21-share-dialog.md) · [加入前就地更正名字](ui/2026-12-21-share-guest-name.md) · [协作初始化混入更新窗口测试](ui/2026-12-20-collaboration-init.md) |
| `self-heal/` | 故障识别、自愈代理、验证与审批 | [Node TAP 汇总误报 fix_failed](self-heal/2026-12-19-test-summary.md) · [旧修复经验难检索](self-heal/2026-12-18-fix-history.md) |

自愈代理修复的业务问题也按业务根因分类；只有自愈机制本身的问题才归 `self-heal/`。历史案例记录当时的方案，以当前代码和测试为准。
