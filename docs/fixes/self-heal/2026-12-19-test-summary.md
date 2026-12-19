# Node TAP 汇总漏读使自愈验证误报 fix_failed

- 2026-12-19 · 本地验证通过
- 范围涉及 Node 22/24、CI、self-heal/fixer、parseTests 和 proposed。
- 检索了 fix_failed、TAP、parseTests。[修复经验索引](2026-12-18-fix-history.md)涉及修复提示，未处理测试汇总。

## 现象与根因

非交互环境输出 TAP，旧解析器只识别 spec 的 ℹ 行。强制 TAP 后真实子进程通过的测试数被读成零。旧流程还可能在进程非零退出时仍使用输出中的成功计数。

## 处置与边界

[验证器](../../../core/self-heal/fixer.js)检查进程退出、最后一组顶层汇总、通过与跳过计数和取消数。没有实际通过项或汇总不自洽时保留故障。CI 锁定依赖并启用真实浏览器，打包检查在隔离目录以替身探测 IM 工具，未安装真实全局工具。集群测试等待可用的只读链路和实际复制结果，未改变生产重试。参见[断连恢复](../cluster/2026-12-17-stalled-rpc.md)。

## 回归与防复发

[回归](../../../tests/self-heal.test.js)先复现 TAP 下 total 为零，再验证两种 reporter、ANSI、残缺摘要、全跳过、取消、失败和非零退出。运行 `node --test --test-concurrency=2 tests/{self-heal,cluster-peer,cluster,rpc-chunks,im-receivers}.test.js` 通过 56 项，`npm run test:package` 通过。跨系统结果以对应提交的 Actions 为准。回滚时须暂停依赖不可靠汇总的审批。

## 后续处置

- 2026-12-19 · 首轮 CI 在 ubuntu-latest 安装浏览器时报告 Playwright does not support chromium on ubuntu26.04-x64。更新到支持该平台的 1.66.1 并保留浏览器必跑条件。通过 `playwright install --dry-run chromium --no-shell` 检查安装参数，实际安装和执行由四组 CI 复核。

- 2026-12-19 · CI 启用浏览器后暴露环境差异。中文断言需指定 zh-CN，屏外消息有延迟绘制，先滚入视口再断言可见文案。macOS 长临时目录下 Unix socket 创建报 EINVAL，缩短测试目录名，保留失效链接和拒绝连接场景。另见[窄屏触控](../ui/2026-12-19-receiver-touch.md)。三组回归合计 10 项通过。
