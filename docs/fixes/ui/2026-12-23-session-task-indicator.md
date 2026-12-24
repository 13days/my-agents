# 会话列表无法区分运行中、运行完未查看与已查看任务

- 日期 / 状态：2026-12-23 · 本地验证通过
- 范围 / 检索词：Web 面板会话列表、`paintSessionActivity`、`session-running`、`session-completed`、`createSessionTaskTracker`、`panel/split-workspace.js`、`panel.css`
- 历史参考：检索 `rg -n 'paintSessionActivity|session-running' docs/fixes/` 无直接匹配；关联[面板设计与变更记录](../../panel-design.md)中「统一导航和黑色主题」「跨机运行状态」的固定槽位约定。

## 现象与根因

原先会话列表项（`#list .session-row > .item`）仅对运行中的会话添加 `.session-running`，在标题左侧显示 6px 绿色实心圆点；任务结束后该类被移除，标记随即消失。用户在多任务并行切换时，无法一眼区分哪些任务仍在执行、哪些已在后台执行完毕等待查看、哪些已经看过。

根因是前端只根据实时运行态切换单一二值样式，缺少「运行中 → 运行完（未查看）→ 已查看」的状态迁移与浏览器侧持久化，且状态判断仅挂在当前已渲染的 DOM 行上，无法追踪收起文件夹或刷新期间完成的任务。

## 处置与边界

1. 在 [index.html](../../../index.html) 中新增纯 Web 侧的 `createSessionTaskTracker`（持久化到 `localStorage`，上限 200 项），将状态追踪与 DOM 绘制分离：
   - 观测到任务运行时进入 `running`，清除旧的未查看标记；
   - 从 `running` 转为非运行时，若该会话当前未在主栏或分屏中可见（含 `document.hidden` 或手机窄屏抽屉遮挡状态），转入 `completed`；若用户正看着该会话结束，直接视为已查看；
   - 点击打开会话、切回标签页看到当前会话、关闭手机抽屉、或通过 [split-workspace.js](../../../panel/split-workspace.js) 在分屏中打开/聚焦会话时，清除对应会话全部 stage 的未查看状态；
   - 同步处理合并会话多 stage、新会话临时 ID 替换为正式 ID（`adoptChatSessionId`）、启动前即失败回滚以及删除会话清理。
2. 在 [panel.css](../../../panel.css) 中调整左侧状态槽位（`padding-left: 18px`），使 `.session-running .nm::before` 渲染 10px 绿色转圈动画、`.session-completed .nm::before` 渲染同心 6px 绿色实心圆点、已查看不展示；在 `prefers-reduced-motion: reduce` 下停止旋转并保留半圆环，确保仍与实心圆点明显区分。
3. 变更仅涉及纯 Web 资源（`index.html`、`panel.css`、`panel/split-workspace.js`），不改动后端接口、共享脚本或执行归属；回滚该提交即可恢复原行为，无需数据迁移。

## 回归与防复发

- 新增 [tests/session-task-status.test.js](../../../tests/session-task-status.test.js) 并更新 [tests/chat-stop.test.js](../../../tests/chat-stop.test.js)。
- 修复前运行新用例 3 项全败（缺少状态追踪器、运行中无转圈动画、结束后无未查看实心圈）。
- 修复后在 Chrome + Playwright 环境下运行：
  - `node --test tests/session-task-status.test.js tests/chat-stop.test.js`（11 项通过）
  - `node --test tests/chat-navigation-cache.test.js tests/chat-stop.test.js tests/chat-delivery.test.js tests/chat-direct-send.test.js tests/chat-history-follow.test.js tests/chat-stream.test.js tests/split-workspace.test.js tests/component-update.test.js`（95 项通过）与 `npm run test:package`（通过）
  - `node --test tests/session-task-status.test.js tests/panel-theme.test.js tests/panel-language.test.js tests/session-library.test.js tests/chat-progress.test.js`（43 项全部通过；并发跑时其中 1 项计时敏感用例重跑单测通过）
  - 覆盖状态机单测、桌面端转圈→实心圈→刷新保留→点击取消、正在查看时完成不误亮、分屏打开与分屏内完成、收起文件夹后台完成、375px 手机抽屉、减弱动态效果、暗色/浅色/手绘/鲸夜主题 150% 字号与中英日悬停文案。
- 未覆盖项：未在实体手机触屏上手动验证；未依赖远端新增“未读”服务端字段，跨不同浏览器的已查看状态各自独立保存在当前浏览器。

## 2026-12-24 · 已查看的绿色实心圆点在其他会话刷新后再次出现

- 状态为本地回归通过。检索关键词包括已读、绿点、session-completed、storage、syncSessionTaskStates 和 markSessionViewed。
- 首次回归测过当前页面的刷新和分屏，缺少同时打开两个页面、已读后再更新无关会话、旧目录回填与轮询迟到的顺序。原会话在截图前已正常结束，之后没有新一轮，也没有活跃执行或代理请求。用户浏览器当时的事件先后未记录，无法断定触发的是哪一条路径。

### 现象与根因

1. 两个页面各自保存整份运行和完成列表。甲页清除已读项后，乙页仍保留旧的完成标记或运行标记。乙页更新其他任务，或把旧的运行标记转为完成时，会把已读会话重新写进浏览器存储。使用隔离浏览器、原会话目录行和模拟活动数据，在旧版复现刷新后仍有绿点。
2. 原来重新绘制列表也会修改任务状态。过期的目录或路由记录显示仍在运行，随后轮询显示空闲，即可凭空产生一次后台完成。收起的文件夹和分屏还有独立的刷新路径。

### 处置与边界

[会话列表](../../../index.html)沿用已有存储格式。写入前读取最新状态，同一轮轮询批量处理并至多写一次。同源标签页监听存储变化，同步已读并重绘。只保留有上限的最近状态变更时间，用来忽略已读或新任务之前发出的迟到轮询。存储不可用时退回当前页面的内存。

绘制只读取状态。任务流和执行机最新的有效采样负责更新运行及完成标记，旧目录只可提示运行中。分屏子页不重复处理主页面轮询，断线重放不当作新一轮，执行机暂不可用不算完成。只在运行途中打开又离开，任务随后结束的情况仍提示未查看。没有清空已有未读记录，也不跨设备或浏览器同步。旧标签页加载新版前仍可能按旧逻辑写入。回退前端提交可恢复原逻辑，额外的时间字段会被旧版忽略。

### 回归与防复发

[新增回归](../../../tests/session-task-status.test.js)修前四项失败，覆盖旧页面写回、旧运行状态再次完成、两个真实标签页查看与刷新、目录回填。另测迟到采样与新一轮、存储受限、离线、收起文件夹、手机抽屉、分屏和多主题。未在用户的现有浏览器里修改已读记录或派发真实任务。首次扩大回归时七项投递测试缺少新增的界面回调，[隔离测试环境](../../../tests/chat-delivery.test.js)补入同类空回调后 24 项均通过。未改投递协议、任务控制或后端接口。

使用 Node 24、Playwright 和 Chromium 运行以下检查。第一组 149 项、聊天进度 36 项全部通过，无跳过，安装包与 Git 差异检查通过。

```sh
node --test --test-concurrency=1 tests/{session-task-status,chat-stop,chat-delivery,chat-direct-send,chat-navigation-cache,chat-history-follow,chat-stream,chat-model-picker,frontend-engines,split-workspace,session-library,panel-language,panel-theme}.test.js
node --test tests/chat-progress.test.js
npm run test:package
git diff --check
```

### 2026-12-24 · 同样的绿点来自执行机错误的准备状态

旧回归只模拟了目录、浏览器存储和轮询顺序，未覆盖执行机在准备阶段直接报错会话 ID。本次确认旧版把无关对话的准备过程报成已读会话的运行状态，详见[执行记录查找和会话活动隔离](../execution/2026-12-24-session-preparation-identity.md)。
