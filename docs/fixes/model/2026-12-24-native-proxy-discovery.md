# Claude Code 和 Codex 配置的代理未进入账号列表

- 2026-12-24 · 本地验证通过
- 检索词包括 `harness-config`、`harness-providers`、`ANTHROPIC_BASE_URL`、`model_providers`、`openai_base_url`。
- [来源机鉴权](2026-12-24-harness-provider-routing.md)处理已发现代理的令牌不可移植问题，只读取了 DeepSeek Harness 配置。[账号交换](../access/2026-12-20-account-delivery.md)负责凭证传输，没有解析原生工具配置。

## 现象与根因

原生工具已配置本机代理，面板仍需手工录入。发现逻辑只读取一种 YAML 结构，还假定模型清单、凭证引用和协议决定的鉴权头总是存在。Claude Code 可在同一协议下用两种鉴权方式，Codex 可在提供商表内指定引用或静态值。面板自己生成的终端配置也会指向回环地址，按端口识别会造成递归。另一个问题是 Claude 配置变化后，代理刷新间隔内的旧活动记录会和新发现行同时出现。

## 处置与边界

- [配置读取器](../../../core/harness-config.js)分开解析三种用户级配置，按文件变化刷新。Codex 使用带原始许可的 [smol-toml](../../../vendor/smol-toml.cjs)。不扫描端口、不执行脚本、不读取项目级设置，不借用默认订阅凭证。跳过面板入口、远程明文 HTTP 和带查询参数或用户信息的地址。
- [代理](../../../core/harness-providers.js)分引擎授权。仅显式接入时验证，缺少模型时先读取模型目录。核对来源、凭证引用和目标，变更后重新验证。投递前重读最新凭证，转发只携带经校验的认证头。保留已有 DeepSeek Harness 授权和普通共享账号直连路径。
- [账号池](../../../core/account-pool.js)以当前目录为准，面板和 CLI 标明配置来源。不同工具分别授权。Claude 无名回环来源按机器区分，Codex 同一提供商标识和路径的回环地址可跨机接替。详见[使用手册](../../remote-cli.md#复用工具里的代理)。
- 回退前将使用新来源的会话切回可用账号，逐个停用新来源，再回退版本。早期版本无法使用新配置来源。无需恢复原生配置。

## 回归与防复发

最初五个新增用例复现发现缺失，后续回归复现账号重复、来源文案和内置地址覆盖问题。[代理测试](../../../tests/harness-providers.test.js)在 Node 18 和 24 各通过 19 项。包含原生文件只读、TOML 行内表与配置档、凭证轮换、授权变更、验证中改地址、跨机优先级、禁止回环、撤权和流中断。面板与远程 CLI 在隔离目录通过两种协议验证，桌面键盘与 390 像素触屏测试通过。另用本地测试证书验证了自定义 HTTPS 代理的路径和两种鉴权头。未对真实的第三方 HTTPS 服务发送请求，未替用户接入新账号。

```sh
node --test tests/harness-providers.test.js
node --test --test-concurrency=5 tests/*.test.js
npm run test:package
npm run test:engines -- claude codex deepseek
```

首次全量验证发现[原生历史用量测试缺少依赖](../ui/2026-12-24-claude-reply-footer.md)，补齐测试环境后重跑，1455 项全部通过，无跳过。打包验证通过，三个 CLI 的隔离启动、流式输出、带历史续接均通过。只读核对现存授权，原有两种协议的授权摘要均匹配，指向面板自身的配置未被重复列出。集群进程生效情况需在各机器空闲后逐台核对。
