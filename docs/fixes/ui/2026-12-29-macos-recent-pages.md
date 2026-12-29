# Mac 切回会话长时间白屏，历史图片需要点按显示

- 2026-12-29 · Mac 1.6.5 本地回归。
- 检索词包括 release、chatPage、detailRef、hasDeferredImage 和历史加载。[阅读位置](2026-12-28-macos-scroll.md)支持回到旧消息，但切走后会释放历史。[历史分页](../data/2026-12-28-chat-history-performance.md)将较大的图片延迟到单条详情，Mac 原先只提供手动读取按钮。

## 现象与根因

本机并发编译负载较高时，两条历史请求分别等待约 4 秒和 13 秒才返回响应头。切走时清空会话内容，同一会话回来也需等待。返回体小也可能等待很久。不能据此将所有耗时归为图片解码或服务端某一模块。

## 处置与边界

[工作区](../../../macos/Sources/MyAgents/Workspace.swift)启动时最多预读两个本机运行会话的最近六条记录。打开时复用在途读取，命中近期缓存则先显示，再用版本核对。按会话、机器、引擎、任务和消息隔离。只保留六个近期页面，每页最多 24 条、响应体最多 2 MiB，五分钟后不再复用。临时快照、草稿和展开的工具详情不加入缓存。冷启动首次读取、过大页面和失效页面仍依赖面板。退出后不保留缓存。

[聊天记录](../../../macos/Sources/MyAgents/Transcript.swift)在附近消息进入渲染窗口时通过[图片读取器](../../../macos/Sources/MyAgents/ImageInput.swift)请求本机单条详情，核对会话、位置和内容键，在后台解码缩略图。同图共享读取，最多两条详情并发，图片内存缓存限制为 20 项和 24 MiB 的成本上限。点击可预览，失败可重试。仅显示时去掉有对应附件的行首图片标记，不改原文、引用定位、上传或模型输入。回退客户端可恢复手动加载。

## 回归与防复发

修前切回会话无可显示内容，挂载图片消息未触发详情读取。加入缓存后首次测试发现新消息将旧位置挤出尾页，已补充定位恢复。[回环](../../../macos/Tests/loopback.cjs)验证预读和打开共享请求、跨机器隔离、标题回执以及延迟图片去重。[窗口回归](../../../macos/Tests/WindowChecks.swift)检查实际图片、长回复偏移、命令展开和滚动。另用真实面板只读核对两条活跃会话，二次切换均可在等待网络前取得内容。该结果只衡量数据可用，不代表任意负载下的屏幕绘制时间。

```sh
./macos/test.sh --window
./macos/build.sh
node --test --test-concurrency=2 tests/{session-history,session-rename,session-pins,session-previews,session-directory,session-titles,session-merge,chat-stream,chat-window,chat-history-follow,history-worker,session-manager,chat-actions,conversation-state,remote-cli,panel-updates,component-update,project-docs}.test.js
```

验证结果为 24 组客户端检查、回环、原生窗口测试和 201 项 Node 回归通过。发布包解压后的可执行文件与构建产物一致，本机签名校验通过。未在真实任务中执行改名、发送消息或停止操作。

## 2026-12-29 · 高负载下首次读取仍然慢

**配置核验**　另查 ProcessType、Interactive、Background 和 [macOS 启动入口](../../../mac-runtime.js)。本机历史安装的 LaunchAgent 仍按 Background 注册，与 `dae9793` 之后的安装默认值不同。并发编译时健康检查也存在延迟，单靠进程类型不能解释所有等待时间。重新读取同一会话时，缓存命中无需阻塞等待最新响应。

**调整边界**　对当前用户的面板进程尝试解除后台调度，系统返回成功，但注册类型和观测到的进程优先级未变化。只将本机启动文件的 ProcessType 改为项目既有的 Interactive，验证属性列表有效、文件权限和其余键值未变。没有重注册正在执行任务的服务。下次重新注册或登录后，需核对 launchd 实际类型，并在相近负载下重测。若需恢复，改回旧值并在空闲时重新注册。未验证调度变更后的耗时。

**验证**　`node --test tests/{mac-runtime,service-cli}.test.js` 通过 9 项。此前面板在线更新出现网页候选校验失败，隔离加载同一快照成功，尚不能确认失败原因。需分别核对已安装客户端、运行服务和[排队状态](../ops/2026-12-24-live-panel-update.md)。不因网页候选失败中断运行任务。

## 2026-12-29 · 任务结束后重新注册服务

上次排队的版本已完成安装，启动文件里的进程类型仍未加载。核对当前用户、启动文件、工作目录和运行提交，连续检查无在途任务和重启阻塞后，通过 launchd 重新注册同一份启动配置。确认进程已替换、类型为 Interactive、健康检查就绪且本机节点已连接。只读复测两条大历史，响应均在 0.3 秒内。此时系统负载和会话状态已变，不能把变化全部归于进程类型。该复测早于[后续服务端优化](../data/2026-12-29-session-open.md)部署。
