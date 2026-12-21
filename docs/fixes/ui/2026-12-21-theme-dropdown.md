# 外观中的主题预览占用过多空间

- 日期 / 状态：2026-12-21 · 本地验证通过
- 范围 / 检索词：外观、主题画廊、themeGallery、themeSel、panel-select、syncThemeControl。
- 历史参考：[外观入口与窄屏图标](2026-12-19-appearance-icon.md)确认设置页与工具栏共用面板。[键盘打开下拉框立即关闭](2026-12-20-select-focus-scroll.md)说明选择器定位和焦点要求。此前记录未涉及主题列表的常驻高度。

## 现象与根因

外观面板将所有主题排成三列，每增加几款就多占一行。现有十个选项占四行，调字号或背景时也要经过整块预览。原测试只检查切换和回显。

## 处置与边界

[面板](../../../index.html)复用共享选择器，主题名称和预览取自清单，选择后保留外观面板。预览是仅用于显示的元素，沿用原生选项的名称和值。主题可通过[样式](../../../panel.css)单独指定列表高度上限，仍受可用视口限制。其他下拉菜单保留原上限。主题偏好、远程权限和接口未变。回退时一并恢复页面、样式、测试及使用说明，无需迁移本地偏好。

## 回归与防复发

[浏览器用例](../../../tests/panel-theme.test.js)在改动前因找不到单行下拉框失败。首版高屏仍需滚动，部分日文名称在窄屏或大字号下截断，随后调整列表高度、控件宽度和预览间距。模拟数据下用 Chrome 检查 10 个主题选项、中英日和 4 组尺寸与字号，120 组均无横向溢出。双栏实测手绘纸张、液态玻璃和跟随系统在两栏同步。未使用实体手机。

配置 Playwright 和 `CHAT_WINDOW_CHROME` 后运行以下检查。

```sh
node --test --test-concurrency=2 tests/{panel-theme,panel-language,frontend-im-receivers,chat-model-picker,chat-launch,chat-search,chat-projects,chat-actions,split-workspace,collaboration-ui,remote-cli,panel-updates,component-update}.test.js
npm run test:package
```

上述回归共 90 项通过，无跳过，打包和 `git diff --check` 检查通过。
