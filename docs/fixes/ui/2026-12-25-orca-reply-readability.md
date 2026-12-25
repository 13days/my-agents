# 鲸夜长回复偏暗，Markdown 表头不醒目、单行过高

- 2026-12-25 · 本地预览验证，等待体验反馈。
- 检索词包括鲸夜、orca.css、chat-message-body、表头、行距、行内代码。
- 参考[鲸夜设计记录](../../panel-design.md)和[回复底栏](2026-12-24-claude-reply-footer.md)。原主题覆盖了色板和常用控件，未按助手正文单独检查标题比例与表格密度。

## 现象与根因

鲸夜沿用公共文档标题、时间提示色的表头和较宽的单元格内边距。默认正文 13px，二级标题 21px，表格 12px，单行约 45px。长文反复出现标题和表格时，字号差距和空白影响扫读。

## 处置与边界

仅修改[鲸夜样式](../../../themes/orca.css)。参照 Orca 的 native-chat-markdown.css 和原生消息排版，正文与表头使用更亮的前景色。标题、表格、代码相对正文字号缩放。保持蓝灰色背景和次要状态的层次。长标识尽量保持完整，极长内容允许换行，宽表可在自身范围横向滚动。回复可以用满对话列，未更改用户消息、其他主题或原始 Markdown。回退本次主题改动即可恢复旧外观。

## 回归与防复发

[主题测试](../../../tests/panel-theme.test.js)在旧版复现正文亮度不足。新增正文、表头、单行高度、窄屏 150% 字号、表内横向滚动及主题切换检查。首轮复测出现旧主题行高取样时序差异，改为等待可见区域布局完成，在改变测试内容前检查主题还原。用同一段回复验证预览和原版，默认字号下单行约 35px。触屏采用 Chromium 模拟，未验证实体手机。

```sh
node --test --test-concurrency=2 tests/{panel-theme,panel-language,chat-actions,chat-window,chat-insights,chat-search,chat-timeline,split-workspace,mermaid-markdown,chat-history-follow,chat-navigation-cache,reply-tasks,session-task-status}.test.js
node --test tests/chat-progress.test.js
npm run test:package
git diff --check
```

配置 Playwright 与 Chromium 后两组分别通过 114 项和 39 项，无跳过。打包与差异检查通过。按预览要求仅在本机预览入口启用。
