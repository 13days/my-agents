# Codex 完成时间显示在回复上方，长文读完要回到开头核对

- 2026-12-24 · 本地验证通过。
- 检索词包括 paintChatTiming、chat-message-label、ca-reply-actions、回复时间和已中断。
- 历史参考为[回复折叠](2026-12-24-codex-turn-display.md)和[每轮用量](2026-12-24-codex-reply-usage.md)。原有记录已经区分执行过程和最终答复，但完成时间仍在通用消息标签里。

## 现象与根因

[对话页](../../../index.html)把所有消息的标签和时间放在正文前。长回复底部有模型、Token、费用和操作，读完后却看不到完成时间。时间戳本身沿用结束事件或原始历史值，调整仅涉及展示位置。

## 处置与边界

Codex 运行时保留上方的引擎标识和进度。结束时把同一标签移到正文后的底栏，历史消息直接渲染到该处。底栏先展示引擎、完成时间和状态，再展示本轮用量和[答复操作](../../../chat-actions.js)。没有文字回复或只能阅读的历史也保留时间。已有执行过程时仍由上方的折叠入口显示耗时，纯文本回复在底栏显示耗时。

[样式](../../../chat-actions.css)允许窄屏分组换行。鼠标移开旧回复时只隐藏操作按钮，时间和用量保持可读。用户消息、其他引擎、正文复制与引用、原生记录、任务归属及接口参数保持原样。回退本次前端提交即可恢复原位置。

## 回归与防复发

[浏览器测试](../../../tests/chat-progress.test.js)修复前复现实时结束后和四类历史答复下方缺少时间。首次检查误把命令自带的计时器也当成完成时间，按消息元信息限定选择器后再次复现。修复后检查折叠入口、单一时间、工具结束无正文、已中断、历史分段、长对话、切换语言、复制、引用、放大与关闭、窄屏和 150% 字号。使用 Playwright 与 Chromium 模拟触摸，未在实体手机上验证。使用原会话只读检查，确认完成时间显示一次且位于正文之后。

```sh
node --test --test-concurrency=1 tests/{chat-progress,chat-actions,chat-window,chat-insights,chat-search,chat-timeline,chat-history-follow,chat-navigation-cache,chat-delivery,chat-stream,chat-stop,chat-drafts,reply-tasks,panel-language,panel-theme,split-workspace}.test.js
npm run test:package
git diff --check
```

上述回归共 192 项通过，无跳过。集成期间主线新增协作改动，快进后再跑六项相关浏览器用例通过。打包及差异检查通过。
