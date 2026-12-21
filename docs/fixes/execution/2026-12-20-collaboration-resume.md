# 原执行机重启后，批准协作消息误报原会话不可用（409 / not_sent）

- 日期 / 状态：2026-12-20 · 本地验证通过（开发回归，未部署）
- 范围 / 检索词：`session-manager.get`、`runStore.find`、`preparations`、`resumeFrom`、协作审批。
- 历史参考：[消息回执](2026-12-18-message-receipt.md)区分准备和接受；[协作投递守卫](../access/2026-12-20-collaboration-guard.md)新增实际投递前核验，暴露了重启后的索引问题。

## 现象与根因

逻辑对话 ID 与原生会话 ID 相同、旧连接已不在内存时，新启动的准备记录尚无真实会话 ID，却先被按逻辑 ID 查到。守卫因此无法再定位原任务，打开执行器前就返回 409。只测活跃连接和只恢复协作文件都无法覆盖这个时序。

## 处置与边界

[任务管理器](../../../core/session-manager.js)仅在请求标识和逻辑标识都匹配、当前确有这条续接准备记录时，按其内部 `resumeFrom` 核对原任务及两个标识。没有把历史快照提升为存活连接，没有按最新任务猜测代次。回退时宁可拒绝，也不能放开代次校验或自动重投。

## 回归与防复发

`node --test tests/session-manager.test.js tests/collaboration.test.js`。新增[重启回归](../../../tests/session-manager.test.js)使用落盘运行记录和两次管理器实例，修前在 `beforeSubmit` 返回 409；修后沿用原目录、工作区和会话，新代可核实回执且保留两轮文字。相关切机、别名、撤权和并发追加专项 9/9。未重启生产进程。

## 后续处置（发生时按日期追加）

- 2026-12-21 · 本地验证通过：[回执回归](../../../tests/collaboration.test.js)增加任务索引 ID 和元数据 ID 不一致的合成样本。原判断误报 `true`；[执行桥](../../../core/collaboration/session.js)现同时核对两者，只接受原代或直接续接代，未确认的输入不作成功处理。
