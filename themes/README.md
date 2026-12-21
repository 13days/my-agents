# 添加面板主题

在本目录添加两个同名文件，重启面板后即可在「外观 → 主题」选用。文件名决定主题 ID，浏览器用它恢复用户的选择。请使用小写字母开头的英文名，可以包含数字和短横线。

例如 `ocean.json` 定义名称和配色模式。

```json
{
  "label": { "zh": "海洋", "en": "Ocean", "ja": "オーシャン" },
  "scheme": "system"
}
```

`ocean.css` 定义实际样式。优先复用面板变量，消息列表、输入区和分屏沿用公共布局。

```css
:root[data-skin="ocean"][data-theme="light"] {
  --bg: #eff8fa;
  --panel: #ffffff;
  --accent: #126679;
  --surface-nav: #e4f3f5;
}
:root[data-skin="ocean"][data-theme="dark"] {
  --bg: #11252c;
  --panel: #163039;
  --accent: #8ddce8;
  --surface-nav: #162f36;
}
```

- 名称支持按语言逐步翻译。缺少当前语言时，菜单依次尝试英文、中文和已有的第一个名称。
- `scheme` 可取 `light`、`dark` 或 `system`。系统明暗改变时，图表和主题同时更新。
- 可用 `"preview": ["#eff8fa", "#e4f3f5", "#223344", "#126679"]` 指定主题下拉框预览图的背景、侧栏、文字和强调色。只接受四个六位十六进制颜色。省略或格式错误时按 `scheme` 显示浅色、深色或明暗对分的预览，浏览器只需加载已选主题的样式。
- `order` 控制菜单顺序，默认 100。仅复用基础配色的选项可声明 `"baseOnly": true` 并省略 CSS。内置的默认选项声明 `"default": true`。
- 声明 `"palette": true` 后，按钮、选中项、菜单和代码块会使用公共配色规则。参考 `cloud.css` 定义主按钮文字 `--accent-ink`、选中项背景 `--selected` 和行内代码文字 `--annotation`。运行 `node --test tests/panel-theme.test.js` 检查三语名称和常用文字的颜色对比度。
- 颜色和材质使用 `--bg`、`--panel`、`--text`、`--muted`、`--accent`、`--border` 等公共变量。导航、列表、工具栏、提问、回复和输入框分别使用 `--surface-nav`、`--surface-library`、`--surface-toolbar`、`--surface-question`、`--surface-reply` 和 `--surface-composer`，支持纯色和渐变。装饰效果可参考同目录的玻璃和手绘主题，透明材质按系统的「减少透明度」偏好降级。
- 将主题壁纸或纹理绘制在 `[data-skin="主题 ID"] body` 上，分屏会透出外层页面的同一张背景。主题在根元素声明 `--theme-wallpaper` 并在 body 的背景里使用 `linear-gradient(var(--wallpaper-veil), var(--wallpaper-veil))` 覆盖该图，可启用背景透明度滑杆。壁纸文件可放在与主题同名的子目录，CSS 通过相对路径引用，例如 `url("./ocean/day.webp")`。支持小写字母、数字和短横线命名的 WebP 文件。
- 运行 `npm run test:package` 检查发布包、网页和远程 CLI 看到的主题是否一致。已连接的 Agent 也可以运行 `my-agents remote panel themes` 查看当前面板的主题目录。
