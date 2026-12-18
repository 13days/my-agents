# 输入框只能添加 4 张图片，超过时草稿和发送也受限

- 日期 / 状态：2026-12-18 · 本地验证通过
- 范围 / 检索词：chat-attachments、addImages、chat-drafts、imageContent、saveImages
- 历史参考：[多图历史内存](../data/2026-12-18-codex-history-heap.md)涉及旧记录分页，本次为新消息数量限制，保留历史分页和原有传输上限。

## 现象与根因

网页在第 5 张前停止添加。草稿、执行机和 Claude 原终端分别限制为 4 张。只放宽界面会导致刷新丢图或执行机拒绝。

## 处置与边界

[共享限制](../../../conversation-state.js)改为每条 20 张，单张 5 MB、合计 20 MB，给 Base64 和消息字段留出空间。[网页](../../../index.html)按批次压缩静态图，提示未添加的图片并限制预览高度。[执行入口](../../../core/chat-input.js)按解码字节校验，原终端写文件前验证整批。未改飞书消息的图片收集策略。大草稿仍受浏览器存储配额限制，模型供应商可另有限制。整体回退会恢复旧数量限制。

## 回归与防复发

修复前[浏览器](../../../tests/chat-photo-picker.test.js)混合上传只能看到 4 张，[草稿](../../../tests/chat-drafts.test.js)、[发送校验](../../../tests/chat-input.test.js)和[原终端](../../../tests/claude-native-session.test.js)分别复现拒绝多图。设置 Playwright 与 CHAT_WINDOW_CHROME 后运行 `node --test tests/{chat-insights,chat-photo-picker,chat-input,chat-drafts,claude-native-session,history-worker,codex,remote-cli}.test.js`，64 项通过。覆盖 20 张提交、第 21 张、单张与总量边界、标注和历史分页。未调用真实付费模型。

安装包检查通过。全量复跑 1147 项中 1146 项通过，集群快照测试在固定等待后仍未选出主节点，单独复跑通过。首轮 IM 接收节点超时，单独复跑及第二轮全量均通过。
