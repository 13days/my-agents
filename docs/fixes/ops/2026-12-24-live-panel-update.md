# 面板更新反复提示等待任务和代理请求，聊天页刷新需要保留草稿

- 2026-12-24 · 隔离验证通过，常驻服务首次迁移待空闲确认。
- 范围包括 0.22.0 Git 版、面板更新、component-update、panel-updates、queued、webChange、chat-drafts。
- 检索上述关键词和“当前任务和代理请求”。[更新窗口初始化](../ui/2026-12-20-collaboration-init.md)是测试装配问题。[Codex 展示改动](../ui/2026-12-24-codex-turn-display.md)同时修改执行流，单独替换前端无法提供新增事件。

## 现象与根因

从 `bcb4962a` 到 `7b23350c` 修改了任务日志和 Codex 执行器。守护进程报告 running，模型请求数为零，窗口却显示固定的任务与代理提示。逐个比较截至 `c96b9a2f` 的 20 个一阶父提交，原判定器全部拒绝热切换。其中 `5e768bd0`、`78ffb254`、`a325c1a8` 在隔离仓库移除文档和测试后可按 Web 发布。实际更新须比较整个版本范围。旧页面依赖手动刷新，不确认各分屏输入、未确认投递和存储配额。

## 对照和处置

核对本机 Orca 1.4.320 对应标签的[安装逻辑](https://github.com/stablyai/orca/blob/v1.4.320/src/main/updater/lifecycle/updater-install-execution.ts)、[输入持久化](https://github.com/stablyai/orca/blob/v1.4.320/src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-persistence.ts)和[未确认写入日志](https://github.com/stablyai/orca/blob/v1.4.320/src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-journal.ts)。桌面应用存在退出安装路径。它按输入范围合并保存，在隐藏和卸载时同步记录未确认写入，删除记录防止已发送内容重现。草稿恢复不能证明所有执行器都能跨重启存活。

1. [组件判定](../../../core/components.js)先核验文件类型，再排除明确的文档和测试。只改 Web 时独立切换。混合提交通过[资源快照](../../../http/web-release.js)和[现有渲染进程](../../../http/web-process.js)先提供兼容界面。执行服务继续管理原任务、订阅、代理与审批。版本分开报告，后台确认空闲再切换。协议不兼容时保留原界面，具体边界见[架构说明](../../architecture-current.md)。
2. [更新控制器](../../../core/panel-updates.js)支持在排队期间明确指定后续 Git 目标，准备失败保留原安排。界面候选损坏时停止本次安装，不重放更新请求。回滚用经验证的反向提交，禁止覆盖未提交文件和重放对话。
3. [聊天页](../../../index.html)按资源摘要切换。[草稿](../../../chat-drafts.js)优先使用当前标签页的会话存储，超额内容在切换时使用一次性 IndexedDB 记录，读取后删除。十分钟后失效，遗留记录在下次读写该库时清理。浏览器拒绝备份时保留原页。旧页面首次迁移需一次刷新。相关[图片上限记录](../ui/2026-12-18-chat-image-limit.md)的单张、总量和数量限制保持不变。

## 回归与防复发

修前 Web 附带文档时分类为 false，混合更新没有独立页面版本，输入法和超额草稿用例无法切换。替换目标准备失败还会丢失原安排。修后用临时 Git 仓库、独立 Web 进程、模拟安装目录及无真实模型的浏览器回归。首次分屏断言误把状态轮询也计为事件订阅，改为单独核对任务 GET 和聊天写请求。损坏候选用例预期子进程报资源不完整，须同时核实原进程仍服务。

- [组件](../../../tests/component-update.test.js)、[队列](../../../tests/panel-updates.test.js)、[运行中任务](../../../tests/process-isolation.test.js)验证热更、互斥、空闲复核、原任务与代理、恢复和异常候选。
- [浏览器](../../../tests/chat-progress.test.js)和[草稿](../../../tests/chat-drafts.test.js)验证最后输入、反向选区、图片、分屏、只读重连、备份消费、窄屏和真实占用提示。需让 Node 能加载 Playwright 并设置 `CHAT_WINDOW_CHROME`。未在真机、真实多机集群或全局 npm 安装上执行升级。

```sh
node --test --test-concurrency=1 tests/{chat-drafts,chat-delivery,chat-navigation-cache,split-workspace,component-update,panel-updates,process-isolation,panel-language,chat-photo-picker,chat-input,panel-theme,remote-cli,chat-launch}.test.js
node --test --test-name-pattern='live panel refresh|hot refresh|oversized drafts|update dialog distinguishes|switching away while queued|live progress survives text|an open stream' tests/chat-progress.test.js
npm run test:package
```

2026-12-24 · Node 24 分组回归，核心 79 项、图片与面板及远程 CLI 23 项、浏览器进度与热更 7 项，共 109 个不同用例通过，无跳过。安装包检查与 Git 空白检查通过。常驻旧服务已有排队更新，切换前须核对实际构建，不能以远端推送作为运行验证。

### 2026-12-28 · 非网页 100755 脚本阻塞混合更新（本地验证通过）

- Git `4a842da0 → 638b1268`：执行器忙时 `queued`，`web.commit` 未变化。旧用例只写入 `100644` 的后台文件，未覆盖真实 `server.js` 的 `100755 → 100755` 及新建的两个 macOS 可执行脚本。旧判定在检查资源白名单前就拒绝整个差异。另用独立用例复现工作区只有未跟踪的 `.claude/` 目录也会阻断加载；这是解除首道限制后才会触发的第二道检查。
- [组件判定](../../../core/components.js)将新增或保持可执行位的非网页普通文件归到执行服务，不执行它们，也不当成整版热更。仅 Web 检查接受唯一的未跟踪工具目录，仍拒绝其他工作区变化。保留资源白名单、共享边界、代次、快进与覆盖保护。回退用反向提交，不能用重置或删除工具目录绕过检查。
- [组件回归](../../../tests/component-update.test.js)修前三项失败（判定为 false、工作区冲突、页面仍旧），修后按上节命令加 `tests/cluster-server.test.js` 共 108 项及浏览器 7 项通过，打包检查通过。隔离检出用原渲染器重放上述范围和 `4a842da0 → f0981066`，网页切到目标，原检出和执行版本不变；`6b413a30 → 638b1268` 涉及资源清单，仍拒绝提前切换。
- 已在旧进程排队的升级不会加载新判定，首轮仍需空闲后整版切换。生产验收分别比对磁盘、进程启动时间、活动组件、网页版本和集群连接；隔离重放不等于生产已生效。
