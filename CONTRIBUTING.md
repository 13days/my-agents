# 参与 my-agents

先用[问题模板](https://github.com/13days/my-agents/issues/new/choose)说明入口、目标和复现步骤。涉及越权、凭据或数据泄露时，请走[私密报告渠道](SECURITY.md)。

## 本地验证

使用 Git、Node.js 22 或 24 和 npm。项目声明的 Node.js 下限为 18，持续集成在 Linux 与 macOS 上使用 22 和 24。

```sh
npm ci --ignore-scripts
node --test --test-concurrency=2 tests/*.test.js
npm run test:package
```

第二步默认会跳过依赖浏览器的用例。按 [CI 配置](.github/workflows/test.yml)在临时目录安装 Playwright 和 Chromium，设置 `NODE_PATH` 和 `CHAT_WINDOW_CHROME` 后重跑。打包检查会在临时目录安装依赖、启动独立面板并检查实际发布的文件，需要访问 npm。已安装引擎时可以加跑[本机 CLI 检查](docs/engine-compatibility.md)。

## 提交前

- 先用失败测试描述缺陷。尽量验证可观察的行为，测试使用隔离目录、假账号和合成内容。提交前检查 diff 中没有凭据、私人路径或原始对话。
- 涉及执行或集群时，先读[当前架构](docs/architecture-current.md)。覆盖入口退出、重复消息、权限收窄、恢复与未知结果。执行权保留在运行任务的节点。
- 改面板时检查[设计记录](docs/panel-design.md)。面板操作同步维护 [CLI 目录](remote/catalog.js)、远程手册和测试。新增浏览器文件要同时验证静态服务、组件升级和 npm 包。
- PR 说明改动动机、用户可观察到的变化、兼容性、验证命令和未覆盖项。界面变化附脱敏截图。修复按[修复手册](docs/self-heal-runbook.md)归档。安全问题先私下协调披露。

## 接口稳定性

项目处于 0.x。建议按发行版本锁定客户端和面板，升级前核对变更。包版本、远程协议版本和引擎版本分别管理。

| 使用方 | 依赖的接口 | 升级时检查 |
| --- | --- | --- |
| 外部 Agent、脚本、Skill | [远程 CLI](docs/remote-cli.md) 和 `GET /api/capabilities`，当前为 `my-agents-remote` 1.1 | 先检查协议主版本、授权与可用操作。兼容更新可增加操作和可选字段。主版本不兼容时暂停写请求并升级客户端 |
| 编辑器和 Agent 宿主 | `my-agents acp` 通过 stdio 提供 JSON-RPC，当前声明 `2026-01` | 读取 `initialize` 返回的版本和能力。只依赖已声明并记录的功能 |
| 集群、引擎与面板内部 | 节点 RPC、原生 CLI 事件、磁盘文件、内部模块、页面 DOM | 按同一版本部署。滚动期仅依赖有明确协商和测试的兼容路径，这些内部结构可随版本调整 |

同一协议主版本内优先采用新增可选字段的方式演进。删除操作、改变现有字段含义或升级授权要求时，在 PR 中说明升级顺序、迁移和失败处理。安全收紧可能立即生效。操作缺失或权限不足时向调用方报告，禁止自行提权。写入的回执丢失时先查原消息，保留未知状态。
