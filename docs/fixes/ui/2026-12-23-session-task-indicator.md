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
