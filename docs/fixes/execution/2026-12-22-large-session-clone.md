# 创建会话副本提示「超过安全拷贝上限」

- 2026-12-22 · 本地验证通过。检索 session-clone、MAX_RAW_CLONE_BYTES、原生拷贝。
- [ACP 分叉](2026-12-19-acp-contract.md)涉及协议和定位；本次发生在找到源文件之后，未找到同根因记录。

## 现象与根因

原机复制 Claude 历史或通过 Codex 文件回退时，整份 JSONL 读入内存并拼接输出。两条路径都使用跨机器原始传输的 32 MB 限制，导致大量小记录组成的长会话也被拒绝。

## 处置与边界

[复制实现](../../../core/session-clone.js)按字节分块、按行解码，批量异步写入私有临时文件。保留既有会话标识改写、临时元数据过滤和 Codex 来源信息。按回复分叉先检查唯一边界，再从相同文件描述符读取前缀。发布前检查文件身份、长度和修改时间，若复制中有变化或记录损坏则失败并清理临时文件。等待源会话稳定后再复制。回滚需同时还原服务端的异步调用与复制模块，无数据迁移。

仅原机文件路径取消总量限制，单行仍限 32 MB。跨机器传送原始历史仍限 32 MB。远程打开面板并在原机器创建副本不涉及原始文件传送。未改变 RPC 和授权。

## 回归与防复发

[复制测试](../../../tests/session-clone.test.js)修复前以 33 MB 文件复现 413，覆盖两引擎、分叉、跨块中文、末行无换行、权限、损坏与源文件并发变化。[回复分叉](../../../tests/chat-actions.test.js)验证歧义拒绝和工具边界。另用约 178 MB 的本地历史在隔离目录复制，按原转换规则逐条比对通过，临时副本已删除。未通过手机发送真实指令。

运行 `node --test --test-concurrency=3 tests/{session-*,chat-actions,acp-server,claude-native-session,remote-cli,component-update,cluster,cluster-server,process-isolation}.test.js`，215 项通过，配置 Playwright 与 Chrome 后单独重跑 `tests/session-library.test.js` 的 9 项全部通过。`npm run test:package` 通过。
