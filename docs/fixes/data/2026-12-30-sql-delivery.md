# 会话内 SQL 下载链接打不开，媒体接口返回 400

2026-12-30 · 本地验证通过。检索 session-media、sandbox、下载链接。与[交付文档 404](2026-12-29-sandbox-delivery.md)不同，本次文件在原执行目录中，类型校验失败发生在路径解析前。

## 现象与根因

最终答复引用交付目录内的相对路径。执行机文件存在，但网页和服务共用的文件类型表缺少 SQL，导致链接无法进入会话文件读取流程。直接请求接口复现 HTTP 400。

## 处置与边界

先将原文件复制到本机下载目录，字节核对一致，用文本编辑器打开。未执行 SQL。[类型表](../../../conversation-state.js)将 SQL 归入 UTF-8 文本，沿用助手正文引用、工作目录、符号链接和权限限制。回滚可反向提交。入口和执行节点均须升级，历史消息刷新后生效。

## 回归与防复发

[文件测试](../../../tests/session-media.test.js)修前合法相对路径解析为空，修后验证大小写扩展名、远端读取、纯文本响应及目录穿越拒绝。运行 node --test tests/session-media.test.js tests/chat-stream.test.js tests/remote-cli.test.js 共 49 项通过，npm run test:package 通过。生产原链接仍待运行任务结束、两端服务换版后验证。
