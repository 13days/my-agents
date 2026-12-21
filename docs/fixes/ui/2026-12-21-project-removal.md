# 项目无法删除，移除映射后又从历史目录出现

- 日期 / 状态：2026-12-21 · 本地验证通过
- 范围 / 检索词：session-library、workspaces.save、removeProject、removedDirectories、删除项目、项目筛选、工作区推荐
- 历史参考：[项目分组](2026-12-21-library-projects.md)定义了机器与仓库根目录的归类规则。[自愈工作区过滤](2026-12-21-repair-worktree-projects.md)只处理系统目录，不能表达用户主动删除的项目。

## 现象与根因

侧栏项目只有展开入口。即便移除已配置的映射，会话记录、任务的工作目录、当前目录和浏览器中的历史选择依然会产生推荐。全局搜索还会在会话项目被过滤后用任务的临时工作区补出一个新项目。

## 处置与边界

[项目设置](../../../core/workspaces.js)沿用共享配置及原有管理权限。对已配置项目核对完整快照，移除所有映射。推断项目按机器和完整目录排除。显式映射优先，重新配置可恢复显示。目录校验前后检查并发修改，避免覆盖其他面板的改动。目录无需在线，操作不调用文件删除、会话删除或任务停止。

[侧栏](../../../session-library.js)和[电脑页](../../../index.html)共用确认框，列出机器、目录以及对项目授权的影响。只解除一台电脑的映射仍可保留其他机器。保留现有对话的执行位置，清除失效筛选和项目 ID。[全局搜索](../../../panel/conversation-search.js)和[新对话](../../../directory-browser.js)共用排除记录。回滚代码会让旧版重新推荐这些目录，已解除的映射须重新配置，重新创建项目不会自动恢复旧项目的专属授权。

## 回归与防复发

改前 [工作区测试](../../../tests/workspaces.test.js)收到缺少项目映射的错误，[浏览器测试](../../../tests/session-library.test.js)找不到项目菜单。补测任务临时工作区时，搜索仍多出一个候选项，已修正。覆盖键盘、触屏、取消、保存失败、清除筛选、最后一个项目、同名异机、单机解绑、刷新、重新添加、并发保存、离线目录和共用路径。[远程 CLI 测试](../../../tests/remote-cli.test.js)验证管理操作、项目凭证拒绝写入和已删除项目的任务访问限制。

配置 Playwright 和 Chrome 后运行 `node --test --test-concurrency=3 tests/{frontend-im-receivers,chat-model-picker,workspaces,session-library,chat-projects,chat-search,chat-launch,panel-theme,panel-language,split-workspace,remote-cli,frontend-cluster,chat-navigation-cache,navigation,session-list,session-merge,session-pins,session-directory,worktrees,engine-workspace,cluster,deploy-status}.test.js`，151 项通过。`npm run test:package` 通过。使用合成项目核对手帐桌面和玻璃窄屏大字确认框，未操作真实项目，未用实体手机验证。
