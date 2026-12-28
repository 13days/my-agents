# Codex 续接时报 Worker terminated due to reaching memory limit: JS heap out of memory

- 日期 / 状态：2026-12-18 · 本地复现并验证，线上单次故障尚未唯一归因。
- 范围 / 检索词：`history-worker`、`ERR_WORKER_OUT_OF_MEMORY`、`sessionMessages`、`codexSessions.messages`。
- 历史参考：索引无同类报错；[回执核对](../execution/2026-12-18-message-receipt.md)处理投递证据，不处理历史线程的内存。

## 现象与根因

面板在启动会话时记录两次同文内存错误；未找到对应时段的 Codex 执行事件。独立读取本机两份超过 500 MiB 的历史没有稳定复现，不能凭截图判定是新图片大小、模型故障或已投递。

续接默认传入空分页参数。原来 Codex 先对整段历史执行 structuredClone（含旧图和工具输出），面板随后才截取最后 80 条。已有显式分页测试没有覆盖默认路径。用受限堆和旧图片合成历史可稳定触发同文错误。

## 处置与边界

[面板](../../../server.js)在进入 Codex 读取器前传入默认 80 条，保留显式全量 limit=0 和向前翻页。未增加堆、删除历史或重投用户输入。仍有原始解析缓存和单页超大的内存成本；回退该行将恢复全量克隆。

## 回归与防复发

`node --test --test-name-pattern='Codex resume pages' tests/history-worker.test.js`：[真实线程测试](../../../tests/history-worker.test.js)用 96 MiB 老生代、58 张合成旧图和 90 条新输入，修前 ERR_WORKER_OUT_OF_MEMORY，修后返回末页 80 条、正确偏移和旧页完整图片。线上应核对新续接和线程重启情况，不能自动重放原请求。

### 2026-12-28 · 相关问题

[大历史打开慢](2026-12-28-chat-history-performance.md)发生在已经分页的单页内。新方案缩小网页首次读取范围并延后大字段传输，保留此处的克隆前分页和非网页读取语义。
