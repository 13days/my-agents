# 分享弹窗标题重复、加入表单过长，生成链接后重复显示邀请

- 日期 / 状态：2026-12-21 · 本地验证通过
- 范围 / 检索词：`collaboration-dialog`、`inviteForm`、`joinForm`、连接设置、分享网络、生成分享链接、窄屏。
- 历史参考：[访客名字校验](2026-12-21-share-guest-name.md)、[初始化边界](2026-12-20-collaboration-init.md)、[中继配置损坏](../ops/2026-12-21-collaboration-relay-profile.md)。这些防护需要保留，本次处理的是弹窗布局和同一条邀请在两处渲染的问题。

## 现象与根因

会话菜单打开的弹窗有固定的「分享」标题和第二个页面标题。地址、端口、加入表单和列表使用同样的纵向布局，未配置中继时空管理窗仍高 547 CSS 像素。复制链接时，生成结果和轮询目录分别渲染同一条邀请。

## 处置与边界

[分享控制器](../../../panel/collaboration.js)按当前视图设置标题，把权限说明放到原生单选项中，连接设置折叠时保留目的地址、特殊端口和中继异常提示。当前链接的撤销按钮和复制按钮放在一起，仅从该页的列表中去掉相同邀请 ID。管理页完整保留所有邀请和申请。[布局](../../../panel/collaboration.css)按容器宽度排列加入控件，手绘纸张沿用[主题弹窗](../../../themes/paper.css)样式。

保留受邀人确认、原面板逐条审批和未知回执不重发。没有更改网络监听、执行权、接口路径或权限。回退时一并回退分享脚本、样式、对应测试与说明，无需迁移记录。

## 回归与防复发

配置 Playwright 和 `CHAT_WINDOW_CHROME`，运行以下命令。

```sh
node --test --test-concurrency=2 tests/collaboration*.test.js tests/{panel-theme,panel-language,panel-updates,split-workspace,remote-cli,session-manager,feishu-gateway,component-update}.test.js
npm run test:package
```

修前[界面回归](../../../tests/collaboration-ui.test.js)的单标题和同行布局断言失败，第一版的邀请去重断言仍得到两条。修后 244 项通过，打包检查通过。1280 × 820、默认字号、手绘纸张主题的同一组模拟数据下，空管理窗高度从 547 降至 358 CSS 像素。覆盖 320/375 像素视口、150% 字号、键盘、模拟触屏、分屏、中英日、切换中继和撤销后保留其他邀请。[双面板](../../../tests/collaboration-server.test.js)使用隔离环境验证直连和中继，未用实体手机、生产会话或外部中继发邀请。
