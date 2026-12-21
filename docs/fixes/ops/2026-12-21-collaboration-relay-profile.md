# 可选中继配置不可用，直连协作也打不开

- 日期 / 状态：2026-12-21 · 本地验证通过（新增功能开发回归，非生产故障）
- 范围 / 检索词：`relay-client`、`中继配置不可用`、`collaboration.json`、协作网络显示未配置。
- 历史参考：检索 `docs/fixes/` 未发现同根因记录。[协作授权守卫](../access/2026-12-20-collaboration-guard.md)涉及损坏的成员状态，本例是可选网络设置影响整个协作服务的初始化。

## 现象与根因

在结构正常的本机协作文件中，仅损坏中继配置。重建服务时注册函数抛错，导致无法查看列表、直连邀请和停用。服务端隔离配置后，前端最初仍将空地址一律视为「未配置」，隐藏了停用按钮。

## 处置与边界

[中继客户端](../../../core/collaboration/relay-client.js)仅使用完整、规范的配置注册或复用凭据。损坏时不发起连接，不回显原始地址，只报告无效状态。[界面](../../../panel/collaboration.js)保留停用入口，明确确认后删除配置和本机发出的中继授权。直连与访客记录不动。整个文件不可解析时仍拒绝加载，不自动清空或猜测授权。回退前先停用中继，不把原中继授权改作直连。

## 回归与防复发

`node --test tests/collaboration-relay.test.js tests/collaboration-ui.test.js`，浏览器用例需 Playwright 和 `CHAT_WINDOW_CHROME`。修前[服务用例](../../../tests/collaboration-relay.test.js)报「中继配置不可用」，[界面用例](../../../tests/collaboration-ui.test.js)只看到「未配置」。修后两项通过，均为合成数据和本机隔离验证；未连接真实外部中继。
