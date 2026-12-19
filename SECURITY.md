# 安全政策 · Security policy

如果问题可能泄露凭据或会话内容、越过授权范围，或让他人操作你的电脑，请使用 [GitHub 私密漏洞报告](https://github.com/13days/my-agents/security/advisories/new)。请勿在公开 Issue、PR 或群聊中贴出细节。

Please [report security issues privately](https://github.com/13days/my-agents/security/advisories/new). Include the affected release or commit, operating system, entry point, expected permissions and a minimal example with synthetic data. Never include credentials, access links, transcripts or raw logs.

## 如何报告

- 提供 npm 包名和版本或 Git 提交、系统、Node.js 和相关引擎版本。说明入口、部署方式、调用方应有的权限和实际影响。
- 使用虚构的项目、账号和消息说明最小复现过程。只在你有权测试的隔离环境中验证。
- 删除令牌、配对码、登录链接、Cookie、私有地址和目录。避免发送完整截图、集群配置、抓包或会话文件。
- 如果无法打开私密报告页，可在公开 Issue 中只请求恢复私密联系渠道，不提供问题细节。

## 维护范围

优先处理当前主线和最新正式版。旧版问题也欢迎报告，暂未承诺为历史版本单独回移补丁。维护者会在私密报告中核实影响、讨论修复并协调披露。涉及真实凭据时，请先隔离受影响节点并撤销授权，避免等待代码更新。

部署前请阅读[威胁模型与处置步骤](docs/threat-model.md)。能够给本机引擎派活的授权可能带来当前系统用户的文件和命令执行权限。
