# 项目列表出现多行八位自愈工作区编号

- 日期 / 状态：2026-12-21 · 本地验证通过
- 范围 / 检索词：selfheal、worktree、项目分组、launchProjectRows、conversation-search
- 历史参考：[项目分组](2026-12-21-library-projects.md)覆盖了映射、同名目录和跨机接续，未覆盖系统自动创建的工作区。未查到相同根因的旧修复。

## 现象与根因

[自愈任务](../../../core/self-heal/fixer.js)为每次修复创建独立 Git 工作区和对应分支。工作区清理后，历史记录仍保留原目录。面板将未映射目录的末段作为项目名，每次修复都多出一个八位编号。搜索还会从单独的任务记录补充项目。

## 处置与边界

[新对话选择器](../../../directory-browser.js)、[侧栏和搜索](../../../panel/conversation-search.js)统一识别标准和旧版数据目录下的 `selfheal/<八位十六进制编号>`。自定义数据目录需要同编号分支或修复消息标识佐证，缺少证据时保留。保留显式项目映射和手动选择。只调整自动推荐，目录、会话和任务不变。回退两个网页脚本可恢复旧显示。

## 回归与防复发

[项目选择器](../../../tests/chat-projects.test.js)和[侧栏浏览器用例](../../../tests/session-library.test.js)在修复前都列出了自愈编号。现在覆盖标准目录、旧目录、自定义目录、仅有任务的记录、手动映射、普通八位目录和按编号查找对话与任务。只读比对现有会话目录，所有被排除的记录均有对应分支。浏览器使用合成数据，未操作真实任务或删除工作区。

配置 Playwright 和 Chrome 后，`node --test --test-concurrency=2 tests/{session-library,chat-projects,chat-search,chat-launch,chat-model-picker,chat-navigation-cache,panel-theme,panel-language,frontend-im-receivers,session-directory,split-workspace}.test.js` 通过 74 项，覆盖窄屏、触控、键盘、手帐、玻璃和深色主题。`npm run test:package` 通过。

`node --test --test-concurrency=2 tests/{remote-cli,session-list,self-heal}.test.js` 通过 20 项，覆盖能力目录、远程授权、自愈工作区创建和回收。
